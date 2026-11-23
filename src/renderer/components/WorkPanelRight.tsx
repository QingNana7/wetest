import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ClipboardList,
  Copy,
  Download,
  FileText,
  Globe,
  ImageOff,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  PanelRightClose,
  RefreshCw,
  Square,
  Terminal,
  X,
} from "lucide-react";
import type {
  ProjectProfile,
  ReportFileSummary,
  RightDrawerTab,
  WorkspaceDocKind,
} from "../../shared/ipc-types.js";
import { BrowserStageView } from "./BrowserStageView.js";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock.js";
import { TerminalView } from "./TerminalView.js";
import { ThemedSelectDropdown } from "./ThemedSelectDropdown.js";

export const DEFAULT_DRAWER_WIDTH = 480;
const MIN_DRAWER_WIDTH = 340;
const CENTER_PANE_MIN_WIDTH = 450;

const workspaceImageDataUrlCache = new Map<string, { dataUrl: string; name?: string }>();

function evictWorkspaceImageCacheForDoc(docPath: string): void {
  const prefix = `${docPath}::`;
  for (const key of workspaceImageDataUrlCache.keys()) {
    if (key.startsWith(prefix)) {
      workspaceImageDataUrlCache.delete(key);
    }
  }
}

function inferDocKindFromPath(filePath?: string | null): WorkspaceDocKind {
  if (!filePath) return "reports";
  if (/[/\\]cases[/\\]/i.test(filePath)) return "cases";
  return "reports";
}

interface WorkspaceMarkdownImageProps {
  src?: string;
  alt?: string;
  title?: string;
  markdownFilePath: string | null;
  refreshNonce: number;
  onZoom: (img: { name: string; dataUrl: string }) => void;
}

