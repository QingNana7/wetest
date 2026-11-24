import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Activity,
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

const TAB_DRAG_THRESHOLD_PX = 5;
const TAB_EDGE_AUTOSCROLL_PX = 28;
const TAB_DEFAULT_GAP_PX = 3;
const TAB_SETTLE_MS = 150;
const TAB_SETTLE_TIMER_MS = 155;

interface TabSlotSnapshot {
  el: HTMLElement;
  left: number;
  width: number;
}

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
      type: "waterfall";
      title: string;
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

  const pendingClearTransformsRef = useRef(false);
  const isDragOrSettlingRef = useRef(false);
  const settlingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const clearAllTabTransforms = useCallback(() => {
    const container = tabsScrollRef.current;
    if (!container) return;
    const tabEls = Array.from(container.querySelectorAll<HTMLElement>("[data-tab-id]"));
    for (const el of tabEls) {
      el.style.transition = "none";
      el.style.transform = "";
      el.classList.remove("dragging");
    }
    void container.offsetWidth;
    for (const el of tabEls) {
      el.style.transition = "";
    }
  }, []);

  useLayoutEffect(() => {
    if (!pendingClearTransformsRef.current) return;
    pendingClearTransformsRef.current = false;
    isDragOrSettlingRef.current = false;
    settlingRef.current = false;
    clearAllTabTransforms();
    setDraggingTabId(null);
  }, [clearAllTabTransforms, tabs]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (isDragOrSettlingRef.current) return;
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

  const handleTabPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    tab: WorkPanelTabItem,
    isEditing: boolean
  ) => {
    if (isEditing || editingTabId !== null || settlingRef.current) return;
    if (e.button !== 0 || e.pointerType === "touch") return;
    if (tabsRef.current.length < 2) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest(".work-panel-tab-close, .work-panel-tab-rename-input")) {
      return;
    }

    const container = tabsScrollRef.current;
    if (!container) return;

    dragCleanupRef.current?.();

    const draggedEl = e.currentTarget;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    let lastClientX = e.clientX;
    let startScrollLeft = container.scrollLeft;
    let dragActive = false;
    let originIdx = -1;
    let targetIdx = -1;
    let gap = TAB_DEFAULT_GAP_PX;
    let snapshots: TabSlotSnapshot[] = [];
    let autoScrollRaf: number | null = null;
    let settleTimer: number | null = null;

    const captureStaticSnapshots = (): boolean => {
      const stripEl = tabsScrollRef.current;
      if (!stripEl) return false;
      const tabEls = Array.from(stripEl.querySelectorAll<HTMLElement>("[data-tab-id]"));
      const idx = tabEls.indexOf(draggedEl);
      if (idx < 0 || tabEls.length < 2) return false;

      // Synchronously align `.active` / `.dragging` classes before reading layout so `font-weight: 500` widths are 0.0px exact
      for (const el of tabEls) {
        el.style.transition = "none";
        el.style.transform = "";
        if (el !== draggedEl && el.classList.contains("active")) {
          el.classList.remove("active");
        }
      }
      draggedEl.classList.add("active", "dragging");

      snapshots = tabEls.map((el) => ({
        el,
        left: el.offsetLeft,
        width: el.offsetWidth,
      }));
      if (snapshots.length >= 2) {
        const measuredGap =
          snapshots[1].left - (snapshots[0].left + snapshots[0].width);
        gap = Number.isFinite(measuredGap) ? measuredGap : TAB_DEFAULT_GAP_PX;
      } else {
        gap = TAB_DEFAULT_GAP_PX;
      }

      originIdx = idx;
      targetIdx = idx;
      startScrollLeft = stripEl.scrollLeft;
      return true;
    };

    const applyTransforms = (rawDx: number) => {
      if (originIdx < 0 || snapshots.length < 2) return;
      const origin = snapshots[originIdx];
      const first = snapshots[0];
      const last = snapshots[snapshots.length - 1];
      if (!origin || !first || !last) return;

      const minLeft = first.left;
      const maxLeft = Math.max(minLeft, last.left + last.width - origin.width);
      const clampedLeft = Math.max(minLeft, Math.min(maxLeft, origin.left + rawDx));
      const clampedDx = clampedLeft - origin.left;

      // 1:1 pointer-locked GPU transform on dragged tab (zero transition lag)
      origin.el.style.transition = "none";
      origin.el.style.transform = `translate3d(${clampedDx}px, 0, 0)`;

      // Compute target slot from dragged tab's live visual center against static snapshot midpoints
      const dragCenter = clampedLeft + origin.width / 2;
      let nextTarget = originIdx;
      if (clampedDx > 0) {
        for (let i = originIdx + 1; i < snapshots.length; i += 1) {
          if (dragCenter > snapshots[i].left + snapshots[i].width / 2) {
            nextTarget = i;
          } else {
            break;
          }
        }
      } else if (clampedDx < 0) {
        for (let i = originIdx - 1; i >= 0; i -= 1) {
          if (dragCenter < snapshots[i].left + snapshots[i].width / 2) {
            nextTarget = i;
          } else {
            break;
          }
        }
      }
      targetIdx = nextTarget;

      // Smoothly glide displaced neighbor tabs by exact `(origin.width + gap)`
      const shiftPx = origin.width + gap;
      for (let idx = 0; idx < snapshots.length; idx += 1) {
        if (idx === originIdx) continue;
        const s = snapshots[idx];
        s.el.style.transition = "transform 180ms cubic-bezier(0.2, 0, 0, 1)";
        if (targetIdx > originIdx && idx > originIdx && idx <= targetIdx) {
          s.el.style.transform = `translate3d(${-shiftPx}px, 0, 0)`;
        } else if (targetIdx < originIdx && idx >= targetIdx && idx < originIdx) {
          s.el.style.transform = `translate3d(${shiftPx}px, 0, 0)`;
        } else {
          s.el.style.transform = "translate3d(0, 0, 0)";
        }
      }
    };

    const computeEdgeScrollStep = (clientX: number): number => {
      const stripEl = tabsScrollRef.current;
      if (!stripEl || stripEl.scrollWidth <= stripEl.clientWidth) return 0;
      const cRect = stripEl.getBoundingClientRect();
      if (clientX < cRect.left + TAB_EDGE_AUTOSCROLL_PX && stripEl.scrollLeft > 0) {
        const ratio = Math.min(
          1,
          (cRect.left + TAB_EDGE_AUTOSCROLL_PX - clientX) / TAB_EDGE_AUTOSCROLL_PX
        );
        return -Math.max(2, Math.ceil(ratio * 10));
      }
      const maxScrollLeft = stripEl.scrollWidth - stripEl.clientWidth;
      if (
        clientX > cRect.right - TAB_EDGE_AUTOSCROLL_PX &&
        stripEl.scrollLeft < maxScrollLeft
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
      const stripEl = tabsScrollRef.current;
      const step = computeEdgeScrollStep(lastClientX);
      if (!stripEl || step === 0) return;

      const prevScroll = stripEl.scrollLeft;
      const maxScrollLeft = Math.max(0, stripEl.scrollWidth - stripEl.clientWidth);
      stripEl.scrollLeft = Math.max(0, Math.min(maxScrollLeft, prevScroll + step));
      if (stripEl.scrollLeft !== prevScroll) {
        const rawDx =
          lastClientX - startX + (stripEl.scrollLeft - startScrollLeft);
        applyTransforms(rawDx);
        autoScrollRaf = window.requestAnimationFrame(tickEdgeAutoScroll);
      }
    };

    const detachPointerListeners = () => {
      stopEdgeAutoScroll();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerFinish);
      window.removeEventListener("pointercancel", onPointerFinish);
      window.removeEventListener("blur", onWindowBlur);
    };

    const hardAbortCleanup = () => {
      detachPointerListeners();
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
      dragActive = false;
      settlingRef.current = false;
      isDragOrSettlingRef.current = false;
      pendingClearTransformsRef.current = false;
      clearAllTabTransforms();
      if (dragCleanupRef.current === hardAbortCleanup) {
        dragCleanupRef.current = null;
      }
    };

    const onPointerMove = (moveEv: PointerEvent) => {
      if (moveEv.pointerId !== pointerId) return;
      lastClientX = moveEv.clientX;
      const viewportDx = moveEv.clientX - startX;

      if (!dragActive) {
        if (Math.abs(viewportDx) < TAB_DRAG_THRESHOLD_PX) {
          return;
        }
        isDragOrSettlingRef.current = true;
        if (!captureStaticSnapshots()) {
          isDragOrSettlingRef.current = false;
          detachPointerListeners();
          return;
        }
        dragActive = true;
        setDraggingTabId(tab.id);
        if (activeTabIdRef.current !== tab.id) {
          onSelectTabRef.current(tab.id);
        }
        window.getSelection()?.removeAllRanges();
      }

      const stripEl = tabsScrollRef.current;
      if (!stripEl) return;

      const edgeStep = computeEdgeScrollStep(moveEv.clientX);
      if (edgeStep !== 0) {
        const maxScrollLeft = Math.max(0, stripEl.scrollWidth - stripEl.clientWidth);
        stripEl.scrollLeft = Math.max(
          0,
          Math.min(maxScrollLeft, stripEl.scrollLeft + edgeStep)
        );
        if (autoScrollRaf === null) {
          autoScrollRaf = window.requestAnimationFrame(tickEdgeAutoScroll);
        }
      } else {
        stopEdgeAutoScroll();
      }

      const rawDx =
        moveEv.clientX - startX + (stripEl.scrollLeft - startScrollLeft);
      applyTransforms(rawDx);
    };

    const settleAndCommit = () => {
      detachPointerListeners();

      if (!dragActive) {
        if (dragCleanupRef.current === hardAbortCleanup) {
          dragCleanupRef.current = null;
        }
        return;
      }

      dragActive = false;
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);

      const origin = snapshots[originIdx];
      if (!origin) {
        hardAbortCleanup();
        setDraggingTabId(null);
        return;
      }

      // Compute exact pixel-perfect destination offset for magnetic settle
      let destLeft = origin.left;
      if (targetIdx > originIdx) {
        for (let i = originIdx + 1; i <= targetIdx; i += 1) {
          destLeft += snapshots[i].width + gap;
        }
      } else if (targetIdx < originIdx) {
        for (let i = targetIdx; i < originIdx; i += 1) {
          destLeft -= snapshots[i].width + gap;
        }
      }

      settlingRef.current = true;
      origin.el.style.transition = `transform ${TAB_SETTLE_MS}ms cubic-bezier(0.2, 0, 0, 1)`;
      origin.el.style.transform = `translate3d(${destLeft - origin.left}px, 0, 0)`;

      const finalOriginIdx = originIdx;
      const finalTargetIdx = targetIdx;
      const snapshotCount = snapshots.length;

      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        if (dragCleanupRef.current === hardAbortCleanup) {
          dragCleanupRef.current = null;
        }

        if (
          finalTargetIdx === finalOriginIdx ||
          tabsRef.current.length !== snapshotCount
        ) {
          settlingRef.current = false;
          isDragOrSettlingRef.current = false;
          clearAllTabTransforms();
          setDraggingTabId(null);
          return;
        }

        // Keep inline transforms alive until `useLayoutEffect([tabs])` clears them in the same paint frame
        pendingClearTransformsRef.current = true;
        onReorderTabsRef.current(finalOriginIdx, finalTargetIdx);
      }, TAB_SETTLE_TIMER_MS);
    };

    const onPointerFinish = (endEv: PointerEvent) => {
      if (endEv.pointerId !== pointerId) return;
      settleAndCommit();
    };

    const onWindowBlur = () => {
      settleAndCommit();
    };

    dragCleanupRef.current = hardAbortCleanup;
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
    if (tab.type === "waterfall") return <Activity size={13} />;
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
