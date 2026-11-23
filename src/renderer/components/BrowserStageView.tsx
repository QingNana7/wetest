import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  Globe,
  KeyRound,
  Lock,
  Maximize2,
  Monitor,
  Play,
  RotateCw,
  Terminal,
  Trash2,
  WifiOff,
  X,
  Zap,
} from "lucide-react";
import type {
  BrowserAgentActionEvent,
  BrowserLoadError,
  BrowserScreencastFrame,
  BrowserStageState,
  ProjectProfile,
} from "../../shared/ipc-types.js";

interface BrowserStageViewProps {
  activeProject: ProjectProfile | null;
  isVisible?: boolean;
  onSwitchToTerminal?: () => void;
  onToast: (msg: string) => void;
}

interface RippleBurst {
  id: string;
  pctX: number;
  pctY: number;
}

interface OverlayBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function clampPercent(val: number): number {
  return Math.max(0, Math.min(100, val));
}

function computeCdpModifiers(e: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): number {
  return (
    (e.altKey ? 1 : 0) |
    (e.ctrlKey ? 2 : 0) |
    (e.metaKey ? 4 : 0) |
    (e.shiftKey ? 8 : 0)
  );
}

function mapMouseButton(button: number): "left" | "middle" | "right" | "none" {
  if (button === 0) return "left";
  if (button === 1) return "middle";
  if (button === 2) return "right";
  return "none";
}

function isLocalConnectionRefused(err: BrowserLoadError): boolean {
  if (!/ERR_CONNECTION_REFUSED|ERR_ADDRESS_UNREACHABLE/i.test(err.code)) {
    return false;
  }
  try {
    const parsed = new URL(err.url);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host === "0.0.0.0" ||
      host === "[::1]" ||
      host === "::1" ||
      /^127\.\d+\.\d+\.\d+$/.test(host) ||
      /^10\.\d+\.\d+\.\d+$/.test(host) ||
      /^192\.168\.\d+\.\d+$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)
    );
  } catch {
    return true;
  }
}

