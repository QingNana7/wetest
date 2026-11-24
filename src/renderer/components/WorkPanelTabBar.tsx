import React, { useEffect, useRef, useState } from "react";
import {
  ClipboardList,
  Copy,
  FileText,
  Globe,
  Maximize2,
  Minimize2,
  Minus,
  PanelRightClose,
  Plus,
  Square,
  Terminal,
  X,
} from "lucide-react";
import type { TerminalSessionState, WorkspaceDocKind } from "../../shared/ipc-types.js";

export type WorkPanelTabItem =
  | {
      id: string;
      type: "browser";
      title: string;
    }
  | {
      id: string;
      type: "terminal";
      terminalId: string;
      title: string;
    }
  | {
      id: string;
      type: "doc";
      filePath: string | null;
      docKind: WorkspaceDocKind;
      title: string;
      reloadNonce: number;
    }
  | {
      id: string;
      type: "launcher";
      title: string;
    };

interface WorkPanelTabBarProps {
  isMac: boolean;
  isWindowMaximized: boolean;
  maximized: boolean;
  tabs: WorkPanelTabItem[];
  activeTabId: string;
  terminalStatesById: Record<string, TerminalSessionState>;
  onSelectTab: (tabId: string) => void;
  onRequestCloseTab: (tabId: string) => void;
  onOpenLauncher: () => void;
  onRenameTerminal: (terminalId: string, nextTitle: string) => Promise<void> | void;
  onToggleMaximize: () => void;
  onCloseDrawer: () => void;
}

