import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type BrowserContext, chromium } from "playwright";
import type {
  BrowserAgentActionEvent,
  BrowserDiagnosticEntry,
  BrowserKeyInput,
  BrowserLoadError,
  BrowserMouseInput,
  BrowserScreencastFrame,
  BrowserStageState,
  BrowserViewportMode,
} from "../../shared/ipc-types.js";
import { detectPreferredBrowserChannel } from "../subprocess-env.js";

export const MAX_CONSOLE_MESSAGES = 100;
export const MAX_PROJECT_BROWSERS = 3;
export const HUMAN_INPUT_SUPPRESS_WINDOW_MS = 250;
export const DEFAULT_DESKTOP_VIEWPORT = { width: 1280, height: 800 };

export type NormalizedUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

/**
 * Zero-DOM-pollution passive capture-phase event probe injected via CDP
 * `Runtime.addBinding({ name: "__piQaReportAction" })` + `Page.addScriptToEvaluateOnNewDocument`.
 * Strictly NEVER creates or mutates any DOM element, attribute, or stylesheet on `document`.
 */
const ACTION_PROBE_INIT_SCRIPT = `(() => {
  const guardSym = Symbol.for("pi.qa.actionProbeInstalled");
  if (window[guardSym]) return;
  Object.defineProperty(window, guardSym, {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });

  let lastClickTs = 0;
  let lastFocusKey = "";
  let lastFocusTs = 0;

  function shortText(s, maxLen) {
    const clean = String(s || "").replace(/\\s+/g, " ").trim();
    if (!clean) return "";
    return clean.length > maxLen ? clean.slice(0, maxLen) + "…" : clean;
  }

  function describeTarget(el) {
    if (!el || typeof el.getAttribute !== "function") return "元素";
    const aria = shortText(el.getAttribute("aria-label"), 24);
    if (aria) return aria;
    const placeholder = shortText(el.getAttribute("placeholder"), 24);
    if (placeholder) return placeholder;
    if (el.id) {
      try {
        const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        const lblTxt = shortText(lbl && lbl.textContent, 24);
        if (lblTxt) return lblTxt;
      } catch {}
    }
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "button" || tag === "a" || tag === "summary" || el.getAttribute("role") === "button") {
      const txt = shortText(el.textContent, 24);
      if (txt) return txt;
    }
    const valAttr = tag === "input" && (el.type === "submit" || el.type === "button")
      ? shortText(el.value, 24)
      : "";
    if (valAttr) return valAttr;
    const nameAttr = shortText(el.getAttribute("name"), 22);
    if (nameAttr) return nameAttr;
    const testId = shortText(el.getAttribute("data-testid"), 22);
    if (testId) return testId;
    if (el.id) return "#" + shortText(el.id, 20);
    const fallbackTxt = shortText(el.textContent, 20);
    return fallbackTxt || tag || "元素";
  }

  function sendAction(kind, el, clientX, clientY, label) {
    const bridge = window.__piQaReportAction;
    if (typeof bridge !== "function" || !el || typeof el.getBoundingClientRect !== "function") return;
    const r = el.getBoundingClientRect();
    const rect = {
      left: Math.round(r.left),
      top: Math.round(r.top),
      width: Math.max(0, Math.round(r.width)),
      height: Math.max(0, Math.round(r.height)),
    };
    const hasPoint = typeof clientX === "number" && typeof clientY === "number" && (clientX > 0 || clientY > 0);
    const x = hasPoint ? Math.round(clientX) : Math.round(r.left + r.width / 2);
    const y = hasPoint ? Math.round(clientY) : Math.round(r.top + r.height / 2);
    try {
      bridge(JSON.stringify({
        kind,
        x,
        y,
        rect,
        viewportWidth: Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1280),
        viewportHeight: Math.max(1, window.innerHeight || document.documentElement.clientHeight || 800),
        label,
      }));
    } catch {}
  }

  function resolveElement(ev) {
    const t = ev && ev.target;
    if (!t) return null;
    if (t instanceof Element) {
      return t.closest("button, a, input, select, textarea, [role='button'], [data-testid], label") || t;
    }
    return t.parentElement || null;
  }

  window.addEventListener("mousedown", (ev) => {
    const el = resolveElement(ev);
    if (!el) return;
    lastClickTs = Date.now();
    sendAction("click", el, ev.clientX, ev.clientY, "点击 · " + describeTarget(el));
  }, { capture: true, passive: true });

  window.addEventListener("click", (ev) => {
    const now = Date.now();
    if (now - lastClickTs < 220) return;
    const el = resolveElement(ev);
    if (!el) return;
    lastClickTs = now;
    sendAction("click", el, ev.clientX, ev.clientY, "点击 · " + describeTarget(el));
  }, { capture: true, passive: true });

  window.addEventListener("focusin", (ev) => {
    const el = resolveElement(ev);
    if (!el) return;
    const tag = (el.tagName || "").toLowerCase();
    if (tag !== "input" && tag !== "textarea" && tag !== "select" && !el.isContentEditable) return;
    const name = describeTarget(el);
    const now = Date.now();
    if (name === lastFocusKey && now - lastFocusTs < 150) return;
    lastFocusKey = name;
    lastFocusTs = now;
    sendAction("focus", el, 0, 0, "聚焦 · " + name);
  }, { capture: true, passive: true });

  window.addEventListener("input", (ev) => {
    const el = resolveElement(ev);
    if (!el) return;
    const isPwd = (el.type || "").toLowerCase() === "password";
    const rawVal = isPwd ? "••••••" : String(el.value ?? el.textContent ?? "");
    const preview = shortText(rawVal, 24);
    const label = preview ? '输入 · "' + preview + '"' : "清空 · " + describeTarget(el);
    sendAction("input", el, 0, 0, label);
  }, { capture: true, passive: true });

  window.addEventListener("change", (ev) => {
    const el = resolveElement(ev);
    if (!el) return;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "select") {
      const opt = el.selectedOptions && el.selectedOptions[0];
      const text = shortText((opt && opt.textContent) || el.value, 24);
      sendAction("select", el, 0, 0, "选择 · " + (text || describeTarget(el)));
    } else if (tag === "input" && (el.type === "checkbox" || el.type === "radio")) {
      sendAction("click", el, 0, 0, (el.checked ? "勾选 · " : "取消 · ") + describeTarget(el));
    }
  }, { capture: true, passive: true });
})();`;

/**
 * Pure URL normalizer distilled from PI-Desktop browser stage rules:
 * - Auto-prepends `http://` for `localhost`, loopback (`127.0.0.1`, `[::1]`), private LAN IPs,
 *   `.local` hosts, and bare `host:PORT` dev servers;
 * - Auto-prepends `https://` for bare public domain names (e.g. `example.com`);
 * - Strictly blocks non-`http(s)` schemes (`file://`, `javascript:`, `data:`, `chrome://`, etc.).
 */
