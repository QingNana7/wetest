import type { UiThemeMode } from "./brand-config.js";
import type { CustomProviderApi } from "./provider-presets.js";

export type { CustomProviderApi, UiThemeMode };

export type QaThinkingLevel = "off" | "minimal" | "low" | "medium" | "high";

export type RightDrawerTab = "browser" | "terminal" | "report";

export type WorkspaceDocKind = "reports" | "cases";

export interface ProjectProfile {
  id: string;
  name: string;
  slug: string;
  rootDir: string;
  frontendUrl: string;
  apiBaseUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomProviderModelItem {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
}

export interface CustomProviderConfig {
  providerId: string;
  displayName: string;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  contextWindow?: number;
  presetId?: string;
  api?: CustomProviderApi;
  models?: CustomProviderModelItem[];
  headers?: Record<string, string>;
  /** Optional explicit flag when user clears a previously saved API key on edit */
  clearApiKey?: boolean;
}

export interface ProviderDiscoverRequest {
  providerId?: string;
  presetId?: string;
  baseUrl: string;
  apiKey?: string;
  api: CustomProviderApi;
  headers?: Record<string, string>;
}

export interface DiscoveredModelItem {
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  source?: "live" | "catalog";
}

export interface ProviderDiscoverResult {
  ok: boolean;
  source?: "live" | "catalog";
  models: DiscoveredModelItem[];
  resolvedBaseUrl?: string;
  message?: string;
  status?: number;
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface HarnessSettings {
  theme?: UiThemeMode;
  selectedProvider?: string;
  selectedModelId?: string;
  thinkingLevel: QaThinkingLevel;
  customProviders: CustomProviderConfig[];
  migratedBuiltinProviders?: string[];
  communitySkillPaths: string[];
  communityPackages: string[];
  preferredBrowserChannel: "auto" | "msedge" | "chrome" | "chromium";
}

export interface SessionSummary {
  id: string;
  filePath: string;
  projectId: string;
  title: string;
  updatedAt: string;
  messageCount: number;
  modelLabel?: string;
  isStreaming: boolean;
}

export type UiToolBadgeTone = "neutral" | "brand" | "pass" | "warn" | "fail";

export interface UiToolBadge {
  label: string;
  tone: UiToolBadgeTone;
}

export interface UiToolCard {
  toolCallId: string;
  toolName: string;
  status: "running" | "done" | "blocked" | "error" | "aborted";
  summary: string;
  argsPreview: string;
  resultPreview?: string;
  reportFilePath?: string;
  badges?: UiToolBadge[];
  durationMs?: number;
  startedAt: string;
  completedAt?: string;
}

export type UiWorkStep =
  | { id: string; kind: "thinking"; text: string; isStreaming?: boolean }
  | { id: string; kind: "commentary"; text: string; timestamp?: string }
  | { id: string; kind: "tool"; card: UiToolCard };

export interface ComposerAttachment {
  id: string;
  name: string;
  kind: "image" | "file";
  mimeType: string;
  sizeBytes: number;
  workspaceRelPath: string;
  previewDataUrl?: string;
}

export interface ComposerPasteFileInput {
  name?: string;
  mimeType?: string;
  dataBase64: string;
}

export interface UiMessageAttachment {
  name: string;
  kind: "image" | "file";
  mimeType: string;
  workspaceRelPath: string;
  previewDataUrl?: string;
}

export interface QueuedPromptItem {
  id: string;
  text: string;
  rawInputText: string;
  selectedSkill?: string | null;
  attachments?: ComposerAttachment[];
  createdAt: number;
  promoted?: boolean;
}

export interface QueuedPromptEditDraft {
  rawInputText: string;
  selectedSkill?: string | null;
  attachments?: ComposerAttachment[];
}

export interface UiChatMessage {
  id: string;
  /** Underlying SessionManager entry id when backed by a persisted entry */
  entryId?: string;
  /** For assistant messages: entryId of the user message that initiated this turn */
  ownerUserEntryId?: string;
  /** Clean user prompt text of the owning user turn (used for retry / retract-to-composer) */
  ownerUserText?: string;
  role: "user" | "assistant" | "system";
  text: string;
  attachments?: UiMessageAttachment[];
  thinkingText?: string;
  toolCards?: UiToolCard[];
  /** Unified chronological work process timeline (thinking + intermediate commentary + tools) */
  workSteps?: UiWorkStep[];
  workStartedAt?: string;
  workEndedAt?: string;
  workDurationMs?: number;
  timestamp: string;
  isError?: boolean;
  isAborted?: boolean;
  errorMessage?: string;
  /** 1-based active branch revision index (when edited/branched) */
  activeRevision?: number;
  /** Total sibling branch revisions at this conversation point */
  revisionCount?: number;
  /** Ordered entryIds for `< 1 / N >` branch navigation */
  siblingEntryIds?: string[];
}

export interface ContextUsageInfo {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

export interface SessionBillingStats {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface ActiveSessionView {
  sessionId: string;
  sessionFile: string;
  projectId: string;
  title: string;
  messages: UiChatMessage[];
  isStreaming: boolean;
  isCompacting: boolean;
  liveThinking: string;
  liveText: string;
  liveThinkingStreaming?: boolean;
  liveHasToolCall?: boolean;
  liveToolCards: UiToolCard[];
  queuedPrompts: QueuedPromptItem[];
  queuedSteering: string[];
  queuedFollowUp: string[];
  contextUsage?: ContextUsageInfo;
  sessionStats?: SessionBillingStats;
  extensionStatuses: Record<string, string>;
  activeModelLabel: string;
  thinkingLevel: QaThinkingLevel;
  lastError?: string;
}

export interface ProviderAuthItem {
  providerId: string;
  configured: boolean;
  source?: string;
  modelCount: number;
}

export interface ModelCatalogOption {
  provider: string;
  modelId: string;
  name: string;
  reasoning: boolean;
  contextWindow: number;
  configured: boolean;
}

export interface ModelCatalogState {
  providers: ProviderAuthItem[];
  models: ModelCatalogOption[];
  selectedProvider?: string;
  selectedModelId?: string;
  thinkingLevel: QaThinkingLevel;
  customProviders: CustomProviderConfig[];
  communitySkillPaths: string[];
  communityPackages: string[];
  preferredBrowserChannel: "auto" | "msedge" | "chrome" | "chromium";
}

export type SkillSourceKind = "builtin" | "local-dir" | "package";

export interface SkillItem {
  name: string;
  description: string;
  source: string;
  sourceKind?: SkillSourceKind;
  sourceLabel?: string;
  sourceHint?: string;
  isPromptTemplate?: boolean;
  filePath: string;
}

export interface ReportFileSummary {
  name: string;
  filePath: string;
  updatedAt: string;
  sizeBytes: number;
}

// ============================================================================
// Right-Drawer API & Test Waterfall Inspector (Read-only Evidence Receipts)
// ============================================================================

export type WaterfallTone = "pass" | "warn" | "fail";

export interface WaterfallHttpSummary {
  id: string;
  filePath: string;
  capturedAt: string;
  method: string;
  url: string;
  routePath: string;
  queryString: string;
  concurrency: number;
  totalDurationMs: number;
  autoInjectedCookieCount: number;
  responseSizeBytes: number;
  status?: number;
  statusLabel: string;
  tone: WaterfallTone;
}

export interface WaterfallRunSummary {
  runId: string;
  filePath: string;
  timestamp: string;
  durationMs: number;
  track: string;
  counts: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
  };
  snapshotMutated: boolean;
  usedLiveCdpBrowser: boolean;
  usedSavedAuthState: boolean;
  hasRunnerError: boolean;
}

export interface WaterfallIndexPayload {
  projectId: string;
  httpRequests: WaterfallHttpSummary[];
  suiteRuns: WaterfallRunSummary[];
}

export interface HttpEvidenceMultipartFileMeta {
  field: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  source: string;
}

export interface HttpEvidenceSlotResponse {
  slot: number;
  durationMs: number;
  status?: number;
  statusText?: string;
  redirected?: boolean;
  finalUrl?: string;
  headers?: Record<string, string>;
  bodyByteLength?: number;
  body?: unknown;
  errorKind?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface HttpEvidenceReceiptDetail {
  capturedAt: string;
  request: {
    method: string;
    url: string;
    concurrency: number;
    timeoutMs?: number;
    followRedirects?: boolean;
    autoInjectedCookieCount?: number;
    headers?: Record<string, string>;
    body?: unknown;
    multipart?: {
      fields?: Record<string, unknown>;
      files?: HttpEvidenceMultipartFileMeta[];
    };
  };
  totalDurationMs: number;
  responses: HttpEvidenceSlotResponse[];
}

export interface RunEvidenceSnapshotDiff {
  mutated: boolean;
  added: string[];
  modified: string[];
  deleted: string[];
  scannedFiles: number;
  truncated: boolean;
}

export interface RunEvidenceCaseItem {
  track: "api" | "e2e";
  file: string;
  title: string;
  fullTitle: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  error?: string;
  screenshots?: string[];
}

export interface RunEvidenceReceiptDetail {
  runId: string;
  timestamp: string;
  durationMs: number;
  track: string;
  filter?: {
    file?: string;
    caseIds?: string[];
    grep?: string;
  };
  counts: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
  };
  badges?: UiToolBadge[];
  usedLiveCdpBrowser?: boolean;
  usedSavedAuthState?: boolean;
  targetSnapshotDiff?: RunEvidenceSnapshotDiff;
  runnerErrors?: string[];
  cases: RunEvidenceCaseItem[];
}

export type WaterfallReceiptPayload =
  | { kind: "http"; filePath: string; receipt: HttpEvidenceReceiptDetail }
  | { kind: "run"; filePath: string; receipt: RunEvidenceReceiptDetail };

export interface ExtensionDialogRequest {
  requestId: string;
  sessionId: string;
  kind: "select" | "confirm" | "input";
  title: string;
  message?: string;
  placeholder?: string;
  options?: string[];
}

export interface ExtensionDialogResponse {
  requestId: string;
  cancelled: boolean;
  value?: string | boolean;
}

export interface ToastNotice {
  id: string;
  level: "info" | "warning" | "error";
  message: string;
}

export interface DrawerAutoOpenEvent {
  tab: RightDrawerTab;
  reason: string;
  reportFilePath?: string;
}

export interface WindowPlatformInfo {
  platform: string;
  isMaximized: boolean;
  theme: UiThemeMode;
  appVersion: string;
}

export interface CloseGuardPromptPayload {
  activeSessionsCount: number;
  activeTerminalsCount: number;
}

// ============================================================================
// Milestone 2: Right-Drawer Controlled Browser (CDP Hub) & Human Terminal
// ============================================================================

export interface BrowserDiagnosticEntry {
  id: string;
  kind: "console" | "pageerror" | "network";
  level: "log" | "info" | "warning" | "error";
  text: string;
  url?: string;
  status?: number;
  timestamp: string;
  evidencePath?: string;
}

export type BrowserViewportMode = "fit" | "desktop";

export interface BrowserLoadError {
  url: string;
  code: string;
  message: string;
}

export interface BrowserStageState {
  projectId: string;
  running: boolean;
  isLoading: boolean;
  loadError: BrowserLoadError | null;
  channelLabel: string;
  cdpEndpoint?: string;
  activeTargetId?: string;
  currentUrl: string;
  pageTitle: string;
  canGoBack: boolean;
  canGoForward: boolean;
  viewportMode: BrowserViewportMode;
  viewportWidth: number;
  viewportHeight: number;
  visualPacing: boolean;
  hasSavedAuth: boolean;
  savedAuthPath?: string;
  savedAuthUpdatedAt?: string;
  consoleErrorCount: number;
  networkErrorCount: number;
  diagnostics: BrowserDiagnosticEntry[];
  lastScreencastFrame?: BrowserScreencastFrame | null;
  lastError?: string;
}

export interface BrowserScreencastFrame {
  projectId: string;
  targetId: string;
  dataBase64: string;
  deviceWidth: number;
  deviceHeight: number;
  timestamp: number;
}

export interface BrowserAgentActionEvent {
  id: string;
  projectId: string;
  targetId: string;
  kind: "click" | "focus" | "input" | "select";
  x: number;
  y: number;
  rect: {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  viewportWidth: number;
  viewportHeight: number;
  label: string;
  timestamp: number;
}

export interface BrowserMouseInput {
  projectId: string;
  type: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel";
  x: number;
  y: number;
  button?: "left" | "middle" | "right" | "none";
  clickCount?: number;
  deltaX?: number;
  deltaY?: number;
  modifiers?: number;
}

export interface BrowserKeyInput {
  projectId: string;
  type: "keyDown" | "keyUp" | "insertText";
  key?: string;
  code?: string;
  text?: string;
  windowsVirtualKeyCode?: number;
  modifiers?: number;
}

export interface TerminalShellOption {
  id: string;
  label: string;
  executable: string;
  args: string[];
}

export interface TerminalSessionState {
  projectId: string;
  terminalId: string;
  title: string;
  running: boolean;
  hasActiveSubprocess?: boolean;
  lastCommand?: string;
  pid?: number;
  cwd: string;
  shellId: string;
  shellLabel: string;
  availableShells: TerminalShellOption[];
  exitCode?: number | null;
  bufferedOutput: TerminalOutputChunk[];
}

export interface TerminalOutputChunk {
  projectId: string;
  terminalId: string;
  seq: number;
  stream: "stdout" | "stderr" | "system";
  data: string;
  timestamp: string;
}

export interface QaDesktopApi {
  // Window & Platform Controls
  getWindowInfo(): Promise<WindowPlatformInfo>;
  saveTheme(theme: UiThemeMode): Promise<UiThemeMode>;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<boolean>;
  closeWindow(): Promise<void>;
  confirmForceCloseWindow(): Promise<void>;
  cancelCloseWindow(): Promise<void>;
  onWindowMaximizedChanged(cb: (isMaximized: boolean) => void): () => void;
  onCloseGuardPrompt(cb: (payload: CloseGuardPromptPayload) => void): () => void;

