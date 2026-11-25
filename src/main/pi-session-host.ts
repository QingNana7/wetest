import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type AgentSession,
  type AgentSessionEvent,
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type {
  ActiveSessionView,
  ComposerAttachment,
  ComposerPasteFileInput,
  ContextUsageInfo,
  CustomProviderConfig,
  DrawerAutoOpenEvent,
  ExtensionDialogRequest,
  ExtensionDialogResponse,
  ModelCatalogState,
  ProjectProfile,
  ProviderDiscoverRequest,
  ProviderDiscoverResult,
  ProviderTestResult,
  QaThinkingLevel,
  QueuedPromptEditDraft,
  QueuedPromptItem,
  ReportFileSummary,
  SessionSummary,
  SkillItem,
  ToastNotice,
  UiMessageAttachment,
  UiToolBadge,
  UiToolCard,
  UiWorkStep,
} from "../shared/ipc-types.js";
import type { ConfigStore } from "./config-store.js";
import { ExtensionUiBridgeManager } from "./extension-ui-bridge.js";
import {
  isBlockedSecretPath,
  isInsideDirectory,
  resolveCanonicalCandidate,
  type GuardBoundaryContext,
} from "./guards/path-secret-guard.js";
import { ModelCatalogService } from "./model-catalog-service.js";
import {
  anchorCanonicalFileInDir,
  buildQaAppendPrompt,
  createQaGuardrailExtension,
  type WorkspaceDocKind,
} from "./qa-agent-extension.js";
import { SessionMetaCache } from "./session-meta-cache.js";
import {
  activateUserSiblingBranch,
  branchBeforeUserEntry,
  deleteUserTurnEntries,
} from "./session-tree-ops.js";
import type { BrowserCdpHub } from "./services/browser-cdp-hub.js";
import {
  type AttachmentImportOutcome,
  importAttachmentsFromPastedBytes,
  importAttachmentsFromPaths,
  resolvePromptAttachments,
} from "./services/composer-attachments.js";
import { createPlaywrightMcpExtensionFactories } from "./services/playwright-mcp-bridge.js";
import {
  buildDiscoveredSkillItems,
  createControlledResourceOverrides,
  createIsolatedSettingsManager,
  type ControlledSkillBoundaryInput,
} from "./services/skill-isolation.js";
import { resolveBundledSkillsDir } from "./subprocess-env.js";
import { redactHttpProbeArgsForPreview } from "./tools/http-probe.js";
import {
  cleanUserDisplayText,
  extractTextFromContent,
  formatToolArgsSummary,
  projectSessionTranscript,
  projectUserContent,
} from "./transcript-projector.js";

interface PendingSteeredMessage {
  id: string;
  cleanText: string;
  rawInputText: string;
  selectedSkill?: string | null;
  composerAttachments?: ComposerAttachment[];
  uiAttachments?: UiMessageAttachment[];
  baselineUserCount: number;
  timestamp: number;
}

interface ManagedSessionRecord {
  projectId: string;
  projectWorkspaceDir: string;
  sessionFile: string;
  session: AgentSession;
  resourceLoader: DefaultResourceLoader;
  syncGuardSkillDirs: () => void;
  unsubscribe: () => void;
  liveThinking: string;
  liveText: string;
  liveThinkingStreaming: boolean;
  liveHasToolCall: boolean;
  liveToolCards: UiToolCard[];
  toolStartMsById: Map<string, number>;
  extensionStatuses: Map<string, string>;
  isCompacting: boolean;
  queuedPrompts: QueuedPromptItem[];
  pendingSteeredMessages: PendingSteeredMessage[];
  abortRequestedByUser: boolean;
  pendingUserPrompt?: {
    text: string;
    attachments?: UiMessageAttachment[];
    timestamp: number;
  };
  lastError?: string;
}

export interface SessionHostCallbacks {
  onSessionViewUpdated: (view: ActiveSessionView) => void;
  onSessionsListChanged: (projectId: string, list: SessionSummary[]) => void;
  onExtensionDialog: (req: ExtensionDialogRequest) => void;
  onToast: (toast: ToastNotice) => void;
  onDrawerAutoOpen: (ev: DrawerAutoOpenEvent) => void;
}

export class PiSessionHost {
  private readonly catalogService: ModelCatalogService;
  private readonly uiBridge: ExtensionUiBridgeManager;
  private readonly metaCache = new SessionMetaCache();
  private readonly records = new Map<string, ManagedSessionRecord>();
  private readonly inFlightOpens = new Map<string, Promise<ManagedSessionRecord>>();
  private activeSessionFile: string | null = null;

  constructor(
    private readonly configStore: ConfigStore,
    private readonly callbacks: SessionHostCallbacks,
    private readonly isPackaged = false,
    private readonly browserHub?: BrowserCdpHub
  ) {
    this.catalogService = new ModelCatalogService(configStore);
    this.uiBridge = new ExtensionUiBridgeManager(
      callbacks.onExtensionDialog,
      callbacks.onToast
    );
    this.browserHub?.setProjectStreamingChecker((pid) => this.isProjectStreaming(pid));
  }

  isProjectStreaming(projectId: string): boolean {
    const key = projectId || "_unbound";
    for (const rec of this.records.values()) {
      if (rec.projectId === key && (rec.session.isStreaming || Boolean(rec.pendingUserPrompt))) {
        return true;
      }
    }
    return false;
  }

  getActiveStreamingSessionCount(): number {
    let count = 0;
    for (const rec of this.records.values()) {
      if (rec.session.isStreaming || Boolean(rec.pendingUserPrompt)) {
        count += 1;
      }
    }
    return count;
  }

  hasActiveStreamingSession(): boolean {
    return this.getActiveStreamingSessionCount() > 0;
  }

  async initialize(): Promise<void> {
    await this.catalogService.initialize();
  }

  respondExtensionDialog(res: ExtensionDialogResponse): void {
    this.uiBridge.respond(res);
  }

  private getSkillDirs(): string[] {
    const bundled = resolveBundledSkillsDir(this.isPackaged);
    const extra = this.configStore
      .loadSettings()
      .communitySkillPaths.map((p) => p.trim())
      .filter(Boolean)
      .map((p) => path.resolve(p))
      .filter((p) => fs.existsSync(p));
    return [bundled, ...extra];
  }

  private getControlledSkillBoundary(sessionCwd: string): ControlledSkillBoundaryInput {
    const latest = this.configStore.loadSettings();
    return {
      bundledSkillsDir: resolveBundledSkillsDir(this.isPackaged),
      communitySkillPaths: latest.communitySkillPaths,
      communityPackages: latest.communityPackages,
      agentHomeDir: this.configStore.agentHomeDir,
      sessionCwd,
    };
  }

  private async buildResourceLoader(
    sessionCwd: string,
    project: ProjectProfile | null,
    effectiveProjectId: string,
    projectWorkspaceDir: string,
    getSessionFile: () => string,
    hasPendingSteering: () => boolean,
    onWorkspaceDocWritten: (docPath: string, kind: WorkspaceDocKind) => void
  ): Promise<{ loader: DefaultResourceLoader; syncGuardSkillDirs: () => void }> {
    const settings = this.configStore.loadSettings();
    const skillDirs = this.getSkillDirs();
    const guardCtx: GuardBoundaryContext = {
      sessionCwd,
      targetRootDir: project?.rootDir,
      projectWorkspaceDir,
      skillDirs: [...skillDirs],
    };

    const getLatestProject = (): ProjectProfile | null =>
      effectiveProjectId === "_unbound"
        ? null
        : (this.getProjectContext(effectiveProjectId).project ?? project);

    const guardrailExtension = createQaGuardrailExtension({
      sessionCwd,
      effectiveProjectId,
      projectWorkspaceDir,
      guardCtx,
      browserHub: this.browserHub,
      getProjectProfile: getLatestProject,
      getSessionFile,
      getActiveProjectId: () => this.configStore.getActiveProject()?.id ?? "_unbound",
      hasPendingSteering,
      onDrawerAutoOpen: (ev) => this.callbacks.onDrawerAutoOpen(ev),
      onWorkspaceDocWritten,
      onToast: (notice) => this.callbacks.onToast(notice),
    });

    const settingsMgr = createIsolatedSettingsManager(settings.communityPackages);
    const { skillsOverride, promptsOverride } = createControlledResourceOverrides(() =>
      this.getControlledSkillBoundary(sessionCwd)
    );

    let initialCdpEndpoint: string | undefined;
    if (this.browserHub) {
      await this.browserHub.configureProject({
        projectId: effectiveProjectId,
        projectWorkspaceDir,
        frontendUrl: project?.frontendUrl,
        preferredBrowserChannel: settings.preferredBrowserChannel,
      });
      // Lazy pool rule: reuse existing endpoint if this project's browser is already up,
      // otherwise leave 0 processes until `before_agent_start` or right-drawer open.
      initialCdpEndpoint = this.browserHub.getCdpHttpEndpoint(effectiveProjectId);
    }

    const mcpFactories = this.browserHub
      ? createPlaywrightMcpExtensionFactories({
          projectId: effectiveProjectId,
          agentHomeDir: this.configStore.agentHomeDir,
          projectWorkspaceDir,
          initialCdpEndpoint,
          browserHub: this.browserHub,
        })
      : [];

    const loader = new DefaultResourceLoader({
      cwd: sessionCwd,
      agentDir: this.configStore.agentHomeDir,
      settingsManager: settingsMgr,
      noExtensions: true,
      noSkills: false,
      noPromptTemplates: false,
      noThemes: true,
      noContextFiles: true,
      additionalSkillPaths: skillDirs,
      skillsOverride,
      promptsOverride,
      extensionFactories: [guardrailExtension, ...mcpFactories],
      appendSystemPromptOverride: (base) => [
        ...base,
        buildQaAppendPrompt(getLatestProject(), projectWorkspaceDir),
      ],
    });

    const syncGuardSkillDirs = () => {
      const merged = new Set(this.getSkillDirs().map((d) => path.resolve(d)));
      for (const s of loader.getSkills().skills) {
        if (s.baseDir) {
          merged.add(path.resolve(s.baseDir));
        }
        if (s.filePath) {
          merged.add(path.resolve(path.dirname(s.filePath)));
        }
      }
      for (const pt of loader.getPrompts().prompts) {
        if (pt.filePath) {
          merged.add(path.resolve(path.dirname(pt.filePath)));
        }
      }
      guardCtx.skillDirs = [...merged];
    };

    await loader.reload();
    syncGuardSkillDirs();
    return { loader, syncGuardSkillDirs };
  }