export const BrowserStageView: React.FC<BrowserStageViewProps> = ({
  activeProject,
  isVisible = true,
  onSwitchToTerminal,
  onToast,
}) => {
  const projectKey = activeProject?.id ?? "_unbound";
  const activeProjectKeyRef = useRef(projectKey);
  activeProjectKeyRef.current = projectKey;

  const [stageState, setStageState] = useState<BrowserStageState | null>(null);
  const [urlInput, setUrlInput] = useState<string>("");
  const [urlFocused, setUrlFocused] = useState(false);
  const [canvasFocused, setCanvasFocused] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [savingAuth, setSavingAuth] = useState(false);

  // Zero-DOM-pollution external AI cursor, bounding highlight, ripple & action label state
  const [activeAction, setActiveAction] = useState<BrowserAgentActionEvent | null>(null);
  const [overlayFading, setOverlayFading] = useState(false);
  const [ripples, setRipples] = useState<RippleBurst[]>([]);
  const [overlayBox, setOverlayBox] = useState<OverlayBox | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = useRef(false);
  const frameSeqRef = useRef(0);
  const lastDrawnFrameTsRef = useRef(0);
  const frameDimensionsRef = useRef({ width: 1280, height: 800 });
  const moveRafRef = useRef<number | null>(null);

  // Per-project renderer caches for 0ms instant restore on project switch
  const stateCacheByProjectRef = useRef<Record<string, BrowserStageState>>({});
  const frameCacheByProjectRef = useRef<Record<string, BrowserScreencastFrame | null>>({});

  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearOverlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const measureOverlayBox = useCallback(() => {
    const vp = viewportRef.current;
    const cv = canvasRef.current;
    if (!vp || !cv || cv.style.display === "none") {
      setOverlayBox(null);
      return;
    }
    const vpRect = vp.getBoundingClientRect();
    const cvRect = cv.getBoundingClientRect();
    if (cvRect.width <= 0 || cvRect.height <= 0) {
      setOverlayBox(null);
      return;
    }
    setOverlayBox({
      left: cvRect.left - vpRect.left,
      top: cvRect.top - vpRect.top,
      width: cvRect.width,
      height: cvRect.height,
    });
  }, []);

  const drawFrame = useCallback(
    (frame: BrowserScreencastFrame) => {
      frameCacheByProjectRef.current[frame.projectId] = frame;
      if (frame.projectId !== activeProjectKeyRef.current) {
        return;
      }
      const seq = ++frameSeqRef.current;
      lastDrawnFrameTsRef.current = frame.timestamp;
      const img = new Image();
      img.onload = () => {
        if (seq < frameSeqRef.current || frame.projectId !== activeProjectKeyRef.current) {
          return;
        }
        const canvas = canvasRef.current;
        if (!canvas) return;
        const w = frame.deviceWidth || img.naturalWidth || 1280;
        const h = frame.deviceHeight || img.naturalHeight || 800;
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        frameDimensionsRef.current = { width: w, height: h };
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          setHasFrame(true);
          requestAnimationFrame(measureOverlayBox);
        }
      };
      img.src = `data:image/jpeg;base64,${frame.dataBase64}`;
    },
    [measureOverlayBox]
  );

  const applyStageState = useCallback(
    (st: BrowserStageState) => {
      stateCacheByProjectRef.current[st.projectId] = st;
      if (st.lastScreencastFrame !== undefined) {
        frameCacheByProjectRef.current[st.projectId] = st.lastScreencastFrame;
      }
      if (st.projectId !== activeProjectKeyRef.current) {
        return;
      }

      setStageState(st);
      if (
        !st.running ||
        st.loadError ||
        !st.currentUrl ||
        st.currentUrl === "about:blank" ||
        st.lastScreencastFrame === null
      ) {
        if (!st.lastScreencastFrame) {
          setHasFrame(false);
          lastDrawnFrameTsRef.current = 0;
        }
      } else if (
        st.lastScreencastFrame &&
        st.lastScreencastFrame.timestamp !== lastDrawnFrameTsRef.current
      ) {
        drawFrame(st.lastScreencastFrame);
      }
    },
    [drawFrame]
  );

  const ensureBrowserStarted = useCallback(
    async (targetPid: string) => {
      setStarting(true);
      try {
        const st = await window.qaDesktop.browserStart(targetPid);
        applyStageState(st);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      } finally {
        if (activeProjectKeyRef.current === targetPid) {
          setStarting(false);
        }
      }
    },
    [applyStageState, onToast]
  );

  // Subscribe once to browser state, frame, and AI action events across all project instances
  useEffect(() => {
    const unsubState = window.qaDesktop.onBrowserState((st) => {
      applyStageState(st);
    });
    const unsubFrame = window.qaDesktop.onBrowserFrame((frame) => {
      drawFrame(frame);
    });
    const unsubAction = window.qaDesktop.onBrowserAgentAction((action) => {
      if (action.projectId !== activeProjectKeyRef.current) return;

      setActiveAction(action);
      setOverlayFading(false);
      requestAnimationFrame(measureOverlayBox);

      if (action.kind === "click" || action.kind === "input" || action.kind === "select") {
        const pctX = clampPercent((action.x / Math.max(1, action.viewportWidth)) * 100);
        const pctY = clampPercent((action.y / Math.max(1, action.viewportHeight)) * 100);
        setRipples((prev) => [...prev.slice(-5), { id: action.id, pctX, pctY }]);
        setTimeout(() => {
          setRipples((prev) => prev.filter((r) => r.id !== action.id));
        }, 650);
      }

      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
      if (clearOverlayTimerRef.current) clearTimeout(clearOverlayTimerRef.current);

      fadeTimerRef.current = setTimeout(() => {
        setOverlayFading(true);
        clearOverlayTimerRef.current = setTimeout(() => {
          setActiveAction(null);
          setOverlayFading(false);
        }, 300);
      }, 1600);
    });

    return () => {
      unsubState();
      unsubFrame();
      unsubAction();
      if (moveRafRef.current !== null) cancelAnimationFrame(moveRafRef.current);
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
      if (clearOverlayTimerRef.current) clearTimeout(clearOverlayTimerRef.current);
    };
  }, [applyStageState, drawFrame, measureOverlayBox]);

  // 0ms restore on project switch + lazy start only when Browser tab is visible
  useEffect(() => {
    let cancelled = false;
    setActiveAction(null);
    setOverlayFading(false);
    setRipples([]);
    lastDrawnFrameTsRef.current = 0;

    const cachedState = stateCacheByProjectRef.current[projectKey];
    const cachedFrame = frameCacheByProjectRef.current[projectKey];
    if (cachedState) {
      setStageState(cachedState);
      if (
        cachedFrame &&
        cachedState.running &&
        !cachedState.loadError &&
        cachedState.currentUrl &&
        cachedState.currentUrl !== "about:blank"
      ) {
        drawFrame(cachedFrame);
      } else {
        setHasFrame(false);
      }
    } else {
      setStageState(null);
      setHasFrame(false);
    }

    void window.qaDesktop.browserGetState(projectKey).then((st) => {
      if (cancelled || activeProjectKeyRef.current !== projectKey) return;
      applyStageState(st);
      if (isVisible && !st.running) {
        void ensureBrowserStarted(projectKey);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [applyStageState, drawFrame, ensureBrowserStarted, isVisible, projectKey]);

  useEffect(() => {
    if (urlFocused) return;
    if (stageState?.currentUrl && stageState.currentUrl !== "about:blank") {
      setUrlInput(stageState.currentUrl);
    } else {
      setUrlInput(activeProject?.frontendUrl || "");
    }
  }, [activeProject?.id, activeProject?.frontendUrl, stageState?.currentUrl, urlFocused]);

  const viewportMode = stageState?.viewportMode ?? "fit";
  const visualPacing = stageState?.visualPacing ?? true;

  // ResizeObserver 1:1 viewport sync (`fit` mode) + `<canvas>` overlay alignment
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    let timer: ReturnType<typeof setTimeout> | null = null;

    const handleResize = (rawW: number, rawH: number) => {
      measureOverlayBox();
      if (viewportMode !== "fit") return;
      const w = Math.floor(rawW);
      const h = Math.floor(rawH);
      if (w < 240 || h < 180) return;
      if (timer) clearTimeout(timer);
      const targetPid = activeProjectKeyRef.current;
      timer = setTimeout(() => {
        void window.qaDesktop
          .browserSetViewport({ projectId: targetPid, mode: "fit", width: w, height: h })
          .then(applyStageState)
          .catch(() => undefined);
      }, 80);
    };

    handleResize(el.clientWidth, el.clientHeight);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      handleResize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [applyStageState, measureOverlayBox, projectKey, viewportMode]);

  const handleToggleViewportMode = async () => {
    if (viewportMode === "fit") {
      const next = await window.qaDesktop.browserSetViewport({
        projectId: projectKey,
        mode: "desktop",
        width: 1280,
        height: 800,
      });
      applyStageState(next);
    } else {
      const el = viewportRef.current;
      const w = el ? Math.floor(el.clientWidth) : undefined;
      const h = el ? Math.floor(el.clientHeight) : undefined;
      const next = await window.qaDesktop.browserSetViewport({
        projectId: projectKey,
        mode: "fit",
        width: w && w >= 240 ? w : undefined,
        height: h && h >= 180 ? h : undefined,
      });
      applyStageState(next);
    }
    requestAnimationFrame(measureOverlayBox);
  };

  const handleTogglePacing = async () => {
    const next = await window.qaDesktop.browserSetPacing({
      projectId: projectKey,
      visualPacing: !visualPacing,
    });
    applyStageState(next);
  };

  const navigateToTarget = async (rawTarget: string) => {
    const target = rawTarget.trim();
    if (!target) {
      onToast("请输入要访问的页面地址（如 localhost:3000）");
      return;
    }
    const res = await window.qaDesktop.browserNavigate({
      projectId: projectKey,
      rawUrl: target,
    });
    applyStageState(res.state);
    if (res.normalizedUrl) {
      setUrlInput(res.normalizedUrl);
    }
    if (!res.ok && res.error && !res.state.loadError) {
      onToast(res.error);
    } else if (res.ok) {
      imeInputRef.current?.focus();
    }
  };

  const handleNavigateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = urlInput.trim() || activeProject?.frontendUrl?.trim() || "";
    await navigateToTarget(target);
  };

  const handleSaveAuth = async () => {
    setSavingAuth(true);
    try {
      const res = await window.qaDesktop.browserSaveStorageState(projectKey);
      applyStageState(res.state);
      if (!res.ok) {
        if (res.error) onToast(res.error);
        return;
      }
      onToast(
        `已保存当前项目登录态（${res.cookieCount ?? 0} 个 Cookie，${res.originCount ?? 0} 个 Origin）至只读 evidence/auth/`
      );
    } finally {
      setSavingAuth(false);
    }
  };

  const toViewportCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    const { width, height } = frameDimensionsRef.current;
    const x = Math.max(
      0,
      Math.min(width, Math.round(((clientX - rect.left) / rect.width) * width))
    );
    const y = Math.max(
      0,
      Math.min(height, Math.round(((clientY - rect.top) / rect.height) * height))
    );
    return { x, y };
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    imeInputRef.current?.focus();
    setCanvasFocused(true);
    const { x, y } = toViewportCoords(e.clientX, e.clientY);
    void window.qaDesktop.browserDispatchMouse({
      projectId: projectKey,
      type: "mousePressed",
      x,
      y,
      button: mapMouseButton(e.button),
      clickCount: e.detail || 1,
      modifiers: computeCdpModifiers(e),
    });
  };

  const handleCanvasMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = toViewportCoords(e.clientX, e.clientY);
    void window.qaDesktop.browserDispatchMouse({
      projectId: projectKey,
      type: "mouseReleased",
      x,
      y,
      button: mapMouseButton(e.button),
      clickCount: e.detail || 1,
      modifiers: computeCdpModifiers(e),
    });
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const clientX = e.clientX;
    const clientY = e.clientY;
    const modifiers = computeCdpModifiers(e);
    const targetPid = projectKey;
    if (moveRafRef.current !== null) return;
    moveRafRef.current = requestAnimationFrame(() => {
      moveRafRef.current = null;
      const { x, y } = toViewportCoords(clientX, clientY);
      void window.qaDesktop.browserDispatchMouse({
        projectId: targetPid,
        type: "mouseMoved",
        x,
        y,
        button: "none",
        modifiers,
      });
    });
  };

  const handleCanvasWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const { x, y } = toViewportCoords(e.clientX, e.clientY);
    void window.qaDesktop.browserDispatchMouse({
      projectId: projectKey,
      type: "mouseWheel",
      x,
      y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
      modifiers: computeCdpModifiers(e),
    });
  };

  const handleImeKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

    const modifiers = computeCdpModifiers(e);
    const hasCmdOrCtrl = e.metaKey || e.ctrlKey;

    if (hasCmdOrCtrl && e.key.toLowerCase() === "v") {
      return;
    }

    e.preventDefault();
    const keyCode = e.keyCode || 0;

    if (!hasCmdOrCtrl && !e.altKey && e.key.length === 1 && e.key.charCodeAt(0) > 127) {
      void window.qaDesktop.browserDispatchKey({
        projectId: projectKey,
        type: "insertText",
        text: e.key,
      });
      return;
    }

    const text =
      !hasCmdOrCtrl && !e.altKey
        ? e.key === "Enter"
          ? "\r"
          : e.key.length === 1
            ? e.key
            : undefined
        : undefined;

    void window.qaDesktop.browserDispatchKey({
      projectId: projectKey,
      type: "keyDown",
      key: e.key,
      code: e.code,
      text,
      windowsVirtualKeyCode: keyCode,
      modifiers,
    });
  };

  const handleImeKeyUp = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") {
      return;
    }
    e.preventDefault();
    void window.qaDesktop.browserDispatchKey({
      projectId: projectKey,
      type: "keyUp",
      key: e.key,
      code: e.code,
      windowsVirtualKeyCode: e.keyCode || 0,
      modifiers: computeCdpModifiers(e),
    });
  };

  const handleImeCompositionStart = () => {
    isComposingRef.current = true;
  };

  const handleImeCompositionEnd = (e: React.CompositionEvent<HTMLTextAreaElement>) => {
    isComposingRef.current = false;
    const committed = e.data;
    if (imeInputRef.current) {
      imeInputRef.current.value = "";
    }
    if (committed) {
      void window.qaDesktop.browserDispatchKey({
        projectId: projectKey,
        type: "insertText",
        text: committed,
      });
    }
  };

  const handleImePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text/plain");
    if (imeInputRef.current) {
      imeInputRef.current.value = "";
    }
    if (pasted) {
      void window.qaDesktop.browserDispatchKey({
        projectId: projectKey,
        type: "insertText",
        text: pasted,
      });
    }
  };

  const isHttps = stageState?.currentUrl?.startsWith("https://");
  const totalErrors =
    (stageState?.consoleErrorCount ?? 0) + (stageState?.networkErrorCount ?? 0);

  const hasValidPage = Boolean(
    stageState?.running &&
      stageState.currentUrl &&
      stageState.currentUrl !== "about:blank" &&
      !stageState.currentUrl.startsWith("chrome-error://") &&
      !stageState.loadError
  );
  const showCanvas = Boolean(hasFrame && hasValidPage);
  const activeLoadError = stageState?.loadError ?? null;

  useEffect(() => {
    if (!isVisible || !showCanvas) return;
    const id = requestAnimationFrame(measureOverlayBox);
    return () => cancelAnimationFrame(id);
  }, [isVisible, showCanvas, measureOverlayBox]);

  // Percentage coordinates for the zero-DOM-pollution external AI action overlay
  const actionVw = Math.max(1, activeAction?.viewportWidth ?? 1280);
  const actionVh = Math.max(1, activeAction?.viewportHeight ?? 800);
  const cursorPctX = activeAction ? clampPercent((activeAction.x / actionVw) * 100) : 50;
  const cursorPctY = activeAction ? clampPercent((activeAction.y / actionVh) * 100) : 50;
  const hasTargetRect = Boolean(
    activeAction && activeAction.rect.width > 2 && activeAction.rect.height > 2
  );
  const labelFlipLeft = cursorPctX > 65;
  const labelFlipUp = cursorPctY > 80;

  return (
    <div className="browser-stage-root">
      {/* 36px PI-Desktop aligned compact browser toolbar */}
      <div className="browser-toolbar">
        <button
          type="button"
          className="browser-nav-btn"
          title="后退"
          disabled={!stageState?.canGoBack}
          onClick={() =>
            void window.qaDesktop.browserGoBack(projectKey).then(applyStageState)
          }
        >
          <ArrowLeft size={14} />
        </button>
        <button
          type="button"
          className="browser-nav-btn"
          title="前进"
          disabled={!stageState?.canGoForward}
          onClick={() =>
            void window.qaDesktop.browserGoForward(projectKey).then(applyStageState)
          }
        >
          <ArrowRight size={14} />
        </button>
        {stageState?.isLoading ? (
          <button
            type="button"
            className="browser-nav-btn"
            title="停止加载"
            onClick={() =>
              void window.qaDesktop.browserStop(projectKey).then(applyStageState)
            }
          >
            <X size={14} />
          </button>
        ) : (
          <button
            type="button"
            className="browser-nav-btn"
            title={stageState?.running ? "刷新当前页" : "启动受控浏览器"}
            onClick={() =>
              stageState?.running
                ? void window.qaDesktop.browserReload(projectKey).then(applyStageState)
                : void ensureBrowserStarted(projectKey)
            }
          >
            <RotateCw size={13.5} />
          </button>
        )}

        <form className="browser-url-pill" onSubmit={handleNavigateSubmit}>
          {isHttps ? (
            <Lock size={11.5} style={{ color: "var(--ds-status-pass)", flexShrink: 0 }} />
          ) : (
            <Globe size={11.5} style={{ color: "var(--ds-text-faint)", flexShrink: 0 }} />
          )}
          <input
            type="text"
            className="browser-url-input"
            placeholder="输入 localhost:3000 或 http(s):// 地址回车访问…"
            value={urlInput}
            onFocus={() => setUrlFocused(true)}
            onBlur={() => setUrlFocused(false)}
            onChange={(e) => setUrlInput(e.target.value)}
          />
        </form>

        <button
          type="button"
          className={`browser-pacing-btn ${visualPacing ? "demo-active" : ""}`}
          title={
            visualPacing
              ? "演示步进模式（已开启）：AI 每次点击/输入保留约 420ms 视觉驻留并展示光标轨迹 — 点击切换为极速模式"
              : "极速执行模式（0ms 等待）：点击切换回人眼舒适的演示步进模式"
          }
          onClick={() => void handleTogglePacing()}
        >
          {visualPacing ? <Eye size={11.5} /> : <Zap size={11.5} />}
          <span className="browser-btn-label">{visualPacing ? "演示" : "极速"}</span>
        </button>

        <button
          type="button"
          className={`browser-viewport-btn ${viewportMode === "desktop" ? "desktop-locked" : ""}`}
          title={
            viewportMode === "fit"
              ? `当前 1:1 自适应面板视口 (${stageState?.viewportWidth ?? 0}×${stageState?.viewportHeight ?? 0}) — 点击锁定为 1280×800 桌面宽屏`
              : "当前已锁定 1280×800 桌面宽屏 — 点击恢复 1:1 自适应面板视口"
          }
          onClick={() => void handleToggleViewportMode()}
        >
          {viewportMode === "fit" ? <Maximize2 size={11} /> : <Monitor size={11} />}
          <span className="browser-btn-label">
            {viewportMode === "fit" ? "自适应" : "1280×800"}
          </span>
        </button>

        <button
          type="button"
          className={`browser-auth-btn ${stageState?.hasSavedAuth ? "saved" : ""}`}
          disabled={savingAuth || !stageState?.running}
          title={
            stageState?.savedAuthPath
              ? `已保存登录态 (${stageState.savedAuthPath}) — 点击更新导出`
              : "人工完成扫码/验证码登录后点击保存 storageState.json 供全链路复用"
          }
          onClick={() => void handleSaveAuth()}
        >
          {stageState?.hasSavedAuth ? (
            <Check size={12} strokeWidth={2.4} />
          ) : (
            <KeyRound size={11.5} />
          )}
          <span>{stageState?.hasSavedAuth ? "已存态" : "存登录态"}</span>
        </button>
      </div>

      {/* Live CDP Screencast Canvas + External Zero-DOM-Pollution AI Cursor Overlay */}
      <div
        ref={viewportRef}
        className={`browser-canvas-viewport ${
          viewportMode === "desktop" ? "desktop-mode" : "fit-mode"
        } ${canvasFocused ? "focused" : ""}`}
      >
        <textarea
          ref={imeInputRef}
          className="browser-ime-proxy"
          aria-label="受控浏览器输入代理"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onFocus={() => setCanvasFocused(true)}
          onBlur={() => setCanvasFocused(false)}
          onKeyDown={handleImeKeyDown}
          onKeyUp={handleImeKeyUp}
          onCompositionStart={handleImeCompositionStart}
          onCompositionEnd={handleImeCompositionEnd}
          onPaste={handleImePaste}
          onChange={(e) => {
            if (!isComposingRef.current) {
              e.target.value = "";
            }
          }}
        />

        <canvas
          ref={canvasRef}
          width={1280}
          height={800}
          className="browser-canvas"
          style={{ display: showCanvas ? "block" : "none" }}
          onMouseDown={handleCanvasMouseDown}
          onMouseUp={handleCanvasMouseUp}
          onMouseMove={handleCanvasMouseMove}
          onWheel={handleCanvasWheel}
          onContextMenu={(e) => e.preventDefault()}
        />

        {showCanvas && overlayBox && (activeAction || ripples.length > 0) && (
          <div
            className={`browser-agent-overlay ${overlayFading ? "fading" : ""}`}
            style={{
              left: overlayBox.left,
              top: overlayBox.top,
              width: overlayBox.width,
              height: overlayBox.height,
            }}
          >
            {hasTargetRect && activeAction && (
              <div
                className="browser-agent-target-box"
                style={{
                  left: `${clampPercent((activeAction.rect.left / actionVw) * 100)}%`,
                  top: `${clampPercent((activeAction.rect.top / actionVh) * 100)}%`,
                  width: `${clampPercent((activeAction.rect.width / actionVw) * 100)}%`,
                  height: `${clampPercent((activeAction.rect.height / actionVh) * 100)}%`,
                }}
              />
            )}

            {ripples.map((r) => (
              <span
                key={r.id}
                className="browser-agent-ripple"
                style={{ left: `${r.pctX}%`, top: `${r.pctY}%` }}
              />
            ))}

            {activeAction && (
              <div
                className="browser-agent-cursor"
                style={{ left: `${cursorPctX}%`, top: `${cursorPctY}%` }}
              >
                <svg
                  className="browser-agent-cursor-svg"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    d="M4 3L11.2 20.2L14.1 13.6L20.7 10.7L4 3Z"
                    fill="var(--ds-accent)"
                    stroke="var(--ds-bg-primary)"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                </svg>

                <div
                  className="browser-agent-label-pill"
                  style={{
                    left: labelFlipLeft ? -8 : 14,
                    top: labelFlipUp ? -28 : 14,
                    transform: labelFlipLeft ? "translateX(-100%)" : undefined,
                  }}
                >
                  {activeAction.label}
                </div>
              </div>
            )}
          </div>
        )}

        {!showCanvas && (
          <div className="browser-empty-overlay">
            {stageState?.lastError ? (
              <div className="browser-error-card">
                <WifiOff size={26} style={{ color: "var(--ds-status-fail)" }} />
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--ds-text-primary)" }}>
                  受控浏览器连接未就绪
                </div>
                <div style={{ fontSize: 12, lineHeight: 1.55 }}>{stageState.lastError}</div>
                <div className="browser-error-actions">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={starting}
                    onClick={() => void ensureBrowserStarted(projectKey)}
                  >
                    <Play size={12} /> 重新拉起浏览器
                  </button>
                </div>
              </div>
            ) : activeLoadError ? (
              <div className="browser-error-card">
                <WifiOff size={26} style={{ color: "var(--ds-status-fail)" }} />
                <div style={{ fontWeight: 600, fontSize: 14, color: "var(--ds-text-primary)" }}>
                  {isLocalConnectionRefused(activeLoadError)
                    ? "本地被测服务尚未启动"
                    : "无法打开目标页面"}
                </div>
                {activeLoadError.url && (
                  <div className="browser-error-url" title={activeLoadError.url}>
                    {activeLoadError.url}
                  </div>
                )}
                <span className="browser-error-code">{activeLoadError.code}</span>
                <div style={{ fontSize: 12, lineHeight: 1.55, color: "var(--ds-text-secondary)" }}>
                  {activeLoadError.message}
                </div>
                <div className="browser-error-actions">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void navigateToTarget(activeLoadError.url)}
                  >
                    <RotateCw size={12} /> 重试连接
                  </button>
                  {isLocalConnectionRefused(activeLoadError) && onSwitchToTerminal && (
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={onSwitchToTerminal}
                    >
                      <Terminal size={12.5} /> &gt;_ 去右栏终端启动服务
                    </button>
                  )}
                </div>
              </div>
            ) : stageState?.isLoading ? (
              <>
                <Globe size={26} style={{ color: "var(--ds-accent)" }} />
                <div style={{ fontWeight: 600, color: "var(--ds-text-primary)" }}>
                  正在加载页面…
                </div>
                <div style={{ fontSize: 12, lineHeight: 1.5, wordBreak: "break-all" }}>
                  {stageState.currentUrl}
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() =>
                    void window.qaDesktop.browserStop(projectKey).then(applyStageState)
                  }
                >
                  <X size={12} /> 停止加载
                </button>
              </>
            ) : (
              <>
                <Globe size={26} style={{ color: "var(--ds-accent)" }} />
                <div style={{ fontWeight: 600, color: "var(--ds-text-primary)" }}>
                  {starting ? "正在连接当前项目专属浏览器…" : "项目独立受控浏览器已就绪"}
                </div>
                <div style={{ fontSize: 12, lineHeight: 1.55 }}>
                  上方地址栏输入 <code>localhost:PORT</code> 回车即可 1:1 实时交互，或在中间对话栏用{" "}
                  <code>/e2e-testing</code> 让 AI 操作共享浏览器（多项目互不干扰）。
                </div>
                {activeProject?.frontendUrl && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void navigateToTarget(activeProject.frontendUrl)}
                  >
                    <Play size={12} /> 打开 {activeProject.frontendUrl}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Console / Network Diagnostics Drawer */}
      {diagOpen && (
        <div className="browser-diagnostics-drawer">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              paddingBottom: 4,
              borderBottom: "1px solid var(--ds-border-subtle)",
              color: "var(--ds-text-muted)",
            }}
          >
            <span>
              最近 {stageState?.diagnostics.length ?? 0} 条日志（异常自动归档至只读 evidence/browser/）
            </span>
            <button
              type="button"
              className="browser-nav-btn"
              style={{ width: 22, height: 22 }}
              title="清空当前项目面板计数（保留磁盘只读证据）"
              onClick={() =>
                void window.qaDesktop
                  .browserClearDiagnostics(projectKey)
                  .then(applyStageState)
              }
            >
              <Trash2 size={11.5} />
            </button>
          </div>
          {(stageState?.diagnostics.length ?? 0) === 0 ? (
            <div style={{ color: "var(--ds-text-faint)", padding: "6px 0" }}>
              暂无 Console 或 Network 异常记录
            </div>
          ) : (
            stageState!.diagnostics
              .slice()
              .reverse()
              .map((item) => (
                <div key={item.id} className={`browser-diag-row ${item.level}`}>
                  <span style={{ flexShrink: 0, opacity: 0.72 }}>
                    [{item.kind.toUpperCase()}]
                  </span>
                  <span>{item.text}</span>
                </div>
              ))
          )}
        </div>
      )}

      {/* Compact Bottom Status & Error Counter Bar */}
      <div className="browser-status-bar">
        <div className="browser-status-group">
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "var(--radius-pill)",
              background: stageState?.running
                ? "var(--ds-status-pass)"
                : "var(--ds-text-faint)",
              flexShrink: 0,
            }}
          />
          <span style={{ whiteSpace: "nowrap" }}>
            {stageState?.channelLabel || "未启动"}
          </span>
          {stageState?.pageTitle && !activeLoadError && (
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                color: "var(--ds-text-faint)",
              }}
            >
              · {stageState.pageTitle}
            </span>
          )}
        </div>

        <div className="browser-status-group" style={{ flexShrink: 0 }}>
          <button
            type="button"
            className={`browser-diag-pill ${totalErrors > 0 ? "has-error" : ""}`}
            title="点击展开查看 Console / Network 实时日志与异常"
            onClick={() => setDiagOpen((v) => !v)}
          >
            {totalErrors > 0 && <AlertTriangle size={11} />}
            Console {stageState?.consoleErrorCount ?? 0} · Network{" "}
            {stageState?.networkErrorCount ?? 0}
          </button>
        </div>
      </div>
    </div>
  );
};