  // Projects
  listProjects(): Promise<{ projects: ProjectProfile[]; activeProjectId: string | null }>;
  pickDirectory(): Promise<string | null>;
  saveProject(input: {
    id?: string;
    name: string;
    rootDir: string;
    frontendUrl: string;
    apiBaseUrl: string;
  }): Promise<{ projects: ProjectProfile[]; activeProjectId: string }>;
  selectProject(projectId: string): Promise<ActiveSessionView>;
  deleteProject(projectId: string): Promise<{ projects: ProjectProfile[]; activeProjectId: string | null }>;

  // Sessions
  listSessions(projectId: string): Promise<SessionSummary[]>;
  listAllSessionsByProject(): Promise<Record<string, SessionSummary[]>>;
  createSession(projectId: string): Promise<ActiveSessionView>;
  switchSession(projectId: string, sessionFile: string): Promise<ActiveSessionView>;
  forkSession(
    projectId: string,
    sourceSessionFile: string,
    leafEntryId: string
  ): Promise<{ sessions: SessionSummary[]; activeView: ActiveSessionView }>;
  renameSession(projectId: string, sessionFile: string, title: string): Promise<SessionSummary[]>;
  deleteSession(
    projectId: string,
    sessionFile: string
  ): Promise<{ sessions: SessionSummary[]; activeView: ActiveSessionView }>;
  getActiveSessionView(): Promise<ActiveSessionView | null>;