  private getProjectContext(projectId?: string | null) {
    const reg = this.configStore.loadProjectsRegistry();
    const project =
      projectId && projectId !== "_unbound"
        ? reg.projects.find((p) => p.id === projectId) ?? null
        : projectId === "_unbound"
          ? null
          : this.configStore.getActiveProject();

    if (project) {
      const dirs = this.configStore.ensureProjectWorkspaceDirs(project.slug);
      return {
        project,
        sessionCwd: project.rootDir,
        projectWorkspaceDir: dirs.projectWorkspaceDir,
        sessionsDir: dirs.sessionsDir,
        effectiveProjectId: project.id,
      };
    }

    const fallbackDirs = this.configStore.ensureProjectWorkspaceDirs("_unbound");
    return {
      project: null,
      sessionCwd: fallbackDirs.projectWorkspaceDir,
      projectWorkspaceDir: fallbackDirs.projectWorkspaceDir,
      sessionsDir: fallbackDirs.sessionsDir,
      effectiveProjectId: "_unbound",
    };
  }

  async listSessionsForProject(projectId: string): Promise<SessionSummary[]> {
    const ctx = this.getProjectContext(projectId);
    const cachedList = this.metaCache.listDirectorySessions(ctx.sessionsDir);

    const items: SessionSummary[] = cachedList.map(({ filePath, meta }) => {
      const customTitle = this.configStore.getCustomSessionTitle(filePath);
      const autoTitle = meta.firstUserText
        ? meta.firstUserText.replace(/\s+/g, " ").slice(0, 38)
        : "新建测试会话";
      const liveRec = this.records.get(filePath);

      return {
        id: meta.id,
        filePath,
        projectId: ctx.effectiveProjectId,
        title: customTitle || meta.sessionName || autoTitle,
        updatedAt: meta.updatedAt,
        messageCount: meta.messageCount,
        modelLabel: liveRec?.session.model
          ? `${liveRec.session.model.provider}/${liveRec.session.model.id}`
          : meta.modelLabel,
        isStreaming: Boolean(liveRec?.session.isStreaming),
      };
    });

    for (const [recPath, rec] of this.records.entries()) {
      if (rec.projectId === ctx.effectiveProjectId && !items.some((i) => i.filePath === recPath)) {
        items.push({
          id: rec.session.sessionId,
          filePath: recPath,
          projectId: ctx.effectiveProjectId,
          title: this.configStore.getCustomSessionTitle(recPath) ?? "新建测试会话",
          updatedAt: new Date().toISOString(),
          messageCount: rec.session.messages.length,
          modelLabel: rec.session.model
            ? `${rec.session.model.provider}/${rec.session.model.id}`
            : undefined,
          isStreaming: rec.session.isStreaming,
        });
      }
    }

    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return items;
  }

  async listAllSessionsByProject(): Promise<Record<string, SessionSummary[]>> {
    const reg = this.configStore.loadProjectsRegistry();
    const map: Record<string, SessionSummary[]> = {};
    for (const p of reg.projects) {
      map[p.id] = await this.listSessionsForProject(p.id);
    }
    if (reg.projects.length === 0) {
      map._unbound = await this.listSessionsForProject("_unbound");
    }
    return map;
  }

  private async openOrCreateManagedSession(
    projectId: string | null,
    targetSessionFile?: string,
    forceNew = false
  ): Promise<ManagedSessionRecord> {
    const ctx = this.getProjectContext(projectId);
    if (this.browserHub) {
      void this.browserHub.configureProject({
        projectId: ctx.effectiveProjectId,
        projectWorkspaceDir: ctx.projectWorkspaceDir,
        frontendUrl: ctx.project?.frontendUrl,
        preferredBrowserChannel: this.configStore.loadSettings().preferredBrowserChannel,
      });
    }

    if (!forceNew) {
      let candidatePath: string | undefined;
      if (targetSessionFile) {
        candidatePath = path.resolve(targetSessionFile);
      } else {
        const activeRec = this.activeSessionFile ? this.records.get(this.activeSessionFile) : undefined;
        if (activeRec && activeRec.projectId === ctx.effectiveProjectId) {
          return activeRec;
        }
        const existing = this.metaCache.listDirectorySessions(ctx.sessionsDir);
        if (existing.length > 0) {
          existing.sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt));
          candidatePath = path.resolve(existing[0].filePath);
        } else {
          for (const rec of this.records.values()) {
            if (rec.projectId === ctx.effectiveProjectId) {
              candidatePath = rec.sessionFile;
              break;
            }
          }
        }
      }

      if (candidatePath) {
        const cached = this.records.get(candidatePath);
        if (cached) {
          this.activeSessionFile = candidatePath;
          await this.browserHub?.activateSessionTargetAffinity(
            ctx.effectiveProjectId,
            cached.sessionFile
          );
          return cached;
        }
      }

      const singleFlightKey = candidatePath ?? `__default__:${ctx.effectiveProjectId}`;
      const inflight = this.inFlightOpens.get(singleFlightKey);
      if (inflight) {
        const rec = await inflight;
        this.activeSessionFile = rec.sessionFile;
        return rec;
      }

