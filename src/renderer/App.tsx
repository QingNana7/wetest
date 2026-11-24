import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BRAND_CONFIG, type UiThemeMode } from "../shared/brand-config.js";
import type {
  ActiveSessionView,
  CloseGuardPromptPayload,
  ComposerAttachment,
  ExtensionDialogRequest,
  ModelCatalogState,
  ProjectProfile,
  QaThinkingLevel,
  QueuedPromptEditDraft,
  QueuedPromptItem,
  RightDrawerTab,
  SessionSummary,
  SkillItem,
  ToastNotice,
  UiChatMessage,
  UiWorkStep,
} from "../shared/ipc-types.js";
import { AppShell, DEFAULT_SIDEBAR_WIDTH } from "./components/AppShell.js";
import { ChatSurface } from "./components/ChatSurface.js";
import { ExtensionPromptHost } from "./components/ExtensionPromptHost.js";
import { ModelSettingsModal } from "./components/ModelSettingsModal.js";
import { ProjectBindDialog } from "./components/ProjectBindDialog.js";
import { SelectionQuotePopover } from "./components/SelectionQuotePopover.js";
import { SidebarLeft } from "./components/SidebarLeft.js";
import {
  DEFAULT_DRAWER_WIDTH,
  type ExternalDrawerFocusRequest,
  WorkPanelRight,
} from "./components/WorkPanelRight.js";

interface ProjectDrawerMemory {
  activeTab: RightDrawerTab;
  selectedReportPath: string | null;
}

interface PendingOptimisticPrompt {
  sessionFile: string;
  baseMessageCount: number;
  message: UiChatMessage;
  createdAt: number;
}

function normalizeOptimisticText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("/skill:")) {
    return `/${trimmed.slice("/skill:".length)}`;
  }
  return trimmed;
}

function buildOptimisticViewWithUserBubble(
  prev: ActiveSessionView,
  optimisticMsg: UiChatMessage,
  removeQueuedId?: string
): ActiveSessionView {
  const nextMsgs = [...prev.messages];
  const hasLive =
    Boolean(prev.liveThinking.trim()) ||
    Boolean(prev.liveText.trim()) ||
    prev.liveToolCards.length > 0;

  if (prev.isStreaming && hasLive) {
    const extraSteps: UiWorkStep[] = [];
    if (prev.liveThinking.trim()) {
      extraSteps.push({
        id: `opt-pre-think-${optimisticMsg.id}`,
        kind: "thinking",
        text: prev.liveThinking.trim(),
      });
    }
    if (prev.liveToolCards.length > 0) {
      if (prev.liveText.trim()) {
        extraSteps.push({
          id: `opt-pre-comm-${optimisticMsg.id}`,
          kind: "commentary",
          text: prev.liveText.trim(),
        });
      }
      for (const c of prev.liveToolCards) {
        extraSteps.push({
          id: `tool-${c.toolCallId}`,
          kind: "tool",
          card: c,
        });
      }
    }

    const tail = nextMsgs[nextMsgs.length - 1];
    if (tail && tail.role === "assistant") {
      const seenTools = new Set(
        (tail.workSteps ?? [])
          .filter((s): s is Extract<UiWorkStep, { kind: "tool" }> => s.kind === "tool")
          .map((s) => s.card.toolCallId)
      );
      const filtered = extraSteps.filter(
        (s) => s.kind !== "tool" || !seenTools.has(s.card.toolCallId)
      );
      nextMsgs[nextMsgs.length - 1] = {
        ...tail,
        workSteps:
          filtered.length > 0 ? [...(tail.workSteps ?? []), ...filtered] : tail.workSteps,
        text:
          prev.liveToolCards.length === 0 && prev.liveText.trim() && !tail.text
            ? prev.liveText
            : tail.text,
      };
    } else {
      nextMsgs.push({
        id: `opt-pre-assistant-${optimisticMsg.id}`,
        role: "assistant",
        text: prev.liveToolCards.length === 0 ? prev.liveText : "",
        workSteps: extraSteps.length > 0 ? extraSteps : undefined,
        timestamp: optimisticMsg.timestamp,
      });
    }
  }

  nextMsgs.push(optimisticMsg);

  return {
    ...prev,
    messages: nextMsgs,
    queuedPrompts: removeQueuedId
      ? prev.queuedPrompts.filter((q) => q.id !== removeQueuedId)
      : prev.queuedPrompts,
    isStreaming: true,
    liveThinking: "",
    liveText: "",
    liveToolCards: [],
    lastError: undefined,
  };
}