export function normalizeUrl(rawInput: string): NormalizedUrlResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入要访问的页面地址" };
  }

  const fullSchemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (fullSchemeMatch) {
    const scheme = fullSchemeMatch[1].toLowerCase();
    if (scheme !== "http" && scheme !== "https") {
      return {
        ok: false,
        error: `协议安全拦截：仅支持 http:// 或 https:// 页面地址（已拦截 ${scheme}://）`,
      };
    }
    try {
      const parsed = new URL(trimmed);
      if (!parsed.hostname) {
        return { ok: false, error: `无效的 URL 主机名：${trimmed}` };
      }
      return { ok: true, url: parsed.toString() };
    } catch {
      return { ok: false, error: `URL 格式不合法：${trimmed}` };
    }
  }

  const colonSchemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/.exec(trimmed);
  if (colonSchemeMatch) {
    const prefix = colonSchemeMatch[1].toLowerCase();
    const rest = colonSchemeMatch[2];
    const isHostWithPort = /^\d+(?:[/?#].*)?$/.test(rest);
    if (!isHostWithPort) {
      return {
        ok: false,
        error: `协议安全拦截：禁止访问非 http(s) 协议 "${prefix}:"`,
      };
    }
  }

  const hostPart = trimmed.split(/[/?#]/, 1)[0] ?? "";
  const bareHost = hostPart.startsWith("[")
    ? hostPart.slice(0, hostPart.indexOf("]") + 1).toLowerCase()
    : (hostPart.split(":", 1)[0] ?? "").toLowerCase();
  const hasExplicitPort =
    hostPart.startsWith("[")
      ? /^\]:\d+$/.test(hostPart.slice(hostPart.indexOf("]")))
      : /:\d+$/.test(hostPart);

  const isLocalOrLan =
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost === "0.0.0.0" ||
    bareHost === "[::1]" ||
    /^127\.\d+\.\d+\.\d+$/.test(bareHost) ||
    /^10\.\d+\.\d+\.\d+$/.test(bareHost) ||
    /^192\.168\.\d+\.\d+$/.test(bareHost) ||
    /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(bareHost);

  const defaultScheme = isLocalOrLan || hasExplicitPort ? "http://" : "https://";
  try {
    const parsed = new URL(`${defaultScheme}${trimmed}`);
    if (!parsed.hostname) {
      return { ok: false, error: `无效的 URL 地址：${trimmed}` };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: `无法解析页面地址：${trimmed}` };
  }
}

export function describeBrowserLoadError(rawCode: string, targetUrl: string): string {
  const code = rawCode.trim();
  if (/ERR_CONNECTION_REFUSED/i.test(code)) {
    return `目标地址拒绝连接（${targetUrl}），请确认被测前后端服务已在对应端口启动监听。`;
  }
  if (/ERR_NAME_NOT_RESOLVED/i.test(code)) {
    return `无法解析域名（${targetUrl}），请检查主机名拼写或网络 DNS 配置。`;
  }
  if (/ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT/i.test(code)) {
    return `连接目标地址超时（${targetUrl}），请检查服务响应状态或防火墙设置。`;
  }
  if (/ERR_INTERNET_DISCONNECTED|ERR_ADDRESS_UNREACHABLE/i.test(code)) {
    return `网络不可达（${targetUrl}），请检查本地网络或服务绑定地址。`;
  }
  if (/ERR_CERT_|ERR_SSL_/i.test(code)) {
    return `TLS/SSL 证书握手异常（${code}）。`;
  }
  return `页面加载失败（${code}）`;
}

interface RawCdpEvent {
  sessionId?: string;
  method: string;
  params?: Record<string, unknown>;
}

class RawCdpMultiplexer {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  private readonly listeners = new Set<(ev: RawCdpEvent) => void>();

  async connect(wsUrl: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const sock = new WebSocket(wsUrl);
      const onOpen = () => {
        cleanup();
        this.ws = sock;
        sock.addEventListener("message", (ev) => {
          this.handleMessage(typeof ev.data === "string" ? ev.data : String(ev.data));
        });
        sock.addEventListener("close", () => {
          this.rejectAllPending(new Error("CDP WebSocket closed"));
          this.ws = null;
        });
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error(`Failed to connect CDP WebSocket: ${wsUrl}`));
      };
      const cleanup = () => {
        sock.removeEventListener("open", onOpen);
        sock.removeEventListener("error", onErr);
      };
      sock.addEventListener("open", onOpen);
      sock.addEventListener("error", onErr);
    });
  }

  onEvent(cb: (ev: RawCdpEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async send<T = any>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("CDP 连接尚未就绪");
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) {
      payload.sessionId = sessionId;
    }
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws!.send(JSON.stringify(payload));
    });
  }

  close(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close race
      }
      this.ws = null;
    }
    this.rejectAllPending(new Error("CDP multiplexer disposed"));
    this.listeners.clear();
  }

  private rejectAllPending(err: Error): void {
    for (const [, item] of this.pending) {
      item.reject(err);
    }
    this.pending.clear();
  }

  private handleMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        waiter.resolve(msg.result ?? {});
      }
      return;
    }
    if (typeof msg.method === "string") {
      const ev: RawCdpEvent = {
        sessionId: typeof msg.sessionId === "string" ? msg.sessionId : undefined,
        method: msg.method,
        params: msg.params,
      };
      for (const listener of this.listeners) {
        listener(ev);
      }
    }
  }
}

interface TrackedPageTarget {
  targetId: string;
  sessionId: string;
  mainFrameId?: string;
  url: string;
  title: string;
  isLoading: boolean;
  pendingNavigationUrl?: string;
  loadError: BrowserLoadError | null;
  canGoBack: boolean;
  canGoForward: boolean;
  screencastActive: boolean;
  activatedAt: number;
}

interface InflightRequestMeta {
  url: string;
  method: string;
  isMainDocument: boolean;
}

interface ProjectBrowserInstance {
  projectId: string;
  projectWorkspaceDir: string;
  defaultFrontendUrl: string;
  persistentCtx: BrowserContext | null;
  profileDir: string | null;
  cdp: RawCdpMultiplexer | null;
  cdpHttpEndpoint: string | undefined;
  channelLabel: string;
  startPromise: Promise<BrowserStageState> | null;
  startedAt: number;
  pendingChannelRestart: boolean;

  targetsById: Map<string, TrackedPageTarget>;
  targetsBySession: Map<string, TrackedPageTarget>;
  attachingTargets: Set<string>;
  inflightRequests: Map<string, InflightRequestMeta>;
  authInitScriptIdsBySession: Map<string, string[]>;
  activeAuthOrigins: Array<{
    origin: string;
    localStorage?: Array<{ name: string; value: string }>;
  }>;
  activeTargetId: string | undefined;

  /** Same-project session-to-tab affinity (`sessionFile` -> `targetId`) */
  sessionTargetMap: Map<string, string>;
  currentExecutingSessionFile?: string;
  lastAgentVisitedUrl?: string;
  lastHumanInputAt: number;

  viewportMode: BrowserViewportMode;
  viewportWidth: number;
  viewportHeight: number;
  lastScreencastFrame: BrowserScreencastFrame | null;

  diagnostics: BrowserDiagnosticEntry[];
  consoleErrorCount: number;
  networkErrorCount: number;
  recentConsoleDedup: { key: string; ts: number } | null;
  recentNetworkDedup: Map<string, number>;
  lastError: string | undefined;
}

export interface BrowserCdpHubCallbacks {
  onStateChanged: (state: BrowserStageState) => void;
  onScreencastFrame: (frame: BrowserScreencastFrame) => void;
  onAgentAction?: (action: BrowserAgentActionEvent) => void;
}

function isInternalBrowserSchemeUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  const u = rawUrl.toLowerCase();
  return (
    u.startsWith("chrome-error://") ||
    u.startsWith("devtools://") ||
    u.startsWith("chrome://") ||
    u.startsWith("edge://") ||
    u.startsWith("chrome-extension://")
  );
}

function isTrackablePageTarget(info: { type?: string; url?: string }): boolean {
  if (info.type !== "page") return false;
  const u = (info.url ?? "").toLowerCase();
  if (
    u.startsWith("devtools://") ||
    u.startsWith("chrome://") ||
    u.startsWith("edge://") ||
    u.startsWith("chrome-extension://")
  ) {
    return false;
  }
  return true;
}

export class BrowserCdpHub {
  private readonly instances = new Map<string, ProjectBrowserInstance>();
  private fallbackWorkspaceDir: string;
  private preferredChannelSetting: "auto" | "msedge" | "chrome" | "chromium" = "auto";
  private visualPacing = true;
  private isProjectStreamingFn: (projectId: string) => boolean = () => false;

  constructor(
    initialProjectWorkspaceDir: string,
    private readonly callbacks: BrowserCdpHubCallbacks
  ) {
    this.fallbackWorkspaceDir = path.resolve(initialProjectWorkspaceDir);
  }

  setProjectStreamingChecker(checker: (projectId: string) => boolean): void {
    this.isProjectStreamingFn = checker;
  }

  private isProjectStreaming(projectId: string): boolean {
    try {
      return Boolean(this.isProjectStreamingFn(projectId));
    } catch {
      return false;
    }
  }

  getVisualPacing(): boolean {
    return this.visualPacing;
  }

  setVisualPacing(enabled: boolean, projectId = "_unbound"): BrowserStageState {
    this.visualPacing = Boolean(enabled);
    for (const inst of this.instances.values()) {
      this.emitState(inst);
    }
    return this.getState(projectId);
  }

  private getOrCreateInstance(projectId = "_unbound"): ProjectBrowserInstance {
    const key = projectId || "_unbound";
    let inst = this.instances.get(key);
    if (!inst) {
      inst = {
        projectId: key,
        projectWorkspaceDir: this.fallbackWorkspaceDir,
        defaultFrontendUrl: "",
        persistentCtx: null,
        profileDir: null,
        cdp: null,
        cdpHttpEndpoint: undefined,
        channelLabel: "未启动",
        startPromise: null,
        startedAt: 0,
        pendingChannelRestart: false,
        targetsById: new Map(),
        targetsBySession: new Map(),
        attachingTargets: new Set(),
        inflightRequests: new Map(),
        authInitScriptIdsBySession: new Map(),
        activeAuthOrigins: [],
        activeTargetId: undefined,
        sessionTargetMap: new Map(),
        lastAgentVisitedUrl: undefined,
        lastHumanInputAt: 0,
        viewportMode: "fit",
        viewportWidth: DEFAULT_DESKTOP_VIEWPORT.width,
        viewportHeight: DEFAULT_DESKTOP_VIEWPORT.height,
        lastScreencastFrame: null,
        diagnostics: [],
        consoleErrorCount: 0,
        networkErrorCount: 0,
        recentConsoleDedup: null,
        recentNetworkDedup: new Map(),
        lastError: undefined,
      };
      this.instances.set(key, inst);
    }
    return inst;
  }

  getStorageStatePath(projectId = "_unbound"): string {
    const inst = this.getOrCreateInstance(projectId);
    return path.join(inst.projectWorkspaceDir, "evidence", "auth", "storageState.json");
  }