export const WorkPanelTabBar: React.FC<WorkPanelTabBarProps> = ({
  isMac,
  isWindowMaximized,
  maximized,
  tabs,
  activeTabId,
  terminalStatesById,
  onSelectTab,
  onRequestCloseTab,
  onOpenLauncher,
  onRenameTerminal,
  onToggleMaximize,
  onCloseDrawer,
}) => {
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState<string>("");

  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const activeTabElRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);
  const renameLockRef = useRef(false);
  const renameCancelledRef = useRef(false);

  useEffect(() => {
    const container = tabsScrollRef.current;
    const activeEl = activeTabElRef.current;
    if (!container || !activeEl || container.clientWidth <= 0) return;

    const containerRect = container.getBoundingClientRect();
    const activeRect = activeEl.getBoundingClientRect();
    if (containerRect.width <= 0 || activeRect.width <= 0) return;

    const pad = 4;
    if (activeRect.left < containerRect.left + pad) {
      const nextLeft = Math.max(
        0,
        container.scrollLeft - (containerRect.left + pad - activeRect.left)
      );
      container.scrollTo({ left: nextLeft, behavior: "smooth" });
    } else if (activeRect.right > containerRect.right - pad) {
      const nextLeft =
        container.scrollLeft + (activeRect.right - (containerRect.right - pad));
      container.scrollTo({ left: nextLeft, behavior: "smooth" });
    }
  }, [activeTabId, tabs.length]);

  useEffect(() => {
    if (!editingTabId) return;
    const el = renameInputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, [editingTabId]);

  useEffect(() => {
    if (editingTabId && !tabs.some((t) => t.id === editingTabId)) {
      setEditingTabId(null);
      setDraftTitle("");
    }
  }, [editingTabId, tabs]);

  const beginRename = (tab: Extract<WorkPanelTabItem, { type: "terminal" }>) => {
    isComposingRef.current = false;
    renameLockRef.current = false;
    renameCancelledRef.current = false;
    setEditingTabId(tab.id);
    setDraftTitle(tab.title);
  };

  const cancelRename = () => {
    renameCancelledRef.current = true;
    renameLockRef.current = false;
    setEditingTabId(null);
    setDraftTitle("");
  };

  const commitRename = async (tab: Extract<WorkPanelTabItem, { type: "terminal" }>) => {
    if (renameCancelledRef.current || renameLockRef.current) return;
    renameLockRef.current = true;
    const trimmed = draftTitle.trim();
    setEditingTabId(null);
    setDraftTitle("");
    try {
      if (trimmed && trimmed !== tab.title) {
        await onRenameTerminal(tab.terminalId, trimmed);
      }
    } finally {
      renameLockRef.current = false;
    }
  };

  const handleWheelScroll = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = tabsScrollRef.current;
    if (!el) return;
    if (el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
    }
  };

  const renderTabIcon = (tab: WorkPanelTabItem) => {
    if (tab.type === "browser") return <Globe size={13} />;
    if (tab.type === "terminal") return <Terminal size={13} />;
    if (tab.type === "doc") {
      return tab.docKind === "cases" ? <ClipboardList size={13} /> : <FileText size={13} />;
    }
    return <Plus size={13} />;
  };

  return (
    <div className="work-panel-header drag">
      <div className="work-panel-tabstrip-area no-drag">
        <div
          ref={tabsScrollRef}
          className="work-panel-tabs-scroll"
          role="tablist"
          aria-label="右侧工作面板标签页"
          onWheel={handleWheelScroll}
        >
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const isEditing = editingTabId === tab.id && tab.type === "terminal";
            const termState =
              tab.type === "terminal" ? terminalStatesById[tab.terminalId] : undefined;
            const isBusy = Boolean(termState?.running && termState?.hasActiveSubprocess);
            const isRunning = Boolean(termState?.running);

            return (
              <div
                key={tab.id}
                ref={isActive ? activeTabElRef : null}
                role="tab"
                tabIndex={0}
                aria-selected={isActive}
                title={
                  tab.type === "terminal"
                    ? `${tab.title}（双击标签名称可原位改名）`
                    : tab.type === "doc" && tab.filePath
                      ? tab.filePath
                      : tab.title
                }
                className={`work-panel-tab ${isActive ? "active" : ""}`}
                onClick={() => {
                  if (!isEditing) {
                    onSelectTab(tab.id);
                  }
                }}
                onDoubleClick={(e) => {
                  if (tab.type === "terminal" && !isEditing) {
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectTab(tab.id);
                    beginRename(tab);
                  }
                }}
                onKeyDown={(e) => {
                  if (isEditing) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectTab(tab.id);
                  }
                }}
              >
                <span className="work-panel-tab-icon">{renderTabIcon(tab)}</span>

                {isEditing && tab.type === "terminal" ? (
                  <input
                    ref={renameInputRef}
                    type="text"
                    className="work-panel-tab-rename-input"
                    value={draftTitle}
                    aria-label="重命名终端标签"
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    onCompositionStart={() => {
                      isComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      isComposingRef.current = false;
                    }}
                    onBlur={() => {
                      if (isComposingRef.current) return;
                      void commitRename(tab);
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      const composing =
                        isComposingRef.current ||
                        e.nativeEvent.isComposing ||
                        e.keyCode === 229;
                      if (composing) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        cancelRename();
                        return;
                      }
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void commitRename(tab);
                      }
                    }}
                  />
                ) : (
                  <span className="work-panel-tab-label">{tab.title}</span>
                )}

                {tab.type === "terminal" && (
                  <span
                    className={`work-panel-term-dot ${
                      isBusy ? "busy" : isRunning ? "idle" : "stopped"
                    }`}
                    title={
                      isBusy
                        ? "正在运行活跃子进程"
                        : isRunning
                          ? "Shell 空闲就绪"
                          : "终端进程未运行"
                    }
                  />
                )}

                <button
                  type="button"
                  className="work-panel-tab-close"
                  title={`关闭「${tab.title}」`}
                  aria-label={`关闭「${tab.title}」`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRequestCloseTab(tab.id);
                  }}
                >
                  <X size={11.5} />
                </button>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          className="work-panel-new-tab-btn"
          title="新建标签页"
          aria-label="新建标签页"
          onClick={onOpenLauncher}
        >
          <Plus size={13.5} />
        </button>
      </div>

      <div className="work-panel-header-spacer drag" />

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
          onClick={onCloseDrawer}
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
  );
};