function readInitialTheme(): UiThemeMode {
  try {
    const stored = window.localStorage.getItem(BRAND_CONFIG.themeStorageKey);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
  } catch {
    // Ignore storage access errors
  }
  const domTheme = document.documentElement.getAttribute("data-theme");
  if (domTheme === "light" || domTheme === "dark") {
    return domTheme;
  }
  return BRAND_CONFIG.defaultTheme;
}

function writeLocalThemeCache(theme: UiThemeMode): void {
  try {
    window.localStorage.setItem(BRAND_CONFIG.themeStorageKey, theme);
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<UiThemeMode>(readInitialTheme);
  const userToggledThemeRef = useRef(false);
  const [platform, setPlatform] = useState<string>("darwin");
  const [appVersion, setAppVersion] = useState<string>("0.4.0");
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);

  // Left sidebar layout state
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);

  // Core domain state
  const [projects, setProjects] = useState<ProjectProfile[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [sessionsByProject, setSessionsByProject] = useState<
    Record<string, SessionSummary[]>
  >({});
  const [sessionView, setSessionView] = useState<ActiveSessionView | null>(null);
  const [catalog, setCatalog] = useState<ModelCatalogState | null>(null);
  const [skills, setSkills] = useState<SkillItem[]>([]);

  // Right slide-out dock state + per-project memory (`ADR 0028`)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMaximized, setDrawerMaximized] = useState(false);
  const [drawerTab, setDrawerTab] = useState<RightDrawerTab>("browser");
  const [drawerWidth, setDrawerWidth] = useState(DEFAULT_DRAWER_WIDTH);
  const [selectedReportPath, setSelectedReportPath] = useState<string | null>(null);
  const [reportReloadNonce, setReportReloadNonce] = useState(0);
  const [externalDrawerFocus, setExternalDrawerFocus] =
    useState<ExternalDrawerFocusRequest | null>(null);
  const drawerFocusSeqRef = useRef(0);

  const activeProjectIdRef = useRef<string | null>(null);
  activeProjectIdRef.current = activeProjectId;
  const drawerMemoryByProjectRef = useRef<Record<string, ProjectDrawerMemory>>({});
  const optimisticPromptRef = useRef<PendingOptimisticPrompt | null>(null);

  // Modals, FIFO extension prompts & toasts
  const [bindModalState, setBindModalState] = useState<{
    open: boolean;
    editProject?: ProjectProfile;
  }>({ open: false });
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [unbindTargetProject, setUnbindTargetProject] = useState<ProjectProfile | null>(null);
  const [isUnbindingProject, setIsUnbindingProject] = useState(false);
  const [dialogQueue, setDialogQueue] = useState<ExtensionDialogRequest[]>([]);
  const [closeGuardPrompt, setCloseGuardPrompt] = useState<CloseGuardPromptPayload | null>(null);
  const [isForceQuitting, setIsForceQuitting] = useState(false);
  const [quotedText, setQuotedText] = useState<string | null>(null);
  const [focusComposerSignal, setFocusComposerSignal] = useState(0);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  const pushToast = useCallback(
    (message: string, level: ToastNotice["level"] = "info") => {
      const id = `${Date.now()}-${Math.random()}`;
      setToasts((prev) => [...prev, { id, level, message }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  const updateDrawerTab = useCallback((nextTab: RightDrawerTab, targetProjectId?: string | null) => {
    const key = (targetProjectId !== undefined ? targetProjectId : activeProjectIdRef.current) ?? "_unbound";
    setDrawerTab(nextTab);
    const prevMem = drawerMemoryByProjectRef.current[key] ?? {
      activeTab: "browser",
      selectedReportPath: null,
    };
    drawerMemoryByProjectRef.current[key] = { ...prevMem, activeTab: nextTab };
  }, []);

  const updateSelectedReportPath = useCallback(
    (nextPath: string | null, targetProjectId?: string | null) => {
      const key =
        (targetProjectId !== undefined ? targetProjectId : activeProjectIdRef.current) ?? "_unbound";
      setSelectedReportPath(nextPath);
      const prevMem = drawerMemoryByProjectRef.current[key] ?? {
        activeTab: "browser",
        selectedReportPath: null,
      };
      drawerMemoryByProjectRef.current[key] = { ...prevMem, selectedReportPath: nextPath };
    },
    []
  );

  const triggerExternalDrawerFocus = useCallback(
    (tab: RightDrawerTab, reportFilePath?: string | null) => {
      const seq = ++drawerFocusSeqRef.current;
      setExternalDrawerFocus({
        seq,
        projectId: activeProjectIdRef.current,
        tab,
        reportFilePath,
      });
    },
    []
  );

  const applyProjectSwitchMemory = useCallback(
    (nextProjectId: string | null) => {
      const prevKey = activeProjectIdRef.current ?? "_unbound";
      drawerMemoryByProjectRef.current[prevKey] = {
        activeTab: drawerTab,
        selectedReportPath,
      };

      const nextKey = nextProjectId ?? "_unbound";
      const restored = drawerMemoryByProjectRef.current[nextKey];
      setQuotedText(null);
      setActiveProjectId(nextProjectId);
      setDrawerTab(restored?.activeTab ?? "browser");
      setSelectedReportPath(restored?.selectedReportPath ?? null);
    },
    [drawerTab, selectedReportPath]
  );

  // Merge 0ms optimistic user message until main process `session:updated` delivers the persisted message
  const reconcileIncomingSessionView = useCallback(
    (incoming: ActiveSessionView | null): ActiveSessionView | null => {
      if (!incoming) return null;
      const pending = optimisticPromptRef.current;
      if (!pending || pending.sessionFile !== incoming.sessionFile) {
        return incoming;
      }

      const tailSlice = incoming.messages.slice(Math.max(0, pending.baseMessageCount));
      const matchedInMain = tailSlice.some((m) => m.role === "user");
      if (matchedInMain || Date.now() - pending.createdAt > 8000) {
        optimisticPromptRef.current = null;
        return incoming;
      }

      return {
        ...incoming,
        isStreaming: true,
        messages: [...incoming.messages, pending.message],
      };
    },
    []
  );

  const handleToggleTheme = useCallback(() => {
    userToggledThemeRef.current = true;
    setTheme((prev) => {
      const next: UiThemeMode = prev === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      writeLocalThemeCache(next);
      void window.qaDesktop.saveTheme(next);
      return next;
    });
  }, []);

  const handleRenameSession = useCallback(
    async (projectId: string, sessionFile: string, title: string) => {
      const list = await window.qaDesktop.renameSession(projectId, sessionFile, title);
      setSessionsByProject((prev) => ({ ...prev, [projectId]: list }));
      setSessionView((prev) =>
        prev && prev.sessionFile === sessionFile ? { ...prev, title } : prev
      );
    },
    []
  );

  const handleSelectProject = useCallback(
    async (projectId: string) => {
      optimisticPromptRef.current = null;
      applyProjectSwitchMemory(projectId);
      const view = await window.qaDesktop.selectProject(projectId);
      setSessionView(view);
      const [allSess, sk] = await Promise.all([
        window.qaDesktop.listAllSessionsByProject(),
        window.qaDesktop.listSkills(),
      ]);
      setSessionsByProject(allSess);
      setSkills(sk);
    },
    [applyProjectSwitchMemory]
  );

  const handleForkTurn = useCallback(
    async (sourceSessionFile: string, leafEntryId: string) => {
      optimisticPromptRef.current = null;
      const pid = activeProjectIdRef.current ?? "_unbound";
      try {
        const res = await window.qaDesktop.forkSession(pid, sourceSessionFile, leafEntryId);
        setSessionsByProject((prev) => ({
          ...prev,
          [res.activeView.projectId]: res.sessions,
        }));
        setSessionView(res.activeView);
        pushToast(`已从当前回答分叉新会话：${res.activeView.title}`, "info");
      } catch (err) {
        pushToast(err instanceof Error ? err.message : "分叉会话失败", "error");
      }
    },
    [pushToast]
  );

  const handleCancelCloseGuard = useCallback(() => {
    if (isForceQuitting) return;
    setCloseGuardPrompt(null);
    void window.qaDesktop.cancelCloseWindow();
  }, [isForceQuitting]);

  const handleConfirmForceClose = useCallback(async () => {
    if (isForceQuitting) return;
    setIsForceQuitting(true);
    await window.qaDesktop.confirmForceCloseWindow();
  }, [isForceQuitting]);

  useEffect(() => {
    if (!closeGuardPrompt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handleCancelCloseGuard();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [closeGuardPrompt, handleCancelCloseGuard]);

  useEffect(() => {
    if (!unbindTargetProject) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isUnbindingProject) {
        e.preventDefault();
        e.stopPropagation();
        setUnbindTargetProject(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [unbindTargetProject, isUnbindingProject]);

  const handleConfirmUnbindProject = useCallback(async () => {
    if (!unbindTargetProject || isUnbindingProject) return;
    const target = unbindTargetProject;
    setIsUnbindingProject(true);
    try {
      optimisticPromptRef.current = null;
      const res = await window.qaDesktop.deleteProject(target.id);
      setProjects(res.projects);
      applyProjectSwitchMemory(res.activeProjectId);
      delete drawerMemoryByProjectRef.current[target.id];
      const [allSess, activeView, sk] = await Promise.all([
        window.qaDesktop.listAllSessionsByProject(),
        window.qaDesktop.getActiveSessionView(),
        window.qaDesktop.listSkills(),
      ]);
      setSessionsByProject(allSess);
      setSessionView(activeView);
      setSkills(sk);
      setUnbindTargetProject(null);
      pushToast(`已解绑移除项目：${target.name}（磁盘源码目录未改动）`, "info");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "解绑移除项目失败", "error");
    } finally {
      setIsUnbindingProject(false);
    }
  }, [applyProjectSwitchMemory, isUnbindingProject, pushToast, unbindTargetProject]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    const bootstrap = async () => {
      const [winInfo, projRes, view, allSessions, cat, sk] = await Promise.all([
        window.qaDesktop.getWindowInfo(),
        window.qaDesktop.listProjects(),
        window.qaDesktop.getActiveSessionView(),
        window.qaDesktop.listAllSessionsByProject(),
        window.qaDesktop.getModelCatalog(),
        window.qaDesktop.listSkills(),
      ]);

      setPlatform(winInfo.platform);
      if (winInfo.appVersion) {
        setAppVersion(winInfo.appVersion);
      }
      setIsWindowMaximized(winInfo.isMaximized);
      if (
        !userToggledThemeRef.current &&
        (winInfo.theme === "light" || winInfo.theme === "dark")
      ) {
        setTheme(winInfo.theme);
        document.documentElement.setAttribute("data-theme", winInfo.theme);
        writeLocalThemeCache(winInfo.theme);
      }
      setProjects(projRes.projects);
      setActiveProjectId(projRes.activeProjectId);
      setSessionView(reconcileIncomingSessionView(view));
      setSessionsByProject(allSessions);
      setCatalog(cat);
      setSkills(sk);
    };

    void bootstrap();

    const unsubMax = window.qaDesktop.onWindowMaximizedChanged((isMax) => {
      setIsWindowMaximized(isMax);
    });
    const unsubSession = window.qaDesktop.onSessionUpdate((view) => {
      setSessionView(reconcileIncomingSessionView(view));
    });
    const unsubList = window.qaDesktop.onSessionsListChanged(({ projectId, sessions }) => {
      setSessionsByProject((prev) => ({ ...prev, [projectId]: sessions }));
    });
    const unsubDialog = window.qaDesktop.onExtensionDialog((req) => {
      setDialogQueue((prev) => [...prev, req]);
    });
    const unsubToast = window.qaDesktop.onToast((toast) => {
      setToasts((prev) => [...prev, toast]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== toast.id));
      }, 4500);
    });
    const unsubDrawer = window.qaDesktop.onDrawerAutoOpen((ev) => {
      updateDrawerTab(ev.tab);
      if (ev.reportFilePath) {
        updateSelectedReportPath(ev.reportFilePath);
        setReportReloadNonce((n) => n + 1);
      }
      triggerExternalDrawerFocus(ev.tab, ev.reportFilePath ?? null);
      setDrawerOpen(true);
    });
    const unsubCloseGuard = window.qaDesktop.onCloseGuardPrompt((payload) => {
      setIsForceQuitting(false);
      setCloseGuardPrompt(payload);
    });

    return () => {
      unsubMax();
      unsubSession();
      unsubList();
      unsubDialog();
      unsubToast();
      unsubDrawer();
      unsubCloseGuard();
    };
    }, [
      reconcileIncomingSessionView,
      triggerExternalDrawerFocus,
      updateDrawerTab,
      updateSelectedReportPath,
    ]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId]
  );

  const existingSessionFiles = useMemo(() => {
    const set = new Set<string>();
    for (const list of Object.values(sessionsByProject)) {
      for (const s of list) {
        set.add(s.filePath);
      }
    }
    return set;
  }, [sessionsByProject]);

  const isMac = platform === "darwin";
  const leftOccupiedWidth = sidebarCollapsed ? 0 : sidebarWidth;

  return (
    <AppShell
      sidebarCollapsed={sidebarCollapsed}
      sidebarWidth={sidebarWidth}
      onResizeSidebar={setSidebarWidth}
      onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
      onCollapseSidebar={() => setSidebarCollapsed(true)}
      onToggleDrawer={() => {
        setDrawerOpen((prevOpen) => {
          if (prevOpen) {
            setDrawerMaximized(false);
          }
          return !prevOpen;
        });
      }}
      sidebar={
        <SidebarLeft
          isMac={isMac}
          projects={projects}
          activeProject={activeProject}
          sessionsByProject={sessionsByProject}
          activeSessionFile={sessionView?.sessionFile ?? null}
          activeModelLabel={sessionView?.activeModelLabel ?? "配置模型"}
          appVersion={appVersion}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onCollapseSidebar={() => setSidebarCollapsed(true)}
          onOpenBindModal={(editProject) => setBindModalState({ open: true, editProject })}
          onRequestUnbindProject={(proj) => setUnbindTargetProject(proj)}
          onSelectProject={handleSelectProject}
          onCreateSession={async (targetProjectId) => {
            optimisticPromptRef.current = null;
            const pid = targetProjectId ?? activeProjectIdRef.current ?? "_unbound";
            if (pid !== "_unbound" && pid !== activeProjectIdRef.current) {
              applyProjectSwitchMemory(pid);
              await window.qaDesktop.selectProject(pid);
              const sk = await window.qaDesktop.listSkills();
              setSkills(sk);
            }
            const view = await window.qaDesktop.createSession(pid);
            setSessionView(view);
            const allSess = await window.qaDesktop.listAllSessionsByProject();
            setSessionsByProject(allSess);
          }}
          onSwitchSession={async (projectId, sessionFile) => {
            optimisticPromptRef.current = null;
            if (projectId !== "_unbound" && projectId !== activeProjectId) {
              applyProjectSwitchMemory(projectId);
              await window.qaDesktop.selectProject(projectId);
            }
            const view = await window.qaDesktop.switchSession(projectId, sessionFile);
            setSessionView(view);
          }}
          onRenameSession={handleRenameSession}
          onDeleteSession={async (projectId, sessionFile) => {
            optimisticPromptRef.current = null;
            const res = await window.qaDesktop.deleteSession(projectId, sessionFile);
            setSessionsByProject((prev) => ({ ...prev, [projectId]: res.sessions }));
            setSessionView(res.activeView);
            pushToast("会话已删除", "info");
          }}
          onOpenModelSettings={async () => {
            const latest = await window.qaDesktop.getModelCatalog();
            setCatalog(latest);
            setModelModalOpen(true);
          }}
        />
      }
      center={
        <ChatSurface
          isMac={isMac}
          isWindowMaximized={isWindowMaximized}
          sidebarCollapsed={sidebarCollapsed}
          drawerOpen={drawerOpen}
          sessionView={sessionView}
          catalog={catalog}
          existingSessionFiles={existingSessionFiles}
          projects={projects}
          activeProject={activeProject}
          skills={skills}
          quotedText={quotedText}
          focusComposerSignal={focusComposerSignal}
          onClearQuotedText={() => setQuotedText(null)}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onToggleDrawer={(tab) => {
            if (tab) {
              updateDrawerTab(tab);
              triggerExternalDrawerFocus(tab);
              setDrawerOpen(true);
            } else {
              setDrawerOpen((prevOpen) => {
                if (prevOpen) {
                  setDrawerMaximized(false);
                }
                return !prevOpen;
              });
            }
          }}
          onOpenReportInDrawer={(reportPath) => {
            updateSelectedReportPath(reportPath);
            setReportReloadNonce((n) => n + 1);
            updateDrawerTab("report");
            triggerExternalDrawerFocus("report", reportPath);
            setDrawerOpen(true);
          }}
          onSelectProject={handleSelectProject}
          onOpenBindModal={(editProject) => setBindModalState({ open: true, editProject })}
          onOpenModelSettings={async () => {
            const latest = await window.qaDesktop.getModelCatalog();
            setCatalog(latest);
            setModelModalOpen(true);
          }}
          onRenameSession={handleRenameSession}
          onForkTurn={handleForkTurn}
          onSelectModel={async (provider, modelId, level) => {
            const next = await window.qaDesktop.selectModel(provider, modelId, level);
            setCatalog(next);
          }}
          onSendPrompt={async (
            text,
            streamingBehavior,
            attachments,
            draftMeta
          ) => {
            const trimmed = text.trim();
            const hasAttachments = Boolean(attachments && attachments.length > 0);
            const isCompactCmd =
              !hasAttachments && (trimmed === "/compact" || trimmed.startsWith("/compact "));

            // 0ms optimistic user bubble insertion for idle prompt OR immediate `steer`
            const shouldProjectImmediateBubble =
              (trimmed || hasAttachments) &&
              !isCompactCmd &&
              sessionView &&
              ((!streamingBehavior && !sessionView.isStreaming) ||
                streamingBehavior === "steer");

            if (shouldProjectImmediateBubble && sessionView) {
              const displayUserText = trimmed
                ? normalizeOptimisticText(trimmed)
                : "请结合所附文件/截图进行分析与测试。";
              const optimisticMsg: UiChatMessage = {
                id: `optimistic-user-${Date.now()}`,
                role: "user",
                text: displayUserText,
                attachments: hasAttachments
                  ? attachments!.map((a) => ({
                      name: a.name,
                      kind: a.kind,
                      mimeType: a.mimeType,
                      workspaceRelPath: a.workspaceRelPath,
                      previewDataUrl: a.previewDataUrl,
                    }))
                  : undefined,
                timestamp: new Date().toISOString(),
              };
              optimisticPromptRef.current = {
                sessionFile: sessionView.sessionFile,
                baseMessageCount: sessionView.messages.length,
                message: optimisticMsg,
                createdAt: Date.now(),
              };
              setSessionView((prev) =>
                prev ? buildOptimisticViewWithUserBubble(prev, optimisticMsg) : prev
              );
            }

            const res = await window.qaDesktop.sendPrompt({
              text,
              rawInputText: draftMeta?.rawInputText,
              selectedSkill: draftMeta?.selectedSkill,
              attachments,
              streamingBehavior,
            });
            if (!res.ok) {
              optimisticPromptRef.current = null;
              const fresh = await window.qaDesktop.getActiveSessionView();
              if (fresh) setSessionView(fresh);
              if (res.error) pushToast(res.error, "error");
            }
          }}
          onReorderQueuedPrompt={async (id, direction) => {
            const res = await window.qaDesktop.reorderQueuedPrompt(id, direction);
            if (!res.ok && res.error) {
              pushToast(res.error, "error");
            } else if (res.view) {
              setSessionView(reconcileIncomingSessionView(res.view));
            }
          }}
          onRemoveQueuedPrompt={async (id) => {
            const res = await window.qaDesktop.removeQueuedPrompt(id);
            if (!res.ok && res.error) {
              pushToast(res.error, "error");
            } else if (res.view) {
              setSessionView(reconcileIncomingSessionView(res.view));
            }
          }}
          onEditQueuedPrompt={async (id): Promise<QueuedPromptEditDraft | undefined> => {
            const res = await window.qaDesktop.editQueuedPrompt(id);
            if (!res.ok) {
              if (res.error) pushToast(res.error, "error");
              return undefined;
            }
            if (res.view) {
              setSessionView(reconcileIncomingSessionView(res.view));
            }
            return res.draft;
          }}
          onSendQueuedNow={async (item: QueuedPromptItem) => {
            if (sessionView) {
              const optimisticMsg: UiChatMessage = {
                id: `optimistic-steer-${Date.now()}`,
                role: "user",
                text: normalizeOptimisticText(item.text),
                attachments: item.attachments?.map((a) => ({
                  name: a.name,
                  kind: a.kind,
                  mimeType: a.mimeType,
                  workspaceRelPath: a.workspaceRelPath,
                  previewDataUrl: a.previewDataUrl,
                })),
                timestamp: new Date().toISOString(),
              };
              optimisticPromptRef.current = {
                sessionFile: sessionView.sessionFile,
                baseMessageCount: sessionView.messages.length,
                message: optimisticMsg,
                createdAt: Date.now(),
              };
              setSessionView((prev) =>
                prev
                  ? buildOptimisticViewWithUserBubble(prev, optimisticMsg, item.id)
                  : prev
              );
            }

            const res = await window.qaDesktop.sendQueuedPromptNow(item.id);
            if (!res.ok) {
              optimisticPromptRef.current = null;
              if (res.view) {
                setSessionView(res.view);
              } else {
                const fresh = await window.qaDesktop.getActiveSessionView();
                if (fresh) setSessionView(fresh);
              }
              if (res.error) pushToast(res.error, "error");
            } else if (res.view) {
              setSessionView(reconcileIncomingSessionView(res.view));
            }
          }}
          onEditUserMessage={async (entryId, text) => {
            optimisticPromptRef.current = null;
            const res = await window.qaDesktop.editUserMessage({ entryId, text });
            if (!res.ok && res.error) {
              pushToast(res.error, "error");
              return false;
            }
            return true;
          }}
          onSwitchRevision={async (targetEntryId) => {
            optimisticPromptRef.current = null;
            const res = await window.qaDesktop.switchMessageRevision({ targetEntryId });
            if (!res.ok && res.error) {
              pushToast(res.error, "error");
            } else if (res.view) {
              setSessionView(res.view);
            }
          }}
          onDeleteUserTurn={async (entryId) => {
            optimisticPromptRef.current = null;
            const res = await window.qaDesktop.deleteUserTurn({ entryId });
            if (!res.ok) {
              if (res.error) pushToast(res.error, "error");
              return undefined;
            }
            if (res.view) {
              setSessionView(res.view);
            }
            return res.retractedText;
          }}
          onAbort={async () => {
            optimisticPromptRef.current = null;
            await window.qaDesktop.abortRun();
          }}
          onCompact={async () => {
            const res = await window.qaDesktop.compactSession();
            if (!res.ok && res.error) {
              pushToast(res.error, "error");
            }
          }}
          onChangeThinkingLevel={async (level: QaThinkingLevel) => {
            const cat = catalog ?? (await window.qaDesktop.getModelCatalog());
            const fallbackOpt = cat.models.find((m) => m.configured) ?? cat.models[0];
            const provider = cat.selectedProvider ?? fallbackOpt?.provider;
            const modelId = cat.selectedModelId ?? fallbackOpt?.modelId;
            if (provider && modelId) {
              const updated = await window.qaDesktop.selectModel(provider, modelId, level);
              setCatalog(updated);
            }
          }}
          onToast={(msg, level) => pushToast(msg, level ?? "info")}
        />
      }
      rightDrawer={
        <WorkPanelRight
          isMac={isMac}
          isWindowMaximized={isWindowMaximized}
          leftOccupiedWidth={leftOccupiedWidth}
          open={drawerOpen}
          maximized={drawerMaximized}
          activeTab={drawerTab}
          width={drawerWidth}
          activeProject={activeProject}
          registeredProjectIds={projects.map((p) => p.id)}
          selectedReportPath={selectedReportPath}
          reportReloadNonce={reportReloadNonce}
          externalFocusRequest={externalDrawerFocus}
          onChangeTab={(tab) => updateDrawerTab(tab)}
          onSelectReportPath={(p) => updateSelectedReportPath(p)}
          onResizeWidth={setDrawerWidth}
          onToggleMaximize={() => setDrawerMaximized((v) => !v)}
          onClose={() => {
            setDrawerMaximized(false);
            setDrawerOpen(false);
          }}
          onToast={(m) => pushToast(m, "info")}
        />
      }
      overlays={
        <>
          {bindModalState.open && (
            <ProjectBindDialog
              initialProject={bindModalState.editProject}
              onClose={() => setBindModalState({ open: false })}
              onSave={async (input) => {
                optimisticPromptRef.current = null;
                const res = await window.qaDesktop.saveProject(input);
                setProjects(res.projects);
                applyProjectSwitchMemory(res.activeProjectId);
                const [allSess, sk] = await Promise.all([
                  window.qaDesktop.listAllSessionsByProject(),
                  window.qaDesktop.listSkills(),
                ]);
                setSessionsByProject(allSess);
                setSkills(sk);
                pushToast(`已成功绑定被测项目：${input.name}`, "info");
              }}
            />
          )}

          {modelModalOpen && catalog && (
            <ModelSettingsModal
              catalog={catalog}
              skills={skills}
              onClose={() => setModelModalOpen(false)}
              onSelectModel={async (provider, modelId, level) => {
                const next = await window.qaDesktop.selectModel(provider, modelId, level);
                setCatalog(next);
              }}
              onSaveApiKey={async (providerId, apiKey) => {
                const next = await window.qaDesktop.saveProviderApiKey(providerId, apiKey);
                setCatalog(next);
              }}
              onSaveCustomProvider={async (config) => {
                const next = await window.qaDesktop.saveCustomProvider(config);
                setCatalog(next);
                pushToast(
                  `已启用模型服务：${config.displayName || config.providerId} (${config.modelId})`,
                  "info"
                );
              }}
              onDeleteCustomProvider={async (providerId) => {
                const next = await window.qaDesktop.deleteCustomProvider(providerId);
                setCatalog(next);
                pushToast(`已移除模型服务端点：${providerId}`, "info");
              }}
              onSaveEcosystem={async (input) => {
                const res = await window.qaDesktop.saveSkillEcosystemSettings(input);
                setCatalog(res.catalog);
                setSkills(res.skills);
                pushToast(`Skill 生态已重载（共 ${res.skills.length} 个技能）`, "info");
              }}
            />
          )}

          <ExtensionPromptHost
            queue={dialogQueue}
            onRespondFront={async (res) => {
              setDialogQueue((prev) => prev.filter((item) => item.requestId !== res.requestId));
              await window.qaDesktop.respondExtensionDialog(res);
            }}
          />

          {unbindTargetProject && (
            <div
              className="dialog-backdrop"
              onClick={() => {
                if (!isUnbindingProject) {
                  setUnbindTargetProject(null);
                }
              }}
            >
              <div
                className="dialog-card unbind-project-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="unbind-project-dialog-title"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="dialog-header">
                  <span id="unbind-project-dialog-title">
                    确认解绑移除项目「{unbindTargetProject.name}」？
                  </span>
                </div>
                <div className="dialog-body">
                  <div className="close-guard-summary">
                    仅从工作台移除该项目的绑定记录，并自动停止回收该项目关联的受控浏览器与终端进程。
                  </div>
                  <div className="unbind-safe-notice">
                    <div className="unbind-safe-badge">
                      100% 不会修改或删除磁盘上的被测项目源码目录
                    </div>
                    <div className="unbind-safe-path" title={unbindTargetProject.rootDir}>
                      {unbindTargetProject.rootDir}
                    </div>
                  </div>
                </div>
                <div className="dialog-footer">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={isUnbindingProject}
                    onClick={() => setUnbindTargetProject(null)}
                  >
                    取消 (Esc)
                  </button>
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={isUnbindingProject}
                    onClick={() => void handleConfirmUnbindProject()}
                  >
                    {isUnbindingProject ? "正在解绑…" : "确认解绑"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {closeGuardPrompt && (
            <div
              className="dialog-backdrop"
              onClick={handleCancelCloseGuard}
            >
              <div
                className="dialog-card close-guard-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="close-guard-dialog-title"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="dialog-header">
                  <span id="close-guard-dialog-title">确认关闭并终止当前运行任务？</span>
                </div>
                <div className="dialog-body">
                  <div className="close-guard-counts">
                    {closeGuardPrompt.activeSessionsCount > 0 && (
                      <div>
                        • <strong>{closeGuardPrompt.activeSessionsCount}</strong> 个流式测试会话正在执行
                      </div>
                    )}
                    {closeGuardPrompt.activeTerminalsCount > 0 && (
                      <div>
                        • <strong>{closeGuardPrompt.activeTerminalsCount}</strong> 个运行中终端子进程尚未结束
                      </div>
                    )}
                  </div>
                  <div className="close-guard-summary">
                    若现在退出应用，上述运行中的测试任务或终端服务子进程将被立即中止并回收。
                  </div>
                </div>
                <div className="dialog-footer">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={isForceQuitting}
                    onClick={handleCancelCloseGuard}
                  >
                    继续运行 (Esc)
                  </button>
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={isForceQuitting}
                    onClick={() => void handleConfirmForceClose()}
                  >
                    {isForceQuitting ? "正在终止退出…" : "终止并退出"}
                  </button>
                </div>
              </div>
            </div>
          )}

          <SelectionQuotePopover
            onQuote={(selected) => {
              setQuotedText(selected);
              setFocusComposerSignal((n) => n + 1);
            }}
          />

          {toasts.length > 0 && (
            <div className="toast-stack">
              {toasts.map((t) => (
                <div key={t.id} className={`toast-item ${t.level}`}>
                  {t.message}
                </div>
              ))}
            </div>
          )}
        </>
      }
    />
  );
};