  private getDiagnosticsEvidencePath(inst: ProjectBrowserInstance): string {
    const dir = path.join(inst.projectWorkspaceDir, "evidence", "browser");
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "browser-diagnostics.jsonl");
  }

  getCdpHttpEndpoint(projectId = "_unbound"): string | undefined {
    return this.instances.get(projectId || "_unbound")?.cdpHttpEndpoint;
  }

  getRunningProjectIds(): string[] {
    const running: string[] = [];
    for (const [pid, inst] of this.instances.entries()) {
      if (inst.persistentCtx && inst.cdpHttpEndpoint) {
        running.push(pid);
      }
    }
    return running;
  }

  /**
   * Registers or updates a project's workspace metadata lazily (0 browser processes spawned).
   * Unlike single-instance mode, switching projects NEVER closes tabs, clears cookies, or wipes
   * another project's live DOM / frames.
   */
  async configureProject(opts: {
    projectId: string;
    projectWorkspaceDir: string;
    frontendUrl?: string;
    preferredBrowserChannel?: "auto" | "msedge" | "chrome" | "chromium";
  }): Promise<BrowserStageState> {
    const inst = this.getOrCreateInstance(opts.projectId);
    inst.projectWorkspaceDir = path.resolve(opts.projectWorkspaceDir);
    if (opts.frontendUrl !== undefined) {
      inst.defaultFrontendUrl = opts.frontendUrl.trim();
    }

    if (
      opts.preferredBrowserChannel &&
      opts.preferredBrowserChannel !== this.preferredChannelSetting
    ) {
      await this.setPreferredBrowserChannel(opts.preferredBrowserChannel);
    }

    this.emitState(inst);
    return this.serializeState(inst);
  }

  async configureContext(opts: {
    projectId?: string;
    projectWorkspaceDir: string;
    frontendUrl?: string;
    preferredBrowserChannel?: "auto" | "msedge" | "chrome" | "chromium";
  }): Promise<BrowserStageState> {
    return this.configureProject({
      projectId: opts.projectId ?? "_unbound",
      projectWorkspaceDir: opts.projectWorkspaceDir,
      frontendUrl: opts.frontendUrl,
      preferredBrowserChannel: opts.preferredBrowserChannel,
    });
  }

  async setPreferredBrowserChannel(
    channel: "auto" | "msedge" | "chrome" | "chromium"
  ): Promise<void> {
    if (channel === this.preferredChannelSetting) return;
    this.preferredChannelSetting = channel;

    for (const inst of this.instances.values()) {
      if (!inst.persistentCtx) continue;
      if (this.isProjectStreaming(inst.projectId)) {
        inst.pendingChannelRestart = true;
      } else {
        await this.stopInstance(inst);
        await this.ensureStarted(inst.projectId).catch(() => undefined);
      }
    }
  }

  async notifyProjectAgentSettled(projectId: string): Promise<void> {
    const inst = this.instances.get(projectId || "_unbound");
    if (!inst || !inst.pendingChannelRestart) return;
    if (this.isProjectStreaming(inst.projectId)) return;
    inst.pendingChannelRestart = false;
    if (inst.persistentCtx) {
      await this.stopInstance(inst);
      await this.ensureStarted(inst.projectId).catch(() => undefined);
    }
  }

  /**
   * Binds `mcp__playwright__*` tool execution to `sessionFile` so tabs opened or navigated
   * by this session maintain affinity when switching between sessions of the same project.
   */
  async beginAgentBrowserTool(projectId: string, sessionFile: string): Promise<void> {
    const inst = this.getOrCreateInstance(projectId);
    const normSession = path.resolve(sessionFile);
    inst.currentExecutingSessionFile = normSession;

    if (!inst.persistentCtx) return;
    const mappedTargetId = inst.sessionTargetMap.get(normSession);
    if (mappedTargetId && inst.targetsById.has(mappedTargetId)) {
      if (inst.activeTargetId !== mappedTargetId) {
        await this.switchActiveTarget(inst, mappedTargetId);
      }
      return;
    }

    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (active && this.hasValidLoadedPage(active)) {
      inst.sessionTargetMap.set(normSession, active.targetId);
    }
  }

  endAgentBrowserTool(projectId: string, sessionFile: string): void {
    const inst = this.instances.get(projectId || "_unbound");
    if (!inst) return;
    const normSession = path.resolve(sessionFile);
    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (active && this.hasValidLoadedPage(active) && !sessionFile.startsWith("__run_tests__:")) {
      inst.sessionTargetMap.set(normSession, active.targetId);
    }
    if (inst.currentExecutingSessionFile === normSession) {
      inst.currentExecutingSessionFile = undefined;
    }
  }

  /**
   * Finalizes an E2E `run_tests` or agent browser batch:
   * 1) Clears `currentExecutingSessionFile` via `endAgentBrowserTool`;
   * 2) If the host browser is still alive and all surviving tabs remain on initial `about:blank`
   *    (e.g. projects without a configured `frontendUrl`), parks the idle persistent tab onto
   *    the most recently tested valid `http(s)://` URL (or its origin if it was a logout path)
   *    and captures a fresh frame so the right drawer stays on the tested page instead of blanking out.
   */
  async finalizeAgentBrowserRun(projectId: string, sessionFile: string): Promise<void> {
    if (sessionFile) {
      this.endAgentBrowserTool(projectId, sessionFile);
    }
    const inst = this.instances.get(projectId || "_unbound");
    if (!inst || !inst.persistentCtx || !inst.cdp) {
      return;
    }

    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    const anyValidTarget = [...inst.targetsById.values()].some((t) =>
      this.hasValidLoadedPage(t)
    );
    if (this.hasValidLoadedPage(active) || anyValidTarget) {
      if (active && this.isRenderablePageTarget(active)) {
        await this.captureImmediateFrame(inst, active);
      }
      this.emitState(inst);
      return;
    }

    const candidateUrl = inst.lastAgentVisitedUrl?.trim() ?? "";
    if (!/^https?:\/\//i.test(candidateUrl)) {
      inst.lastScreencastFrame = null;
      this.emitState(inst);
      return;
    }

    let safeParkUrl = candidateUrl;
    try {
      const parsed = new URL(candidateUrl);
      if (/\/(logout|signout|sign-out|log-out)(\/|$)/i.test(parsed.pathname)) {
        safeParkUrl = parsed.origin;
      }
    } catch {
      inst.lastScreencastFrame = null;
      this.emitState(inst);
      return;
    }

    const nav = await this.navigate(inst.projectId, safeParkUrl);
    if (!nav.ok || !inst.cdp) {
      return;
    }

    const settleDeadline = Date.now() + 1500;
    while (Date.now() < settleDeadline && inst.cdp) {
      const curActive = inst.activeTargetId
        ? inst.targetsById.get(inst.activeTargetId)
        : undefined;
      if (!curActive || !curActive.isLoading) {
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }

    if (!inst.cdp) return;
    await this.captureActiveFrame(inst.projectId);
    const refreshedActive = inst.activeTargetId
      ? inst.targetsById.get(inst.activeTargetId)
      : undefined;
    if (
      refreshedActive &&
      this.hasValidLoadedPage(refreshedActive) &&
      sessionFile &&
      !sessionFile.startsWith("__run_tests__:")
    ) {
      inst.sessionTargetMap.set(path.resolve(sessionFile), refreshedActive.targetId);
    }
    this.emitState(inst);
  }

  /**
   * Called when switching sessions within the same project:
   * - If `sessionFile` owns a valid live browser tab, switches `activeTargetId` to it and refreshes frame;
   * - If `sessionFile` never used the browser, preserves the project's current active page intact (never flashes blank).
   */
  async activateSessionTargetAffinity(projectId: string, sessionFile: string): Promise<void> {
    const inst = this.instances.get(projectId || "_unbound");
    if (!inst || !inst.persistentCtx) return;

    const normSession = path.resolve(sessionFile);
    const mappedTargetId = inst.sessionTargetMap.get(normSession);
    if (!mappedTargetId) return;

    const target = inst.targetsById.get(mappedTargetId);
    if (target && this.hasValidLoadedPage(target)) {
      if (inst.activeTargetId !== mappedTargetId) {
        await this.switchActiveTarget(inst, mappedTargetId);
      } else {
        await this.captureImmediateFrame(inst, target);
        this.emitState(inst);
      }
    } else {
      inst.sessionTargetMap.delete(normSession);
    }
  }

  async captureActiveFrame(projectId = "_unbound"): Promise<void> {
    const inst = this.instances.get(projectId || "_unbound");
    if (!inst || !inst.activeTargetId) return;
    const active = inst.targetsById.get(inst.activeTargetId);
    if (active) {
      await this.captureImmediateFrame(inst, active);
    }
  }

  private serializeState(inst: ProjectBrowserInstance): BrowserStageState {
    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    const authPath = path.join(inst.projectWorkspaceDir, "evidence", "auth", "storageState.json");
    const authExists = fs.existsSync(authPath);
    let savedAuthUpdatedAt: string | undefined;
    if (authExists) {
      try {
        savedAuthUpdatedAt = fs.statSync(authPath).mtime.toISOString();
      } catch {
        savedAuthUpdatedAt = undefined;
      }
    }

    const rawActiveUrl = active?.url ?? "";
    const effectiveCurrentUrl =
      (!rawActiveUrl || rawActiveUrl === "about:blank") &&
      inst.currentExecutingSessionFile &&
      inst.lastScreencastFrame &&
      inst.lastAgentVisitedUrl
        ? inst.lastAgentVisitedUrl
        : rawActiveUrl;

    return {
      projectId: inst.projectId,
      running: Boolean(inst.persistentCtx && inst.cdpHttpEndpoint),
      isLoading: Boolean(active?.isLoading),
      loadError: active?.loadError ?? null,
      channelLabel: inst.channelLabel,
      cdpEndpoint: inst.cdpHttpEndpoint,
      activeTargetId: active?.targetId,
      currentUrl: effectiveCurrentUrl,
      pageTitle: active?.title ?? "",
      canGoBack: Boolean(active?.canGoBack),
      canGoForward: Boolean(active?.canGoForward),
      viewportMode: inst.viewportMode,
      viewportWidth: inst.viewportWidth,
      viewportHeight: inst.viewportHeight,
      visualPacing: this.visualPacing,
      hasSavedAuth: authExists,
      savedAuthPath: authExists ? authPath : undefined,
      savedAuthUpdatedAt,
      consoleErrorCount: inst.consoleErrorCount,
      networkErrorCount: inst.networkErrorCount,
      diagnostics: [...inst.diagnostics],
      lastScreencastFrame: inst.lastScreencastFrame,
      lastError: inst.lastError,
    };
  }

  getState(projectId = "_unbound"): BrowserStageState {
    const inst = this.getOrCreateInstance(projectId);
    return this.serializeState(inst);
  }

  private async evictExcessIdleBrowsers(excludeProjectId: string): Promise<void> {
    while (true) {
      const runningOthers = [...this.instances.values()].filter(
        (inst) => inst.projectId !== excludeProjectId && Boolean(inst.persistentCtx)
      );
      if (runningOthers.length < MAX_PROJECT_BROWSERS) {
        return;
      }
      const idleCandidates = runningOthers
        .filter((inst) => !this.isProjectStreaming(inst.projectId))
        .sort((a, b) => a.startedAt - b.startedAt);
      if (idleCandidates.length === 0) {
        // Never evict or interrupt a project that is actively streaming tests in the background
        return;
      }
      await this.stopInstance(idleCandidates[0]);
    }
  }

  async ensureStarted(projectId = "_unbound"): Promise<BrowserStageState> {
    const inst = this.getOrCreateInstance(projectId);
    if (inst.persistentCtx && inst.cdpHttpEndpoint) {
      return this.serializeState(inst);
    }
    if (inst.startPromise) {
      return inst.startPromise;
    }
    inst.startPromise = this.doStartInstance(inst).finally(() => {
      inst.startPromise = null;
    });
    return inst.startPromise;
  }

  private async doStartInstance(inst: ProjectBrowserInstance): Promise<BrowserStageState> {
    await this.evictExcessIdleBrowsers(inst.projectId);

    inst.lastError = undefined;
    const detectedChannel = detectPreferredBrowserChannel(this.preferredChannelSetting);
    const safePrefix = inst.projectId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16) || "proj";
    const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), `pi-qa-browser-${safePrefix}-`));
    inst.profileDir = tmpProfile;

    const launchArgs = [
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-auto-reload",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ];

    const initialViewport = {
      width: inst.viewportWidth,
      height: inst.viewportHeight,
    };

    try {
      let ctx: BrowserContext;
      try {
        ctx = await chromium.launchPersistentContext(tmpProfile, {
          channel: detectedChannel,
          headless: true,
          viewport: initialViewport,
          ignoreHTTPSErrors: true,
          args: launchArgs,
        });
        inst.channelLabel =
          detectedChannel === "msedge"
            ? "System Edge"
            : detectedChannel === "chrome"
              ? "System Chrome"
              : "Bundled Chromium";
      } catch (primaryErr) {
        if (!detectedChannel) throw primaryErr;
        ctx = await chromium.launchPersistentContext(tmpProfile, {
          headless: true,
          viewport: initialViewport,
          ignoreHTTPSErrors: true,
          args: launchArgs,
        });
        inst.channelLabel = "Bundled Chromium";
      }

      inst.persistentCtx = ctx;
      inst.startedAt = Date.now();
      ctx.on("close", () => {
        this.cleanupInstanceRefs(inst);
        this.emitState(inst);
      });

      const { httpEndpoint, wsEndpoint } = await this.readDevToolsEndpoint(tmpProfile);
      inst.cdpHttpEndpoint = httpEndpoint;

      const mux = new RawCdpMultiplexer();
      await mux.connect(wsEndpoint);
      inst.cdp = mux;
      mux.onEvent((ev) => this.handleCdpEvent(inst, ev));

      await this.applySavedStorageStateIfPresent(inst);

      await mux.send("Target.setDiscoverTargets", { discover: true });
      const { targetInfos } = await mux.send<{
        targetInfos: Array<{ targetId: string; type: string; url: string; title: string }>;
      }>("Target.getTargets");

      for (const info of targetInfos ?? []) {
        if (isTrackablePageTarget(info)) {
          await this.attachPageTarget(inst, info.targetId, info.url, info.title);
        }
      }

      if (
        inst.defaultFrontendUrl &&
        (!inst.activeTargetId || this.serializeState(inst).currentUrl === "about:blank")
      ) {
        const norm = normalizeUrl(inst.defaultFrontendUrl);
        if (norm.ok) {
          await this.navigate(inst.projectId, norm.url).catch(() => undefined);
        }
      }

      this.emitState(inst);
      return this.serializeState(inst);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      inst.lastError = `启动受控浏览器失败：${msg}`;
      this.cleanupInstanceRefs(inst);
      this.emitState(inst);
      throw new Error(inst.lastError);
    }
  }

  private async readDevToolsEndpoint(
    profileDir: string
  ): Promise<{ httpEndpoint: string; wsEndpoint: string }> {
    const portFile = path.join(profileDir, "DevToolsActivePort");
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(portFile)) {
        const lines = fs
          .readFileSync(portFile, "utf-8")
          .trim()
          .split(/\r?\n/)
          .filter(Boolean);
        const port = Number(lines[0]);
        if (Number.isFinite(port) && port > 0) {
          const httpEndpoint = `http://127.0.0.1:${port}`;
          const res = await fetch(`${httpEndpoint}/json/version`);
          if (res.ok) {
            const json = (await res.json()) as { webSocketDebuggerUrl?: string };
            if (json.webSocketDebuggerUrl) {
              return { httpEndpoint, wsEndpoint: json.webSocketDebuggerUrl };
            }
          }
        }
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    throw new Error("未能在超时时间内读取 DevToolsActivePort 调试端口");
  }

  private async installAuthInitScriptsOnTarget(
    inst: ProjectBrowserInstance,
    sessionId: string
  ): Promise<void> {
    if (!inst.cdp || inst.activeAuthOrigins.length === 0) return;
    const prevIds = inst.authInitScriptIdsBySession.get(sessionId);
    if (prevIds?.length) {
      inst.authInitScriptIdsBySession.delete(sessionId);
      for (const identifier of prevIds) {
        await inst.cdp
          .send("Page.removeScriptToEvaluateOnNewDocument", { identifier }, sessionId)
          .catch(() => undefined);
      }
    }

    const serialized = JSON.stringify(inst.activeAuthOrigins);
    const source = `(() => {
      const originsData = ${serialized};
      for (const entry of originsData) {
        if (window.location.origin === entry.origin && Array.isArray(entry.localStorage)) {
          for (const item of entry.localStorage) {
            try { window.localStorage.setItem(item.name, item.value); } catch {}
          }
        }
      }
    })();`;
    try {
      const res = await inst.cdp.send<{ identifier?: string }>(
        "Page.addScriptToEvaluateOnNewDocument",
        { source },
        sessionId
      );
      if (res?.identifier) {
        inst.authInitScriptIdsBySession.set(sessionId, [res.identifier]);
      }
    } catch {
      // Ignore closed session
    }
  }

  private async applySavedStorageStateIfPresent(inst: ProjectBrowserInstance): Promise<void> {
    if (!inst.persistentCtx) return;
    const authPath = path.join(inst.projectWorkspaceDir, "evidence", "auth", "storageState.json");
    inst.activeAuthOrigins = [];
    if (!fs.existsSync(authPath)) return;

    try {
      const parsed = JSON.parse(fs.readFileSync(authPath, "utf-8")) as {
        cookies?: Array<any>;
        origins?: Array<{ origin: string; localStorage?: Array<{ name: string; value: string }> }>;
      };

      if (Array.isArray(parsed.cookies) && parsed.cookies.length > 0) {
        await inst.persistentCtx.addCookies(parsed.cookies);
      }

      if (Array.isArray(parsed.origins) && parsed.origins.length > 0) {
        inst.activeAuthOrigins = parsed.origins.filter(
          (o) => o && typeof o.origin === "string" && Array.isArray(o.localStorage)
        );
        for (const t of inst.targetsById.values()) {
          await this.installAuthInitScriptsOnTarget(inst, t.sessionId);
        }
      }
    } catch {
      // Ignore malformed auth file
    }
  }

  private hasValidLoadedPage(target?: TrackedPageTarget): boolean {
    if (!target) return false;
    if (!target.url || target.url === "about:blank") return false;
    if (isInternalBrowserSchemeUrl(target.url)) return false;
    return true;
  }

  private recordAgentVisitedUrlIfValid(
    inst: ProjectBrowserInstance,
    rawUrl?: string
  ): void {
    if (!inst.currentExecutingSessionFile || !rawUrl) return;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed === "about:blank" || isInternalBrowserSchemeUrl(trimmed)) {
      return;
    }
    if (/^https?:\/\//i.test(trimmed)) {
      inst.lastAgentVisitedUrl = trimmed;
    }
  }

  private async attachPageTarget(
    inst: ProjectBrowserInstance,
    targetId: string,
    initialUrl = "about:blank",
    initialTitle = ""
  ): Promise<void> {
    if (!inst.cdp) return;
    const existing = inst.targetsById.get(targetId);
    if (existing) {
      return;
    }
    if (inst.attachingTargets.has(targetId)) return;
    inst.attachingTargets.add(targetId);

    try {
      const { sessionId } = await inst.cdp.send<{ sessionId: string }>("Target.attachToTarget", {
        targetId,
        flatten: true,
      });

      const cleanInitialUrl = initialUrl.startsWith("chrome-error://") ? "about:blank" : initialUrl;

      const tracked: TrackedPageTarget = {
        targetId,
        sessionId,
        url: cleanInitialUrl,
        title: initialTitle,
        isLoading: false,
        loadError: null,
        canGoBack: false,
        canGoForward: false,
        screencastActive: false,
        activatedAt: Date.now(),
      };

      inst.targetsById.set(targetId, tracked);
      inst.targetsBySession.set(sessionId, tracked);

      await Promise.all([
        inst.cdp.send("Page.enable", {}, sessionId),
        inst.cdp.send("Runtime.enable", {}, sessionId),
        inst.cdp.send("Console.enable", {}, sessionId),
        inst.cdp.send("Network.enable", {}, sessionId),
        inst.cdp
          .send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId)
          .catch(() => undefined),
        inst.cdp
          .send("Runtime.addBinding", { name: "__piQaReportAction" }, sessionId)
          .catch(() => undefined),
        inst.cdp
          .send("Page.addScriptToEvaluateOnNewDocument", { source: ACTION_PROBE_INIT_SCRIPT }, sessionId)
          .catch(() => undefined),
        inst.cdp
          .send("Runtime.evaluate", { expression: ACTION_PROBE_INIT_SCRIPT, silent: true }, sessionId)
          .catch(() => undefined),
      ]);

      const frameTreeRes = await inst.cdp
        .send<{ frameTree?: { frame?: { id?: string } } }>("Page.getFrameTree", {}, sessionId)
        .catch(() => ({ frameTree: undefined }));
      if (frameTreeRes.frameTree?.frame?.id) {
        tracked.mainFrameId = frameTreeRes.frameTree.frame.id;
      }

      await this.installAuthInitScriptsOnTarget(inst, sessionId);
      await this.refreshNavigationHistory(inst, tracked);

      // Non-preemption rule: a newly created `about:blank` tab attaches silently in background
      // and NEVER steals `activeTargetId` from an already-displayed valid webpage!
      const currentActive = inst.activeTargetId
        ? inst.targetsById.get(inst.activeTargetId)
        : undefined;
      const incomingHasRealPage = this.hasValidLoadedPage(tracked);
      if (incomingHasRealPage) {
        this.recordAgentVisitedUrlIfValid(inst, tracked.url);
      }

      if (!currentActive || incomingHasRealPage || !this.hasValidLoadedPage(currentActive)) {
        if (!currentActive || incomingHasRealPage) {
          await this.switchActiveTarget(inst, targetId);
          if (
            incomingHasRealPage &&
            inst.currentExecutingSessionFile &&
            !path.basename(inst.currentExecutingSessionFile).startsWith("__run_tests__:")
          ) {
            inst.sessionTargetMap.set(inst.currentExecutingSessionFile, targetId);
          }
        }
      }
    } catch {
      // Target may have closed rapidly during transient creation
    } finally {
      inst.attachingTargets.delete(targetId);
    }
  }

  private async applyViewportAndScreencast(
    inst: ProjectBrowserInstance,
    target: TrackedPageTarget,
    forceRestartScreencast: boolean
  ): Promise<void> {
    if (!inst.cdp) return;

    await inst.cdp
      .send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: inst.viewportWidth,
          height: inst.viewportHeight,
          deviceScaleFactor: 1,
          mobile: false,
        },
        target.sessionId
      )
      .catch(() => undefined);

    if (!inst.cdp) return;

    if (forceRestartScreencast && target.screencastActive) {
      target.screencastActive = false;
      await inst.cdp.send("Page.stopScreencast", {}, target.sessionId).catch(() => undefined);
    }

    if (!inst.cdp) return;

    if (!target.screencastActive) {
      target.screencastActive = true;
      await inst.cdp
        .send(
          "Page.startScreencast",
          {
            format: "jpeg",
            quality: 80,
            maxWidth: inst.viewportWidth,
            maxHeight: inst.viewportHeight,
            everyNthFrame: 1,
          },
          target.sessionId
        )
        .catch(() => undefined);
    }
  }

  private async switchActiveTarget(
    inst: ProjectBrowserInstance,
    targetId: string
  ): Promise<void> {
    if (!inst.cdp) return;
    const next = inst.targetsById.get(targetId);
    if (!next) return;

    const targetChanged = inst.activeTargetId !== targetId;
    if (inst.activeTargetId && targetChanged) {
      const prev = inst.targetsById.get(inst.activeTargetId);
      if (prev && prev.screencastActive && inst.cdp) {
        prev.screencastActive = false;
        await inst.cdp.send("Page.stopScreencast", {}, prev.sessionId).catch(() => undefined);
      }
      if (this.hasValidLoadedPage(next) || !inst.currentExecutingSessionFile) {
        inst.lastScreencastFrame = null;
      }
    }

    if (!inst.cdp) return;

    inst.activeTargetId = targetId;
    next.activatedAt = Date.now();
    await inst.cdp
      .send("Emulation.setFocusEmulationEnabled", { enabled: true }, next.sessionId)
      .catch(() => undefined);

    await this.applyViewportAndScreencast(inst, next, false);
    await this.refreshNavigationHistory(inst, next);
    await this.captureImmediateFrame(inst, next);
    this.emitState(inst);
  }

  private isRenderablePageTarget(target: TrackedPageTarget): boolean {
    if (target.loadError) return false;
    return this.hasValidLoadedPage(target);
  }

  private publishScreencastFrame(
    inst: ProjectBrowserInstance,
    frame: BrowserScreencastFrame
  ): void {
    inst.lastScreencastFrame = frame;
    this.callbacks.onScreencastFrame(frame);
  }

  private async captureImmediateFrame(
    inst: ProjectBrowserInstance,
    target: TrackedPageTarget
  ): Promise<void> {
    if (!inst.cdp || !this.isRenderablePageTarget(target)) return;
    try {
      const shot = await inst.cdp.send<{ data?: string }>(
        "Page.captureScreenshot",
        { format: "jpeg", quality: 78 },
        target.sessionId
      );
      if (
        shot?.data &&
        inst.activeTargetId === target.targetId &&
        this.isRenderablePageTarget(target)
      ) {
        this.publishScreencastFrame(inst, {
          projectId: inst.projectId,
          targetId: target.targetId,
          dataBase64: shot.data,
          deviceWidth: inst.viewportWidth,
          deviceHeight: inst.viewportHeight,
          timestamp: Date.now(),
        });
      }
    } catch {
      // Ignore if page is mid-navigation
    }
  }

  private async refreshNavigationHistory(
    inst: ProjectBrowserInstance,
    target: TrackedPageTarget
  ): Promise<void> {
    if (!inst.cdp) return;
    try {
      const hist = await inst.cdp.send<{
        currentIndex: number;
        entries: Array<{ id: number; url: string; title: string }>;
      }>("Page.getNavigationHistory", {}, target.sessionId);
      const cur = hist.entries?.[hist.currentIndex];
      if (cur && !cur.url.startsWith("chrome-error://")) {
        target.url = cur.url;
        target.title = cur.title || target.title;
        if (!target.loadError) {
          this.recordAgentVisitedUrlIfValid(inst, cur.url);
        }
      }
      target.canGoBack = hist.currentIndex > 0;
      target.canGoForward = hist.currentIndex < (hist.entries?.length ?? 1) - 1;
    } catch {
      // Ignore closed target
    }
  }

  private handleCdpEvent(inst: ProjectBrowserInstance, ev: RawCdpEvent): void {
    const p = ev.params ?? {};

    if (!ev.sessionId) {
      if (ev.method === "Target.targetCreated") {
        const info = (p.targetInfo ?? {}) as {
          targetId?: string;
          type?: string;
          url?: string;
          title?: string;
        };
        if (info.targetId && isTrackablePageTarget(info)) {
          void this.attachPageTarget(inst, info.targetId, info.url ?? "", info.title ?? "");
        }
      } else if (ev.method === "Target.targetInfoChanged") {
        const info = (p.targetInfo ?? {}) as {
          targetId?: string;
          type?: string;
          url?: string;
          title?: string;
        };
        if (info.targetId && isTrackablePageTarget(info)) {
          const tracked = inst.targetsById.get(info.targetId);
          if (!tracked) {
            void this.attachPageTarget(inst, info.targetId, info.url ?? "", info.title ?? "");
          } else {
            const isChromeErr = Boolean(info.url?.startsWith("chrome-error://"));
            const urlChanged = Boolean(!isChromeErr && info.url && info.url !== tracked.url);
            if (info.url && !isChromeErr) {
              tracked.url = info.url;
              this.recordAgentVisitedUrlIfValid(inst, info.url);
            }
            if (info.title !== undefined && !isChromeErr) {
              tracked.title = info.title;
            }
            void this.refreshNavigationHistory(inst, tracked).then(() => this.emitState(inst));
            if (
              urlChanged &&
              info.url !== "about:blank" &&
              !isChromeErr &&
              inst.activeTargetId !== info.targetId
            ) {
              if (inst.currentExecutingSessionFile) {
                inst.sessionTargetMap.set(inst.currentExecutingSessionFile, info.targetId);
              }
              void this.switchActiveTarget(inst, info.targetId);
            } else {
              this.emitState(inst);
            }
          }
        }
      } else if (ev.method === "Target.targetDestroyed") {
        const targetId = typeof p.targetId === "string" ? p.targetId : undefined;
        if (targetId) {
          this.handleTargetDestroyed(inst, targetId);
        }
      }
      return;
    }

    const target = inst.targetsBySession.get(ev.sessionId);
    if (!target) return;

    // Zero-DOM-pollution AI action coordinate binding (`__piQaReportAction`)
    if (ev.method === "Runtime.bindingCalled" && p.name === "__piQaReportAction") {
      if (Date.now() - inst.lastHumanInputAt < HUMAN_INPUT_SUPPRESS_WINDOW_MS) {
        return;
      }
      if (typeof p.payload !== "string") return;
      try {
        const parsed = JSON.parse(p.payload) as {
          kind?: "click" | "focus" | "input" | "select";
          x?: number;
          y?: number;
          rect?: { left: number; top: number; width: number; height: number };
          viewportWidth?: number;
          viewportHeight?: number;
          label?: string;
        };
        if (!parsed.kind || typeof parsed.x !== "number" || typeof parsed.y !== "number") return;

        if (inst.activeTargetId !== target.targetId && this.hasValidLoadedPage(target)) {
          void this.switchActiveTarget(inst, target.targetId);
        }
        if (inst.currentExecutingSessionFile && this.hasValidLoadedPage(target)) {
          inst.sessionTargetMap.set(inst.currentExecutingSessionFile, target.targetId);
        }

        const actionEvent: BrowserAgentActionEvent = {
          id: crypto.randomUUID(),
          projectId: inst.projectId,
          targetId: target.targetId,
          kind: parsed.kind,
          x: parsed.x,
          y: parsed.y,
          rect: parsed.rect ?? { left: parsed.x, top: parsed.y, width: 0, height: 0 },
          viewportWidth: parsed.viewportWidth || inst.viewportWidth,
          viewportHeight: parsed.viewportHeight || inst.viewportHeight,
          label: String(parsed.label || parsed.kind),
          timestamp: Date.now(),
        };
        this.callbacks.onAgentAction?.(actionEvent);

        setTimeout(() => {
          void this.captureImmediateFrame(inst, target);
        }, 40);
      } catch {
        // Ignore malformed binding payload
      }
      return;
    }

    if (ev.method === "Page.screencastFrame") {
      const ackSessionId = p.sessionId as number;
      if (inst.cdp && typeof ackSessionId === "number") {
        void inst.cdp
          .send("Page.screencastFrameAck", { sessionId: ackSessionId }, target.sessionId)
          .catch(() => undefined);
      }
      if (
        inst.activeTargetId === target.targetId &&
        typeof p.data === "string" &&
        this.isRenderablePageTarget(target)
      ) {
        const meta = (p.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number };
        this.publishScreencastFrame(inst, {
          projectId: inst.projectId,
          targetId: target.targetId,
          dataBase64: p.data,
          deviceWidth: meta.deviceWidth || inst.viewportWidth,
          deviceHeight: meta.deviceHeight || inst.viewportHeight,
          timestamp: Date.now(),
        });
      }
      return;
    }

    if (ev.method === "Page.frameStartedLoading") {
      const frameId = typeof p.frameId === "string" ? p.frameId : undefined;
      if (!target.mainFrameId || frameId === target.mainFrameId) {
        if (!target.loadError) {
          target.isLoading = true;
          this.emitState(inst);
        }
      }
      return;
    }

    if (ev.method === "Page.frameStoppedLoading") {
      const frameId = typeof p.frameId === "string" ? p.frameId : undefined;
      if (!target.mainFrameId || frameId === target.mainFrameId) {
        target.isLoading = false;
        this.emitState(inst);
      }
      return;
    }

    if (ev.method === "Page.frameNavigated") {
      const frame = (p.frame ?? {}) as {
        id?: string;
        parentId?: string;
        url?: string;
        unreachableUrl?: string;
      };
      if (!frame.parentId) {
        if (frame.id) {
          target.mainFrameId = frame.id;
        }
        if (frame.url?.startsWith("chrome-error://")) {
          const failedUrl =
            frame.unreachableUrl || target.pendingNavigationUrl || target.url || "";
          if (failedUrl && !failedUrl.startsWith("chrome-error://")) {
            target.url = failedUrl;
          }
          if (!target.loadError) {
            target.loadError = {
              url: failedUrl,
              code: "net::ERR_FAILED",
              message: describeBrowserLoadError("net::ERR_FAILED", failedUrl),
            };
          }
          target.isLoading = false;
          if (inst.activeTargetId === target.targetId) {
            inst.lastScreencastFrame = null;
          }
          this.emitState(inst);
          return;
        }

        if (frame.url) {
          target.url = frame.url;
          target.loadError = null;
          if (frame.url === "about:blank") {
            target.isLoading = false;
            if (inst.activeTargetId === target.targetId && !inst.currentExecutingSessionFile) {
              inst.lastScreencastFrame = null;
            }
          } else {
            this.recordAgentVisitedUrlIfValid(inst, frame.url);
            if (
              inst.currentExecutingSessionFile &&
              !path.basename(inst.currentExecutingSessionFile).startsWith("__run_tests__:")
            ) {
              inst.sessionTargetMap.set(inst.currentExecutingSessionFile, target.targetId);
            }
          }
        }
        void this.refreshNavigationHistory(inst, target).then(() => {
          if (
            frame.url &&
            frame.url !== "about:blank" &&
            inst.activeTargetId !== target.targetId
          ) {
            void this.switchActiveTarget(inst, target.targetId);
          } else {
            this.emitState(inst);
          }
        });
      }
      return;
    }

    if (ev.method === "Page.loadEventFired" || ev.method === "Page.navigatedWithinDocument") {
      target.isLoading = false;
      void this.refreshNavigationHistory(inst, target).then(() => {
        if (inst.activeTargetId === target.targetId) {
          void this.captureImmediateFrame(inst, target);
        }
        this.emitState(inst);
      });
      return;
    }

    if (ev.method === "Runtime.consoleAPICalled") {
      if (isInternalBrowserSchemeUrl(target.url)) return;
      const rawType = String(p.type ?? "log");
      const level: BrowserDiagnosticEntry["level"] =
        rawType === "error" || rawType === "assert"
          ? "error"
          : rawType === "warning"
            ? "warning"
            : rawType === "info"
              ? "info"
              : "log";
      const args = Array.isArray(p.args) ? p.args : [];
      const text = args
        .map((a: any) => {
          if (a?.value !== undefined) return String(a.value);
          if (typeof a?.description === "string") return a.description;
          return a?.type ? `[${a.type}]` : "";
        })
        .filter(Boolean)
        .join(" ");
      if (text) {
        this.recordDiagnostic(inst, {
          kind: "console",
          level,
          text,
          url: target.url,
        });
      }
      return;
    }

    if (ev.method === "Console.messageAdded") {
      const msgObj = (p.message ?? {}) as { level?: string; text?: string; url?: string };
      const msgUrl = msgObj.url || target.url;
      if (isInternalBrowserSchemeUrl(msgUrl)) return;
      const rawLevel = String(msgObj.level ?? "log");
      const level: BrowserDiagnosticEntry["level"] =
        rawLevel === "error"
          ? "error"
          : rawLevel === "warning"
            ? "warning"
            : rawLevel === "info"
              ? "info"
              : "log";
      const text = String(msgObj.text ?? "").trim();
      if (text) {
        this.recordDiagnostic(inst, {
          kind: "console",
          level,
          text,
          url: msgUrl,
        });
      }
      return;
    }

    if (ev.method === "Runtime.exceptionThrown") {
      const details = (p.exceptionDetails ?? {}) as {
        text?: string;
        url?: string;
        exception?: { description?: string };
      };
      const errUrl = details.url || target.url;
      if (isInternalBrowserSchemeUrl(errUrl)) return;
      const text = details.exception?.description || details.text || "Uncaught page exception";
      this.recordDiagnostic(inst, {
        kind: "pageerror",
        level: "error",
        text,
        url: errUrl,
      });
      return;
    }

    if (ev.method === "Network.requestWillBeSent") {
      const requestId = typeof p.requestId === "string" ? p.requestId : "";
      const req = (p.request ?? {}) as { url?: string; method?: string };
      const reqType = typeof p.type === "string" ? p.type : "";
      const frameId = typeof p.frameId === "string" ? p.frameId : undefined;

      if (!requestId || !req.url || isInternalBrowserSchemeUrl(req.url)) {
        return;
      }

      const isMainDocument =
        reqType === "Document" &&
        (!target.mainFrameId || !frameId || frameId === target.mainFrameId);

      if (isMainDocument && req.url !== "about:blank") {
        target.pendingNavigationUrl = req.url;
        target.url = req.url;
        target.isLoading = true;
        target.loadError = null;
        if (inst.currentExecutingSessionFile) {
          inst.sessionTargetMap.set(inst.currentExecutingSessionFile, target.targetId);
        }
        if (inst.activeTargetId !== target.targetId) {
          void this.switchActiveTarget(inst, target.targetId);
        } else {
          this.emitState(inst);
        }
      }

      if (inst.inflightRequests.size > 400) {
        const oldestKey = inst.inflightRequests.keys().next().value;
        if (oldestKey) inst.inflightRequests.delete(oldestKey);
      }
      inst.inflightRequests.set(requestId, {
        url: req.url,
        method: req.method ?? "GET",
        isMainDocument,
      });
      return;
    }

    if (ev.method === "Network.responseReceived") {
      const requestId = typeof p.requestId === "string" ? p.requestId : "";
      if (requestId) inst.inflightRequests.delete(requestId);

      const res = (p.response ?? {}) as { status?: number; statusText?: string; url?: string };
      if (
        typeof res.status === "number" &&
        res.status >= 400 &&
        res.url &&
        !res.url.startsWith("data:") &&
        !isInternalBrowserSchemeUrl(res.url)
      ) {
        this.recordDiagnostic(inst, {
          kind: "network",
          level: "error",
          status: res.status,
          url: res.url,
          text: `HTTP ${res.status} ${res.statusText ?? ""} · ${res.url}`.trim(),
        });
      }
      return;
    }

    if (ev.method === "Network.loadingFailed") {
      const requestId = typeof p.requestId === "string" ? p.requestId : "";
      const meta = requestId ? inst.inflightRequests.get(requestId) : undefined;
      if (requestId) inst.inflightRequests.delete(requestId);
      if (p.canceled === true) {
        if (meta?.isMainDocument) {
          target.isLoading = false;
          this.emitState(inst);
        }
        return;
      }

      const errText = String(p.errorText ?? "net::ERR_FAILED");
      if (/ERR_ABORTED/i.test(errText)) {
        if (meta?.isMainDocument) {
          target.isLoading = false;
          this.emitState(inst);
        }
        return;
      }

      const failedUrl = meta?.url ?? target.pendingNavigationUrl ?? target.url;
      if (isInternalBrowserSchemeUrl(failedUrl)) return;

      if (meta?.isMainDocument || p.type === "Document") {
        target.loadError = {
          url: failedUrl,
          code: errText,
          message: describeBrowserLoadError(errText, failedUrl),
        };
        target.url = failedUrl;
        target.isLoading = false;
        if (inst.activeTargetId === target.targetId) {
          inst.lastScreencastFrame = null;
        }
      }

      const reqLabel = meta ? `${meta.method} ${meta.url}` : failedUrl;
      this.recordDiagnostic(inst, {
        kind: "network",
        level: "error",
        url: failedUrl,
        text: `${errText} · ${reqLabel}`,
      });
      this.emitState(inst);
    }
  }

  private handleTargetDestroyed(inst: ProjectBrowserInstance, targetId: string): void {
    const removed = inst.targetsById.get(targetId);
    if (!removed) return;
    inst.targetsById.delete(targetId);
    inst.targetsBySession.delete(removed.sessionId);
    inst.authInitScriptIdsBySession.delete(removed.sessionId);
    for (const [sFile, tid] of inst.sessionTargetMap.entries()) {
      if (tid === targetId) inst.sessionTargetMap.delete(sFile);
    }

    if (inst.activeTargetId === targetId) {
      inst.activeTargetId = undefined;
      const candidates = [...inst.targetsById.values()].sort((a, b) => {
        const aValid = this.hasValidLoadedPage(a) ? 1 : 0;
        const bValid = this.hasValidLoadedPage(b) ? 1 : 0;
        if (aValid !== bValid) return bValid - aValid;
        return b.activatedAt - a.activatedAt;
      });
      const hasValidCandidate = candidates.some((c) => this.hasValidLoadedPage(c));
      if (hasValidCandidate || !inst.currentExecutingSessionFile) {
        inst.lastScreencastFrame = null;
      }
      if (candidates[0]) {
        void this.switchActiveTarget(inst, candidates[0].targetId);
        return;
      }
    }
    this.emitState(inst);
  }

  private recordDiagnostic(
    inst: ProjectBrowserInstance,
    input: {
      kind: BrowserDiagnosticEntry["kind"];
      level: BrowserDiagnosticEntry["level"];
      text: string;
      url?: string;
      status?: number;
    }
  ): void {
    if (isInternalBrowserSchemeUrl(input.url)) return;

    const nowMs = Date.now();
    if (input.kind === "console") {
      const dedupKey = `${input.level}:${input.text}`;
      if (
        inst.recentConsoleDedup &&
        inst.recentConsoleDedup.key === dedupKey &&
        nowMs - inst.recentConsoleDedup.ts < 90
      ) {
        return;
      }
      inst.recentConsoleDedup = { key: dedupKey, ts: nowMs };
    } else if (input.kind === "network") {
      const netKey = `${input.status ?? ""}|${input.url ?? ""}|${input.text}`;
      const prevNetTs = inst.recentNetworkDedup.get(netKey);
      const lastEntry = inst.diagnostics[inst.diagnostics.length - 1];
      const isConsecutiveDuplicate =
        lastEntry?.kind === "network" &&
        lastEntry.text === input.text &&
        lastEntry.url === input.url;

      if ((prevNetTs !== undefined && nowMs - prevNetTs < 30_000) || isConsecutiveDuplicate) {
        inst.recentNetworkDedup.set(netKey, nowMs);
        return;
      }
      if (inst.recentNetworkDedup.size > 120) {
        const oldest = inst.recentNetworkDedup.keys().next().value;
        if (oldest) inst.recentNetworkDedup.delete(oldest);
      }
      inst.recentNetworkDedup.set(netKey, nowMs);
    }

    const timestamp = new Date(nowMs).toISOString();
    let evidencePath: string | undefined;

    if (input.level === "error") {
      if (input.kind === "network") inst.networkErrorCount += 1;
      else inst.consoleErrorCount += 1;

      try {
        evidencePath = this.getDiagnosticsEvidencePath(inst);
        fs.appendFileSync(
          evidencePath,
          `${JSON.stringify({ timestamp, ...input })}\n`,
          "utf-8"
        );
      } catch {
        evidencePath = undefined;
      }
    }

    const entry: BrowserDiagnosticEntry = {
      id: crypto.randomUUID(),
      kind: input.kind,
      level: input.level,
      text: input.text.slice(0, 800),
      url: input.url,
      status: input.status,
      timestamp,
      evidencePath,
    };

    inst.diagnostics.push(entry);
    if (inst.diagnostics.length > MAX_CONSOLE_MESSAGES) {
      inst.diagnostics.splice(0, inst.diagnostics.length - MAX_CONSOLE_MESSAGES);
    }
    this.emitState(inst);
  }

  clearDiagnostics(projectId = "_unbound"): BrowserStageState {
    const inst = this.getOrCreateInstance(projectId);
    inst.diagnostics = [];
    inst.consoleErrorCount = 0;
    inst.networkErrorCount = 0;
    inst.recentConsoleDedup = null;
    inst.recentNetworkDedup.clear();
    this.emitState(inst);
    return this.serializeState(inst);
  }

  async setViewport(input: {
    projectId?: string;
    mode: BrowserViewportMode;
    width?: number;
    height?: number;
  }): Promise<BrowserStageState> {
    const inst = this.getOrCreateInstance(input.projectId ?? "_unbound");
    const nextMode: BrowserViewportMode = input.mode === "desktop" ? "desktop" : "fit";
    let nextW = inst.viewportWidth;
    let nextH = inst.viewportHeight;

    if (nextMode === "desktop") {
      nextW = DEFAULT_DESKTOP_VIEWPORT.width;
      nextH = DEFAULT_DESKTOP_VIEWPORT.height;
    } else if (typeof input.width === "number" && typeof input.height === "number") {
      if (input.width < 240 || input.height < 180) {
        return this.serializeState(inst);
      }
      nextW = Math.max(240, Math.min(3840, Math.round(input.width)));
      nextH = Math.max(180, Math.min(2160, Math.round(input.height)));
    }

    if (
      inst.viewportMode === nextMode &&
      inst.viewportWidth === nextW &&
      inst.viewportHeight === nextH
    ) {
      return this.serializeState(inst);
    }

    inst.viewportMode = nextMode;
    inst.viewportWidth = nextW;
    inst.viewportHeight = nextH;

    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (active && inst.cdp) {
      await this.applyViewportAndScreencast(inst, active, true);
      await this.captureImmediateFrame(inst, active);
    }

    this.emitState(inst);
    return this.serializeState(inst);
  }

  async navigate(
    projectIdOrUrl: string,
    maybeRawUrl?: string
  ): Promise<{
    ok: boolean;
    normalizedUrl?: string;
    state: BrowserStageState;
    error?: string;
  }> {
    const projectId = maybeRawUrl !== undefined ? projectIdOrUrl : "_unbound";
    const rawUrl = maybeRawUrl !== undefined ? maybeRawUrl : projectIdOrUrl;
    const inst = this.getOrCreateInstance(projectId);

    const norm = normalizeUrl(rawUrl);
    if (!norm.ok) {
      return { ok: false, state: this.serializeState(inst), error: norm.error };
    }

    await this.ensureStarted(inst.projectId);
    const active = await this.ensureActiveTarget(inst);
    if (!active || !inst.cdp) {
      return {
        ok: false,
        state: this.serializeState(inst),
        error: "当前没有可用的受控浏览器标签页",
      };
    }

    active.pendingNavigationUrl = norm.url;
    active.url = norm.url;
    active.loadError = null;
    active.isLoading = true;
    this.emitState(inst);

    try {
      const navRes = await inst.cdp.send<{ frameId?: string; errorText?: string }>(
        "Page.navigate",
        { url: norm.url },
        active.sessionId
      );

      if (navRes?.errorText && !/ERR_ABORTED/i.test(navRes.errorText)) {
        active.loadError = {
          url: norm.url,
          code: navRes.errorText,
          message: describeBrowserLoadError(navRes.errorText, norm.url),
        };
        active.isLoading = false;
        inst.lastScreencastFrame = null;
        this.recordDiagnostic(inst, {
          kind: "network",
          level: "error",
          url: norm.url,
          text: `${navRes.errorText} · GET ${norm.url}`,
        });
        this.emitState(inst);
        return {
          ok: false,
          normalizedUrl: norm.url,
          state: this.serializeState(inst),
          error: active.loadError.message,
        };
      }

      await this.refreshNavigationHistory(inst, active);
      this.emitState(inst);
      return { ok: true, normalizedUrl: norm.url, state: this.serializeState(inst) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      active.isLoading = false;
      this.emitState(inst);
      return { ok: false, normalizedUrl: norm.url, state: this.serializeState(inst), error: msg };
    }
  }

  async stopLoading(projectId = "_unbound"): Promise<BrowserStageState> {
    const inst = this.getOrCreateInstance(projectId);
    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (!active || !inst.cdp) return this.serializeState(inst);
    await inst.cdp.send("Page.stopLoading", {}, active.sessionId).catch(() => undefined);
    active.isLoading = false;
    await this.refreshNavigationHistory(inst, active);
    this.emitState(inst);
    return this.serializeState(inst);
  }

  async goBack(projectId = "_unbound"): Promise<BrowserStageState> {
    const inst = this.getOrCreateInstance(projectId);
    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (!active || !inst.cdp) return this.serializeState(inst);
    const hist = await inst.cdp.send<{
      currentIndex: number;
      entries: Array<{ id: number; url: string }>;
    }>("Page.getNavigationHistory", {}, active.sessionId);
    if (hist.currentIndex > 0) {
      const targetEntry = hist.entries[hist.currentIndex - 1];
      if (targetEntry) {
        active.loadError = null;
        active.isLoading = true;
        await inst.cdp.send(
          "Page.navigateToHistoryEntry",
          { entryId: targetEntry.id },
          active.sessionId
        );
      }
    }
    await this.refreshNavigationHistory(inst, active);
    this.emitState(inst);
    return this.serializeState(inst);
  }

  async goForward(projectId = "_unbound"): Promise<BrowserStageState> {
    const inst = this.getOrCreateInstance(projectId);
    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (!active || !inst.cdp) return this.serializeState(inst);
    const hist = await inst.cdp.send<{
      currentIndex: number;
      entries: Array<{ id: number; url: string }>;
    }>("Page.getNavigationHistory", {}, active.sessionId);
    if (hist.currentIndex < hist.entries.length - 1) {
      const targetEntry = hist.entries[hist.currentIndex + 1];
      if (targetEntry) {
        active.loadError = null;
        active.isLoading = true;
        await inst.cdp.send(
          "Page.navigateToHistoryEntry",
          { entryId: targetEntry.id },
          active.sessionId
        );
      }
    }
    await this.refreshNavigationHistory(inst, active);
    this.emitState(inst);
    return this.serializeState(inst);
  }

  async reload(projectId = "_unbound"): Promise<BrowserStageState> {
    const inst = this.getOrCreateInstance(projectId);
    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (!active || !inst.cdp) return this.serializeState(inst);
    if (active.loadError?.url) {
      const retryRes = await this.navigate(inst.projectId, active.loadError.url);
      return retryRes.state;
    }
    active.loadError = null;
    active.isLoading = true;
    this.emitState(inst);
    await inst.cdp.send("Page.reload", { ignoreCache: false }, active.sessionId);
    return this.serializeState(inst);
  }

  async dispatchMouse(
    input: Omit<BrowserMouseInput, "projectId"> & { projectId?: string }
  ): Promise<void> {
    const inst = this.getOrCreateInstance(input.projectId ?? "_unbound");
    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (!active || !inst.cdp || active.loadError) return;
    inst.lastHumanInputAt = Date.now();
    await inst.cdp
      .send(
        "Input.dispatchMouseEvent",
        {
          type: input.type,
          x: Math.max(0, Math.round(input.x)),
          y: Math.max(0, Math.round(input.y)),
          button: input.button ?? "none",
          clickCount: input.clickCount ?? (input.type === "mouseMoved" ? 0 : 1),
          deltaX: input.deltaX ?? 0,
          deltaY: input.deltaY ?? 0,
          modifiers: input.modifiers ?? 0,
        },
        active.sessionId
      )
      .catch(() => undefined);
  }

  async dispatchKey(
    input: Omit<BrowserKeyInput, "projectId"> & { projectId?: string }
  ): Promise<void> {
    const inst = this.getOrCreateInstance(input.projectId ?? "_unbound");
    const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
    if (!active || !inst.cdp || active.loadError) return;
    inst.lastHumanInputAt = Date.now();

    if (input.type === "insertText") {
      if (input.text) {
        await inst.cdp
          .send("Input.insertText", { text: input.text }, active.sessionId)
          .catch(() => undefined);
      }
      return;
    }

    await inst.cdp
      .send(
        "Input.dispatchKeyEvent",
        {
          type: input.type,
          key: input.key,
          code: input.code,
          text: input.text,
          unmodifiedText: input.text,
          windowsVirtualKeyCode: input.windowsVirtualKeyCode ?? 0,
          nativeVirtualKeyCode: input.windowsVirtualKeyCode ?? 0,
          modifiers: input.modifiers ?? 0,
        },
        active.sessionId
      )
      .catch(() => undefined);
  }

  async saveStorageState(projectId = "_unbound"): Promise<{
    ok: boolean;
    savedPath?: string;
    cookieCount?: number;
    originCount?: number;
    state: BrowserStageState;
    error?: string;
  }> {
    const inst = this.getOrCreateInstance(projectId);
    await this.ensureStarted(inst.projectId);
    if (!inst.persistentCtx) {
      return { ok: false, state: this.serializeState(inst), error: "受控浏览器尚未启动" };
    }

    try {
      const authPath = path.join(inst.projectWorkspaceDir, "evidence", "auth", "storageState.json");
      fs.mkdirSync(path.dirname(authPath), { recursive: true });
      const stateJson = await inst.persistentCtx.storageState();

      const active = inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
      if (active && inst.cdp) {
        const netCookies = await inst.cdp
          .send<{ cookies?: Array<any> }>("Network.getAllCookies", {}, active.sessionId)
          .catch(() => ({ cookies: [] }));
        if (Array.isArray(netCookies.cookies)) {
          const existingKeys = new Set(
            stateJson.cookies.map((c) => `${c.name}@${c.domain}${c.path}`)
          );
          for (const c of netCookies.cookies) {
            const key = `${c.name}@${c.domain}${c.path}`;
            if (!existingKeys.has(key)) {
              existingKeys.add(key);
              stateJson.cookies.push({
                name: c.name,
                value: c.value,
                domain: c.domain,
                path: c.path || "/",
                expires: typeof c.expires === "number" ? c.expires : -1,
                httpOnly: Boolean(c.httpOnly),
                secure: Boolean(c.secure),
                sameSite:
                  c.sameSite === "Strict" || c.sameSite === "Lax" || c.sameSite === "None"
                    ? c.sameSite
                    : "Lax",
              });
            }
          }
        }
      }

      fs.writeFileSync(authPath, JSON.stringify(stateJson, null, 2), "utf-8");
      this.emitState(inst);
      return {
        ok: true,
        savedPath: authPath,
        cookieCount: stateJson.cookies.length,
        originCount: stateJson.origins.length,
        state: this.serializeState(inst),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        state: this.serializeState(inst),
        error: `保存登录态失败：${msg}`,
      };
    }
  }

  private async ensureActiveTarget(
    inst: ProjectBrowserInstance
  ): Promise<TrackedPageTarget | undefined> {
    if (inst.activeTargetId && inst.targetsById.has(inst.activeTargetId)) {
      return inst.targetsById.get(inst.activeTargetId);
    }
    if (inst.persistentCtx) {
      const page = await inst.persistentCtx.newPage();
      await page.goto("about:blank");
      await new Promise((r) => setTimeout(r, 120));
    }
    return inst.activeTargetId ? inst.targetsById.get(inst.activeTargetId) : undefined;
  }

  private emitState(inst: ProjectBrowserInstance): void {
    this.callbacks.onStateChanged(this.serializeState(inst));
  }

  private cleanupInstanceRefs(inst: ProjectBrowserInstance): void {
    inst.cdp?.close();
    inst.cdp = null;
    inst.persistentCtx = null;
    inst.cdpHttpEndpoint = undefined;
    inst.channelLabel = "未启动";
    inst.targetsById.clear();
    inst.targetsBySession.clear();
    inst.attachingTargets.clear();
    inst.inflightRequests.clear();
    inst.authInitScriptIdsBySession.clear();
    inst.sessionTargetMap.clear();
    inst.activeTargetId = undefined;
    inst.lastScreencastFrame = null;
    if (inst.profileDir) {
      try {
        fs.rmSync(inst.profileDir, { recursive: true, force: true });
      } catch {
        // Ignore locked temp profile cleanup race on Windows
      }
      inst.profileDir = null;
    }
  }

  private async stopInstance(inst: ProjectBrowserInstance): Promise<void> {
    const ctx = inst.persistentCtx;
    inst.persistentCtx = null;
    inst.cdp?.close();
    inst.cdp = null;
    if (ctx) {
      await ctx.close().catch(() => undefined);
    }
    this.cleanupInstanceRefs(inst);
    this.emitState(inst);
  }

  async disposeProject(projectId: string): Promise<void> {
    const key = projectId || "_unbound";
    const inst = this.instances.get(key);
    if (!inst) return;
    inst.lastAgentVisitedUrl = undefined;
    await this.stopInstance(inst);
    this.instances.delete(key);
  }

  async dispose(): Promise<void> {
    const all = [...this.instances.values()];
    this.instances.clear();
    await Promise.all(all.map((inst) => this.stopInstance(inst)));
  }
}