      const openPromise = this.instantiateManagedSession(ctx, candidatePath, false).finally(() => {
        this.inFlightOpens.delete(singleFlightKey);
      });
      this.inFlightOpens.set(singleFlightKey, openPromise);
      return openPromise;
    }

    return this.instantiateManagedSession(ctx, undefined, true);
  }

  private async instantiateManagedSession(
    ctx: ReturnType<PiSessionHost["getProjectContext"]>,
    resolvedTargetFile: string | undefined,
    forceNew: boolean
  ): Promise<ManagedSessionRecord> {
    let sessionManager: SessionManager;
    if (forceNew) {
      sessionManager = SessionManager.create(ctx.sessionCwd, ctx.sessionsDir);
    } else if (resolvedTargetFile && fs.existsSync(resolvedTargetFile)) {
      sessionManager = SessionManager.open(resolvedTargetFile, ctx.sessionsDir);
    } else {
      const existing = this.metaCache.listDirectorySessions(ctx.sessionsDir);
      if (existing.length > 0) {
        existing.sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt));
        sessionManager = SessionManager.open(existing[0].filePath, ctx.sessionsDir);
      } else {
        sessionManager = SessionManager.create(ctx.sessionCwd, ctx.sessionsDir);
      }
    }

    const settings = this.configStore.loadSettings();
    const selectedModel = await this.catalogService.pickEffectiveModel();
    let recordRef: ManagedSessionRecord | undefined;

    const { loader: resourceLoader, syncGuardSkillDirs } = await this.buildResourceLoader(
      ctx.sessionCwd,
      ctx.project,
      ctx.effectiveProjectId,
      ctx.projectWorkspaceDir,
      () => recordRef?.sessionFile ?? resolvedTargetFile ?? "",
      () => Boolean(recordRef && recordRef.session.getSteeringMessages().length > 0),
      (docPath, kind) => {
        const label = kind === "cases" ? "测试用例清单" : "测试报告";
        const currentActivePid = this.configStore.getActiveProject()?.id ?? "_unbound";
        if (currentActivePid === ctx.effectiveProjectId) {
          this.callbacks.onDrawerAutoOpen({
            tab: "report",
            reason: `${label}已生成落盘`,
            reportFilePath: docPath,
          });
        } else {
          const projectLabel = ctx.project?.name ?? ctx.effectiveProjectId;
          this.callbacks.onToast({
            id: crypto.randomUUID(),
            level: "info",
            message: `后台项目「${projectLabel}」${label}已生成落盘`,
          });
        }
      }
    );

    const settingsMgr = createIsolatedSettingsManager(settings.communityPackages);

    const { session } = await createAgentSession({
      cwd: ctx.sessionCwd,
      agentDir: this.configStore.agentHomeDir,
      modelRuntime: this.catalogService.modelRuntime,
      model: selectedModel,
      thinkingLevel: settings.thinkingLevel,
      tools: [
        "read",
        "grep",
        "find",
        "ls",
        "write",
        "edit",
        "http_probe",
        "run_tests",
        "mcp__playwright__*",
      ],
      excludeTools: [
        "bash",
        "powershell",
        "mcp__playwright__browser_run_code_unsafe",
        "mcp__playwright__browser_run_code",
      ],
      resourceLoader,
      sessionManager,
      settingsManager: settingsMgr,
    });

    await session.bindExtensions({
      uiContext: this.uiBridge.createContextForSession(
        () => recordRef?.session.sessionId ?? session.sessionId,
        (key, text) => {
          if (!recordRef) return;
          if (!text) recordRef.extensionStatuses.delete(key);
          else recordRef.extensionStatuses.set(key, text);
          if (this.activeSessionFile === recordRef.sessionFile) {
            this.callbacks.onSessionViewUpdated(this.serializeSessionView(recordRef));
          }
        }
      ),
      mode: "rpc",
    });

    const sessionFile = path.resolve(
      session.sessionFile ?? path.join(ctx.sessionsDir, `${session.sessionId}.jsonl`)
    );

    const record: ManagedSessionRecord = {
      projectId: ctx.effectiveProjectId,
      projectWorkspaceDir: ctx.projectWorkspaceDir,
      sessionFile,
      session,
      resourceLoader,
      syncGuardSkillDirs,
      unsubscribe: () => {},
      liveThinking: "",
      liveText: "",
      liveThinkingStreaming: false,
      liveHasToolCall: false,
      liveToolCards: [],
      toolStartMsById: new Map(),
      extensionStatuses: new Map(),
      isCompacting: false,
      queuedPrompts: [],
      pendingSteeredMessages: [],
      abortRequestedByUser: false,
    };
    recordRef = record;

    record.unsubscribe = session.subscribe((ev: AgentSessionEvent) => {
      if (!recordRef) return;
      this.handleSessionEvent(recordRef, ev);
    });

    this.records.set(sessionFile, record);
    this.activeSessionFile = sessionFile;

    const list = await this.listSessionsForProject(ctx.effectiveProjectId);
    this.callbacks.onSessionsListChanged(ctx.effectiveProjectId, list);
    return record;
  }

  private handleSessionEvent(record: ManagedSessionRecord, ev: AgentSessionEvent): void {
    if (ev.type === "agent_start") {
      record.liveThinking = "";
      record.liveText = "";
      record.liveThinkingStreaming = false;
      record.liveHasToolCall = false;
      record.liveToolCards = [];
      record.toolStartMsById.clear();
      record.lastError = undefined;
      void this.listSessionsForProject(record.projectId).then((list) => {
        this.callbacks.onSessionsListChanged(record.projectId, list);
      });
      if (record.queuedPrompts.some((q) => q.promoted)) {
        setImmediate(() => {
          void this.flushPromotedSteersIfStreaming(record);
        });
      }
    } else if (ev.type === "message_start") {
      const startRole = (ev.message as { role?: string } | undefined)?.role;
      if (startRole === "user") {
        record.pendingUserPrompt = undefined;
        const msgContent = (ev.message as { content?: unknown } | undefined)?.content;
        const startedClean = cleanUserDisplayText(extractTextFromContent(msgContent));
        const steerIdx = record.pendingSteeredMessages.findIndex(
          (s) => s.cleanText === startedClean
        );
        if (steerIdx !== -1) {
          record.pendingSteeredMessages.splice(steerIdx, 1);
          record.liveThinking = "";
          record.liveText = "";
          record.liveThinkingStreaming = false;
          record.liveHasToolCall = false;
          record.liveToolCards = [];
        }
      } else if (startRole === "assistant") {
        record.liveThinking = "";
        record.liveText = "";
        record.liveThinkingStreaming = false;
        record.liveHasToolCall = false;
      }
    } else if (ev.type === "message_end") {
      const endRole = (ev.message as { role?: string } | undefined)?.role;
      if (endRole === "user") {
        record.pendingUserPrompt = undefined;
      } else if (endRole === "assistant") {
        record.liveThinkingStreaming = false;
      }
      // `AgentSession` emits `message_end` immediately BEFORE `sessionManager.appendMessage`;
      // schedule a post-persist refresh so `entryId` is populated right after `appendMessage`,
      // and clear `liveThinking` / `liveText` once the assistant message itself is committed.
      setImmediate(() => {
        if (endRole === "assistant") {
          record.liveThinking = "";
          record.liveText = "";
          record.liveThinkingStreaming = false;
          record.liveHasToolCall = false;
        }
        if (
          this.activeSessionFile === record.sessionFile &&
          this.records.has(record.sessionFile)
        ) {
          this.callbacks.onSessionViewUpdated(this.serializeSessionView(record));
        }
      });
    } else if (ev.type === "message_update") {
      const sub = ev.assistantMessageEvent;
      if (sub.type === "thinking_start") {
        record.liveThinkingStreaming = true;
      } else if (sub.type === "thinking_delta") {
        record.liveThinking += sub.delta;
        record.liveThinkingStreaming = true;
      } else if (sub.type === "thinking_end" || sub.type === "text_start") {
        record.liveThinkingStreaming = false;
      } else if (sub.type === "text_delta") {
        record.liveThinkingStreaming = false;
        record.liveText += sub.delta;
      } else if (
        sub.type === "toolcall_start" ||
        sub.type === "toolcall_delta" ||
        sub.type === "toolcall_end"
      ) {
        record.liveThinkingStreaming = false;
        record.liveHasToolCall = true;
      } else if (sub.type === "done" || sub.type === "error") {
        record.liveThinkingStreaming = false;
      }
    } else if (ev.type === "tool_execution_start") {
      const argsObj = (ev.args && typeof ev.args === "object" ? ev.args : {}) as Record<
        string,
        unknown
      >;
      const safePreviewObj =
        ev.toolName === "http_probe" ? redactHttpProbeArgsForPreview(argsObj) : argsObj;
      record.toolStartMsById.set(ev.toolCallId, Date.now());
      record.liveToolCards = [
        ...record.liveToolCards,
        {
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          status: "running",
          summary: formatToolArgsSummary(
            ev.toolName,
            argsObj,
            record.session.sessionManager.getCwd(),
            record.projectWorkspaceDir
          ),
          argsPreview: JSON.stringify(safePreviewObj, null, 2),
          startedAt: new Date().toISOString(),
        },
      ];
    } else if (ev.type === "tool_execution_end") {
      const startedMs = record.toolStartMsById.get(ev.toolCallId);
      const durationMs =
        ev.durationMs ?? (startedMs !== undefined ? Math.max(0, Date.now() - startedMs) : undefined);
      const outText = extractTextFromContent(ev.result?.content);
      const isBlocked = ev.isError && outText.includes("拦截");
      const rawBadges = (ev.result?.details as { badges?: unknown } | undefined)?.badges;
      const badges = Array.isArray(rawBadges)
        ? (rawBadges.filter(
            (b): b is UiToolBadge =>
              Boolean(b) &&
              typeof b === "object" &&
              typeof (b as UiToolBadge).label === "string" &&
              typeof (b as UiToolBadge).tone === "string"
          ))
        : undefined;
      record.liveToolCards = record.liveToolCards.map((card) =>
        card.toolCallId !== ev.toolCallId
          ? card
          : {
              ...card,
              status: isBlocked ? "blocked" : ev.isError ? "error" : "done",
              resultPreview: outText.slice(0, 1200),
              badges: badges && badges.length > 0 ? badges : card.badges,
              durationMs,
              completedAt: new Date().toISOString(),
            }
      );
    } else if (ev.type === "turn_end") {
      record.liveThinking = "";
      record.liveText = "";
      record.liveThinkingStreaming = false;
      record.liveHasToolCall = false;
      record.liveToolCards = [];
      this.metaCache.invalidate(record.sessionFile);
      const turnMsg = ev.message as { stopReason?: string; errorMessage?: string } | undefined;
      if (turnMsg?.stopReason === "aborted") {
        record.lastError = undefined;
      } else if (turnMsg?.errorMessage) {
        record.lastError = turnMsg.errorMessage;
      }
    } else if (ev.type === "compaction_start") {
      record.isCompacting = true;
    } else if (ev.type === "compaction_end") {
      record.isCompacting = false;
      this.metaCache.invalidate(record.sessionFile);
      if (ev.errorMessage) record.lastError = ev.errorMessage;
    } else if (ev.type === "agent_settled") {
      record.pendingUserPrompt = undefined;
      record.liveThinking = "";
      record.liveText = "";
      record.liveThinkingStreaming = false;
      record.liveHasToolCall = false;
      record.liveToolCards = [];
      this.metaCache.invalidate(record.sessionFile);

      // Settle-gap protection: if a `steer` arrived right as the run was ending and remained
      // unconsumed in `pendingSteeredMessages` / `_steeringMessages`, promote it to queue head
      // and clear SDK internal queue so it immediately runs next without dropping or duplicating.
      if (
        !record.abortRequestedByUser &&
        (record.pendingSteeredMessages.length > 0 ||
          record.session.getSteeringMessages().length > 0)
      ) {
        record.session.clearQueue();
        const ctx = this.getProjectContext(record.projectId);
        const projectedNow = projectSessionTranscript(
          record.session.sessionManager,
          record.session.messages,
          ctx.sessionCwd,
          path.join(ctx.projectWorkspaceDir, "reports"),
          false,
          ctx.projectWorkspaceDir
        );
        const persistedUsers = projectedNow.filter((m) => m.role === "user");
        const leftovers = record.pendingSteeredMessages.splice(0).filter((st) => {
          return !persistedUsers
            .slice(st.baselineUserCount)
            .some((u) => u.text === st.cleanText);
        });
        for (let i = leftovers.length - 1; i >= 0; i--) {
          const st = leftovers[i];
          record.queuedPrompts.unshift({
            id: st.id,
            text: st.cleanText,
            rawInputText: st.rawInputText,
            selectedSkill: st.selectedSkill ?? null,
            attachments: st.composerAttachments,
            createdAt: st.timestamp,
            promoted: true,
          });
        }
      }

      if (!record.abortRequestedByUser && record.queuedPrompts.length > 0) {
        setImmediate(() => {
          void this.drainNextQueuedPrompt(record);
        });
      } else {
        void this.browserHub?.notifyProjectAgentSettled(record.projectId);
      }

      void this.listSessionsForProject(record.projectId).then((list) => {
        this.callbacks.onSessionsListChanged(record.projectId, list);
      });
    }

    if (this.activeSessionFile === record.sessionFile) {
      this.callbacks.onSessionViewUpdated(this.serializeSessionView(record));
    }
  }

  serializeSessionView(record: ManagedSessionRecord): ActiveSessionView {
    const ctx = this.getProjectContext(record.projectId);
    const reportsDir = path.join(ctx.projectWorkspaceDir, "reports");
    const usage = record.session.getContextUsage();
    const contextUsage: ContextUsageInfo | undefined = usage
      ? { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent }
      : undefined;

    const stats = record.session.getSessionStats();
    const settings = this.configStore.loadSettings();
    const configuredMap = new Map(
      settings.customProviders.map((cp) => [cp.providerId, cp])
    );
    const model = record.session.model;
    let activeModelLabel = "配置模型";
    if (model && configuredMap.has(model.provider)) {
      const cp = configuredMap.get(model.provider)!;
      const inEnabled =
        !cp.models?.length || cp.models.some((m) => m.id === model.id);
      activeModelLabel = inEnabled
        ? `${model.provider}/${model.id}`
        : `${cp.providerId}/${cp.modelId}`;
    } else if (
      settings.selectedProvider &&
      settings.selectedModelId &&
      configuredMap.has(settings.selectedProvider)
    ) {
      activeModelLabel = `${settings.selectedProvider}/${settings.selectedModelId}`;
    } else if (settings.customProviders[0]) {
      activeModelLabel = `${settings.customProviders[0].providerId}/${settings.customProviders[0].modelId}`;
    }

    const isStreamingNow = record.session.isStreaming || Boolean(record.pendingUserPrompt);

    const msgs = projectSessionTranscript(
      record.session.sessionManager,
      record.session.messages,
      ctx.sessionCwd,
      reportsDir,
      isStreamingNow,
      ctx.projectWorkspaceDir
    );

    if (record.pendingUserPrompt) {
      const pendingText = cleanUserDisplayText(record.pendingUserPrompt.text);
      const pendingAtts = record.pendingUserPrompt.attachments;
      const tail = msgs[msgs.length - 1];
      if (!tail || tail.role !== "user" || tail.text !== pendingText) {
        msgs.push({
          id: `pending-user-${record.pendingUserPrompt.timestamp}`,
          role: "user",
          text: pendingText,
          attachments: pendingAtts,
          timestamp: new Date(record.pendingUserPrompt.timestamp).toISOString(),
        });
      }
    }

    // Deduplicate & project in-flight `steer` user turns immediately after the partial assistant step
    let effectiveLiveThinking = record.liveThinking;
    let effectiveLiveText = record.liveText;
    let effectiveLiveThinkingStreaming = record.liveThinkingStreaming;
    let effectiveLiveHasToolCall = record.liveHasToolCall;
    let effectiveLiveToolCards = record.liveToolCards;

    if (record.pendingSteeredMessages.length > 0) {
      const existingUsers = msgs.filter((m) => m.role === "user");
      const uncommittedSteers: PendingSteeredMessage[] = [];
      for (const st of record.pendingSteeredMessages) {
        const alreadyPersisted = existingUsers
          .slice(st.baselineUserCount)
          .some((u) => u.text === st.cleanText);
        if (!alreadyPersisted) {
          uncommittedSteers.push(st);
        }
      }
      record.pendingSteeredMessages = uncommittedSteers;

      if (uncommittedSteers.length > 0) {
        const isPreSteerToolStep =
          record.liveToolCards.length > 0 || record.liveHasToolCall;
        const hasUnflushedLive =
          Boolean(record.liveThinking.trim()) ||
          Boolean(record.liveText.trim()) ||
          isPreSteerToolStep;

        if (hasUnflushedLive) {
          const tail = msgs[msgs.length - 1];
          const extraSteps: UiWorkStep[] = [];
          if (record.liveThinking.trim()) {
            extraSteps.push({
              id: `pre-steer-think-${uncommittedSteers[0].id}`,
              kind: "thinking",
              text: record.liveThinking.trim(),
              isStreaming: false,
            });
          }
          if (isPreSteerToolStep) {
            if (record.liveText.trim()) {
              extraSteps.push({
                id: `pre-steer-comm-${uncommittedSteers[0].id}`,
                kind: "commentary",
                text: record.liveText.trim(),
              });
            }
            for (const c of record.liveToolCards) {
              extraSteps.push({
                id: `tool-${c.toolCallId}`,
                kind: "tool",
                card: c,
              });
            }
          }

          if (tail && tail.role === "assistant") {
            const existingToolIds = new Set(
              (tail.workSteps ?? [])
                .filter((s): s is Extract<UiWorkStep, { kind: "tool" }> => s.kind === "tool")
                .map((s) => s.card.toolCallId)
            );
            const filteredExtra = extraSteps.filter(
              (s) => s.kind !== "tool" || !existingToolIds.has(s.card.toolCallId)
            );
            if (filteredExtra.length > 0) {
              tail.workSteps = [...(tail.workSteps ?? []), ...filteredExtra];
            }
            if (!isPreSteerToolStep && record.liveText.trim() && !tail.text) {
              tail.text = record.liveText;
            }
          } else {
            msgs.push({
              id: `pre-steer-assistant-${uncommittedSteers[0].id}`,
              role: "assistant",
              text: !isPreSteerToolStep ? record.liveText : "",
              workSteps: extraSteps.length > 0 ? extraSteps : undefined,
              timestamp: new Date(uncommittedSteers[0].timestamp).toISOString(),
            });
          }

          effectiveLiveThinking = "";
          effectiveLiveText = "";
          effectiveLiveThinkingStreaming = false;
          effectiveLiveHasToolCall = false;
          effectiveLiveToolCards = [];
        }

        for (const st of uncommittedSteers) {
          msgs.push({
            id: `pending-steer-${st.id}`,
            role: "user",
            text: st.cleanText,
            attachments: st.uiAttachments,
            timestamp: new Date(st.timestamp).toISOString(),
          });
        }
      }
    }

    const customTitle = this.configStore.getCustomSessionTitle(record.sessionFile);
    const firstUser = msgs.find((m) => m.role === "user")?.text;
    const title =
      customTitle ||
      record.session.sessionName ||
      (firstUser ? firstUser.slice(0, 38) : "新建测试会话");

    const tailMsg = msgs[msgs.length - 1];
    const tailHandlesOutcome = Boolean(tailMsg?.isAborted || tailMsg?.isError);
    const rawLastError = record.lastError ?? record.session.state.errorMessage;

    return {
      sessionId: record.session.sessionId,
      sessionFile: record.sessionFile,
      projectId: record.projectId,
      title,
      messages: msgs,
      isStreaming: isStreamingNow,
      isCompacting: record.isCompacting || record.session.isCompacting,
      liveThinking: effectiveLiveThinking,
      liveText: effectiveLiveText,
      liveThinkingStreaming: effectiveLiveThinkingStreaming,
      liveHasToolCall: effectiveLiveHasToolCall,
      liveToolCards: effectiveLiveToolCards,
      queuedPrompts: [...record.queuedPrompts],
      queuedSteering: [...record.session.getSteeringMessages()],
      queuedFollowUp: record.queuedPrompts.map((q) => q.text),
      contextUsage,
      sessionStats: {
        inputTokens: stats.tokens.input,
        outputTokens: stats.tokens.output,
        totalTokens: stats.tokens.total,
        costUsd: stats.cost,
      },
      extensionStatuses: Object.fromEntries(record.extensionStatuses.entries()),
      activeModelLabel,
      thinkingLevel: record.session.thinkingLevel as QaThinkingLevel,
      lastError: tailHandlesOutcome ? undefined : rawLastError,
    };
  }

  async ensureActiveSessionView(projectId?: string | null): Promise<ActiveSessionView> {
    const rec = await this.openOrCreateManagedSession(projectId ?? null);
    return this.serializeSessionView(rec);
  }

  async createNewSession(projectId: string): Promise<ActiveSessionView> {
    const rec = await this.openOrCreateManagedSession(projectId, undefined, true);
    return this.serializeSessionView(rec);
  }

  async switchToSession(projectId: string, sessionFile: string): Promise<ActiveSessionView> {
    const rec = await this.openOrCreateManagedSession(projectId, sessionFile, false);
    return this.serializeSessionView(rec);
  }

  /**
   * Exact-node conversation fork (`ADR 0023` / `#3`):
   * Opens an isolated ephemeral `SessionManager` on `sourceSessionFile` and calls
   * `createBranchedSession(leafEntryId)` so ONLY the root->leafEntryId path is written
   * into the new `.jsonl` file, leaving the cached live `ManagedSessionRecord` and
   * original `.jsonl` 100% untouched.
   */
  async forkSessionFromEntry(
    projectId: string,
    sourceSessionFile: string,
    leafEntryId: string
  ): Promise<{ sessions: SessionSummary[]; activeView: ActiveSessionView }> {
    const cleanLeafId = leafEntryId?.trim();
    if (!cleanLeafId) {
      throw new Error("缺少分叉目标节点 ID");
    }

    const normalizedSourceInput = path.resolve(sourceSessionFile);
    const resolvedSource = resolveCanonicalCandidate(
      sourceSessionFile,
      this.configStore.qaWorkspaceRoot
    );
    if (!isInsideDirectory(resolvedSource, this.configStore.qaWorkspaceRoot)) {
      throw new Error("安全拦截：仅允许对 qa-workspace 内的会话执行分叉");
    }
    if (!fs.existsSync(resolvedSource)) {
      throw new Error("源会话记录尚未落盘或不存在，无法分叉");
    }

    const ctx = this.getProjectContext(projectId);
    if (this.isProjectStreaming(ctx.effectiveProjectId)) {
      throw new Error("当前项目有正在运行的测试会话，请等待本轮完成后再执行分叉");
    }

    const cachedSource =
      this.records.get(normalizedSourceInput) ?? this.records.get(resolvedSource);
    if (
      cachedSource &&
      (cachedSource.session.isStreaming || Boolean(cachedSource.pendingUserPrompt))
    ) {
      throw new Error("源会话正在运行中，请等待本轮完成后再执行分叉");
    }

    const forkMgr = SessionManager.open(normalizedSourceInput, ctx.sessionsDir, ctx.sessionCwd);
    const forkedFile = forkMgr.createBranchedSession(cleanLeafId);
    if (!forkedFile || !fs.existsSync(forkedFile)) {
      throw new Error("分叉新会话文件生成失败");
    }

    const beforeSessions = await this.listSessionsForProject(ctx.effectiveProjectId);
    const sourceSummary = beforeSessions.find(
      (s) =>
        path.resolve(s.filePath) === normalizedSourceInput ||
        resolveCanonicalCandidate(s.filePath, this.configStore.qaWorkspaceRoot) ===
          resolvedSource
    );
    const rawSourceTitle =
      this.configStore.getCustomSessionTitle(normalizedSourceInput) ||
      this.configStore.getCustomSessionTitle(resolvedSource) ||
      sourceSummary?.title ||
      forkMgr.getSessionName() ||
      "测试会话";
    const baseTitle = rawSourceTitle.replace(/^(?:⑂\s*)+/, "").trim() || "测试会话";
    this.configStore.setCustomSessionTitle(forkedFile, `⑂ ${baseTitle}`);

    const activeView = await this.switchToSession(ctx.effectiveProjectId, forkedFile);
    const sessions = await this.listSessionsForProject(ctx.effectiveProjectId);
    this.callbacks.onSessionsListChanged(ctx.effectiveProjectId, sessions);
    return { sessions, activeView };
  }

  async deleteSession(
    projectId: string,
    sessionFile: string
  ): Promise<{ sessions: SessionSummary[]; activeView: ActiveSessionView }> {
    const resolved = path.resolve(sessionFile);
    if (!resolved.startsWith(path.resolve(this.configStore.qaWorkspaceRoot))) {
      throw new Error("仅允许删除 qa-workspace 内的会话记录");
    }

    const existing = this.records.get(resolved);
    if (existing) {
      await this.teardownRecord(existing);
      this.records.delete(resolved);
    }

    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
    this.metaCache.remove(resolved);

    if (this.activeSessionFile === resolved) {
      this.activeSessionFile = null;
    }

    const activeRec = await this.openOrCreateManagedSession(projectId);
    const sessions = await this.listSessionsForProject(projectId);
    this.callbacks.onSessionsListChanged(projectId, sessions);
    return { sessions, activeView: this.serializeSessionView(activeRec) };
  }

  private normalizeSlashSkillCommand(record: ManagedSessionRecord, rawText: string): string {
    const trimmed = rawText.trim();
    if (!trimmed.startsWith("/") || trimmed.startsWith("/skill:")) return trimmed;
    const match = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
    if (!match) return trimmed;
    const cmdName = match[1];
    const rest = match[2] ? ` ${match[2]}` : "";
    if (record.resourceLoader.getSkills().skills.some((s) => s.name === cmdName)) {
      return `/skill:${cmdName}${rest}`;
    }
    return trimmed;
  }

  importComposerFilesFromPaths(
    filePaths: string[],
    projectId?: string | null
  ): AttachmentImportOutcome {
    const ctx = this.getProjectContext(projectId ?? null);
    return importAttachmentsFromPaths(filePaths, ctx.projectWorkspaceDir);
  }

  importComposerFilesFromBytes(
    files: ComposerPasteFileInput[],
    projectId?: string | null
  ): AttachmentImportOutcome {
    const ctx = this.getProjectContext(projectId ?? null);
    return importAttachmentsFromPastedBytes(files, ctx.projectWorkspaceDir);
  }

  pickComposerAttachments(filePaths: string[]): ComposerAttachment[] {
    const outcome = this.importComposerFilesFromPaths(filePaths, null);
    for (const rej of outcome.rejected) {
      this.callbacks.onToast({
        id: crypto.randomUUID(),
        level: "warning",
        message: rej.reason,
      });
    }
    return outcome.attachments;
  }

  pasteComposerAttachments(files: ComposerPasteFileInput[]): ComposerAttachment[] {
    const outcome = this.importComposerFilesFromBytes(files, null);
    for (const rej of outcome.rejected) {
      this.callbacks.onToast({
        id: crypto.randomUUID(),
        level: "warning",
        message: rej.reason,
      });
    }
    return outcome.attachments;
  }

  private parsePromptDraftMeta(
    record: ManagedSessionRecord,
    raw: string,
    explicitRawInputText?: string,
    explicitSelectedSkill?: string | null
  ): { rawInputText: string; selectedSkill: string | null } {
    if (explicitRawInputText !== undefined || explicitSelectedSkill !== undefined) {
      return {
        rawInputText: explicitRawInputText ?? raw,
        selectedSkill: explicitSelectedSkill ?? null,
      };
    }
    const match = raw.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
    if (
      match &&
      record.resourceLoader.getSkills().skills.some((s) => s.name === match[1])
    ) {
      return {
        selectedSkill: match[1],
        rawInputText: match[2] ?? "",
      };
    }
    return {
      selectedSkill: null,
      rawInputText: raw,
    };
  }

  private insertQueuedPromptOnRecord(
    rec: ManagedSessionRecord,
    item: QueuedPromptItem
  ): void {
    if (item.promoted) {
      const firstNormalIdx = rec.queuedPrompts.findIndex((q) => !q.promoted);
      if (firstNormalIdx === -1) {
        rec.queuedPrompts.push(item);
      } else {
        rec.queuedPrompts.splice(firstNormalIdx, 0, item);
      }
      return;
    }
    rec.queuedPrompts.push(item);
  }

  private buildOutboundTextFromQueuedItem(item: QueuedPromptItem): string {
    const trimmedDraft = item.rawInputText.trim();
    if (item.selectedSkill) {
      return trimmedDraft ? `/${item.selectedSkill} ${trimmedDraft}` : `/${item.selectedSkill}`;
    }
    return trimmedDraft || item.text;
  }

  private async flushPromotedSteersIfStreaming(rec: ManagedSessionRecord): Promise<void> {
    if (!this.records.has(rec.sessionFile) || !rec.session.isStreaming) return;
    while (rec.queuedPrompts.length > 0 && rec.queuedPrompts[0].promoted) {
      const promotedItem = rec.queuedPrompts.shift()!;
      await this.sendPromptForRecord(rec, {
        text: this.buildOutboundTextFromQueuedItem(promotedItem),
        rawInputText: promotedItem.rawInputText,
        selectedSkill: promotedItem.selectedSkill,
        attachments: promotedItem.attachments,
        streamingBehavior: "steer",
      });
    }
  }

  private async drainNextQueuedPrompt(rec: ManagedSessionRecord): Promise<void> {
    if (
      !this.records.has(rec.sessionFile) ||
      rec.abortRequestedByUser ||
      rec.session.isStreaming ||
      Boolean(rec.pendingUserPrompt) ||
      rec.isCompacting ||
      rec.queuedPrompts.length === 0
    ) {
      return;
    }
    const nextItem = rec.queuedPrompts.shift()!;
    if (this.activeSessionFile === rec.sessionFile) {
      this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
    }
    await this.sendPromptForRecord(rec, {
      text: this.buildOutboundTextFromQueuedItem(nextItem),
      rawInputText: nextItem.rawInputText,
      selectedSkill: nextItem.selectedSkill,
      attachments: nextItem.attachments,
    });
  }

  async enqueueQueuedPrompt(input: {
    text: string;
    rawInputText?: string;
    selectedSkill?: string | null;
    attachments?: ComposerAttachment[];
    promoted?: boolean;
  }): Promise<QueuedPromptItem> {
    const rec = await this.getActiveRecord();
    const raw = (input.text ?? "").trim();
    const rawAttachments = Array.isArray(input.attachments) ? input.attachments : [];
    if (!raw && rawAttachments.length === 0 && !input.selectedSkill) {
      throw new Error("待发送消息内容不能为空");
    }

    if (rawAttachments.length > 0) {
      const modelSupportsImage = Boolean(rec.session.model?.input?.includes("image"));
      resolvePromptAttachments(rawAttachments, rec.projectWorkspaceDir, modelSupportsImage);
    }

    const draftMeta = this.parsePromptDraftMeta(
      rec,
      raw,
      input.rawInputText,
      input.selectedSkill
    );
    const effectiveRaw =
      raw ||
      (draftMeta.selectedSkill
        ? `/${draftMeta.selectedSkill}`
        : "请结合所附文件/截图进行分析与测试。");

    const item: QueuedPromptItem = {
      id: crypto.randomUUID(),
      text: cleanUserDisplayText(effectiveRaw),
      rawInputText: draftMeta.rawInputText,
      selectedSkill: draftMeta.selectedSkill,
      attachments: rawAttachments.length > 0 ? [...rawAttachments] : undefined,
      createdAt: Date.now(),
      promoted: Boolean(input.promoted),
    };

    this.insertQueuedPromptOnRecord(rec, item);
    if (this.activeSessionFile === rec.sessionFile) {
      this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
    }
    return item;
  }

  async reorderQueuedPrompt(
    id: string,
    direction: "up" | "down"
  ): Promise<{ ok: boolean; view?: ActiveSessionView; error?: string }> {
    const rec = await this.getActiveRecord();
    const idx = rec.queuedPrompts.findIndex((q) => q.id === id);
    if (idx < 0) {
      return { ok: false, error: "未找到该待发送消息" };
    }
    if (rec.queuedPrompts[idx].promoted) {
      return { ok: false, error: "已提升优先发送的消息不可调整顺序" };
    }

    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (
      swapIdx < 0 ||
      swapIdx >= rec.queuedPrompts.length ||
      rec.queuedPrompts[swapIdx].promoted
    ) {
      const view = this.serializeSessionView(rec);
      return { ok: true, view };
    }

    const tmp = rec.queuedPrompts[idx];
    rec.queuedPrompts[idx] = rec.queuedPrompts[swapIdx];
    rec.queuedPrompts[swapIdx] = tmp;

    const view = this.serializeSessionView(rec);
    if (this.activeSessionFile === rec.sessionFile) {
      this.callbacks.onSessionViewUpdated(view);
    }
    return { ok: true, view };
  }

  async removeQueuedPrompt(
    id: string
  ): Promise<{ ok: boolean; view?: ActiveSessionView; error?: string }> {
    const rec = await this.getActiveRecord();
    const prevLen = rec.queuedPrompts.length;
    rec.queuedPrompts = rec.queuedPrompts.filter((q) => q.id !== id);
    if (rec.queuedPrompts.length === prevLen) {
      return { ok: false, error: "该待发送消息已开始执行或不存在" };
    }
    const view = this.serializeSessionView(rec);
    if (this.activeSessionFile === rec.sessionFile) {
      this.callbacks.onSessionViewUpdated(view);
    }
    return { ok: true, view };
  }

  async editQueuedPrompt(id: string): Promise<{
    ok: boolean;
    draft?: QueuedPromptEditDraft;
    view?: ActiveSessionView;
    error?: string;
  }> {
    const rec = await this.getActiveRecord();
    const idx = rec.queuedPrompts.findIndex((q) => q.id === id);
    if (idx < 0) {
      return { ok: false, error: "该待发送消息已开始执行或不存在" };
    }
    const [removed] = rec.queuedPrompts.splice(idx, 1);
    const view = this.serializeSessionView(rec);
    if (this.activeSessionFile === rec.sessionFile) {
      this.callbacks.onSessionViewUpdated(view);
    }
    return {
      ok: true,
      draft: {
        rawInputText: removed.rawInputText,
        selectedSkill: removed.selectedSkill ?? null,
        attachments: removed.attachments ? [...removed.attachments] : undefined,
      },
      view,
    };
  }

  async sendQueuedPromptNow(
    id: string
  ): Promise<{ ok: boolean; view?: ActiveSessionView; error?: string }> {
    const rec = await this.getActiveRecord();
    const idx = rec.queuedPrompts.findIndex((q) => q.id === id);
    if (idx < 0) {
      return { ok: false, error: "该待发送消息已开始执行或不存在" };
    }
    const [target] = rec.queuedPrompts.splice(idx, 1);
    target.promoted = true;

    const sendRes = await this.sendPromptForRecord(rec, {
      text: this.buildOutboundTextFromQueuedItem(target),
      rawInputText: target.rawInputText,
      selectedSkill: target.selectedSkill,
      attachments: target.attachments,
      streamingBehavior: "steer",
    });

    if (!sendRes.ok) {
      // Restore item to front of queue if steering failed
      this.insertQueuedPromptOnRecord(rec, target);
      const view = this.serializeSessionView(rec);
      if (this.activeSessionFile === rec.sessionFile) {
        this.callbacks.onSessionViewUpdated(view);
      }
      return { ok: false, view, error: sendRes.error };
    }

    return { ok: true, view: this.serializeSessionView(rec) };
  }

  async sendPrompt(input: {
    text: string;
    rawInputText?: string;
    selectedSkill?: string | null;
    attachments?: Array<ComposerAttachment | UiMessageAttachment>;
    streamingBehavior?: "steer" | "followUp";
  }): Promise<{ ok: boolean; queued?: boolean; error?: string }> {
    const rec = await this.getActiveRecord();
    return this.sendPromptForRecord(rec, input);
  }

  private async sendPromptForRecord(
    rec: ManagedSessionRecord,
    input: {
      text: string;
      rawInputText?: string;
      selectedSkill?: string | null;
      attachments?: Array<ComposerAttachment | UiMessageAttachment>;
      streamingBehavior?: "steer" | "followUp";
    }
  ): Promise<{ ok: boolean; queued?: boolean; error?: string }> {
    const raw = (input.text ?? "").trim();
    const rawAttachments = Array.isArray(input.attachments) ? input.attachments : [];

    if (!raw && rawAttachments.length === 0) {
      return { ok: false, error: "输入内容不能为空" };
    }

    if ((raw === "/compact" || raw.startsWith("/compact ")) && rawAttachments.length === 0) {
      const customInstr = raw.slice("/compact".length).trim() || undefined;
      return this.compactActiveSession(customInstr);
    }

    try {
      const modelSupportsImage = Boolean(rec.session.model?.input?.includes("image"));
      const resolvedAtts =
        rawAttachments.length > 0
          ? resolvePromptAttachments(
              rawAttachments,
              rec.projectWorkspaceDir,
              modelSupportsImage
            )
          : { images: [], trailerLines: [], uiAttachments: [] };

      const baseText = raw || "请结合所附文件/截图进行分析与测试。";
      const draftMeta = this.parsePromptDraftMeta(
        rec,
        baseText,
        input.rawInputText,
        input.selectedSkill
      );
      const normalizedBase = this.normalizeSlashSkillCommand(rec, baseText);

      let finalText = normalizedBase;
      if (resolvedAtts.trailerLines.length > 0) {
        // Ensure a space follows `/skill:<name>` before newline so Pi SDK's `_expandSkillCommand`
        // (`text.indexOf(" ")`) isolates the skill name accurately.
        const sep =
          normalizedBase.startsWith("/skill:") && !normalizedBase.includes(" ")
            ? " \n\n"
            : "\n\n";
        finalText = `${normalizedBase}${sep}${resolvedAtts.trailerLines.join("\n")}`;
      }

      const inlineImages =
        resolvedAtts.images.length > 0 ? resolvedAtts.images : undefined;

      const isCurrentlyActiveRun =
        rec.session.isStreaming || Boolean(rec.pendingUserPrompt);

      if (isCurrentlyActiveRun) {
        const mode = input.streamingBehavior ?? "followUp";
        if (mode === "followUp") {
          const queuedItem: QueuedPromptItem = {
            id: crypto.randomUUID(),
            text: cleanUserDisplayText(baseText),
            rawInputText: draftMeta.rawInputText,
            selectedSkill: draftMeta.selectedSkill,
            attachments:
              rawAttachments.length > 0
                ? (rawAttachments as ComposerAttachment[])
                : undefined,
            createdAt: Date.now(),
            promoted: false,
          };
          this.insertQueuedPromptOnRecord(rec, queuedItem);
          if (this.activeSessionFile === rec.sessionFile) {
            this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
          }
          return { ok: true, queued: true };
        }

        // `mode === "steer"`: immediate steering turn + 0ms formal user bubble projection
        rec.abortRequestedByUser = false;

        if (!rec.session.isStreaming) {
          // Preflight micro-window before `agent_start` sets `isStreaming = true`
          this.insertQueuedPromptOnRecord(rec, {
            id: crypto.randomUUID(),
            text: cleanUserDisplayText(baseText),
            rawInputText: draftMeta.rawInputText,
            selectedSkill: draftMeta.selectedSkill,
            attachments:
              rawAttachments.length > 0
                ? (rawAttachments as ComposerAttachment[])
                : undefined,
            createdAt: Date.now(),
            promoted: true,
          });
          if (this.activeSessionFile === rec.sessionFile) {
            this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
          }
          return { ok: true, queued: true };
        }

        const ctx = this.getProjectContext(rec.projectId);
        const currentProjected = projectSessionTranscript(
          rec.session.sessionManager,
          rec.session.messages,
          ctx.sessionCwd,
          path.join(ctx.projectWorkspaceDir, "reports"),
          true,
          ctx.projectWorkspaceDir
        );
        const baselineUserCount = currentProjected.filter((m) => m.role === "user").length;

        rec.pendingSteeredMessages.push({
          id: crypto.randomUUID(),
          cleanText: cleanUserDisplayText(finalText),
          rawInputText: draftMeta.rawInputText,
          selectedSkill: draftMeta.selectedSkill,
          composerAttachments:
            rawAttachments.length > 0
              ? (rawAttachments as ComposerAttachment[])
              : undefined,
          uiAttachments:
            resolvedAtts.uiAttachments.length > 0
              ? resolvedAtts.uiAttachments
              : undefined,
          baselineUserCount,
          timestamp: Date.now(),
        });

        if (this.activeSessionFile === rec.sessionFile) {
          this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
        }

        await rec.session.prompt(finalText, {
          images: inlineImages,
          streamingBehavior: "steer",
        });

        if (this.activeSessionFile === rec.sessionFile) {
          this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
        }
        return { ok: true };
      }

      rec.abortRequestedByUser = false;
      rec.pendingUserPrompt = {
        text: finalText,
        attachments:
          resolvedAtts.uiAttachments.length > 0
            ? resolvedAtts.uiAttachments
            : undefined,
        timestamp: Date.now(),
      };
      rec.lastError = undefined;
      if (this.activeSessionFile === rec.sessionFile) {
        this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
      }

      void rec.session
        .prompt(finalText, { images: inlineImages })
        .catch((err: unknown) => {
          rec.pendingUserPrompt = undefined;
          const msg = err instanceof Error ? err.message : String(err);
          rec.lastError = msg;
          this.callbacks.onToast({ id: crypto.randomUUID(), level: "error", message: msg });
          if (this.activeSessionFile === rec.sessionFile) {
            this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
          }
        })
        .finally(async () => {
          rec.pendingUserPrompt = undefined;
          this.metaCache.invalidate(rec.sessionFile);
          const list = await this.listSessionsForProject(rec.projectId);
          this.callbacks.onSessionsListChanged(rec.projectId, list);
          if (this.activeSessionFile === rec.sessionFile) {
            this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
          }
        });

      return { ok: true };
    } catch (err) {
      rec.pendingUserPrompt = undefined;
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async abortActiveRun(): Promise<void> {
    if (!this.activeSessionFile) return;
    const rec = this.records.get(this.activeSessionFile);
    if (!rec) return;
    rec.abortRequestedByUser = true;
    rec.pendingSteeredMessages = [];
    rec.session.clearQueue();
    rec.lastError = undefined;
    await rec.session.abort();
    this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
  }

  async editUserMessage(input: {
    entryId: string;
    text: string;
    attachments?: UiMessageAttachment[];
  }): Promise<{ ok: boolean; error?: string }> {
    const rec = await this.getActiveRecord();
    const trimmed = input.text.trim();
    try {
      const targetEntry = rec.session.sessionManager.getEntry(input.entryId);
      const inheritedAttachments =
        input.attachments ??
        (targetEntry &&
        targetEntry.type === "message" &&
        targetEntry.message.role === "user"
          ? projectUserContent(targetEntry.message.content, rec.projectWorkspaceDir)
              .attachments?.filter((a) => Boolean(a.workspaceRelPath))
          : undefined);

      if (!trimmed && (!inheritedAttachments || inheritedAttachments.length === 0)) {
        return { ok: false, error: "编辑后的消息内容不能为空" };
      }

      branchBeforeUserEntry(rec.session, input.entryId);
      rec.lastError = undefined;
      this.metaCache.invalidate(rec.sessionFile);
      this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
      return await this.sendPrompt({
        text: trimmed,
        attachments: inheritedAttachments,
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async switchMessageRevision(input: {
    targetEntryId: string;
  }): Promise<{ ok: boolean; view?: ActiveSessionView; error?: string }> {
    const rec = await this.getActiveRecord();
    try {
      activateUserSiblingBranch(rec.session, input.targetEntryId);
      rec.lastError = undefined;
      this.metaCache.invalidate(rec.sessionFile);
      const view = this.serializeSessionView(rec);
      this.callbacks.onSessionViewUpdated(view);
      return { ok: true, view };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async deleteUserTurn(input: {
    entryId: string;
  }): Promise<{
    ok: boolean;
    retractedText?: string;
    view?: ActiveSessionView;
    error?: string;
  }> {
    const rec = await this.getActiveRecord();
    try {
      const { retractedText } = deleteUserTurnEntries(rec.session, input.entryId);
      rec.lastError = undefined;
      this.metaCache.invalidate(rec.sessionFile);
      const list = await this.listSessionsForProject(rec.projectId);
      this.callbacks.onSessionsListChanged(rec.projectId, list);
      const view = this.serializeSessionView(rec);
      this.callbacks.onSessionViewUpdated(view);
      return { ok: true, retractedText, view };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async compactActiveSession(
    customInstructions?: string
  ): Promise<{ ok: boolean; summary?: string; error?: string }> {
    const rec = await this.getActiveRecord();
    try {
      rec.isCompacting = true;
      this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
      const res = await rec.session.compact(customInstructions);
      rec.isCompacting = false;
      this.metaCache.invalidate(rec.sessionFile);
      this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
      this.callbacks.onToast({
        id: crypto.randomUUID(),
        level: "info",
        message: "会话上下文已完成压缩 (/compact)",
      });
      return { ok: true, summary: res.summary };
    } catch (err) {
      rec.isCompacting = false;
      this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async getActiveRecord(): Promise<ManagedSessionRecord> {
    if (this.activeSessionFile) {
      const existing = this.records.get(this.activeSessionFile);
      if (existing) return existing;
    }
    return this.openOrCreateManagedSession(null);
  }

  async listDiscoveredSkills(): Promise<SkillItem[]> {
    const rec = await this.getActiveRecord();
    await rec.resourceLoader.reload();
    rec.syncGuardSkillDirs();

    return buildDiscoveredSkillItems(
      rec.resourceLoader.getSkills().skills,
      rec.resourceLoader.getPrompts().prompts,
      this.getControlledSkillBoundary(rec.session.sessionManager.getCwd())
    );
  }

  async getModelCatalogState(): Promise<ModelCatalogState> {
    const activeRec = this.activeSessionFile ? this.records.get(this.activeSessionFile) : undefined;
    const activeModel = activeRec?.session.model;
    return this.catalogService.buildCatalogState({
      provider: activeModel?.provider,
      modelId: activeModel?.id,
      thinkingLevel: activeRec?.session.thinkingLevel as QaThinkingLevel | undefined,
    });
  }

  async saveProviderApiKey(providerId: string, apiKey: string): Promise<ModelCatalogState> {
    await this.catalogService.saveProviderApiKey(providerId, apiKey);
    return this.getModelCatalogState();
  }

  async saveCustomProvider(config: CustomProviderConfig): Promise<ModelCatalogState> {
    const prevSettings = this.configStore.loadSettings();
    const targetPid = config.providerId.trim();
    const isNewService = !prevSettings.customProviders.some((c) => c.providerId === targetPid);
    const hadValidActive = prevSettings.customProviders.some(
      (c) => c.providerId === prevSettings.selectedProvider
    );
    const shouldActivatePrimary =
      isNewService || !hadValidActive || prevSettings.selectedProvider === targetPid;

    const saved = await this.catalogService.saveCustomProvider(config);
    if (shouldActivatePrimary) {
      return this.selectModel(
        saved.providerId,
        saved.modelId,
        this.configStore.loadSettings().thinkingLevel
      );
    }
    if (this.activeSessionFile) {
      const rec = this.records.get(this.activeSessionFile);
      if (rec) {
        this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
      }
    }
    return this.getModelCatalogState();
  }

  async discoverProviderModels(req: ProviderDiscoverRequest): Promise<ProviderDiscoverResult> {
    return this.catalogService.discoverProviderModels(req);
  }

  async testProviderConnection(
    req: ProviderDiscoverRequest & { modelId?: string }
  ): Promise<ProviderTestResult> {
    return this.catalogService.testProviderConnection(req);
  }

  async deleteCustomProvider(providerId: string): Promise<ModelCatalogState> {
    await this.catalogService.deleteCustomProvider(providerId);
    const settings = this.configStore.loadSettings();
    const fallback = await this.catalogService.pickEffectiveModel();
    if (fallback) {
      const isConfiguredFallback = settings.customProviders.some(
        (c) => c.providerId === fallback.provider
      );
      if (isConfiguredFallback && (!settings.selectedProvider || !settings.selectedModelId)) {
        settings.selectedProvider = fallback.provider;
        settings.selectedModelId = fallback.id;
        this.configStore.saveSettings(settings);
      }
      for (const rec of this.records.values()) {
        if (!rec.session.isStreaming && rec.session.model?.provider === providerId) {
          try {
            await rec.session.setModel(fallback);
          } catch {
            // Ignore when fallback provider has no configured key yet
          }
          if (this.activeSessionFile === rec.sessionFile) {
            this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
          }
        }
      }
    }
    return this.getModelCatalogState();
  }

  async selectModel(
    provider: string,
    modelId: string,
    thinkingLevel: QaThinkingLevel
  ): Promise<ModelCatalogState> {
    const settings = this.configStore.loadSettings();
    settings.selectedProvider = provider;
    settings.selectedModelId = modelId;
    settings.thinkingLevel = thinkingLevel;
    this.configStore.saveSettings(settings);

    const model = this.catalogService.modelRuntime.getModel(provider, modelId);
    if (model && this.activeSessionFile) {
      const rec = this.records.get(this.activeSessionFile);
      if (rec) {
        try {
          await rec.session.setModel(model);
        } catch {
          // Allow saving preference prior to entering API key
        }
        rec.session.setThinkingLevel(thinkingLevel);
        this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
      }
    }
    return this.getModelCatalogState();
  }

  async reloadSkillEcosystem(): Promise<SkillItem[]> {
    for (const [key, rec] of this.records.entries()) {
      if (!rec.session.isStreaming) {
        await this.teardownRecord(rec);
        this.records.delete(key);
      }
    }
    const activeProject = this.configStore.getActiveProject();
    const rec = await this.openOrCreateManagedSession(activeProject?.id ?? null);
    this.callbacks.onSessionViewUpdated(this.serializeSessionView(rec));
    return this.listDiscoveredSkills();
  }

  listProjectReports(
    projectId: string,
    kind: WorkspaceDocKind = "reports"
  ): ReportFileSummary[] {
    const ctx = this.getProjectContext(projectId);
    const targetDir = path.join(
      ctx.projectWorkspaceDir,
      kind === "cases" ? "cases" : "reports"
    );
    if (!fs.existsSync(targetDir)) return [];
    const entries = fs
      .readdirSync(targetDir)
      .filter((f) => {
        const lower = f.toLowerCase();
        if (isBlockedSecretPath(f)) return false;
        return kind === "cases"
          ? lower.endsWith(".md")
          : lower.endsWith(".md") || lower.endsWith(".html");
      })
      .map((name) => {
        const filePath = path.join(targetDir, name);
        const st = fs.statSync(filePath);
        return {
          name,
          filePath,
          updatedAt: st.mtime.toISOString(),
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
        };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

    return entries.map(({ name, filePath, updatedAt, sizeBytes }) => ({
      name,
      filePath,
      updatedAt,
      sizeBytes,
    }));
  }

  readReportContent(filePath: string): { filePath: string; content: string } {
    const resolved = resolveCanonicalCandidate(filePath, this.configStore.qaWorkspaceRoot);
    if (!isInsideDirectory(resolved, this.configStore.qaWorkspaceRoot)) {
      throw new Error("仅允许读取 qa-workspace 内的测试报告或用例文件");
    }
    if (
      isBlockedSecretPath(filePath) ||
      isBlockedSecretPath(resolved) ||
      isBlockedSecretPath(path.basename(resolved))
    ) {
      throw new Error("敏感密钥保护拦截：禁止读取工作区敏感或登录态文件");
    }
    const anchored =
      anchorCanonicalFileInDir(resolved, this.configStore.qaWorkspaceRoot) ?? resolved;
    return { filePath: anchored, content: fs.readFileSync(resolved, "utf-8") };
  }

  private async teardownRecord(rec: ManagedSessionRecord): Promise<void> {
    rec.unsubscribe();
    if (rec.session.isStreaming) {
      await rec.session.abort().catch(() => undefined);
    }
    try {
      await rec.session.extensionRunner?.emit({
        type: "session_shutdown",
        reason: "exit",
      } as any);
    } catch {
      // Ignore extension teardown errors
    }
    rec.session.dispose();
  }

  async disposeProjectSessions(projectId: string): Promise<void> {
    const key = projectId || "_unbound";
    const matching: ManagedSessionRecord[] = [];
    for (const [sFile, rec] of this.records.entries()) {
      if (rec.projectId === key) {
        matching.push(rec);
        this.records.delete(sFile);
        if (this.activeSessionFile === sFile) {
          this.activeSessionFile = null;
        }
      }
    }
    await Promise.all(matching.map((rec) => this.teardownRecord(rec)));
  }

  async disposeAll(): Promise<void> {
    const records = [...this.records.values()];
    this.records.clear();
    await Promise.all(records.map((rec) => this.teardownRecord(rec)));
    await this.catalogService.modelRuntime.settleCredentialWrites();
  }
}
