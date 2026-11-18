import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type BrowserContext, chromium } from "playwright";
import type {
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
export const DEFAULT_DESKTOP_VIEWPORT = { width: 1280, height: 800 };

export type NormalizedUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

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

  // Case 1: Explicit `<scheme>://...`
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

  // Case 2: Scheme without `://` (distinguish `localhost:3000` from `javascript:alert(1)` / `file:...`)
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

  // Case 3: Bare host or host:port[/path]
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
  epoch: number;
}

export interface BrowserCdpHubCallbacks {
  onStateChanged: (state: BrowserStageState) => void;
  onScreencastFrame: (frame: BrowserScreencastFrame) => void;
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
  private persistentCtx: BrowserContext | null = null;
  private profileDir: string | null = null;
  private cdp: RawCdpMultiplexer | null = null;
  private cdpHttpEndpoint: string | undefined;
  private channelLabel = "未启动";
  private startPromise: Promise<BrowserStageState> | null = null;
  private contextTransitionChain: Promise<void> = Promise.resolve();

  private readonly targetsById = new Map<string, TrackedPageTarget>();
  private readonly targetsBySession = new Map<string, TrackedPageTarget>();
  private readonly attachingTargets = new Set<string>();
  private readonly inflightRequests = new Map<string, InflightRequestMeta>();
  private readonly authInitScriptIdsBySession = new Map<string, string[]>();
  private activeTargetId: string | undefined;

  private viewportMode: BrowserViewportMode = "fit";
  private viewportWidth = DEFAULT_DESKTOP_VIEWPORT.width;
  private viewportHeight = DEFAULT_DESKTOP_VIEWPORT.height;
  private lastScreencastFrame: BrowserScreencastFrame | null = null;

  private navigationEpoch = 0;
  private diagnostics: BrowserDiagnosticEntry[] = [];
  private consoleErrorCount = 0;
  private networkErrorCount = 0;
  private recentConsoleDedup: { key: string; ts: number } | null = null;
  private readonly recentNetworkDedup = new Map<string, number>();
  private lastError: string | undefined;

  private projectWorkspaceDir: string;
  private defaultFrontendUrl = "";
  private preferredChannelSetting: "auto" | "msedge" | "chrome" | "chromium" = "auto";
  private activeAuthOrigins: Array<{
    origin: string;
    localStorage?: Array<{ name: string; value: string }>;
  }> = [];

  constructor(
    initialProjectWorkspaceDir: string,
    private readonly callbacks: BrowserCdpHubCallbacks
  ) {
    this.projectWorkspaceDir = path.resolve(initialProjectWorkspaceDir);
  }

  getStorageStatePath(): string {
    return path.join(this.projectWorkspaceDir, "evidence", "auth", "storageState.json");
  }

