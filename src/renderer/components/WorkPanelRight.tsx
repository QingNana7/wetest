import React, { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Copy,
  Download,
  FileText,
  Globe,
  Maximize2,
  Minimize2,
  Minus,
  RefreshCw,
  Square,
  Terminal,
  X,
} from "lucide-react";
import type {
  ProjectProfile,
  ReportFileSummary,
  RightDrawerTab,
} from "../../shared/ipc-types.js";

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
  onChangeTab: (tab: RightDrawerTab) => void;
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
  onChangeTab,
  onResizeWidth,
  onToggleMaximize,
  onClose,
  onToast,
}) => {
  const [reports, setReports] = useState<ReportFileSummary[]>([]);
  const [currentReportPath, setCurrentReportPath] = useState<string | null>(null);
  const [reportContent, setReportContent] = useState<string>("");

  const refreshReports = async () => {
    const pid = activeProject?.id ?? "_unbound";
    const list = await window.qaDesktop.listReports(pid);
    setReports(list);
    const target = selectedReportPath ?? currentReportPath ?? list[0]?.filePath ?? null;
    if (target) {
      try {
        const loaded = await window.qaDesktop.readReport(target);
        setCurrentReportPath(loaded.filePath);
        setReportContent(loaded.content);
      } catch {
        setReportContent("");
      }
    } else {
      setCurrentReportPath(null);
      setReportContent("");
    }
  };

  useEffect(() => {
    if (open && activeTab === "report") {
      void refreshReports();
    }
  }, [open, activeTab, activeProject?.id, selectedReportPath]);

  if (!open) return null;

  const startDragResize = (e: React.MouseEvent) => {
    if (maximized) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;

    const onMove = (moveEv: MouseEvent) => {
      // Subtract both left sidebar's actual occupied width and center column's 450px floor
      const maxAllowed = Math.max(340, window.innerWidth - leftOccupiedWidth - 460);
      const delta = startX - moveEv.clientX;
      const clamped = Math.max(340, Math.min(maxAllowed, startWidth + delta));
      onResizeWidth(clamped);
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleExport = async (format: "md" | "html") => {
    if (!currentReportPath) return;
    const res = await window.qaDesktop.exportReport({
      filePath: currentReportPath,
      format,
    });
    if (res.savedPath) {
      onToast(`报告已导出至：${res.savedPath}`);
    }
  };

  return (
    <aside
      className={`work-panel-dock ${maximized ? "maximized" : ""}`}
      style={
        maximized
          ? undefined
          : {
              width,
              maxWidth: `calc(100vw - ${leftOccupiedWidth + 455}px)`,
            }
      }
    >
      {!maximized && (
        <div
          className="work-panel-resize-handle"
          onMouseDown={startDragResize}
          title="拖拽调整抽屉宽度"
        />
      )}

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
            <FileText size={12.5} /> 报告与脚本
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
            title="收起右栏抽屉 (Cmd/Ctrl+J)"
            onClick={onClose}
          >
            <X size={14.5} />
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

      <div className="work-panel-body">
        {activeTab === "browser" && (
          <>
            <div className="work-panel-url-bar">
              <span style={{ fontFamily: "var(--font-mono)", color: "var(--ds-text-secondary)" }}>
                {activeProject?.frontendUrl || "未配置前端 URL"}
              </span>
              <span className="badge-pill brand">Milestone 2 接入实时流</span>
            </div>

            <div className="work-panel-stage-placeholder">
              <Globe size={28} style={{ color: "var(--ds-accent)" }} />
              <div style={{ fontWeight: 600, fontSize: 14 }}>右侧实时受控浏览器画布</div>
              <div style={{ fontSize: 12.5, color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>
                Milestone 2 将在此面板接入系统 Edge/Chrome 受控实例 + <code>@playwright/mcp</code>（
                <code>--cdp-endpoint</code> 共享实例 + CDP <code>Page.startScreencast</code> 帧流），实时展示点击过程并支持手动登录保存{" "}
                <code>storageState.json</code>。
              </div>
            </div>
          </>
        )}

        {activeTab === "terminal" && (
          <div className="work-panel-stage-placeholder">
            <Terminal size={28} style={{ color: "var(--ds-accent)" }} />
            <div style={{ fontWeight: 600, fontSize: 14 }}>跨平台彩色交互终端</div>
            <div style={{ fontSize: 12.5, color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>
              零 C++ 原生编译负担（默认注入 <code>FORCE_COLOR=1</code>，自动适配 Windows PowerShell 与 macOS zsh），对测试模型物理隐藏，将在 Milestone 2 激活。
            </div>
          </div>
        )}

        {activeTab === "report" && (
          <>
            <div className="work-panel-report-toolbar">
              <select
                className="form-input"
                style={{ flex: 1, height: 30, fontSize: 12 }}
                value={currentReportPath ?? ""}
                onChange={async (e) => {
                  const p = e.target.value;
                  if (!p) return;
                  const loaded = await window.qaDesktop.readReport(p);
                  setCurrentReportPath(loaded.filePath);
                  setReportContent(loaded.content);
                }}
              >
                {reports.length === 0 ? (
                  <option value="">暂无已落盘报告 (qa-workspace/.../reports/)</option>
                ) : (
                  reports.map((r) => (
                    <option key={r.filePath} value={r.filePath}>
                      {r.name}
                    </option>
                  ))
                )}
              </select>

              <button
                type="button"
                className="icon-btn"
                title="刷新报告列表"
                onClick={() => void refreshReports()}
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
                title="导出独立 HTML (.html)"
              >
                <Download size={12} /> .html
              </button>
            </div>

            {reportContent ? (
              <div className="work-panel-report-card prose-markdown">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{reportContent}</ReactMarkdown>
              </div>
            ) : (
              <div className="work-panel-stage-placeholder">
                <FileText size={28} style={{ color: "var(--ds-accent)" }} />
                <div style={{ fontWeight: 600, fontSize: 14 }}>结构化《测试报告》预览与导出</div>
                <div style={{ fontSize: 12.5, color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>
                  当模型将报告写入 <code>qa-workspace/&lt;项目&gt;/reports/</code> 时，本抽屉自动滑出展示（含失败项源码行号归因），支持一键导出 <code>.md</code> 与 <code>.html</code>。
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