  // Conversation & Streaming Controls
  pickComposerFiles(): Promise<ComposerAttachment[]>;
  pasteComposerFiles(files: ComposerPasteFileInput[]): Promise<ComposerAttachment[]>;
  sendPrompt(input: {
    text: string;
    rawInputText?: string;
    selectedSkill?: string | null;
    attachments?: ComposerAttachment[];
    streamingBehavior?: "steer" | "followUp";
  }): Promise<{ ok: boolean; queued?: boolean; error?: string }>;
  reorderQueuedPrompt(
    id: string,
    direction: "up" | "down"
  ): Promise<{ ok: boolean; view?: ActiveSessionView; error?: string }>;
  removeQueuedPrompt(
    id: string
  ): Promise<{ ok: boolean; view?: ActiveSessionView; error?: string }>;
  editQueuedPrompt(
    id: string
  ): Promise<{
    ok: boolean;
    draft?: QueuedPromptEditDraft;
    view?: ActiveSessionView;
    error?: string;
  }>;
  sendQueuedPromptNow(
    id: string
  ): Promise<{ ok: boolean; view?: ActiveSessionView; error?: string }>;
  editUserMessage(input: {
    entryId: string;
    text: string;
    attachments?: UiMessageAttachment[];
  }): Promise<{ ok: boolean; error?: string }>;
  switchMessageRevision(input: {
    targetEntryId: string;
  }): Promise<{ ok: boolean; view?: ActiveSessionView; error?: string }>;
  deleteUserTurn(input: {
    entryId: string;
  }): Promise<{
    ok: boolean;
    retractedText?: string;
    view?: ActiveSessionView;
    error?: string;
  }>;
  abortRun(): Promise<void>;
  compactSession(customInstructions?: string): Promise<{ ok: boolean; summary?: string; error?: string }>;