const WorkspaceMarkdownImage: React.FC<WorkspaceMarkdownImageProps> = ({
  src,
  alt,
  title,
  markdownFilePath,
  refreshNonce,
  onZoom,
}) => {
  const rawSrc = (src ?? "").trim();
  const isDirectSrc =
    /^data:image\//i.test(rawSrc) || /^https?:\/\//i.test(rawSrc);

  const cacheKey = markdownFilePath ? `${markdownFilePath}::${rawSrc}` : "";
  const cached = !isDirectSrc && cacheKey ? workspaceImageDataUrlCache.get(cacheKey) : undefined;

  const [loading, setLoading] = useState<boolean>(!isDirectSrc && !cached && Boolean(rawSrc && markdownFilePath));
  const [resolvedDataUrl, setResolvedDataUrl] = useState<string | null>(
    isDirectSrc ? rawSrc : (cached?.dataUrl ?? null)
  );
  const [resolvedName, setResolvedName] = useState<string>(
    alt?.trim() || cached?.name || "测试证据截图"
  );
  const [errorReason, setErrorReason] = useState<string | null>(null);

  useEffect(() => {
    if (!rawSrc) {
      setLoading(false);
      setResolvedDataUrl(null);
      setErrorReason("图片地址为空");
      return;
    }

    if (isDirectSrc) {
      setLoading(false);
      setResolvedDataUrl(rawSrc);
      setResolvedName(alt?.trim() || "测试截图");
      setErrorReason(null);
      return;
    }

    if (!markdownFilePath) {
      setLoading(false);
      setResolvedDataUrl(null);
      setErrorReason("缺少所属文档上下文");
      return;
    }

    const hit = workspaceImageDataUrlCache.get(cacheKey);
    if (hit) {
      setLoading(false);
      setResolvedDataUrl(hit.dataUrl);
      setResolvedName(alt?.trim() || hit.name || "测试证据截图");
      setErrorReason(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setErrorReason(null);

    void window.qaDesktop
      .readWorkspaceImage({
        markdownFilePath,
        imageSrc: rawSrc,
      })
      .then((res) => {
        if (cancelled) return;
        setLoading(false);
        if (res.ok && res.dataUrl) {
          if (workspaceImageDataUrlCache.size > 120) {
            const oldestKey = workspaceImageDataUrlCache.keys().next().value;
            if (oldestKey) workspaceImageDataUrlCache.delete(oldestKey);
          }
          workspaceImageDataUrlCache.set(cacheKey, {
            dataUrl: res.dataUrl,
            name: res.name,
          });
          setResolvedDataUrl(res.dataUrl);
          setResolvedName(alt?.trim() || res.name || "测试证据截图");
          setErrorReason(null);
        } else {
          setResolvedDataUrl(null);
          setErrorReason(res.reason || "无法加载本地图片");
        }
      })
      .catch(() => {
        if (cancelled) return;
        setLoading(false);
        setResolvedDataUrl(null);
        setErrorReason("读取本地图片异常");
      });

    return () => {
      cancelled = true;
    };
  }, [alt, cacheKey, isDirectSrc, markdownFilePath, rawSrc, refreshNonce]);

  if (loading) {
    return (
      <span className="work-panel-img-loading">
        <Loader2 size={13} className="spin" />
        <span>正在加载截图 {alt || rawSrc}…</span>
      </span>
    );
  }

  if (!resolvedDataUrl) {
    const label = alt?.trim() || rawSrc || "本地图片";
    return (
      <span className="work-panel-img-fallback" role="note">
        <ImageOff size={13} />
        <span>
          截图暂不可用：{label}
          {errorReason ? `（${errorReason}）` : ""}
        </span>
      </span>
    );
  }

  const displayCaption = alt?.trim() || resolvedName;

  return (
    <button
      type="button"
      className="work-panel-md-img-btn"
      title={title || `点击放大查看原图：${displayCaption}`}
      onClick={() =>
        onZoom({
          name: displayCaption,
          dataUrl: resolvedDataUrl,
        })
      }
    >
      <img
        src={resolvedDataUrl}
        alt={displayCaption}
        className="work-panel-md-img"
      />
      <span className="work-panel-md-img-caption">
        <span>{displayCaption}</span>
        <span className="work-panel-md-img-zoom-hint">点击放大</span>
      </span>
    </button>
  );
};

interface WorkPanelRightProps {
  isMac: boolean;
  isWindowMaximized: boolean;
  leftOccupiedWidth: number;
  open: boolean;
  maximized: boolean;
  activeTab: RightDrawerTab;
  width: number;
  activeProject: ProjectProfile | null;
  selectedReportPath: string | null;
  reportReloadNonce?: number;
  onChangeTab: (tab: RightDrawerTab) => void;
  onSelectReportPath: (reportPath: string | null) => void;
  onResizeWidth: (newWidth: number) => void;
  onToggleMaximize: () => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export const WorkPanelRight: React.FC<WorkPanelRightProps> = ({
  isMac,
  isWindowMaximized,
  leftOccupiedWidth,
  open,
  maximized,
  activeTab,
  width,
  activeProject,
  selectedReportPath,
  reportReloadNonce = 0,
  onChangeTab,
  onSelectReportPath,
  onResizeWidth,
  onToggleMaximize,
  onClose,
  onToast,
}) => {
  const [resizingDrawer, setResizingDrawer] = useState(false);
  const [docKind, setDocKind] = useState<WorkspaceDocKind>(() =>
    inferDocKindFromPath(selectedReportPath)
  );
  const [reports, setReports] = useState<ReportFileSummary[]>([]);
  const [currentReportPath, setCurrentReportPath] = useState<string | null>(null);
  const [reportContent, setReportContent] = useState<string>("");
  const [imgRefreshNonce, setImgRefreshNonce] = useState(0);
  const [lightboxImage, setLightboxImage] = useState<{
    name: string;
    dataUrl: string;
  } | null>(null);
  const [visitedBrowser, setVisitedBrowser] = useState(false);
  const [visitedTerminal, setVisitedTerminal] = useState(false);

  const lastSyncedExternalPathRef = useRef<string | null>(selectedReportPath);
  const lastHandledReloadNonceRef = useRef<number>(reportReloadNonce);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    if (activeTab === "browser") setVisitedBrowser(true);
    if (activeTab === "terminal") setVisitedTerminal(true);
  }, [open, activeTab]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightboxImage(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxImage]);

  const loadDocsForKind = useCallback(
    async (
      targetKind: WorkspaceDocKind,
      preferredPath: string | null,
      syncParentSelection: boolean
    ) => {
      const seq = ++loadSeqRef.current;
      const pid = activeProject?.id ?? "_unbound";
      const list = await window.qaDesktop.listReports(pid, targetKind);
      if (seq !== loadSeqRef.current) return;
      setReports(list);

      const preferredMatchesKind =
        preferredPath && inferDocKindFromPath(preferredPath) === targetKind;
      const validPreferred =
        preferredMatchesKind && list.some((r) => r.filePath === preferredPath)
          ? preferredPath
          : preferredMatchesKind && list.length === 0
            ? null
            : preferredMatchesKind
              ? preferredPath
              : null;

      const target = validPreferred ?? list[0]?.filePath ?? null;
      if (target) {
        try {
          const loaded = await window.qaDesktop.readReport(target);
          if (seq !== loadSeqRef.current) return;
          setCurrentReportPath(loaded.filePath);
          setReportContent(loaded.content);
          if (syncParentSelection && selectedReportPath !== loaded.filePath) {
            lastSyncedExternalPathRef.current = loaded.filePath;
            onSelectReportPath(loaded.filePath);
          }
        } catch {
          if (seq !== loadSeqRef.current) return;
          setCurrentReportPath(null);
          setReportContent("");
        }
      } else {
        setCurrentReportPath(null);
        setReportContent("");
        if (syncParentSelection && selectedReportPath !== null) {
          lastSyncedExternalPathRef.current = null;
          onSelectReportPath(null);
        }
      }
    },
    [activeProject?.id, onSelectReportPath, selectedReportPath]
  );

  // Clear local document content immediately when switching projects so previous project's doc never lingers
  useEffect(() => {
    const nextKind = selectedReportPath
      ? inferDocKindFromPath(selectedReportPath)
      : "reports";
    setDocKind(nextKind);
    setReports([]);
    setCurrentReportPath(selectedReportPath);
    setReportContent("");
    setLightboxImage(null);
    lastSyncedExternalPathRef.current = selectedReportPath;
  }, [activeProject?.id]);

  useEffect(() => {
    if (open && activeTab === "report") {
      const hasPendingExternalSync =
        Boolean(selectedReportPath) &&
        (reportReloadNonce !== lastHandledReloadNonceRef.current ||
          selectedReportPath !== lastSyncedExternalPathRef.current);
      if (hasPendingExternalSync) {
        return;
      }
      const preferred =
        selectedReportPath && inferDocKindFromPath(selectedReportPath) === docKind
          ? selectedReportPath
          : currentReportPath && inferDocKindFromPath(currentReportPath) === docKind
            ? currentReportPath
            : null;
      void loadDocsForKind(docKind, preferred, false);
    }
  }, [open, activeTab, activeProject?.id]);

  // Sync `docKind` and force reload whenever `selectedReportPath` or `reportReloadNonce` changes
  useEffect(() => {
    const nonceChanged = reportReloadNonce !== lastHandledReloadNonceRef.current;
    const pathChanged =
      Boolean(selectedReportPath) &&
      selectedReportPath !== lastSyncedExternalPathRef.current;

    if (nonceChanged) {
      lastHandledReloadNonceRef.current = reportReloadNonce;
    }

    if (selectedReportPath && (nonceChanged || pathChanged)) {
      lastSyncedExternalPathRef.current = selectedReportPath;
      evictWorkspaceImageCacheForDoc(selectedReportPath);
      setImgRefreshNonce((n) => n + 1);
      const inferred = inferDocKindFromPath(selectedReportPath);
      if (inferred !== docKind) {
        setDocKind(inferred);
      }
      if (open && activeTab === "report") {
        void loadDocsForKind(inferred, selectedReportPath, true);
      }
    }
  }, [activeTab, docKind, loadDocsForKind, open, reportReloadNonce, selectedReportPath]);

  const handleSwitchDocKind = async (nextKind: WorkspaceDocKind) => {
    setDocKind(nextKind);
    await loadDocsForKind(nextKind, null, true);
  };

  const handleManualRefresh = async () => {
    workspaceImageDataUrlCache.clear();
    setImgRefreshNonce((n) => n + 1);
    await loadDocsForKind(docKind, currentReportPath, true);
  };

  const markdownComponents = useMemo<Components>(
    () => ({
      pre: MarkdownCodeBlock,
      img: ({ src, alt, title }) => (
        <WorkspaceMarkdownImage
          src={src}
          alt={alt}
          title={title}
          markdownFilePath={currentReportPath}
          refreshNonce={imgRefreshNonce}
          onZoom={(img) => setLightboxImage(img)}
        />
      ),
    }),
    [currentReportPath, imgRefreshNonce]
  );

  const computeMaxAllowedWidth = () =>
    Math.max(MIN_DRAWER_WIDTH, window.innerWidth - leftOccupiedWidth - CENTER_PANE_MIN_WIDTH);

  const startDragResize = (e: React.MouseEvent) => {
    if (!open || maximized) return;
    e.preventDefault();
    setResizingDrawer(true);
    const startX = e.clientX;
    const startWidth = width;

    const onMove = (moveEv: MouseEvent) => {
      const maxAllowed = computeMaxAllowedWidth();
      const delta = startX - moveEv.clientX;
      const clamped = Math.max(MIN_DRAWER_WIDTH, Math.min(maxAllowed, startWidth + delta));
      onResizeWidth(clamped);
    };

    const onUp = () => {
      setResizingDrawer(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleResetWidth = () => {
    if (!open || maximized) return;
    const maxAllowed = computeMaxAllowedWidth();
    onResizeWidth(Math.max(MIN_DRAWER_WIDTH, Math.min(maxAllowed, DEFAULT_DRAWER_WIDTH)));
  };

  const handleExport = async (format: "md" | "html") => {
    if (!currentReportPath) return;
    const res = await window.qaDesktop.exportReport({
      filePath: currentReportPath,
      format,
    });
    if (res.savedPath) {
      const label = docKind === "cases" ? "测试用例清单" : "测试报告";
      onToast(`${label}已导出至：${res.savedPath}`);
    }
  };

  const shouldMountBrowser = visitedBrowser || (open && activeTab === "browser");
  const shouldMountTerminal = visitedTerminal || (open && activeTab === "terminal");
  const maxWidthCss = `calc(100vw - ${leftOccupiedWidth + CENTER_PANE_MIN_WIDTH}px)`;

  return (
    <aside
      aria-hidden={!open}
      className={`work-panel-dock ${!open ? "collapsed" : ""} ${
        maximized && open ? "maximized" : ""
      } ${resizingDrawer ? "resizing" : ""}`}
      style={
        maximized && open
          ? undefined
          : {
              width,
              minWidth: width,
              maxWidth: maxWidthCss,
            }
      }
    >
      {open && !maximized && (
        <div
          className="work-panel-resize-handle"
          onMouseDown={startDragResize}
          onDoubleClick={handleResetWidth}
          title={`拖拽调整抽屉宽度（双击重置为 ${DEFAULT_DRAWER_WIDTH}px）`}
        />
      )}

      <div
        className="work-panel-inner"
        style={
          maximized && open
            ? { width: "100%" }
            : {
                width,
                minWidth: width,
                maxWidth: maxWidthCss,
              }
        }
      >
        <div className="work-panel-header drag">
          <div className="work-panel-tabs no-drag">
            <button
              type="button"
              className={`work-panel-tab ${activeTab === "browser" ? "active" : ""}`}
              onClick={() => onChangeTab("browser")}
            >
              <Globe size={12.5} /> 浏览器
            </button>
            <button
              type="button"
              className={`work-panel-tab ${activeTab === "terminal" ? "active" : ""}`}
              onClick={() => onChangeTab("terminal")}
            >
              <Terminal size={12.5} /> 终端
            </button>
            <button
              type="button"
              className={`work-panel-tab ${activeTab === "report" ? "active" : ""}`}
              onClick={() => onChangeTab("report")}
            >
              <FileText size={12.5} /> 报告与用例
            </button>
          </div>

          <div className="work-panel-actions no-drag">
            <button
              type="button"
              className="icon-btn"
              title={maximized ? "还原抽屉宽度" : "最大化工作面板"}
              onClick={onToggleMaximize}
            >
              {maximized ? <Minimize2 size={13.5} /> : <Maximize2 size={13.5} />}
            </button>
            <button
              type="button"
              className="icon-btn"
              title="收起工作台面板 (Cmd/Ctrl+J)"
              onClick={onClose}
            >
              <PanelRightClose size={15} />
            </button>

            {!isMac && (
              <div className="window-controls-bar">
                <button
                  type="button"
                  className="win-ctrl-btn"
                  title="最小化"
                  onClick={() => void window.qaDesktop.minimizeWindow()}
                >
                  <Minus size={14} />
                </button>
                <button
                  type="button"
                  className="win-ctrl-btn"
                  title={isWindowMaximized ? "还原窗口" : "最大化窗口"}
                  onClick={() => void window.qaDesktop.toggleMaximizeWindow()}
                >
                  {isWindowMaximized ? <Copy size={12} /> : <Square size={12} />}
                </button>
                <button
                  type="button"
                  className="win-ctrl-btn close"
                  title="关闭窗口"
                  onClick={() => void window.qaDesktop.closeWindow()}
                >
                  <X size={15} />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className={`work-panel-body ${activeTab !== "report" ? "flush" : ""}`}>
          {shouldMountBrowser && (
            <div
              style={{
                display: activeTab === "browser" ? "flex" : "none",
                flex: 1,
                minHeight: 0,
                flexDirection: "column",
              }}
            >
              <BrowserStageView
                activeProject={activeProject}
                isVisible={open && activeTab === "browser"}
                onSwitchToTerminal={() => onChangeTab("terminal")}
                onToast={onToast}
              />
            </div>
          )}

          {shouldMountTerminal && (
            <div
              style={{
                display: activeTab === "terminal" ? "flex" : "none",
                flex: 1,
                minHeight: 0,
                flexDirection: "column",
              }}
            >
              <TerminalView activeProject={activeProject} onToast={onToast} />
            </div>
          )}

          {activeTab === "report" && (
            <>
              <div className="work-panel-report-toolbar">
                <div className="work-panel-doc-seg" role="tablist" aria-label="文档分类">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={docKind === "reports"}
                    className={`work-panel-doc-seg-btn ${docKind === "reports" ? "active" : ""}`}
                    onClick={() => void handleSwitchDocKind("reports")}
                  >
                    测试报告
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={docKind === "cases"}
                    className={`work-panel-doc-seg-btn ${docKind === "cases" ? "active" : ""}`}
                    onClick={() => void handleSwitchDocKind("cases")}
                  >
                    测试用例
                  </button>
                </div>

                <ThemedSelectDropdown
                  variant="field"
                  className="work-panel-doc-dropdown"
                  value={currentReportPath ?? ""}
                  options={reports.map((r) => ({
                    value: r.filePath,
                    label: r.name,
                  }))}
                  emptyLabel={
                    docKind === "cases"
                      ? "暂无已落盘用例 (cases/)"
                      : "暂无已落盘报告 (reports/)"
                  }
                  title={
                    currentReportPath
                      ? (reports.find((r) => r.filePath === currentReportPath)?.name ??
                        currentReportPath)
                      : docKind === "cases"
                        ? "选择测试用例文档"
                        : "选择测试报告文档"
                  }
                  ariaLabel={
                    docKind === "cases" ? "选择测试用例文档" : "选择测试报告文档"
                  }
                  popoverMinWidth={240}
                  onChange={(p) => {
                    if (!p) return;
                    void window.qaDesktop.readReport(p).then((loaded) => {
                      setCurrentReportPath(loaded.filePath);
                      setReportContent(loaded.content);
                      lastSyncedExternalPathRef.current = loaded.filePath;
                      onSelectReportPath(loaded.filePath);
                    });
                  }}
                />

                <button
                  type="button"
                  className="icon-btn"
                  title={docKind === "cases" ? "刷新用例列表" : "刷新报告列表"}
                  onClick={() => void handleManualRefresh()}
                >
                  <RefreshCw size={13} />
                </button>

                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!currentReportPath}
                  onClick={() => void handleExport("md")}
                  title="导出 Markdown (.md)"
                >
                  <Download size={12} /> .md
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!currentReportPath}
                  onClick={() => void handleExport("html")}
                  title="导出单文件图文 HTML (.html)"
                >
                  <Download size={12} /> .html
                </button>
              </div>

              {reportContent ? (
                <div
                  className="work-panel-report-card prose-markdown"
                  data-quote-zone="report"
                >
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={markdownComponents}
                    urlTransform={(url, key, node) => {
                      if (
                        key === "src" &&
                        node.tagName === "img" &&
                        (/^file:\/\//i.test(url) ||
                          /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(url))
                      ) {
                        return url;
                      }
                      return defaultUrlTransform(url);
                    }}
                  >
                    {reportContent}
                  </ReactMarkdown>
                </div>
              ) : docKind === "cases" ? (
                <div className="work-panel-stage-placeholder">
                  <ClipboardList size={28} style={{ color: "var(--ds-accent)" }} />
                  <div style={{ fontWeight: 600, fontSize: 14 }}>
                    中文《测试用例清单》持久预览与导出
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      color: "var(--ds-text-secondary)",
                      lineHeight: 1.6,
                    }}
                  >
                    在对话中使用 <code>/contract-review</code> 拟定带 <code>TC-UI-xxx</code> /{" "}
                    <code>TC-API-xxx</code> 编号的中文用例并经确认后，将自动落盘至{" "}
                    <code>qa-workspace/projects/&lt;项目&gt;/cases/</code>{" "}
                    跨会话持久复用，支持一键导出 <code>.md</code> 与单文件 <code>.html</code>。
                  </div>
                </div>
              ) : (
                <div className="work-panel-stage-placeholder">
                  <FileText size={28} style={{ color: "var(--ds-accent)" }} />
                  <div style={{ fontWeight: 600, fontSize: 14 }}>
                    结构化《测试报告》预览与单文件图文导出
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      color: "var(--ds-text-secondary)",
                      lineHeight: 1.6,
                    }}
                  >
                    当模型将测试报告写入 <code>qa-workspace/projects/&lt;项目&gt;/reports/</code>{" "}
                    时，本抽屉自动滑出展示（支持渲染 <code>evidence/</code>{" "}
                    本地截图并点击全屏放大），支持一键导出 <code>.md</code> 与内嵌 Base64 截图的单文件{" "}
                    <code>.html</code>。
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {lightboxImage && (
        <div
          className="attachment-lightbox-backdrop"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="attachment-lightbox-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="attachment-lightbox-close"
              aria-label="关闭原图预览"
              onClick={() => setLightboxImage(null)}
            >
              <X size={16} />
            </button>
            <img
              src={lightboxImage.dataUrl}
              alt={lightboxImage.name}
              className="attachment-lightbox-img"
            />
            <div className="attachment-lightbox-caption">{lightboxImage.name}</div>
          </div>
        </div>
      )}
    </aside>
  );
};
