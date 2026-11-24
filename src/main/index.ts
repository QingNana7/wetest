import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } from "electron";
import { BRAND_CONFIG, type UiThemeMode } from "../shared/brand-config.js";
import type {
  BrowserKeyInput,
  BrowserMouseInput,
  BrowserViewportMode,
  CloseGuardPromptPayload,
  ComposerAttachment,
  ComposerPasteFileInput,
  CustomProviderConfig,
  ExtensionDialogResponse,
  ProviderDiscoverRequest,
  QaThinkingLevel,
  UiMessageAttachment,
  WorkspaceDocKind,
} from "../shared/ipc-types.js";
import { ConfigStore } from "./config-store.js";
import { PiSessionHost } from "./pi-session-host.js";
import { BrowserCdpHub } from "./services/browser-cdp-hub.js";
import {
  DIALOG_FILE_EXTENSIONS,
  DIALOG_IMAGE_EXTENSIONS,
} from "./services/composer-attachments.js";
import {
  listProjectWaterfallIndex,
  readProjectEvidenceReceipt,
  readProjectEvidenceScreenshot,
} from "./services/evidence-waterfall-reader.js";
import {
  readWorkspaceImageAsDataUrl,
  renderMarkdownDocumentToStandaloneHtml,
  resolveWorkspaceDocOwner,
} from "./services/markdown-html-exporter.js";
import { TerminalShellHub } from "./services/terminal-shell-hub.js";
import {
  hydrateGuiProcessPath,
  resolveAppIconPngPath,
  resolveBundledSkillsDir,
  resolveRepoRoot,
} from "./subprocess-env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Matches dark/light primary surface in `src/renderer/styles/tokens.css` via `BRAND_CONFIG` */
function resolveLaunchBackgroundColor(theme?: UiThemeMode): string {
  return theme === "light" ? BRAND_CONFIG.launchBgLight : BRAND_CONFIG.launchBgDark;
}

let mainWindow: BrowserWindow | null = null;
let configStore: ConfigStore;
let browserHub: BrowserCdpHub;
let terminalHub: TerminalShellHub;
let sessionHost: PiSessionHost;
let isQuittingApp = false;
let forceConfirmedQuit = false;
let disposalStarted = false;

function isAutomatedSmokeMode(): boolean {
  return Boolean(
    process.env.PI_QA_PACKAGED_SMOKE_OUT?.trim() ||
      process.env.PI_QA_SMOKE_HEADLESS === "1"
  );
}

function collectActiveWorkloadCounts(): CloseGuardPromptPayload {
  const activeSessionsCount = sessionHost?.getActiveStreamingSessionCount() ?? 0;
  const activeTerminalsCount = terminalHub?.getActiveSubprocessCount() ?? 0;
  return { activeSessionsCount, activeTerminalsCount };
}

function promptRendererCloseGuard(counts: CloseGuardPromptPayload): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
  broadcastToRenderer("window:close-guard-prompt", counts);
}

function startHostDisposalOnce(): Promise<unknown> {
  if (disposalStarted) {
    return Promise.resolve();
  }
  disposalStarted = true;
  return Promise.allSettled([
    sessionHost?.disposeAll(),
    browserHub?.dispose(),
    terminalHub?.dispose(),
  ]);
}

async function syncHubsForActiveProject(): Promise<void> {
  const reg = configStore.loadProjectsRegistry();
  const settings = configStore.loadSettings();

  for (const p of reg.projects) {
    terminalHub?.configureProjectCwd(p.id, p.rootDir);
    const pDirs = configStore.ensureProjectWorkspaceDirs(p.slug);
    await browserHub?.configureProject({
      projectId: p.id,
      projectWorkspaceDir: pDirs.projectWorkspaceDir,
      frontendUrl: p.frontendUrl,
    });
  }

  const unboundDirs = configStore.ensureProjectWorkspaceDirs("_unbound");
  terminalHub?.configureProjectCwd("_unbound", unboundDirs.projectWorkspaceDir);
  await browserHub?.configureProject({
    projectId: "_unbound",
    projectWorkspaceDir: unboundDirs.projectWorkspaceDir,
    frontendUrl: "",
  });

  const active = configStore.getActiveProject();
  if (active) {
    terminalHub?.setDefaultCwd(active.rootDir, active.id);
  } else {
    terminalHub?.setDefaultCwd(unboundDirs.projectWorkspaceDir, "_unbound");
  }

  await browserHub?.setPreferredBrowserChannel(settings.preferredBrowserChannel);
}

function broadcastToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function createWindow(): Promise<void> {
  const isMac = process.platform === "darwin";
  const windowIconPath = !isMac ? resolveAppIconPngPath(app.isPackaged) : undefined;
  const initialTheme = configStore.loadSettings().theme ?? BRAND_CONFIG.defaultTheme;

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: process.env.PI_QA_SMOKE_HEADLESS === "1" ? false : true,
    title: BRAND_CONFIG.productName,
    ...(windowIconPath ? { icon: windowIconPath } : {}),
    // macOS uses hiddenInset for native traffic lights; Windows/Linux uses frameless
    // so custom WindowControls never collide with a duplicate native titlebar.
    frame: isMac,
    titleBarStyle: isMac ? "hiddenInset" : undefined,
    trafficLightPosition: isMac ? { x: 15, y: 15 } : undefined,
    backgroundColor: resolveLaunchBackgroundColor(initialTheme),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on("maximize", () => broadcastToRenderer("window:maximized", true));
  mainWindow.on("unmaximize", () => broadcastToRenderer("window:maximized", false));

  mainWindow.on("close", (event) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (forceConfirmedQuit || isAutomatedSmokeMode()) {
      return;
    }

    // macOS red traffic-light close (when not explicitly quitting via Cmd+Q / Dock Quit):
    // keep the window and active sessions/terminals alive in memory; Dock click restores instantly.
    if (isMac && !isQuittingApp) {
      event.preventDefault();
      if (mainWindow.isFullScreen()) {
        mainWindow.once("leave-full-screen", () => {
          if (mainWindow && !mainWindow.isDestroyed() && !isQuittingApp) {
            mainWindow.hide();
          }
        });
        mainWindow.setFullScreen(false);
      } else {
        mainWindow.hide();
      }
      return;
    }

    // Real window close / quit path (Windows/Linux close or macOS Cmd+Q):
    // guard against accidentally killing streaming sessions or active terminal subprocesses.
    const counts = collectActiveWorkloadCounts();
    if (counts.activeSessionsCount + counts.activeTerminalsCount > 0) {
      event.preventDefault();
      isQuittingApp = false;
      promptRendererCloseGuard(counts);
      return;
    }

    isQuittingApp = true;
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("context-menu", (_event, params) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;

    if (params.isEditable) {
      const canPaste = Boolean(
        params.editFlags.canPaste ||
          !clipboard.readImage().isEmpty() ||
          clipboard.readText().length > 0
      );
      const menu = Menu.buildFromTemplate([
        {
          label: "剪切",
          enabled: params.editFlags.canCut,
          click: () => mainWindow?.webContents.cut(),
        },
        {
          label: "复制",
          enabled: params.editFlags.canCopy,
          click: () => mainWindow?.webContents.copy(),
        },
        {
          label: "粘贴",
          enabled: canPaste,
          click: () => mainWindow?.webContents.paste(),
        },
        { type: "separator" },
        {
          label: "全选",
          enabled: params.editFlags.canSelectAll,
          click: () => mainWindow?.webContents.selectAll(),
        },
      ]);
      menu.popup({ window: mainWindow });
      return;
    }

    if (params.selectionText.trim().length > 0) {
      const menu = Menu.buildFromTemplate([
        {
          label: "复制",
          click: () => mainWindow?.webContents.copy(),
        },
      ]);
      menu.popup({ window: mainWindow });
    }
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    await mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle("window:info", () => ({
    platform: process.platform,
    isMaximized: Boolean(mainWindow?.isMaximized()),
    theme: configStore.loadSettings().theme ?? BRAND_CONFIG.defaultTheme,
    appVersion: app.getVersion(),
  }));

  ipcMain.handle("window:set-theme", (_ev, rawTheme: unknown) => {
    const nextTheme = configStore.saveTheme(rawTheme === "light" ? "light" : "dark");
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.setBackgroundColor(resolveLaunchBackgroundColor(nextTheme));
      } catch {
        // Ignore platform-specific setBackgroundColor edge cases
      }
    }
    return nextTheme;
  });

  ipcMain.handle("window:minimize", () => {
    mainWindow?.minimize();
  });

  ipcMain.handle("window:toggle-maximize", () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
    return mainWindow.isMaximized();
  });

  ipcMain.handle("window:close", () => {
    mainWindow?.close();
  });

  ipcMain.handle("window:cancel-close", () => {
    isQuittingApp = false;
  });

  ipcMain.handle("window:confirm-force-close", async () => {
    if (forceConfirmedQuit) return;
    forceConfirmedQuit = true;
    isQuittingApp = true;
    await Promise.race([
      startHostDisposalOnce(),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
    app.quit();
  });

  ipcMain.handle("projects:list", async () => {
    const reg = configStore.loadProjectsRegistry();
    return { projects: reg.projects, activeProjectId: reg.activeProjectId };
  });

  ipcMain.handle("projects:pick-dir", async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "选择被测项目根目录（100% 只读保护）",
      properties: ["openDirectory"],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle(
    "projects:save",
    async (
      _ev,
      input: {
        id?: string;
        name: string;
        rootDir: string;
        frontendUrl: string;
        apiBaseUrl: string;
      }
    ) => {
      const { registry, project } = configStore.upsertProject(input);
      await syncHubsForActiveProject();
      const view = await sessionHost.ensureActiveSessionView(project.id);
      broadcastToRenderer("session:updated", view);
      return { projects: registry.projects, activeProjectId: project.id };
    }
  );

  ipcMain.handle("projects:select", async (_ev, projectId: string) => {
    const project = configStore.setActiveProject(projectId);
    await syncHubsForActiveProject();
    return sessionHost.ensureActiveSessionView(project.id);
  });

  ipcMain.handle("projects:delete", async (_ev, projectId: string) => {
    await sessionHost.disposeProjectSessions(projectId);
    await browserHub.disposeProject(projectId);
    await terminalHub.disposeProject(projectId);
    const reg = configStore.deleteProject(projectId);
    await syncHubsForActiveProject();
    const nextView = await sessionHost.ensureActiveSessionView(reg.activeProjectId);
    broadcastToRenderer("session:updated", nextView);
    return { projects: reg.projects, activeProjectId: reg.activeProjectId };
  });

  ipcMain.handle("sessions:list", async (_ev, projectId: string) => {
    return sessionHost.listSessionsForProject(projectId);
  });

  ipcMain.handle("sessions:list-all", async () => {
    return sessionHost.listAllSessionsByProject();
  });

  ipcMain.handle("sessions:create", async (_ev, projectId: string) => {
    return sessionHost.createNewSession(projectId);
  });

  ipcMain.handle("sessions:switch", async (_ev, projectId: string, sessionFile: string) => {
    return sessionHost.switchToSession(projectId, sessionFile);
  });

  ipcMain.handle(
    "sessions:fork",
    async (_ev, projectId: string, sourceSessionFile: string, leafEntryId: string) => {
      return sessionHost.forkSessionFromEntry(projectId, sourceSessionFile, leafEntryId);
    }
  );

  ipcMain.handle(
    "sessions:rename",
    async (_ev, projectId: string, sessionFile: string, title: string) => {
      configStore.setCustomSessionTitle(sessionFile, title);
      return sessionHost.listSessionsForProject(projectId);
    }
  );

  ipcMain.handle("sessions:delete", async (_ev, projectId: string, sessionFile: string) => {
    return sessionHost.deleteSession(projectId, sessionFile);
  });

  ipcMain.handle("sessions:active-view", async () => {
    return sessionHost.ensureActiveSessionView(null);
  });

  ipcMain.handle("composer:pick-files", async () => {
    if (!mainWindow) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "添加截图或测试参考文件（自动拷贝至项目隔离工作区）",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "图片与测试参考文件",
          extensions: [...DIALOG_IMAGE_EXTENSIONS, ...DIALOG_FILE_EXTENSIONS],
        },
        { name: "常见图片 (PNG / JPG / WebP / GIF)", extensions: DIALOG_IMAGE_EXTENSIONS },
        { name: "测试参考文档与数据", extensions: DIALOG_FILE_EXTENSIONS },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    return sessionHost.pickComposerAttachments(res.filePaths);
  });

  ipcMain.handle(
    "composer:paste-files",
    async (_ev, files: ComposerPasteFileInput[]) => {
      return sessionHost.pasteComposerAttachments(files);
    }
  );

  ipcMain.handle(
    "chat:send",
    async (
      _ev,
      input: {
        text: string;
        rawInputText?: string;
        selectedSkill?: string | null;
        attachments?: ComposerAttachment[];
        streamingBehavior?: "steer" | "followUp";
      }
    ) => {
      return sessionHost.sendPrompt(input);
    }
  );

  ipcMain.handle(
    "chat:queue-reorder",
    async (
      _ev,
      idOrPayload: string | { id: string; direction: "up" | "down" },
      maybeDirection?: "up" | "down"
    ) => {
      if (typeof idOrPayload === "string") {
        return sessionHost.reorderQueuedPrompt(idOrPayload, maybeDirection ?? "up");
      }
      return sessionHost.reorderQueuedPrompt(idOrPayload.id, idOrPayload.direction);
    }
  );

  ipcMain.handle("chat:queue-remove", async (_ev, id: string) => {
    return sessionHost.removeQueuedPrompt(id);
  });

  ipcMain.handle("chat:queue-edit", async (_ev, id: string) => {
    return sessionHost.editQueuedPrompt(id);
  });

  ipcMain.handle("chat:queue-send-now", async (_ev, id: string) => {
    return sessionHost.sendQueuedPromptNow(id);
  });

  ipcMain.handle(
    "chat:edit-message",
    async (
      _ev,
      input: { entryId: string; text: string; attachments?: UiMessageAttachment[] }
    ) => {
      return sessionHost.editUserMessage(input);
    }
  );

  ipcMain.handle(
    "chat:switch-revision",
    async (_ev, input: { targetEntryId: string }) => {
      return sessionHost.switchMessageRevision(input);
    }
  );

  ipcMain.handle("chat:delete-turn", async (_ev, input: { entryId: string }) => {
    return sessionHost.deleteUserTurn(input);
  });

  ipcMain.handle("chat:abort", async () => {
    await sessionHost.abortActiveRun();
  });

  ipcMain.handle("chat:compact", async (_ev, customInstructions?: string) => {
    return sessionHost.compactActiveSession(customInstructions);
  });

  ipcMain.handle("models:catalog", async () => {
    return sessionHost.getModelCatalogState();
  });

  ipcMain.handle("models:save-key", async (_ev, providerId: string, apiKey: string) => {
    return sessionHost.saveProviderApiKey(providerId, apiKey);
  });

  ipcMain.handle("models:save-custom", async (_ev, config: CustomProviderConfig) => {
    return sessionHost.saveCustomProvider(config);
  });

  ipcMain.handle("models:deleteCustomProvider", async (_ev, providerId: string) => {
    return sessionHost.deleteCustomProvider(providerId);
  });

  ipcMain.handle("models:discover", async (_ev, req: ProviderDiscoverRequest) => {
    return sessionHost.discoverProviderModels(req);
  });

  ipcMain.handle(
    "models:testConnection",
    async (_ev, req: ProviderDiscoverRequest & { modelId?: string }) => {
      return sessionHost.testProviderConnection(req);
    }
  );

  ipcMain.handle(
    "models:select",
    async (_ev, provider: string, modelId: string, thinkingLevel: QaThinkingLevel) => {
      return sessionHost.selectModel(provider, modelId, thinkingLevel);
    }
  );

  ipcMain.handle(
    "ecosystem:save",
    async (
      _ev,
      input: {
        communitySkillPaths: string[];
        communityPackages: string[];
        preferredBrowserChannel: "auto" | "msedge" | "chrome" | "chromium";
      }
    ) => {
      const settings = configStore.loadSettings();
      settings.communitySkillPaths = input.communitySkillPaths;
      settings.communityPackages = input.communityPackages;
      settings.preferredBrowserChannel = input.preferredBrowserChannel;
      configStore.saveSettings(settings);
      await syncHubsForActiveProject();
      const skills = await sessionHost.reloadSkillEcosystem();
      const catalog = await sessionHost.getModelCatalogState();
      return { catalog, skills };
    }
  );

  ipcMain.handle("skills:list", async () => {
    return sessionHost.listDiscoveredSkills();
  });

  ipcMain.handle(
    "reports:list",
    async (_ev, projectId: string, kind?: WorkspaceDocKind) => {
      return sessionHost.listProjectReports(projectId, kind);
    }
  );

  ipcMain.handle("reports:read", async (_ev, filePath: string) => {
    return sessionHost.readReportContent(filePath);
  });

  ipcMain.handle(
    "reports:read-image",
    async (_ev, input: { markdownFilePath: string; imageSrc: string }) => {
      try {
        const owner = resolveWorkspaceDocOwner(
          input?.markdownFilePath ?? "",
          configStore.qaWorkspaceRoot
        );
        const res = readWorkspaceImageAsDataUrl(
          input?.imageSrc ?? "",
          owner.resolvedDocPath,
          owner.projectWorkspaceDir
        );
        return {
          ok: res.ok,
          dataUrl: res.dataUrl,
          name: res.resolvedName,
          reason: res.reason,
        };
      } catch (err) {
        return {
          ok: false,
          reason: err instanceof Error ? err.message : "读取本地截图失败",
        };
      }
    }
  );

  ipcMain.handle("evidence:waterfall-index", async (_ev, projectId?: string) => {
    return listProjectWaterfallIndex(configStore, projectId);
  });

  ipcMain.handle(
    "evidence:waterfall-receipt",
    async (_ev, input: { projectId?: string; filePath: string }) => {
      return readProjectEvidenceReceipt(
        configStore,
        input?.projectId,
        input?.filePath ?? ""
      );
    }
  );

  ipcMain.handle(
    "evidence:read-image",
    async (
      _ev,
      input: { projectId?: string; receiptFilePath: string; imageSrc: string }
    ) => {
      return readProjectEvidenceScreenshot(
        configStore,
        input?.projectId,
        input?.receiptFilePath ?? "",
        input?.imageSrc ?? ""
      );
    }
  );

  ipcMain.handle(
    "reports:export",
    async (_ev, input: { filePath: string; format: "md" | "html" }) => {
      if (!mainWindow) return { savedPath: null };
      const { filePath: safeDocPath, content } = sessionHost.readReportContent(input.filePath);
      let projectWorkspaceDir = path.dirname(path.dirname(safeDocPath));
      let docKind: WorkspaceDocKind = safeDocPath
        .replace(/\\/g, "/")
        .toLowerCase()
        .includes("/cases/")
        ? "cases"
        : "reports";
      try {
        const owner = resolveWorkspaceDocOwner(safeDocPath, configStore.qaWorkspaceRoot);
        projectWorkspaceDir = owner.projectWorkspaceDir;
        docKind = owner.docKind;
      } catch {
        // Fallback if located at custom subpath inside qa-workspace
      }

      const dialogTitlePrefix = docKind === "cases" ? "导出测试用例清单" : "导出测试报告";
      const baseName = path.basename(safeDocPath, path.extname(safeDocPath));
      const defaultName = `${baseName}.${input.format}`;

      const res = await dialog.showSaveDialog(mainWindow, {
        title: `${dialogTitlePrefix} (.${input.format})`,
        defaultPath: defaultName,
        filters: [
          input.format === "html"
            ? { name: "HTML Document", extensions: ["html"] }
            : { name: "Markdown Document", extensions: ["md"] },
        ],
      });

      if (res.canceled || !res.filePath) {
        return { savedPath: null };
      }

      const outContent =
        input.format === "html"
          ? renderMarkdownDocumentToStandaloneHtml({
              title: baseName,
              markdown: content,
              markdownFilePath: safeDocPath,
              projectWorkspaceDir,
              docKind,
            })
          : content;
      fs.writeFileSync(res.filePath, outContent, "utf-8");
      return { savedPath: res.filePath };
    }
  );

  ipcMain.handle("extension:dialog-respond", async (_ev, res: ExtensionDialogResponse) => {
    sessionHost.respondExtensionDialog(res);
  });

  // Right-Drawer Controlled Browser Pool IPC (isolated per projectId)
  ipcMain.handle("browser:state", async (_ev, projectId?: string) =>
    browserHub.getState(projectId)
  );
  ipcMain.handle("browser:start", async (_ev, projectId?: string) =>
    browserHub.ensureStarted(projectId)
  );
  ipcMain.handle(
    "browser:navigate",
    async (_ev, input: string | { projectId?: string; rawUrl: string }) => {
      if (typeof input === "string") {
        return browserHub.navigate(input);
      }
      return browserHub.navigate(input.projectId ?? "_unbound", input.rawUrl);
    }
  );
  ipcMain.handle("browser:back", async (_ev, projectId?: string) =>
    browserHub.goBack(projectId)
  );
  ipcMain.handle("browser:forward", async (_ev, projectId?: string) =>
    browserHub.goForward(projectId)
  );
  ipcMain.handle("browser:reload", async (_ev, projectId?: string) =>
    browserHub.reload(projectId)
  );
  ipcMain.handle("browser:stop", async (_ev, projectId?: string) =>
    browserHub.stopLoading(projectId)
  );
  ipcMain.handle(
    "browser:set-viewport",
    async (
      _ev,
      input: { projectId?: string; mode: BrowserViewportMode; width?: number; height?: number }
    ) => browserHub.setViewport(input)
  );
  ipcMain.handle(
    "browser:set-pacing",
    async (_ev, input: { projectId?: string; visualPacing: boolean }) =>
      browserHub.setVisualPacing(input.visualPacing, input.projectId)
  );
  ipcMain.handle("browser:save-auth", async (_ev, projectId?: string) =>
    browserHub.saveStorageState(projectId)
  );
  ipcMain.handle("browser:clear-diagnostics", async (_ev, projectId?: string) =>
    browserHub.clearDiagnostics(projectId)
  );
  ipcMain.handle("browser:mouse", async (_ev, input: BrowserMouseInput) => {
    await browserHub.dispatchMouse(input);
  });
  ipcMain.handle("browser:key", async (_ev, input: BrowserKeyInput) => {
    await browserHub.dispatchKey(input);
  });

  // Right-Drawer Human Color Terminal Pool IPC (physically hidden from AI Agent, isolated per project + terminalId)
  ipcMain.handle(
    "terminal:state",
    async (
      _ev,
      projectIdOrInput?: string | { projectId?: string; terminalId?: string },
      maybeTerminalId?: string
    ) => {
      if (typeof projectIdOrInput === "object" && projectIdOrInput !== null) {
        return terminalHub.getState(projectIdOrInput.projectId, projectIdOrInput.terminalId);
      }
      return terminalHub.getState(projectIdOrInput, maybeTerminalId);
    }
  );
  ipcMain.handle("terminal:list", async (_ev, projectId?: string) =>
    terminalHub.list(projectId)
  );
  ipcMain.handle(
    "terminal:create",
    async (
      _ev,
      input: { projectId?: string; title?: string; shellId?: string; cwd?: string }
    ) => terminalHub.create(input)
  );
  ipcMain.handle(
    "terminal:start",
    async (
      _ev,
      input?: {
        projectId?: string;
        terminalId?: string;
        title?: string;
        shellId?: string;
        cwd?: string;
      }
    ) => terminalHub.start(input)
  );
  ipcMain.handle(
    "terminal:write",
    async (
      _ev,
      input:
        | string
        | { projectId?: string; terminalId?: string; data: string; echoPrompt?: string }
    ) => terminalHub.write(input)
  );
  ipcMain.handle(
    "terminal:rename",
    async (_ev, input: { projectId?: string; terminalId: string; title: string }) =>
      terminalHub.rename(input)
  );
  ipcMain.handle(
    "terminal:interrupt",
    async (
      _ev,
      projectIdOrInput?: string | { projectId?: string; terminalId?: string },
      maybeTerminalId?: string
    ) => {
      if (typeof projectIdOrInput === "object" && projectIdOrInput !== null) {
        return terminalHub.interrupt(projectIdOrInput.projectId, projectIdOrInput.terminalId);
      }
      return terminalHub.interrupt(projectIdOrInput, maybeTerminalId);
    }
  );
  ipcMain.handle(
    "terminal:stop",
    async (
      _ev,
      projectIdOrInput?: string | { projectId?: string; terminalId?: string },
      maybeTerminalId?: string
    ) => {
      if (typeof projectIdOrInput === "object" && projectIdOrInput !== null) {
        return terminalHub.stop(projectIdOrInput.projectId, projectIdOrInput.terminalId);
      }
      return terminalHub.stop(projectIdOrInput, maybeTerminalId);
    }
  );
  ipcMain.handle(
    "terminal:close",
    async (_ev, input: { projectId?: string; terminalId: string; force?: boolean }) =>
      terminalHub.close(input)
  );
}

const customTestUserData = process.env.PI_QA_TEST_USER_DATA?.trim();
if (customTestUserData) {
  const resolvedCustomUserData = path.resolve(customTestUserData);
  fs.mkdirSync(resolvedCustomUserData, { recursive: true });
  app.setPath("userData", resolvedCustomUserData);
} else if (!app.commandLine.hasSwitch("user-data-dir")) {
  const legacyCompatibleUserData = path.join(
    app.getPath("appData"),
    BRAND_CONFIG.storageDirName
  );
  fs.mkdirSync(legacyCompatibleUserData, { recursive: true });
  app.setPath("userData", legacyCompatibleUserData);
}

app.whenReady().then(async () => {
  hydrateGuiProcessPath();
  const brandStorageDir: string = BRAND_CONFIG.storageDirName;
  configStore = new ConfigStore(
    app.isPackaged
      ? path.join(app.getPath("userData"), "qa-workspace")
      : brandStorageDir !== "pi-qa-harness"
        ? path.join(resolveRepoRoot(), `qa-workspace-${brandStorageDir}`)
        : undefined
  );
  if (
    brandStorageDir !== "pi-qa-harness" &&
    !customTestUserData &&
    !app.commandLine.hasSwitch("user-data-dir")
  ) {
    configStore.seedModelCredentialsFromSiblingIfEmpty(
      app.isPackaged
        ? path.join(app.getPath("appData"), "pi-qa-harness", "qa-workspace")
        : path.join(resolveRepoRoot(), "qa-workspace")
    );
  }
  const initialProj = configStore.getActiveProject();
  const initialDirs = configStore.ensureProjectWorkspaceDirs(initialProj?.slug ?? "_unbound");

  browserHub = new BrowserCdpHub(initialDirs.projectWorkspaceDir, {
    onStateChanged: (state) => broadcastToRenderer("browser:state-changed", state),
    onScreencastFrame: (frame) => broadcastToRenderer("browser:frame", frame),
    onAgentAction: (action) => broadcastToRenderer("browser:agent-action", action),
  });

  terminalHub = new TerminalShellHub(initialProj?.rootDir ?? initialDirs.projectWorkspaceDir, {
    onStateChanged: (state) => broadcastToRenderer("terminal:state-changed", state),
    onOutput: (chunk) => broadcastToRenderer("terminal:output", chunk),
  });
  await syncHubsForActiveProject();

  sessionHost = new PiSessionHost(
    configStore,
    {
      onSessionViewUpdated: (view) => broadcastToRenderer("session:updated", view),
      onSessionsListChanged: (projectId, sessions) =>
        broadcastToRenderer("sessions:list-changed", { projectId, sessions }),
      onExtensionDialog: (req) => broadcastToRenderer("extension:dialog", req),
      onToast: (toast) => broadcastToRenderer("app:toast", toast),
      onDrawerAutoOpen: (ev) => broadcastToRenderer("drawer:auto-open", ev),
    },
    app.isPackaged,
    browserHub
  );

  await sessionHost.initialize();
  registerIpcHandlers();
  await createWindow();

  const smokeOut = process.env.PI_QA_PACKAGED_SMOKE_OUT?.trim();
  if (smokeOut) {
    const skills = await sessionHost.listDiscoveredSkills();
    const smokeReceipt = {
      ok: true,
      isPackaged: app.isPackaged,
      userDataDir: app.getPath("userData"),
      qaWorkspaceRoot: configStore.qaWorkspaceRoot,
      bundledSkillsDir: resolveBundledSkillsDir(app.isPackaged),
      discoveredSkillNames: skills.map((s) => s.name).sort(),
      hydratedPath: process.env.PATH ?? "",
      rendererUrl: mainWindow?.webContents.getURL() ?? "",
    };
    const resolvedSmokeOut = path.resolve(smokeOut);
    fs.mkdirSync(path.dirname(resolvedSmokeOut), { recursive: true });
    fs.writeFileSync(resolvedSmokeOut, JSON.stringify(smokeReceipt, null, 2), "utf8");
    setImmediate(() => app.quit());
    return;
  }

  app.on("activate", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", (event) => {
  if (forceConfirmedQuit || isAutomatedSmokeMode()) {
    isQuittingApp = true;
    void startHostDisposalOnce();
    return;
  }

  const counts = collectActiveWorkloadCounts();
  if (
    counts.activeSessionsCount + counts.activeTerminalsCount > 0 &&
    mainWindow &&
    !mainWindow.isDestroyed()
  ) {
    event.preventDefault();
    isQuittingApp = false;
    promptRendererCloseGuard(counts);
    return;
  }

  isQuittingApp = true;
  void startHostDisposalOnce();
});