  // Models, Credentials & Skills
  getModelCatalog(): Promise<ModelCatalogState>;
  saveProviderApiKey(providerId: string, apiKey: string): Promise<ModelCatalogState>;
  saveCustomProvider(config: CustomProviderConfig): Promise<ModelCatalogState>;
  deleteCustomProvider(providerId: string): Promise<ModelCatalogState>;
  discoverProviderModels(req: ProviderDiscoverRequest): Promise<ProviderDiscoverResult>;
  testProviderConnection(
    req: ProviderDiscoverRequest & { modelId?: string }
  ): Promise<ProviderTestResult>;
  selectModel(provider: string, modelId: string, thinkingLevel: QaThinkingLevel): Promise<ModelCatalogState>;
  saveSkillEcosystemSettings(input: {
    communitySkillPaths: string[];
    communityPackages: string[];
    preferredBrowserChannel: "auto" | "msedge" | "chrome" | "chromium";
  }): Promise<{ catalog: ModelCatalogState; skills: SkillItem[] }>;
  listSkills(): Promise<SkillItem[]>;

  // Reports, Cases & Controlled Workspace Images
  listReports(projectId: string, kind?: WorkspaceDocKind): Promise<ReportFileSummary[]>;
  readReport(filePath: string): Promise<{ filePath: string; content: string }>;
  exportReport(input: { filePath: string; format: "md" | "html" }): Promise<{ savedPath: string | null }>;
  readWorkspaceImage(input: {
    markdownFilePath: string;
    imageSrc: string;
  }): Promise<{ ok: boolean; dataUrl?: string; name?: string; reason?: string }>;

