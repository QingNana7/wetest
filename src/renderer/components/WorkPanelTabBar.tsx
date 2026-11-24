import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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

const TAB_DRAG_THRESHOLD_PX = 8;
const TAB_EDGE_AUTOSCROLL_PX = 28;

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
  onReorderTabs: (fromIndex: number, toIndex: number) => void;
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
  onReorderTabs,
  onRequestCloseTab,
  onOpenLauncher,
  onRenameTerminal,
  onToggleMaximize,
  onCloseDrawer,
}) => {
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState<string>("");
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);

  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const activeTabElRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);
  const renameLockRef = useRef(false);
  const renameCancelledRef = useRef(false);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const onReorderTabsRef = useRef(onReorderTabs);
  onReorderTabsRef.current = onReorderTabs;
  const onSelectTabRef = useRef(onSelectTab);
  onSelectTabRef.current = onSelectTab;

  const pendingReorderRef = useRef(false);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    pendingReorderRef.current = false;
  }, [tabs]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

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

  const evaluateReorderAtClientX = useCallback((dragTabId: string, clientX: number) => {
    if (pendingReorderRef.current) return;
    const container = tabsScrollRef.current;
    if (!container) return;

    const currentTabs = tabsRef.current;
    if (currentTabs.length < 2) return;
    const fromIdx = currentTabs.findIndex((t) => t.id === dragTabId);
    if (fromIdx < 0) return;

    const tabEls = Array.from(container.querySelectorAll<HTMLElement>("[data-tab-id]"));
    if (tabEls.length !== currentTabs.length) return;

    let toIdx = fromIdx;
    for (let i = fromIdx + 1; i < tabEls.length; i += 1) {
      const rect = tabEls[i].getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (clientX > midX) {
        toIdx = i;
      } else {
        break;
      }
    }

    if (toIdx === fromIdx) {
      for (let i = fromIdx - 1; i >= 0; i -= 1) {
        const rect = tabEls[i].getBoundingClientRect();
        const midX = rect.left + rect.width / 2;
        if (clientX < midX) {
          toIdx = i;
        } else {
          break;
        }
      }
    }

    if (toIdx !== fromIdx) {
      pendingReorderRef.current = true;
      onReorderTabsRef.current(fromIdx, toIdx);
    }
  }, []);

  const handleTabPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    tab: WorkPanelTabItem,
    isEditing: boolean
  ) => {
    if (isEditing || editingTabId !== null) return;
    if (e.button !== 0 || e.pointerType === "touch") return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest(".work-panel-tab-close, .work-panel-tab-rename-input")) {
      return;
    }

    dragCleanupRef.current?.();

    const pointerId = e.pointerId;
    const startX = e.clientX;
    let lastClientX = e.clientX;
    let dragActive = false;
    let autoScrollRaf: number | null = null;

    const computeEdgeScrollStep = (clientX: number): number => {
      const container = tabsScrollRef.current;
      if (!container || container.scrollWidth <= container.clientWidth) return 0;
      const cRect = container.getBoundingClientRect();
      if (clientX < cRect.left + TAB_EDGE_AUTOSCROLL_PX && container.scrollLeft > 0) {
        const ratio = Math.min(
          1,
          (cRect.left + TAB_EDGE_AUTOSCROLL_PX - clientX) / TAB_EDGE_AUTOSCROLL_PX
        );
        return -Math.max(2, Math.ceil(ratio * 10));
      }
      const maxScrollLeft = container.scrollWidth - container.clientWidth;
      if (
        clientX > cRect.right - TAB_EDGE_AUTOSCROLL_PX &&
        container.scrollLeft < maxScrollLeft
      ) {
        const ratio = Math.min(
          1,
          (clientX - (cRect.right - TAB_EDGE_AUTOSCROLL_PX)) / TAB_EDGE_AUTOSCROLL_PX
        );
        return Math.max(2, Math.ceil(ratio * 10));
      }
      return 0;
    };

    const stopEdgeAutoScroll = () => {
      if (autoScrollRaf !== null) {
        window.cancelAnimationFrame(autoScrollRaf);
        autoScrollRaf = null;
      }
    };

    const tickEdgeAutoScroll = () => {
      autoScrollRaf = null;
      if (!dragActive) return;
      const container = tabsScrollRef.current;
      const step = computeEdgeScrollStep(lastClientX);
      if (!container || step === 0) return;

      const prevScroll = container.scrollLeft;
      const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
      container.scrollLeft = Math.max(0, Math.min(maxScrollLeft, prevScroll + step));
      if (container.scrollLeft !== prevScroll) {
        evaluateReorderAtClientX(tab.id, lastClientX);
        autoScrollRaf = window.requestAnimationFrame(tickEdgeAutoScroll);
      }
    };

    const cleanup = () => {
      stopEdgeAutoScroll();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerFinish);
      window.removeEventListener("pointercancel", onPointerFinish);
      window.removeEventListener("blur", onWindowBlur);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const onPointerMove = (moveEv: PointerEvent) => {
      if (moveEv.pointerId !== pointerId) return;
      lastClientX = moveEv.clientX;
      const dx = moveEv.clientX - startX;

      if (!dragActive) {
        if (Math.abs(dx) < TAB_DRAG_THRESHOLD_PX) {
          return;
        }
        dragActive = true;
        setDraggingTabId(tab.id);
        if (activeTabIdRef.current !== tab.id) {
          onSelectTabRef.current(tab.id);
        }
        window.getSelection()?.removeAllRanges();
      }

      const container = tabsScrollRef.current;
      const edgeStep = computeEdgeScrollStep(moveEv.clientX);
      if (container && edgeStep !== 0) {
        const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
        container.scrollLeft = Math.max(
          0,
          Math.min(maxScrollLeft, container.scrollLeft + edgeStep)
        );
        if (autoScrollRaf === null) {
          autoScrollRaf = window.requestAnimationFrame(tickEdgeAutoScroll);
        }
      } else {
        stopEdgeAutoScroll();
      }

      evaluateReorderAtClientX(tab.id, moveEv.clientX);
    };

    const finishDrag = () => {
      const wasDragActive = dragActive;
      dragActive = false;
      cleanup();
      if (wasDragActive) {
        setDraggingTabId(null);
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    const onPointerFinish = (endEv: PointerEvent) => {
      if (endEv.pointerId !== pointerId) return;
      finishDrag();
    };

    const onWindowBlur = () => {
      finishDrag();
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerFinish);
    window.addEventListener("pointercancel", onPointerFinish);
    window.addEventListener("blur", onWindowBlur);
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
          className={`work-panel-tabs-scroll ${draggingTabId ? "is-dragging" : ""}`}
          role="tablist"
          aria-label="右侧工作面板标签页"
          onWheel={handleWheelScroll}
          onClickCapture={(e) => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              e.preventDefault();
              e.stopPropagation();
            }
          }}
        >
          {tabs.map((tab, idx) => {
            const isActive = tab.id === activeTabId;
            const isEditing = editingTabId === tab.id && tab.type === "terminal";
            const isDragging = draggingTabId === tab.id;
            const termState =
              tab.type === "terminal" ? terminalStatesById[tab.terminalId] : undefined;
            const isBusy = Boolean(termState?.running && termState?.hasActiveSubprocess);
            const isRunning = Boolean(termState?.running);

            return (
              <div
                key={tab.id}
                ref={isActive ? activeTabElRef : null}
                data-tab-id={tab.id}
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
                className={`work-panel-tab ${isActive ? "active" : ""} ${
                  isDragging ? "dragging" : ""
                }`}
                onPointerDown={(e) => handleTabPointerDown(e, tab, isEditing)}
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
                  if (
                    e.altKey &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.shiftKey &&
                    (e.key === "ArrowLeft" || e.key === "ArrowRight")
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    const delta = e.key === "ArrowLeft" ? -1 : 1;
                    const targetIdx = idx + delta;
                    if (targetIdx >= 0 && targetIdx < tabs.length) {
                      const movedTabId = tab.id;
                      onReorderTabs(idx, targetIdx);
                      window.requestAnimationFrame(() => {
                        const movedEl = tabsScrollRef.current?.querySelector<HTMLElement>(
                          `[data-tab-id="${CSS.escape(movedTabId)}"]`
                        );
                        movedEl?.focus();
                      });
                    }
                    return;
                  }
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
