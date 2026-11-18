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
import { BrowserStageView } from "./BrowserStageView.js";
import { TerminalView } from "./TerminalView.js";

export const DEFAULT_DRAWER_WIDTH = 480;
const MIN_DRAWER_WIDTH = 340;
const CENTER_PANE_MIN_WIDTH = 450;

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
  onChangeTab,
  onSelectReportPath,
  onResizeWidth,
  onToggleMaximize,
  onClose,
  onToast,
}) => {
  const [resizingDrawer, setResizingDrawer] = useState(false);
  const [reports, setReports] = useState<ReportFileSummary[]>([]);
  const [currentReportPath, setCurrentReportPath] = useState<string | null>(null);
  const [reportContent, setReportContent] = useState<string>("");
  const [visitedBrowser, setVisitedBrowser] = useState(false);
  const [visitedTerminal, setVisitedTerminal] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (activeTab === "browser") setVisitedBrowser(true);
    if (activeTab === "terminal") setVisitedTerminal(true);
  }, [open, activeTab]);

  // Clear local report content immediately when switching projects so previous project's report never lingers
  useEffect(() => {
    setReports([]);
    setCurrentReportPath(selectedReportPath);
    setReportContent("");
  }, [activeProject?.id]);

  const refreshReports = async () => {
    const pid = activeProject?.id ?? "_unbound";
    const list = await window.qaDesktop.listReports(pid);
    setReports(list);

    const validSelected =
      selectedReportPath && list.some((r) => r.filePath === selectedReportPath)
        ? selectedReportPath
        : selectedReportPath && list.length === 0
          ? null
          : selectedReportPath;

    const target = validSelected ?? list[0]?.filePath ?? null;
    if (target) {
      try {
        const loaded = await window.qaDesktop.readReport(target);
        setCurrentReportPath(loaded.filePath);
        setReportContent(loaded.content);
        if (selectedReportPath !== loaded.filePath) {
          onSelectReportPath(loaded.filePath);
        }
      } catch {
        setCurrentReportPath(null);
        setReportContent("");
      }
    } else {
      setCurrentReportPath(null);
      setReportContent("");
      if (selectedReportPath !== null) {
        onSelectReportPath(null);
      }
    }
  };

  useEffect(() => {
    if (open && activeTab === "report") {
      void refreshReports();
    }
  }, [open, activeTab, activeProject?.id, selectedReportPath]);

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
      onToast(`报告已导出至：${res.savedPath}`);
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
                    onSelectReportPath(loaded.filePath);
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
      </div>
    </aside>
  );
};
