import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import type {
  CustomProviderConfig,
  ExtensionDialogResponse,
  QaThinkingLevel,
} from "../shared/ipc-types.js";
import { ConfigStore } from "./config-store.js";
import { PiSessionHost } from "./pi-session-host.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Matches `--gray-900` dark primary surface in `src/renderer/styles/tokens.css` */
const LAUNCH_BG_COLOR = "#181818";

let mainWindow: BrowserWindow | null = null;
let configStore: ConfigStore;
let sessionHost: PiSessionHost;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderStandaloneReportHtml(title: string, markdown: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — Pi QA Harness 测试报告</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; max-width: 960px; margin: 40px auto; padding: 0 24px; color: #18181b; line-height: 1.65; background: #fafafa; }
    .card { background: #ffffff; border: 1px solid #e4e4e7; border-radius: 12px; padding: 32px; }
    pre { background: #181818; color: #f4f4f5; padding: 16px; border-radius: 8px; overflow-x: auto; font-size: 13px; white-space: pre-wrap; }
    h1 { margin-top: 0; font-size: 22px; border-bottom: 1px solid #e4e4e7; padding-bottom: 12px; }
    .meta { color: #71717a; font-size: 12px; margin-bottom: 20px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <div class="meta">由 Pi QA Harness 导出 · ${new Date().toLocaleString()}</div>
    <pre>${escapeHtml(markdown)}</pre>
  </div>
</body>
</html>`;
}

function broadcastToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function createWindow(): Promise<void> {
  const isMac = process.platform === "darwin";

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: "Pi QA Harness",
    // macOS uses hiddenInset for native traffic lights; Windows/Linux uses frameless
    // so custom WindowControls never collide with a duplicate native titlebar.
    frame: isMac,
    titleBarStyle: isMac ? "hiddenInset" : undefined,
    trafficLightPosition: isMac ? { x: 15, y: 15 } : undefined,
    backgroundColor: LAUNCH_BG_COLOR,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on("maximize", () => broadcastToRenderer("window:maximized", true));
  mainWindow.on("unmaximize", () => broadcastToRenderer("window:maximized", false));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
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
  }));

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
      const view = await sessionHost.ensureActiveSessionView(project.id);
      broadcastToRenderer("session:updated", view);
      return { projects: registry.projects, activeProjectId: project.id };
    }
  );

  ipcMain.handle("projects:select", async (_ev, projectId: string) => {
    const project = configStore.setActiveProject(projectId);
    return sessionHost.ensureActiveSessionView(project.id);
  });

  ipcMain.handle("projects:delete", async (_ev, projectId: string) => {
    const reg = configStore.deleteProject(projectId);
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

  ipcMain.handle(
    "chat:send",
    async (_ev, input: { text: string; streamingBehavior?: "steer" | "followUp" }) => {
      return sessionHost.sendPrompt(input);
    }
  );

  ipcMain.handle(
    "chat:edit-message",
    async (_ev, input: { entryId: string; text: string }) => {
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
      const skills = await sessionHost.reloadSkillEcosystem();
      const catalog = await sessionHost.getModelCatalogState();
      return { catalog, skills };
    }
  );

  ipcMain.handle("skills:list", async () => {
    return sessionHost.listDiscoveredSkills();
  });

  ipcMain.handle("reports:list", async (_ev, projectId: string) => {
    return sessionHost.listProjectReports(projectId);
  });

  ipcMain.handle("reports:read", async (_ev, filePath: string) => {
    return sessionHost.readReportContent(filePath);
  });

  ipcMain.handle(
    "reports:export",
    async (_ev, input: { filePath: string; format: "md" | "html" }) => {
      if (!mainWindow) return { savedPath: null };
      const { content } = sessionHost.readReportContent(input.filePath);
      const baseName = path.basename(input.filePath, path.extname(input.filePath));
      const defaultName = `${baseName}.${input.format}`;

      const res = await dialog.showSaveDialog(mainWindow, {
        title: `导出测试报告 (.${input.format})`,
        defaultPath: defaultName,
        filters: [
          input.format === "html"
            ? { name: "HTML Report", extensions: ["html"] }
            : { name: "Markdown Report", extensions: ["md"] },
        ],
      });

      if (res.canceled || !res.filePath) {
        return { savedPath: null };
      }

      const outContent =
        input.format === "html" ? renderStandaloneReportHtml(baseName, content) : content;
      fs.writeFileSync(res.filePath, outContent, "utf-8");
      return { savedPath: res.filePath };
    }
  );

  ipcMain.handle("extension:dialog-respond", async (_ev, res: ExtensionDialogResponse) => {
    sessionHost.respondExtensionDialog(res);
  });
}

app.whenReady().then(async () => {
  configStore = new ConfigStore();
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
    app.isPackaged
  );

  await sessionHost.initialize();
  registerIpcHandlers();
  await createWindow();

  app.on("activate", () => {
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

app.on("before-quit", () => {
  void sessionHost?.disposeAll();
});
