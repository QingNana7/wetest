import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ClipboardList,
  Download,
  FileText,
  ImageOff,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  ProjectProfile,
  ReportFileSummary,
  WorkspaceDocKind,
} from "../../shared/ipc-types.js";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock.js";
import { ThemedSelectDropdown } from "./ThemedSelectDropdown.js";

const workspaceImageDataUrlCache = new Map<string, { dataUrl: string; name?: string }>();

export function evictWorkspaceImageCacheForDoc(docPath: string): void {
  const prefix = `${docPath}::`;
  for (const key of workspaceImageDataUrlCache.keys()) {
    if (key.startsWith(prefix)) {
      workspaceImageDataUrlCache.delete(key);
    }
  }
}

export function inferDocKindFromPath(filePath?: string | null): WorkspaceDocKind {
  if (!filePath) return "reports";
  if (/[/\\]cases[/\\]/i.test(filePath)) return "cases";
  return "reports";
}

export function formatDocTabTitle(
  filePath?: string | null,
  fallbackKind: WorkspaceDocKind = "reports"
): string {
  if (!filePath) {
    return fallbackKind === "cases" ? "测试用例" : "报告与用例";
  }
  const normalized = filePath.replace(/\\/g, "/");
  const baseName = normalized.split("/").pop() || filePath;
  return baseName.replace(/\.(md|markdown)$/i, "") || baseName;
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

  const [loading, setLoading] = useState<boolean>(
    !isDirectSrc && !cached && Boolean(rawSrc && markdownFilePath)
  );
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

export interface WorkPanelDocResolvedPayload {
  filePath: string | null;
  docKind: WorkspaceDocKind;
  title: string;
}

interface WorkPanelDocViewProps {
  activeProject: ProjectProfile | null;
  initialFilePath: string | null;
  initialDocKind?: WorkspaceDocKind;
  reloadNonce?: number;
  isActive: boolean;
  onDocResolved?: (payload: WorkPanelDocResolvedPayload) => void;
  onToast: (msg: string) => void;
}

export const WorkPanelDocView: React.FC<WorkPanelDocViewProps> = ({
  activeProject,
  initialFilePath,
  initialDocKind,
  reloadNonce = 0,
  isActive,
  onDocResolved,
  onToast,
}) => {
  const [docKind, setDocKind] = useState<WorkspaceDocKind>(() =>
    initialFilePath
      ? inferDocKindFromPath(initialFilePath)
      : (initialDocKind ?? "reports")
  );
  const [reports, setReports] = useState<ReportFileSummary[]>([]);
  const [currentReportPath, setCurrentReportPath] = useState<string | null>(initialFilePath);
  const [reportContent, setReportContent] = useState<string>("");
  const [imgRefreshNonce, setImgRefreshNonce] = useState(0);
  const [lightboxImage, setLightboxImage] = useState<{
    name: string;
    dataUrl: string;
  } | null>(null);

  const loadSeqRef = useRef(0);
  const onDocResolvedRef = useRef(onDocResolved);
  onDocResolvedRef.current = onDocResolved;
  const lastHandledNonceRef = useRef(reloadNonce);
  const initializedRef = useRef(false);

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

  const notifyDocResolved = useCallback(
    (filePath: string | null, kind: WorkspaceDocKind) => {
      onDocResolvedRef.current?.({
        filePath,
        docKind: kind,
        title: formatDocTabTitle(filePath, kind),
      });
    },
    []
  );

  const loadDocsForKind = useCallback(
    async (targetKind: WorkspaceDocKind, preferredPath: string | null) => {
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
          notifyDocResolved(loaded.filePath, targetKind);
        } catch {
          if (seq !== loadSeqRef.current) return;
          setCurrentReportPath(null);
          setReportContent("");
          notifyDocResolved(null, targetKind);
        }
      } else {
        setCurrentReportPath(null);
        setReportContent("");
        notifyDocResolved(null, targetKind);
      }
    },
    [activeProject?.id, notifyDocResolved]
  );

  // Initial load on mount or project change
  useEffect(() => {
    initializedRef.current = true;
    const targetKind = initialFilePath
      ? inferDocKindFromPath(initialFilePath)
      : (initialDocKind ?? "reports");
    setDocKind(targetKind);
    setLightboxImage(null);
    void loadDocsForKind(targetKind, initialFilePath);
  }, [activeProject?.id]);

  // Reload when external `reloadNonce` or `initialFilePath` updates (e.g., AI rewrote the same report)
  useEffect(() => {
    if (!initializedRef.current) return;
    if (reloadNonce === lastHandledNonceRef.current && initialFilePath === currentReportPath) {
      return;
    }
    lastHandledNonceRef.current = reloadNonce;
    const targetPath = initialFilePath ?? currentReportPath;
    if (targetPath) {
      evictWorkspaceImageCacheForDoc(targetPath);
    }
    setImgRefreshNonce((n) => n + 1);
    const inferred = targetPath ? inferDocKindFromPath(targetPath) : docKind;
    if (inferred !== docKind) {
      setDocKind(inferred);
    }
    void loadDocsForKind(inferred, targetPath);
  }, [initialFilePath, reloadNonce]);

  const handleSwitchDocKind = async (nextKind: WorkspaceDocKind) => {
    setDocKind(nextKind);
    await loadDocsForKind(nextKind, null);
  };

  const handleManualRefresh = async () => {
    workspaceImageDataUrlCache.clear();
    setImgRefreshNonce((n) => n + 1);
    await loadDocsForKind(docKind, currentReportPath);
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

  return (
    <div className="work-panel-doc-root" hidden={!isActive}>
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
          ariaLabel={docKind === "cases" ? "选择测试用例文档" : "选择测试报告文档"}
          popoverMinWidth={240}
          onChange={(p) => {
            if (!p) return;
            void window.qaDesktop.readReport(p).then((loaded) => {
              setCurrentReportPath(loaded.filePath);
              setReportContent(loaded.content);
              notifyDocResolved(loaded.filePath, docKind);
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

      <div className="work-panel-doc-scroll">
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
    </div>
  );
};