  // Read-Only HTTP Waterfall & Test Suite Evidence Inspector
  listWaterfallIndex(projectId: string): Promise<WaterfallIndexPayload>;
  readWaterfallReceipt(input: {
    projectId: string;
    filePath: string;
  }): Promise<WaterfallReceiptPayload>;
  readEvidenceImage(input: {
    projectId: string;
    receiptFilePath: string;
    imageSrc: string;
  }): Promise<{ ok: boolean; dataUrl?: string; name?: string; reason?: string }>;

  // Right-Drawer Controlled Browser Pool (isolated per projectId)
  browserGetState(projectId: string): Promise<BrowserStageState>;
  browserStart(projectId: string): Promise<BrowserStageState>;
  browserNavigate(input: { projectId: string; rawUrl: string }): Promise<{
    ok: boolean;
    normalizedUrl?: string;
    state: BrowserStageState;
    error?: string;
  }>;
  browserGoBack(projectId: string): Promise<BrowserStageState>;
  browserGoForward(projectId: string): Promise<BrowserStageState>;
  browserReload(projectId: string): Promise<BrowserStageState>;
  browserStop(projectId: string): Promise<BrowserStageState>;
  browserSetViewport(input: {
    projectId: string;
    mode: BrowserViewportMode;
    width?: number;
    height?: number;
  }): Promise<BrowserStageState>;
  browserSetPacing(input: {
    projectId: string;
    visualPacing: boolean;
  }): Promise<BrowserStageState>;
  browserSaveStorageState(projectId: string): Promise<{
    ok: boolean;
    savedPath?: string;
    cookieCount?: number;
    originCount?: number;
    state: BrowserStageState;
    error?: string;
  }>;
  browserClearDiagnostics(projectId: string): Promise<BrowserStageState>;
  browserDispatchMouse(input: BrowserMouseInput): Promise<void>;
  browserDispatchKey(input: BrowserKeyInput): Promise<void>;