  private getDiagnosticsEvidencePath(): string {
    const dir = path.join(this.projectWorkspaceDir, "evidence", "browser");
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "browser-diagnostics.jsonl");
  }

  getCdpHttpEndpoint(): string | undefined {
    return this.cdpHttpEndpoint;
  }

  async configureContext(opts: {
    projectWorkspaceDir: string;
    frontendUrl?: string;
    preferredBrowserChannel?: "auto" | "msedge" | "chrome" | "chromium";
  }): Promise<BrowserStageState> {
    const nextWorkspace = path.resolve(opts.projectWorkspaceDir);
    const workspaceChanged = this.projectWorkspaceDir !== nextWorkspace;
    const channelChanged = Boolean(
      opts.preferredBrowserChannel &&
        opts.preferredBrowserChannel !== this.preferredChannelSetting
    );

    this.projectWorkspaceDir = nextWorkspace;
    if (opts.frontendUrl !== undefined) {
      this.defaultFrontendUrl = opts.frontendUrl.trim();
    }
    if (opts.preferredBrowserChannel) {
      this.preferredChannelSetting = opts.preferredBrowserChannel;
    }

    if (!workspaceChanged && !channelChanged) {
      return this.getState();
    }

    const epoch = workspaceChanged ? ++this.navigationEpoch : this.navigationEpoch;

    if (workspaceChanged) {
      this.diagnostics = [];
      this.consoleErrorCount = 0;
      this.networkErrorCount = 0;
      this.recentConsoleDedup = null;
      this.recentNetworkDedup.clear();
      this.inflightRequests.clear();
      this.lastScreencastFrame = null;
      this.lastError = undefined;
      this.activeAuthOrigins = [];
      for (const t of this.targetsById.values()) {
        t.loadError = null;
        t.isLoading = false;
        t.pendingNavigationUrl = undefined;
      }
      this.emitState();
    }

    if (this.persistentCtx) {
      this.contextTransitionChain = this.contextTransitionChain
        .then(async () => {
          if (channelChanged && this.persistentCtx) {
            await this.dispose();
            await this.ensureStarted();
            return;
          }
          if (workspaceChanged && this.persistentCtx) {
            await this.performProjectBrowserIsolation(epoch);
          }
        })
        .catch(() => undefined);
      await this.contextTransitionChain;
    }

    this.emitState();
    return this.getState();
  }

  private async performProjectBrowserIsolation(epoch: number): Promise<void> {
    if (epoch !== this.navigationEpoch || !this.persistentCtx) return;

    // Close extra secondary pages from the previous project so no background page leaks logs
    const pages = this.persistentCtx.pages();
    for (let i = 1; i < pages.length; i++) {
      await pages[i].close().catch(() => undefined);
    }

    // Strictly clear previous project's cookies across Playwright context and CDP Network domain
    await this.persistentCtx.clearCookies().catch(() => undefined);
    const active = await this.ensureActiveTarget();
    if (active && this.cdp) {
      await this.cdp.send("Network.clearBrowserCookies", {}, active.sessionId).catch(() => undefined);
      await this.clearAuthInitScriptsOnTarget(active.sessionId);
      await this.cdp
        .send("Page.navigate", { url: "about:blank" }, active.sessionId)
        .catch(() => undefined);
      active.url = "about:blank";
      active.title = "";
      active.loadError = null;
      active.isLoading = false;
      active.pendingNavigationUrl = undefined;
    }

    if (epoch !== this.navigationEpoch) return;
    this.lastScreencastFrame = null;
    this.diagnostics = [];
    this.consoleErrorCount = 0;
    this.networkErrorCount = 0;
    this.recentNetworkDedup.clear();

    // Load the newly bound project's saved storageState.json if present
    await this.applySavedStorageStateIfPresent();

    if (epoch !== this.navigationEpoch) return;

    if (this.defaultFrontendUrl) {
      const norm = normalizeUrl(this.defaultFrontendUrl);
      if (norm.ok) {
        await this.navigate(norm.url).catch(() => undefined);
        return;
      }
    }

    if (active) {
      await this.refreshNavigationHistory(active);
    }
    this.emitState();
  }

  getState(): BrowserStageState {
    const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
    const authPath = this.getStorageStatePath();
    const authExists = fs.existsSync(authPath);
    let savedAuthUpdatedAt: string | undefined;
    if (authExists) {
      try {
        savedAuthUpdatedAt = fs.statSync(authPath).mtime.toISOString();
      } catch {
        savedAuthUpdatedAt = undefined;
      }
    }

    return {
      running: Boolean(this.persistentCtx && this.cdpHttpEndpoint),
      isLoading: Boolean(active?.isLoading),
      loadError: active?.loadError ?? null,
      channelLabel: this.channelLabel,
      cdpEndpoint: this.cdpHttpEndpoint,
      activeTargetId: active?.targetId,
      currentUrl: active?.url ?? "",
      pageTitle: active?.title ?? "",
      canGoBack: Boolean(active?.canGoBack),
      canGoForward: Boolean(active?.canGoForward),
      viewportMode: this.viewportMode,
      viewportWidth: this.viewportWidth,
      viewportHeight: this.viewportHeight,
      hasSavedAuth: authExists,
      savedAuthPath: authExists ? authPath : undefined,
      savedAuthUpdatedAt,
      consoleErrorCount: this.consoleErrorCount,
      networkErrorCount: this.networkErrorCount,
      diagnostics: [...this.diagnostics],
      lastScreencastFrame: this.lastScreencastFrame,
      lastError: this.lastError,
    };
  }

  async ensureStarted(): Promise<BrowserStageState> {
    if (this.persistentCtx && this.cdpHttpEndpoint) {
      return this.getState();
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.doStart().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async doStart(): Promise<BrowserStageState> {
    this.lastError = undefined;
    const detectedChannel = detectPreferredBrowserChannel(this.preferredChannelSetting);
    const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-browser-"));
    this.profileDir = tmpProfile;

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
      width: this.viewportWidth,
      height: this.viewportHeight,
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
        this.channelLabel =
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
        this.channelLabel = "Bundled Chromium";
      }

      this.persistentCtx = ctx;
      ctx.on("close", () => {
        this.cleanupSessionRefs();
        this.emitState();
      });

      const { httpEndpoint, wsEndpoint } = await this.readDevToolsEndpoint(tmpProfile);
      this.cdpHttpEndpoint = httpEndpoint;

      const mux = new RawCdpMultiplexer();
      await mux.connect(wsEndpoint);
      this.cdp = mux;
      mux.onEvent((ev) => this.handleCdpEvent(ev));

      await this.applySavedStorageStateIfPresent();

      await mux.send("Target.setDiscoverTargets", { discover: true });
      const { targetInfos } = await mux.send<{
        targetInfos: Array<{ targetId: string; type: string; url: string; title: string }>;
      }>("Target.getTargets");

      for (const info of targetInfos ?? []) {
        if (isTrackablePageTarget(info)) {
          await this.attachAndActivatePageTarget(info.targetId, info.url, info.title);
        }
      }

      if (
        this.defaultFrontendUrl &&
        (!this.activeTargetId || this.getState().currentUrl === "about:blank")
      ) {
        const norm = normalizeUrl(this.defaultFrontendUrl);
        if (norm.ok) {
          await this.navigate(norm.url).catch(() => undefined);
        }
      }

      this.emitState();
      return this.getState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `启动受控浏览器失败：${msg}`;
      this.cleanupSessionRefs();
      this.emitState();
      throw new Error(this.lastError);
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

  private async clearAuthInitScriptsOnTarget(sessionId: string): Promise<void> {
    if (!this.cdp) return;
    const ids = this.authInitScriptIdsBySession.get(sessionId);
    if (!ids?.length) return;
    this.authInitScriptIdsBySession.delete(sessionId);
    for (const identifier of ids) {
      await this.cdp
        .send("Page.removeScriptToEvaluateOnNewDocument", { identifier }, sessionId)
        .catch(() => undefined);
    }
  }

  private async installAuthInitScriptsOnTarget(sessionId: string): Promise<void> {
    if (!this.cdp || this.activeAuthOrigins.length === 0) return;
    await this.clearAuthInitScriptsOnTarget(sessionId);
    const serialized = JSON.stringify(this.activeAuthOrigins);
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
      const res = await this.cdp.send<{ identifier?: string }>(
        "Page.addScriptToEvaluateOnNewDocument",
        { source },
        sessionId
      );
      if (res?.identifier) {
        this.authInitScriptIdsBySession.set(sessionId, [res.identifier]);
      }
    } catch {
      // Ignore closed session
    }
  }

  private async applySavedStorageStateIfPresent(): Promise<void> {
    if (!this.persistentCtx) return;
    const authPath = this.getStorageStatePath();
    this.activeAuthOrigins = [];
    if (!fs.existsSync(authPath)) return;

    try {
      const parsed = JSON.parse(fs.readFileSync(authPath, "utf-8")) as {
        cookies?: Array<any>;
        origins?: Array<{ origin: string; localStorage?: Array<{ name: string; value: string }> }>;
      };

      if (Array.isArray(parsed.cookies) && parsed.cookies.length > 0) {
        await this.persistentCtx.addCookies(parsed.cookies);
      }

      if (Array.isArray(parsed.origins) && parsed.origins.length > 0) {
        this.activeAuthOrigins = parsed.origins.filter(
          (o) => o && typeof o.origin === "string" && Array.isArray(o.localStorage)
        );
        for (const t of this.targetsById.values()) {
          await this.installAuthInitScriptsOnTarget(t.sessionId);
        }
      }
    } catch {
      // Ignore malformed auth file
    }
  }

  private async attachAndActivatePageTarget(
    targetId: string,
    initialUrl = "about:blank",
    initialTitle = ""
  ): Promise<void> {
    if (!this.cdp) return;
    const existing = this.targetsById.get(targetId);
    if (existing) {
      await this.switchActiveTarget(targetId);
      return;
    }
    if (this.attachingTargets.has(targetId)) return;
    this.attachingTargets.add(targetId);

    try {
      const { sessionId } = await this.cdp.send<{ sessionId: string }>("Target.attachToTarget", {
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

      this.targetsById.set(targetId, tracked);
      this.targetsBySession.set(sessionId, tracked);

      await Promise.all([
        this.cdp.send("Page.enable", {}, sessionId),
        this.cdp.send("Runtime.enable", {}, sessionId),
        this.cdp.send("Console.enable", {}, sessionId),
        this.cdp.send("Network.enable", {}, sessionId),
        this.cdp
          .send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId)
          .catch(() => undefined),
      ]);

      const frameTreeRes = await this.cdp
        .send<{ frameTree?: { frame?: { id?: string } } }>("Page.getFrameTree", {}, sessionId)
        .catch(() => ({ frameTree: undefined }));
      if (frameTreeRes.frameTree?.frame?.id) {
        tracked.mainFrameId = frameTreeRes.frameTree.frame.id;
      }

      await this.installAuthInitScriptsOnTarget(sessionId);
      await this.refreshNavigationHistory(tracked);
      await this.switchActiveTarget(targetId);
    } catch {
      // Target may have closed rapidly during transient creation
    } finally {
      this.attachingTargets.delete(targetId);
    }
  }

  private async applyViewportAndScreencast(
    target: TrackedPageTarget,
    forceRestartScreencast: boolean
  ): Promise<void> {
    if (!this.cdp) return;

    await this.cdp
      .send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: this.viewportWidth,
          height: this.viewportHeight,
          deviceScaleFactor: 1,
          mobile: false,
        },
        target.sessionId
      )
      .catch(() => undefined);

    if (forceRestartScreencast && target.screencastActive) {
      target.screencastActive = false;
      await this.cdp.send("Page.stopScreencast", {}, target.sessionId).catch(() => undefined);
    }

    if (!target.screencastActive) {
      target.screencastActive = true;
      await this.cdp
        .send(
          "Page.startScreencast",
          {
            format: "jpeg",
            quality: 80,
            maxWidth: this.viewportWidth,
            maxHeight: this.viewportHeight,
            everyNthFrame: 1,
          },
          target.sessionId
        )
        .catch(() => undefined);
    }
  }

  private async switchActiveTarget(targetId: string): Promise<void> {
    if (!this.cdp) return;
    const next = this.targetsById.get(targetId);
    if (!next) return;

    const targetChanged = this.activeTargetId !== targetId;
    if (this.activeTargetId && targetChanged) {
      const prev = this.targetsById.get(this.activeTargetId);
      if (prev && prev.screencastActive) {
        prev.screencastActive = false;
        await this.cdp.send("Page.stopScreencast", {}, prev.sessionId).catch(() => undefined);
      }
      this.lastScreencastFrame = null;
    }

    this.activeTargetId = targetId;
    next.activatedAt = Date.now();
    await this.cdp
      .send("Emulation.setFocusEmulationEnabled", { enabled: true }, next.sessionId)
      .catch(() => undefined);

    await this.applyViewportAndScreencast(next, false);
    await this.refreshNavigationHistory(next);
    await this.captureImmediateFrame(next);
    this.emitState();
  }

  private isRenderablePageTarget(target: TrackedPageTarget): boolean {
    if (target.loadError) return false;
    if (!target.url || target.url === "about:blank") return false;
    if (isInternalBrowserSchemeUrl(target.url)) return false;
    return true;
  }

  private publishScreencastFrame(frame: BrowserScreencastFrame): void {
    this.lastScreencastFrame = frame;
    this.callbacks.onScreencastFrame(frame);
  }

  private async captureImmediateFrame(target: TrackedPageTarget): Promise<void> {
    if (!this.cdp || !this.isRenderablePageTarget(target)) return;
    try {
      const shot = await this.cdp.send<{ data?: string }>(
        "Page.captureScreenshot",
        { format: "jpeg", quality: 78 },
        target.sessionId
      );
      if (
        shot?.data &&
        this.activeTargetId === target.targetId &&
        this.isRenderablePageTarget(target)
      ) {
        this.publishScreencastFrame({
          targetId: target.targetId,
          dataBase64: shot.data,
          deviceWidth: this.viewportWidth,
          deviceHeight: this.viewportHeight,
          timestamp: Date.now(),
        });
      }
    } catch {
      // Ignore if page is mid-navigation
    }
  }

  private async refreshNavigationHistory(target: TrackedPageTarget): Promise<void> {
    if (!this.cdp) return;
    try {
      const hist = await this.cdp.send<{
        currentIndex: number;
        entries: Array<{ id: number; url: string; title: string }>;
      }>("Page.getNavigationHistory", {}, target.sessionId);
      const cur = hist.entries?.[hist.currentIndex];
      if (cur) {
        if (!cur.url.startsWith("chrome-error://")) {
          target.url = cur.url;
          target.title = cur.title || target.title;
        }
      }
      target.canGoBack = hist.currentIndex > 0;
      target.canGoForward = hist.currentIndex < (hist.entries?.length ?? 1) - 1;
    } catch {
      // Ignore closed target
    }
  }

  private handleCdpEvent(ev: RawCdpEvent): void {
    const p = ev.params ?? {};

    // Browser-level Target lifecycle events (covers both @playwright/mcp & external M3 *.spec.ts contexts)
    if (!ev.sessionId) {
      if (ev.method === "Target.targetCreated") {
        const info = (p.targetInfo ?? {}) as {
          targetId?: string;
          type?: string;
          url?: string;
          title?: string;
        };
        if (info.targetId && isTrackablePageTarget(info)) {
          void this.attachAndActivatePageTarget(info.targetId, info.url ?? "", info.title ?? "");
        }
      } else if (ev.method === "Target.targetInfoChanged") {
        const info = (p.targetInfo ?? {}) as {
          targetId?: string;
          type?: string;
          url?: string;
          title?: string;
        };
        if (info.targetId && isTrackablePageTarget(info)) {
          const tracked = this.targetsById.get(info.targetId);
          if (!tracked) {
            void this.attachAndActivatePageTarget(info.targetId, info.url ?? "", info.title ?? "");
          } else {
            const isChromeErr = Boolean(info.url?.startsWith("chrome-error://"));
            const urlChanged = Boolean(!isChromeErr && info.url && info.url !== tracked.url);
            if (info.url && !isChromeErr) {
              tracked.url = info.url;
            }
            if (info.title !== undefined && !isChromeErr) {
              tracked.title = info.title;
            }
            void this.refreshNavigationHistory(tracked).then(() => this.emitState());
            if (
              urlChanged &&
              info.url !== "about:blank" &&
              !isChromeErr &&
              this.activeTargetId !== info.targetId
            ) {
              void this.switchActiveTarget(info.targetId);
            } else {
              this.emitState();
            }
          }
        }
      } else if (ev.method === "Target.targetDestroyed") {
        const targetId = typeof p.targetId === "string" ? p.targetId : undefined;
        if (targetId) {
          this.handleTargetDestroyed(targetId);
        }
      }
      return;
    }

    // Target-session scoped events
    const target = this.targetsBySession.get(ev.sessionId);
    if (!target) return;

    if (ev.method === "Page.screencastFrame") {
      const ackSessionId = p.sessionId as number;
      if (this.cdp && typeof ackSessionId === "number") {
        void this.cdp
          .send("Page.screencastFrameAck", { sessionId: ackSessionId }, target.sessionId)
          .catch(() => undefined);
      }
      // Never forward or cache Chrome's white-background native error page or blank page
      if (
        this.activeTargetId === target.targetId &&
        typeof p.data === "string" &&
        this.isRenderablePageTarget(target)
      ) {
        const meta = (p.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number };
        this.publishScreencastFrame({
          targetId: target.targetId,
          dataBase64: p.data,
          deviceWidth: meta.deviceWidth || this.viewportWidth,
          deviceHeight: meta.deviceHeight || this.viewportHeight,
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
          this.emitState();
        }
      }
      return;
    }

    if (ev.method === "Page.frameStoppedLoading") {
      const frameId = typeof p.frameId === "string" ? p.frameId : undefined;
      if (!target.mainFrameId || frameId === target.mainFrameId) {
        target.isLoading = false;
        this.emitState();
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
          if (this.activeTargetId === target.targetId) {
            this.lastScreencastFrame = null;
          }
          this.emitState();
          return;
        }

        if (frame.url) {
          target.url = frame.url;
          target.loadError = null;
          if (frame.url === "about:blank") {
            target.isLoading = false;
            if (this.activeTargetId === target.targetId) {
              this.lastScreencastFrame = null;
            }
          }
        }
        void this.refreshNavigationHistory(target).then(() => {
          if (
            frame.url &&
            frame.url !== "about:blank" &&
            this.activeTargetId !== target.targetId
          ) {
            void this.switchActiveTarget(target.targetId);
          } else {
            this.emitState();
          }
        });
      }
      return;
    }

    if (ev.method === "Page.loadEventFired" || ev.method === "Page.navigatedWithinDocument") {
      target.isLoading = false;
      void this.refreshNavigationHistory(target).then(() => {
        if (this.activeTargetId === target.targetId) {
          void this.captureImmediateFrame(target);
        }
        this.emitState();
      });
      return;
    }

    // Dual Console listeners (PI-Desktop spec ②: Runtime.consoleAPICalled + Console.messageAdded)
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
        this.recordDiagnostic({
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
        this.recordDiagnostic({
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
      this.recordDiagnostic({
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
        reqType === "Document" && (!target.mainFrameId || !frameId || frameId === target.mainFrameId);

      if (isMainDocument && req.url !== "about:blank") {
        target.pendingNavigationUrl = req.url;
        target.url = req.url;
        target.isLoading = true;
        target.loadError = null;
        if (this.activeTargetId !== target.targetId) {
          void this.switchActiveTarget(target.targetId);
        } else {
          this.emitState();
        }
      }

      if (this.inflightRequests.size > 400) {
        const oldestKey = this.inflightRequests.keys().next().value;
        if (oldestKey) this.inflightRequests.delete(oldestKey);
      }
      this.inflightRequests.set(requestId, {
        url: req.url,
        method: req.method ?? "GET",
        isMainDocument,
        epoch: this.navigationEpoch,
      });
      return;
    }

    if (ev.method === "Network.responseReceived") {
      const requestId = typeof p.requestId === "string" ? p.requestId : "";
      const meta = requestId ? this.inflightRequests.get(requestId) : undefined;
      if (requestId) this.inflightRequests.delete(requestId);
      if (meta && meta.epoch !== this.navigationEpoch) return;

      const res = (p.response ?? {}) as { status?: number; statusText?: string; url?: string };
      if (
        typeof res.status === "number" &&
        res.status >= 400 &&
        res.url &&
        !res.url.startsWith("data:") &&
        !isInternalBrowserSchemeUrl(res.url)
      ) {
        this.recordDiagnostic({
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
      const meta = requestId ? this.inflightRequests.get(requestId) : undefined;
      if (requestId) this.inflightRequests.delete(requestId);
      if (meta && meta.epoch !== this.navigationEpoch) return;
      if (p.canceled === true) {
        if (meta?.isMainDocument) {
          target.isLoading = false;
          this.emitState();
        }
        return;
      }

      const errText = String(p.errorText ?? "net::ERR_FAILED");
      if (/ERR_ABORTED/i.test(errText)) {
        if (meta?.isMainDocument) {
          target.isLoading = false;
          this.emitState();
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
        if (this.activeTargetId === target.targetId) {
          this.lastScreencastFrame = null;
        }
      }

      const reqLabel = meta ? `${meta.method} ${meta.url}` : failedUrl;
      this.recordDiagnostic({
        kind: "network",
        level: "error",
        url: failedUrl,
        text: `${errText} · ${reqLabel}`,
      });
      this.emitState();
    }
  }

  private handleTargetDestroyed(targetId: string): void {
    const removed = this.targetsById.get(targetId);
    if (!removed) return;
    this.targetsById.delete(targetId);
    this.targetsBySession.delete(removed.sessionId);
    this.authInitScriptIdsBySession.delete(removed.sessionId);

    if (this.activeTargetId === targetId) {
      this.activeTargetId = undefined;
      this.lastScreencastFrame = null;
      const candidates = [...this.targetsById.values()].sort(
        (a, b) => b.activatedAt - a.activatedAt
      );
      if (candidates[0]) {
        void this.switchActiveTarget(candidates[0].targetId);
        return;
      }
    }
    this.emitState();
  }

  private recordDiagnostic(input: {
    kind: BrowserDiagnosticEntry["kind"];
    level: BrowserDiagnosticEntry["level"];
    text: string;
    url?: string;
    status?: number;
  }): void {
    if (isInternalBrowserSchemeUrl(input.url)) return;

    const nowMs = Date.now();
    if (input.kind === "console") {
      const dedupKey = `${input.level}:${input.text}`;
      if (
        this.recentConsoleDedup &&
        this.recentConsoleDedup.key === dedupKey &&
        nowMs - this.recentConsoleDedup.ts < 90
      ) {
        return;
      }
      this.recentConsoleDedup = { key: dedupKey, ts: nowMs };
    } else if (input.kind === "network") {
      const netKey = `${input.status ?? ""}|${input.url ?? ""}|${input.text}`;
      const prevNetTs = this.recentNetworkDedup.get(netKey);
      const lastEntry = this.diagnostics[this.diagnostics.length - 1];
      const isConsecutiveDuplicate =
        lastEntry?.kind === "network" &&
        lastEntry.text === input.text &&
        lastEntry.url === input.url;

      if ((prevNetTs !== undefined && nowMs - prevNetTs < 30_000) || isConsecutiveDuplicate) {
        this.recentNetworkDedup.set(netKey, nowMs);
        return;
      }
      if (this.recentNetworkDedup.size > 120) {
        const oldest = this.recentNetworkDedup.keys().next().value;
        if (oldest) this.recentNetworkDedup.delete(oldest);
      }
      this.recentNetworkDedup.set(netKey, nowMs);
    }

    const timestamp = new Date(nowMs).toISOString();
    let evidencePath: string | undefined;

    if (input.level === "error") {
      if (input.kind === "network") this.networkErrorCount += 1;
      else this.consoleErrorCount += 1;

      try {
        evidencePath = this.getDiagnosticsEvidencePath();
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

    this.diagnostics.push(entry);
    if (this.diagnostics.length > MAX_CONSOLE_MESSAGES) {
      this.diagnostics.splice(0, this.diagnostics.length - MAX_CONSOLE_MESSAGES);
    }
    this.emitState();
  }

  clearDiagnostics(): BrowserStageState {
    this.diagnostics = [];
    this.consoleErrorCount = 0;
    this.networkErrorCount = 0;
    this.recentConsoleDedup = null;
    this.recentNetworkDedup.clear();
    this.emitState();
    return this.getState();
  }

  async setViewport(input: {
    mode: BrowserViewportMode;
    width?: number;
    height?: number;
  }): Promise<BrowserStageState> {
    const nextMode: BrowserViewportMode = input.mode === "desktop" ? "desktop" : "fit";
    let nextW = this.viewportWidth;
    let nextH = this.viewportHeight;

    if (nextMode === "desktop") {
      nextW = DEFAULT_DESKTOP_VIEWPORT.width;
      nextH = DEFAULT_DESKTOP_VIEWPORT.height;
    } else if (typeof input.width === "number" && typeof input.height === "number") {
      if (input.width < 240 || input.height < 180) {
        return this.getState();
      }
      nextW = Math.max(240, Math.min(3840, Math.round(input.width)));
      nextH = Math.max(180, Math.min(2160, Math.round(input.height)));
    }

    if (
      this.viewportMode === nextMode &&
      this.viewportWidth === nextW &&
      this.viewportHeight === nextH
    ) {
      return this.getState();
    }

    this.viewportMode = nextMode;
    this.viewportWidth = nextW;
    this.viewportHeight = nextH;

    const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
    if (active && this.cdp) {
      await this.applyViewportAndScreencast(active, true);
      await this.captureImmediateFrame(active);
    }

    this.emitState();
    return this.getState();
  }

  async navigate(rawUrl: string): Promise<{
    ok: boolean;
    normalizedUrl?: string;
    state: BrowserStageState;
    error?: string;
  }> {
    const norm = normalizeUrl(rawUrl);
    if (!norm.ok) {
      return { ok: false, state: this.getState(), error: norm.error };
    }

    await this.ensureStarted();
    const active = await this.ensureActiveTarget();
    if (!active || !this.cdp) {
      return { ok: false, state: this.getState(), error: "当前没有可用的受控浏览器标签页" };
    }

    active.pendingNavigationUrl = norm.url;
    active.url = norm.url;
    active.loadError = null;
    active.isLoading = true;
    this.emitState();

    try {
      const navRes = await this.cdp.send<{ frameId?: string; errorText?: string }>(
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
        this.lastScreencastFrame = null;
        this.recordDiagnostic({
          kind: "network",
          level: "error",
          url: norm.url,
          text: `${navRes.errorText} · GET ${norm.url}`,
        });
        this.emitState();
        return {
          ok: false,
          normalizedUrl: norm.url,
          state: this.getState(),
          error: active.loadError.message,
        };
      }

      await this.refreshNavigationHistory(active);
      this.emitState();
      return { ok: true, normalizedUrl: norm.url, state: this.getState() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      active.isLoading = false;
      this.emitState();
      return { ok: false, normalizedUrl: norm.url, state: this.getState(), error: msg };
    }
  }

  async stopLoading(): Promise<BrowserStageState> {
    const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
    if (!active || !this.cdp) return this.getState();
    await this.cdp.send("Page.stopLoading", {}, active.sessionId).catch(() => undefined);
    active.isLoading = false;
    await this.refreshNavigationHistory(active);
    this.emitState();
    return this.getState();
  }

  async goBack(): Promise<BrowserStageState> {
    const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
    if (!active || !this.cdp) return this.getState();
    const hist = await this.cdp.send<{
      currentIndex: number;
      entries: Array<{ id: number; url: string }>;
    }>("Page.getNavigationHistory", {}, active.sessionId);
    if (hist.currentIndex > 0) {
      const targetEntry = hist.entries[hist.currentIndex - 1];
      if (targetEntry) {
        active.loadError = null;
        active.isLoading = true;
        await this.cdp.send(
          "Page.navigateToHistoryEntry",
          { entryId: targetEntry.id },
          active.sessionId
        );
      }
    }
    await this.refreshNavigationHistory(active);
    this.emitState();
    return this.getState();
  }

  async goForward(): Promise<BrowserStageState> {
    const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
    if (!active || !this.cdp) return this.getState();
    const hist = await this.cdp.send<{
      currentIndex: number;
      entries: Array<{ id: number; url: string }>;
    }>("Page.getNavigationHistory", {}, active.sessionId);
    if (hist.currentIndex < hist.entries.length - 1) {
      const targetEntry = hist.entries[hist.currentIndex + 1];
      if (targetEntry) {
        active.loadError = null;
        active.isLoading = true;
        await this.cdp.send(
          "Page.navigateToHistoryEntry",
          { entryId: targetEntry.id },
          active.sessionId
        );
      }
    }
    await this.refreshNavigationHistory(active);
    this.emitState();
    return this.getState();
  }

  async reload(): Promise<BrowserStageState> {
    const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
    if (!active || !this.cdp) return this.getState();
    if (active.loadError?.url) {
      const retryRes = await this.navigate(active.loadError.url);
      return retryRes.state;
    }
    active.loadError = null;
    active.isLoading = true;
    this.emitState();
    await this.cdp.send("Page.reload", { ignoreCache: false }, active.sessionId);
    return this.getState();
  }

  async dispatchMouse(input: BrowserMouseInput): Promise<void> {
    const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
    if (!active || !this.cdp || active.loadError) return;
    await this.cdp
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

  async dispatchKey(input: BrowserKeyInput): Promise<void> {
    const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
    if (!active || !this.cdp || active.loadError) return;

    if (input.type === "insertText") {
      if (input.text) {
        await this.cdp
          .send("Input.insertText", { text: input.text }, active.sessionId)
          .catch(() => undefined);
      }
      return;
    }

    await this.cdp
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

  async saveStorageState(): Promise<{
    ok: boolean;
    savedPath?: string;
    cookieCount?: number;
    originCount?: number;
    state: BrowserStageState;
    error?: string;
  }> {
    await this.ensureStarted();
    if (!this.persistentCtx) {
      return { ok: false, state: this.getState(), error: "受控浏览器尚未启动" };
    }

    try {
      const authPath = this.getStorageStatePath();
      fs.mkdirSync(path.dirname(authPath), { recursive: true });
      const stateJson = await this.persistentCtx.storageState();

      // Also merge cookies from active target's Network domain in case an isolated context is active
      const active = this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
      if (active && this.cdp) {
        const netCookies = await this.cdp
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
      this.emitState();
      return {
        ok: true,
        savedPath: authPath,
        cookieCount: stateJson.cookies.length,
        originCount: stateJson.origins.length,
        state: this.getState(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, state: this.getState(), error: `保存登录态失败：${msg}` };
    }
  }

  private async ensureActiveTarget(): Promise<TrackedPageTarget | undefined> {
    if (this.activeTargetId && this.targetsById.has(this.activeTargetId)) {
      return this.targetsById.get(this.activeTargetId);
    }
    if (this.persistentCtx) {
      const page = await this.persistentCtx.newPage();
      await page.goto("about:blank");
      await new Promise((r) => setTimeout(r, 120));
    }
    return this.activeTargetId ? this.targetsById.get(this.activeTargetId) : undefined;
  }

  private emitState(): void {
    this.callbacks.onStateChanged(this.getState());
  }

  private cleanupSessionRefs(): void {
    this.cdp?.close();
    this.cdp = null;
    this.persistentCtx = null;
    this.cdpHttpEndpoint = undefined;
    this.targetsById.clear();
    this.targetsBySession.clear();
    this.attachingTargets.clear();
    this.inflightRequests.clear();
    this.authInitScriptIdsBySession.clear();
    this.activeTargetId = undefined;
    this.lastScreencastFrame = null;
    if (this.profileDir) {
      try {
        fs.rmSync(this.profileDir, { recursive: true, force: true });
      } catch {
        // Ignore locked temp profile cleanup race on Windows
      }
      this.profileDir = null;
    }
  }

  async dispose(): Promise<void> {
    const ctx = this.persistentCtx;
    this.persistentCtx = null;
    this.cdp?.close();
    this.cdp = null;
    if (ctx) {
      await ctx.close().catch(() => undefined);
    }
    this.cleanupSessionRefs();
  }
}
