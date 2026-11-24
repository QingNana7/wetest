import { contextBridge, ipcRenderer } from "electron";
import type {
  ActiveSessionView,
  BrowserAgentActionEvent,
  BrowserScreencastFrame,
  BrowserStageState,
  CloseGuardPromptPayload,
  DrawerAutoOpenEvent,
  ExtensionDialogRequest,
  QaDesktopApi,
  SessionSummary,
  TerminalOutputChunk,
  TerminalSessionState,
  ToastNotice,
} from "../shared/ipc-types.js";

const api: QaDesktopApi = {
  getWindowInfo: () => ipcRenderer.invoke("window:info"),
  saveTheme: (theme) => ipcRenderer.invoke("window:set-theme", theme),
  minimizeWindow: () => ipcRenderer.invoke("window:minimize"),
  toggleMaximizeWindow: () => ipcRenderer.invoke("window:toggle-maximize"),
  closeWindow: () => ipcRenderer.invoke("window:close"),
  confirmForceCloseWindow: () => ipcRenderer.invoke("window:confirm-force-close"),
  cancelCloseWindow: () => ipcRenderer.invoke("window:cancel-close"),
  onWindowMaximizedChanged: (cb) => {
    const handler = (_ev: unknown, isMax: boolean) => cb(isMax);
    ipcRenderer.on("window:maximized", handler);
    return () => ipcRenderer.removeListener("window:maximized", handler);
  },
  onCloseGuardPrompt: (cb) => {
    const handler = (_ev: unknown, payload: CloseGuardPromptPayload) => cb(payload);
    ipcRenderer.on("window:close-guard-prompt", handler);
    return () => ipcRenderer.removeListener("window:close-guard-prompt", handler);
  },

  listProjects: () => ipcRenderer.invoke("projects:list"),
  pickDirectory: () => ipcRenderer.invoke("projects:pick-dir"),
  saveProject: (input) => ipcRenderer.invoke("projects:save", input),
  selectProject: (projectId) => ipcRenderer.invoke("projects:select", projectId),
  deleteProject: (projectId) => ipcRenderer.invoke("projects:delete", projectId),

  listSessions: (projectId) => ipcRenderer.invoke("sessions:list", projectId),
  listAllSessionsByProject: () => ipcRenderer.invoke("sessions:list-all"),
  createSession: (projectId) => ipcRenderer.invoke("sessions:create", projectId),
  switchSession: (projectId, sessionFile) =>
    ipcRenderer.invoke("sessions:switch", projectId, sessionFile),
  forkSession: (projectId, sourceSessionFile, leafEntryId) =>
    ipcRenderer.invoke("sessions:fork", projectId, sourceSessionFile, leafEntryId),
  renameSession: (projectId, sessionFile, title) =>
    ipcRenderer.invoke("sessions:rename", projectId, sessionFile, title),
  deleteSession: (projectId, sessionFile) =>
    ipcRenderer.invoke("sessions:delete", projectId, sessionFile),
  getActiveSessionView: () => ipcRenderer.invoke("sessions:active-view"),

  pickComposerFiles: () => ipcRenderer.invoke("composer:pick-files"),
  pasteComposerFiles: (files) => ipcRenderer.invoke("composer:paste-files", files),
  sendPrompt: (input) => ipcRenderer.invoke("chat:send", input),
  reorderQueuedPrompt: (id, direction) =>
    ipcRenderer.invoke("chat:queue-reorder", id, direction),
  removeQueuedPrompt: (id) => ipcRenderer.invoke("chat:queue-remove", id),
  editQueuedPrompt: (id) => ipcRenderer.invoke("chat:queue-edit", id),
  sendQueuedPromptNow: (id) => ipcRenderer.invoke("chat:queue-send-now", id),
  editUserMessage: (input) => ipcRenderer.invoke("chat:edit-message", input),
  switchMessageRevision: (input) => ipcRenderer.invoke("chat:switch-revision", input),
  deleteUserTurn: (input) => ipcRenderer.invoke("chat:delete-turn", input),
  abortRun: () => ipcRenderer.invoke("chat:abort"),
  compactSession: (customInstructions) => ipcRenderer.invoke("chat:compact", customInstructions),

  getModelCatalog: () => ipcRenderer.invoke("models:catalog"),
  saveProviderApiKey: (providerId, apiKey) =>
    ipcRenderer.invoke("models:save-key", providerId, apiKey),
  saveCustomProvider: (config) => ipcRenderer.invoke("models:save-custom", config),
  deleteCustomProvider: (providerId) =>
    ipcRenderer.invoke("models:deleteCustomProvider", providerId),
  discoverProviderModels: (req) => ipcRenderer.invoke("models:discover", req),
  testProviderConnection: (req) => ipcRenderer.invoke("models:testConnection", req),
  selectModel: (provider, modelId, thinkingLevel) =>
    ipcRenderer.invoke("models:select", provider, modelId, thinkingLevel),
  saveSkillEcosystemSettings: (input) => ipcRenderer.invoke("ecosystem:save", input),
  listSkills: () => ipcRenderer.invoke("skills:list"),

  listReports: (projectId, kind) => ipcRenderer.invoke("reports:list", projectId, kind),
  readReport: (filePath) => ipcRenderer.invoke("reports:read", filePath),
  exportReport: (input) => ipcRenderer.invoke("reports:export", input),
  readWorkspaceImage: (input) => ipcRenderer.invoke("reports:read-image", input),

  listWaterfallIndex: (projectId) =>
    ipcRenderer.invoke("evidence:waterfall-index", projectId),
  readWaterfallReceipt: (input) =>
    ipcRenderer.invoke("evidence:waterfall-receipt", input),
  readEvidenceImage: (input) =>
    ipcRenderer.invoke("evidence:read-image", input),

  browserGetState: (projectId) => ipcRenderer.invoke("browser:state", projectId),
  browserStart: (projectId) => ipcRenderer.invoke("browser:start", projectId),
  browserNavigate: (input) => ipcRenderer.invoke("browser:navigate", input),
  browserGoBack: (projectId) => ipcRenderer.invoke("browser:back", projectId),
  browserGoForward: (projectId) => ipcRenderer.invoke("browser:forward", projectId),
  browserReload: (projectId) => ipcRenderer.invoke("browser:reload", projectId),
  browserStop: (projectId) => ipcRenderer.invoke("browser:stop", projectId),
  browserSetViewport: (input) => ipcRenderer.invoke("browser:set-viewport", input),
  browserSetPacing: (input) => ipcRenderer.invoke("browser:set-pacing", input),
  browserSaveStorageState: (projectId) => ipcRenderer.invoke("browser:save-auth", projectId),
  browserClearDiagnostics: (projectId) =>
    ipcRenderer.invoke("browser:clear-diagnostics", projectId),
  browserDispatchMouse: (input) => ipcRenderer.invoke("browser:mouse", input),
  browserDispatchKey: (input) => ipcRenderer.invoke("browser:key", input),

  terminalGetState: (projectId, terminalId) =>
    ipcRenderer.invoke("terminal:state", projectId, terminalId),
  terminalList: (projectId) => ipcRenderer.invoke("terminal:list", projectId),
  terminalCreate: (input) => ipcRenderer.invoke("terminal:create", input),
  terminalStart: (input) => ipcRenderer.invoke("terminal:start", input),
  terminalWrite: (input) => ipcRenderer.invoke("terminal:write", input),
  terminalRename: (input) => ipcRenderer.invoke("terminal:rename", input),
  terminalInterrupt: (projectId, terminalId) =>
    ipcRenderer.invoke("terminal:interrupt", projectId, terminalId),
  terminalStop: (projectId, terminalId) =>
    ipcRenderer.invoke("terminal:stop", projectId, terminalId),
  terminalClose: (input) => ipcRenderer.invoke("terminal:close", input),

  respondExtensionDialog: (res) => ipcRenderer.invoke("extension:dialog-respond", res),

  onSessionUpdate: (cb) => {
    const handler = (_ev: unknown, view: ActiveSessionView) => cb(view);
    ipcRenderer.on("session:updated", handler);
    return () => ipcRenderer.removeListener("session:updated", handler);
  },
  onSessionsListChanged: (cb) => {
    const handler = (
      _ev: unknown,
      payload: { projectId: string; sessions: SessionSummary[] }
    ) => cb(payload);
    ipcRenderer.on("sessions:list-changed", handler);
    return () => ipcRenderer.removeListener("sessions:list-changed", handler);
  },
  onExtensionDialog: (cb) => {
    const handler = (_ev: unknown, req: ExtensionDialogRequest) => cb(req);
    ipcRenderer.on("extension:dialog", handler);
    return () => ipcRenderer.removeListener("extension:dialog", handler);
  },
  onToast: (cb) => {
    const handler = (_ev: unknown, toast: ToastNotice) => cb(toast);
    ipcRenderer.on("app:toast", handler);
    return () => ipcRenderer.removeListener("app:toast", handler);
  },
  onDrawerAutoOpen: (cb) => {
    const handler = (_ev: unknown, ev: DrawerAutoOpenEvent) => cb(ev);
    ipcRenderer.on("drawer:auto-open", handler);
    return () => ipcRenderer.removeListener("drawer:auto-open", handler);
  },
  onBrowserState: (cb) => {
    const handler = (_ev: unknown, state: BrowserStageState) => cb(state);
    ipcRenderer.on("browser:state-changed", handler);
    return () => ipcRenderer.removeListener("browser:state-changed", handler);
  },
  onBrowserFrame: (cb) => {
    const handler = (_ev: unknown, frame: BrowserScreencastFrame) => cb(frame);
    ipcRenderer.on("browser:frame", handler);
    return () => ipcRenderer.removeListener("browser:frame", handler);
  },
  onBrowserAgentAction: (cb) => {
    const handler = (_ev: unknown, action: BrowserAgentActionEvent) => cb(action);
    ipcRenderer.on("browser:agent-action", handler);
    return () => ipcRenderer.removeListener("browser:agent-action", handler);
  },
  onTerminalState: (cb) => {
    const handler = (_ev: unknown, state: TerminalSessionState) => cb(state);
    ipcRenderer.on("terminal:state-changed", handler);
    return () => ipcRenderer.removeListener("terminal:state-changed", handler);
  },
  onTerminalOutput: (cb) => {
    const handler = (_ev: unknown, chunk: TerminalOutputChunk) => cb(chunk);
    ipcRenderer.on("terminal:output", handler);
    return () => ipcRenderer.removeListener("terminal:output", handler);
  },
};

contextBridge.exposeInMainWorld("qaDesktop", api);