  // Right-Drawer Human Color Terminal Pool (Physically hidden from AI Agent, isolated per project + terminalId)
  terminalGetState(projectId: string, terminalId?: string): Promise<TerminalSessionState>;
  terminalList(projectId: string): Promise<TerminalSessionState[]>;
  terminalCreate(input: {
    projectId: string;
    title?: string;
    shellId?: string;
    cwd?: string;
  }): Promise<TerminalSessionState>;
  terminalStart(input: {
    projectId: string;
    terminalId?: string;
    title?: string;
    shellId?: string;
    cwd?: string;
  }): Promise<TerminalSessionState>;
  terminalWrite(input: {
    projectId: string;
    terminalId?: string;
    data: string;
    echoPrompt?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  terminalRename(input: {
    projectId: string;
    terminalId: string;
    title: string;
  }): Promise<TerminalSessionState>;
  terminalInterrupt(projectId: string, terminalId?: string): Promise<TerminalSessionState>;
  terminalStop(projectId: string, terminalId?: string): Promise<TerminalSessionState>;
  terminalClose(input: {
    projectId: string;
    terminalId: string;
    force?: boolean;
  }): Promise<{ closed: boolean; busy?: boolean; state?: TerminalSessionState }>;

  // Extension UI Bridge
  respondExtensionDialog(response: ExtensionDialogResponse): Promise<void>;

  // Subscriptions
  onSessionUpdate(cb: (view: ActiveSessionView) => void): () => void;
  onSessionsListChanged(cb: (payload: { projectId: string; sessions: SessionSummary[] }) => void): () => void;
  onExtensionDialog(cb: (req: ExtensionDialogRequest) => void): () => void;
  onToast(cb: (toast: ToastNotice) => void): () => void;
  onDrawerAutoOpen(cb: (ev: DrawerAutoOpenEvent) => void): () => void;
  onBrowserState(cb: (state: BrowserStageState) => void): () => void;
  onBrowserFrame(cb: (frame: BrowserScreencastFrame) => void): () => void;
  onBrowserAgentAction(cb: (action: BrowserAgentActionEvent) => void): () => void;
  onTerminalState(cb: (state: TerminalSessionState) => void): () => void;
  onTerminalOutput(cb: (chunk: TerminalOutputChunk) => void): () => void;
}
