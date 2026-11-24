import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import type {
  ProjectProfile,
  RightDrawerTab,
  TerminalSessionState,
} from "../../shared/ipc-types.js";
import { BrowserStageView } from "./BrowserStageView.js";
import { clearTerminalClientCache, TerminalView } from "./TerminalView.js";
import {
  formatDocTabTitle,
  inferDocKindFromPath,
  WorkPanelDocView,
} from "./WorkPanelDocView.js";
import { WorkPanelApiWaterfallView } from "./WorkPanelApiWaterfallView.js";
import {
  type LauncherDocAsset,
  WorkPanelLauncherView,
} from "./WorkPanelLauncherView.js";
import { WorkPanelTabBar, type WorkPanelTabItem } from "./WorkPanelTabBar.js";

export const DEFAULT_DRAWER_WIDTH = 480;
const MIN_DRAWER_WIDTH = 340;
const CENTER_PANE_MIN_WIDTH = 450;

export interface ExternalDrawerFocusRequest {
  seq: number;
  projectId: string | null;
  tab: RightDrawerTab;
  reportFilePath?: string | null;
}

interface BusyTerminalClosePrompt {
  projectId: string;
  tabId: string;
  terminalId: string;
  title: string;
}

interface ProjectPanelTabState {
  tabs: WorkPanelTabItem[];
  activeTabId: string;
}

function createDefaultLauncherTabState(projectKey: string): ProjectPanelTabState {
  const id = `launcher-init-${projectKey}`;
  return {
    tabs: [
      {
        id,
        type: "launcher",
        title: "新标签页",
      },
    ],
    activeTabId: id,
  };
}

function mapTabTypeToLegacyDrawerTab(
  tab: WorkPanelTabItem | undefined
): RightDrawerTab | null {
  if (!tab) return null;
  if (tab.type === "browser") return "browser";
  if (tab.type === "terminal") return "terminal";
  if (tab.type === "doc") return "report";
  return null;
}

interface WorkPanelRightProps {
  isMac: boolean;
  isWindowMaximized: boolean;
  leftOccupiedWidth: number;
  open: boolean;
  maximized: boolean;
  activeTab: RightDrawerTab;
  width: number;
  activeProject: ProjectProfile | null;
  registeredProjectIds?: string[];
  selectedReportPath: string | null;
  reportReloadNonce?: number;
  externalFocusRequest?: ExternalDrawerFocusRequest | null;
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
  registeredProjectIds,
  selectedReportPath,
  reportReloadNonce = 0,
  externalFocusRequest = null,
  onChangeTab,
  onSelectReportPath,
  onResizeWidth,
  onToggleMaximize,
  onClose,
  onToast,
}) => {
  const projectKey = activeProject?.id ?? "_unbound";
  const projectKeyRef = useRef(projectKey);
  projectKeyRef.current = projectKey;

  const [resizingDrawer, setResizingDrawer] = useState(false);
  const [visitedBrowser, setVisitedBrowser] = useState(false);
  const [visitedWaterfall, setVisitedWaterfall] = useState(false);
  const [launcherFocusNonce, setLauncherFocusNonce] = useState(0);
  const [busyClosePrompt, setBusyClosePrompt] =
    useState<BusyTerminalClosePrompt | null>(null);
  const [closingBusyForce, setClosingBusyForce] = useState(false);

  const [panelStateByProject, setPanelStateByProject] = useState<
    Record<string, ProjectPanelTabState>
  >(() => ({
    [projectKey]: createDefaultLauncherTabState(projectKey),
  }));

  const panelStateByProjectRef = useRef(panelStateByProject);
  panelStateByProjectRef.current = panelStateByProject;

  const [terminalStatesByProject, setTerminalStatesByProject] = useState<
    Record<string, Record<string, TerminalSessionState>>
  >({});
  const [browserUrlByProject, setBrowserUrlByProject] = useState<
    Record<string, string>
  >({});

  const handledFocusSeqRef = useRef<number>(0);
  const handledReloadNonceRef = useRef<number>(reportReloadNonce);
  const cmdRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const currentProjectPanel: ProjectPanelTabState = useMemo(
    () =>
      panelStateByProject[projectKey] ??
      createDefaultLauncherTabState(projectKey),
    [panelStateByProject, projectKey]
  );

  const currentTabs = currentProjectPanel.tabs;
  const activeTabItem = useMemo(
    () =>
      currentTabs.find((t) => t.id === currentProjectPanel.activeTabId) ??
      currentTabs[0],
    [currentProjectPanel.activeTabId, currentTabs]
  );

  // Ensure project entry exists in state map when switching to a newly selected project
  useEffect(() => {
    setPanelStateByProject((prev) => {
      if (prev[projectKey]) return prev;
      return {
        ...prev,
        [projectKey]: createDefaultLauncherTabState(projectKey),
      };
    });
  }, [projectKey]);

  // Garbage-collect tab & terminal metadata when a project is unbound
  useEffect(() => {
    if (!registeredProjectIds) return;
    const validKeys = new Set([...registeredProjectIds, "_unbound"]);
    setPanelStateByProject((prev) => {
      let mutated = false;
      const next: Record<string, ProjectPanelTabState> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (validKeys.has(k)) {
          next[k] = v;
        } else {
          mutated = true;
        }
      }
      return mutated ? next : prev;
    });
    setTerminalStatesByProject((prev) => {
      let mutated = false;
      const next: Record<string, Record<string, TerminalSessionState>> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (validKeys.has(k)) {
          next[k] = v;
        } else {
          mutated = true;
        }
      }
      return mutated ? next : prev;
    });
  }, [registeredProjectIds]);

  const refreshProjectTerminals = useCallback(async (targetPid: string) => {
    try {
      const list = await window.qaDesktop.terminalList(targetPid);
      const map: Record<string, TerminalSessionState> = {};
      for (const item of list) {
        map[item.terminalId] = item;
      }
      setTerminalStatesByProject((prev) => ({
        ...prev,
        [targetPid]: map,
      }));
      // Sync titles onto any open terminal tabs
      setPanelStateByProject((prev) => {
        const entry = prev[targetPid];
        if (!entry) return prev;
        let changed = false;
        const updatedTabs = entry.tabs.map((t) => {
          if (t.type === "terminal" && map[t.terminalId] && t.title !== map[t.terminalId].title) {
            changed = true;
            return { ...t, title: map[t.terminalId].title };
          }
          return t;
        });
        return changed ? { ...prev, [targetPid]: { ...entry, tabs: updatedTabs } } : prev;
      });
      return list;
    } catch {
      return [];
    }
  }, []);

  const scheduleRefreshProjectTerminals = useCallback(
    (targetPid: string) => {
      if (cmdRefreshTimerRef.current) {
        clearTimeout(cmdRefreshTimerRef.current);
      }
      cmdRefreshTimerRef.current = setTimeout(() => {
        cmdRefreshTimerRef.current = null;
        void refreshProjectTerminals(targetPid);
      }, 650);
    },
    [refreshProjectTerminals]
  );

  useEffect(() => {
    return () => {
      if (cmdRefreshTimerRef.current) {
        clearTimeout(cmdRefreshTimerRef.current);
      }
    };
  }, []);

  // Subscribe to main-process terminal & browser state updates
  useEffect(() => {
    const unsubTerm = window.qaDesktop.onTerminalState((st) => {
      const pid = st.projectId || "_unbound";
      const tid = st.terminalId || "term-1";
      setTerminalStatesByProject((prev) => {
        const prevMap = prev[pid] ?? {};
        const prevTerm = prevMap[tid];
        return {
          ...prev,
          [pid]: {
            ...prevMap,
            [tid]: {
              ...prevTerm,
              ...st,
              hasActiveSubprocess:
                st.hasActiveSubprocess ?? prevTerm?.hasActiveSubprocess ?? false,
            },
          },
        };
      });

      setPanelStateByProject((prev) => {
        const entry = prev[pid];
        if (!entry) return prev;
        let changed = false;
        const nextTabs = entry.tabs.map((t) => {
          if (t.type === "terminal" && t.terminalId === tid && st.title && t.title !== st.title) {
            changed = true;
            return { ...t, title: st.title };
          }
          return t;
        });
        return changed ? { ...prev, [pid]: { ...entry, tabs: nextTabs } } : prev;
      });
    });

    const unsubBrowser = window.qaDesktop.onBrowserState((st) => {
      const pid = st.projectId || "_unbound";
      setBrowserUrlByProject((prev) =>
        prev[pid] === st.currentUrl ? prev : { ...prev, [pid]: st.currentUrl }
      );
    });

    return () => {
      unsubTerm();
      unsubBrowser();
    };
  }, []);

  // Refresh terminal list & browser URL when drawer opens or project switches
  useEffect(() => {
    if (!open) return;
    void refreshProjectTerminals(projectKey);
    void window.qaDesktop
      .browserGetState(projectKey)
      .then((st) => {
        setBrowserUrlByProject((prev) => ({
          ...prev,
          [projectKey]: st.currentUrl,
        }));
      })
      .catch(() => undefined);
  }, [open, projectKey, refreshProjectTerminals]);

  useEffect(() => {
    if (open && activeTabItem?.type === "browser") {
      setVisitedBrowser(true);
    }
    if (open && activeTabItem?.type === "waterfall") {
      setVisitedWaterfall(true);
    }
  }, [activeTabItem?.type, open]);

  const prevOpenRef = useRef(open);
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!wasOpen && open && activeTabItem?.type === "launcher") {
      setLauncherFocusNonce((n) => n + 1);
    }
  }, [activeTabItem?.type, open]);

  // Clear inline busy guard if it belonged to another project or a closed tab
  useEffect(() => {
    if (!busyClosePrompt) return;
    if (busyClosePrompt.projectId !== projectKey) {
      setBusyClosePrompt(null);
      return;
    }
    if (!currentTabs.some((t) => t.id === busyClosePrompt.tabId)) {
      setBusyClosePrompt(null);
    }
  }, [busyClosePrompt, currentTabs, projectKey]);

  const syncParentTabAndDoc = useCallback(
    (tab: WorkPanelTabItem | undefined) => {
      const mapped = mapTabTypeToLegacyDrawerTab(tab);
      if (mapped && mapped !== activeTab) {
        onChangeTab(mapped);
      }
      if (tab?.type === "doc" && tab.filePath !== selectedReportPath) {
        onSelectReportPath(tab.filePath);
      }
    },
    [activeTab, onChangeTab, onSelectReportPath, selectedReportPath]
  );

  const updateProjectTabs = useCallback(
    (
      targetPid: string,
      updater: (cur: ProjectPanelTabState) => ProjectPanelTabState
    ) => {
      setPanelStateByProject((prev) => {
        const cur =
          prev[targetPid] ??
          createDefaultLauncherTabState(targetPid);
        const next = updater(cur);
        return { ...prev, [targetPid]: next };
      });
    },
    []
  );

  const handleSelectTab = useCallback(
    (tabId: string) => {
      const targetTab = currentTabs.find((t) => t.id === tabId);
      updateProjectTabs(projectKey, (cur) => ({
        ...cur,
        activeTabId: tabId,
      }));
      if (targetTab?.type === "launcher") {
        setLauncherFocusNonce((n) => n + 1);
      }
      syncParentTabAndDoc(targetTab);
    },
    [currentTabs, projectKey, syncParentTabAndDoc, updateProjectTabs]
  );

  const handleReorderTabs = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (fromIndex === toIndex) return;
      updateProjectTabs(projectKey, (cur) => {
        if (
          fromIndex < 0 ||
          fromIndex >= cur.tabs.length ||
          toIndex < 0 ||
          toIndex >= cur.tabs.length
        ) {
          return cur;
        }
        const nextTabs = [...cur.tabs];
        const [moved] = nextTabs.splice(fromIndex, 1);
        if (!moved) return cur;
        nextTabs.splice(toIndex, 0, moved);
        return {
          ...cur,
          tabs: nextTabs,
        };
      });
    },
    [projectKey, updateProjectTabs]
  );

  const handleOpenLauncher = useCallback(() => {
    updateProjectTabs(projectKey, (cur) => {
      const existing = cur.tabs.find((t) => t.type === "launcher");
      if (existing) {
        return { ...cur, activeTabId: existing.id };
      }
      const launcherTab: WorkPanelTabItem = {
        id: `launcher-${Date.now()}`,
        type: "launcher",
        title: "新标签页",
      };
      return {
        tabs: [...cur.tabs, launcherTab],
        activeTabId: launcherTab.id,
      };
    });
    setLauncherFocusNonce((n) => n + 1);
  }, [projectKey, updateProjectTabs]);

  const replaceLauncherOrOpenTab = useCallback(
    (targetPid: string, newTab: WorkPanelTabItem) => {
      updateProjectTabs(targetPid, (cur) => {
        const activeIdx = cur.tabs.findIndex((t) => t.id === cur.activeTabId);
        const activeIsLauncher =
          activeIdx >= 0 && cur.tabs[activeIdx]?.type === "launcher";

        const duplicate = cur.tabs.find((t) => {
          if (newTab.type === "browser" && t.type === "browser") return true;
          if (newTab.type === "waterfall" && t.type === "waterfall") return true;
          if (
            newTab.type === "terminal" &&
            t.type === "terminal" &&
            t.terminalId === newTab.terminalId
          ) {
            return true;
          }
          if (
            newTab.type === "doc" &&
            t.type === "doc" &&
            Boolean(newTab.filePath) &&
            t.filePath === newTab.filePath
          ) {
            return true;
          }
          return false;
        });

        if (duplicate) {
          let nextTabs = [...cur.tabs];
          if (activeIsLauncher && duplicate.id !== cur.tabs[activeIdx].id) {
            nextTabs.splice(activeIdx, 1);
          }
          if (newTab.type === "doc" && duplicate.type === "doc") {
            nextTabs = nextTabs.map((t) =>
              t.id === duplicate.id && t.type === "doc"
                ? { ...t, reloadNonce: t.reloadNonce + 1 }
                : t
            );
          }
          return {
            tabs: nextTabs,
            activeTabId: duplicate.id,
          };
        }

        if (activeIsLauncher) {
          const nextTabs = [...cur.tabs];
          nextTabs[activeIdx] = newTab;
          return {
            tabs: nextTabs,
            activeTabId: newTab.id,
          };
        }

        return {
          tabs: [...cur.tabs, newTab],
          activeTabId: newTab.id,
        };
      });
      syncParentTabAndDoc(newTab);
    },
    [syncParentTabAndDoc, updateProjectTabs]
  );

  const ensureTerminalTabMountedAndFocused = useCallback(
    async (targetPid: string, cwdHint?: string) => {
      const existingState = panelStateByProjectRef.current[targetPid];
      const existingOpenTerm = existingState?.tabs.find((t) => t.type === "terminal");
      if (existingOpenTerm) {
        updateProjectTabs(targetPid, (cur) => ({
          ...cur,
          activeTabId: existingOpenTerm.id,
        }));
        onChangeTab("terminal");
        return;
      }

      const aliveList = await refreshProjectTerminals(targetPid);
      if (aliveList.length > 0) {
        const firstAlive = aliveList[0];
        replaceLauncherOrOpenTab(targetPid, {
          id: `term:${firstAlive.terminalId}`,
          type: "terminal",
          terminalId: firstAlive.terminalId,
          title: firstAlive.title,
        });
        return;
      }

      try {
        const created = await window.qaDesktop.terminalCreate({
          projectId: targetPid,
          cwd: cwdHint,
        });
        replaceLauncherOrOpenTab(targetPid, {
          id: `term:${created.terminalId}`,
          type: "terminal",
          terminalId: created.terminalId,
          title: created.title,
        });
      } catch (err) {
        onToast(err instanceof Error ? err.message : "创建终端失败");
      }
    },
    [
      onChangeTab,
      onToast,
      refreshProjectTerminals,
      replaceLauncherOrOpenTab,
      updateProjectTabs,
    ]
  );

  // Handle host auto-wake & middle-pane focus requests with zero regression
  useEffect(() => {
    if (!externalFocusRequest) return;
    if (externalFocusRequest.seq === handledFocusSeqRef.current) return;
    handledFocusSeqRef.current = externalFocusRequest.seq;

    const targetPid = externalFocusRequest.projectId ?? projectKeyRef.current;

    if (externalFocusRequest.tab === "browser") {
      setVisitedBrowser(true);
      replaceLauncherOrOpenTab(targetPid, {
        id: "browser",
        type: "browser",
        title: "浏览器",
      });
      return;
    }

    if (externalFocusRequest.tab === "terminal") {
      void ensureTerminalTabMountedAndFocused(targetPid, activeProject?.rootDir);
      return;
    }

    if (externalFocusRequest.tab === "report") {
      const docPath = externalFocusRequest.reportFilePath ?? selectedReportPath ?? null;
      if (docPath) {
        const docKind = inferDocKindFromPath(docPath);
        replaceLauncherOrOpenTab(targetPid, {
          id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: "doc",
          filePath: docPath,
          docKind,
          title: formatDocTabTitle(docPath, docKind),
          reloadNonce: externalFocusRequest.seq,
        });
      } else {
        updateProjectTabs(targetPid, (cur) => {
          const existingDoc = cur.tabs.find((t) => t.type === "doc");
          if (existingDoc) {
            return {
              tabs: cur.tabs.map((t) =>
                t.id === existingDoc.id && t.type === "doc"
                  ? { ...t, reloadNonce: t.reloadNonce + 1 }
                  : t
              ),
              activeTabId: existingDoc.id,
            };
          }
          const newDocTab: WorkPanelTabItem = {
            id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            type: "doc",
            filePath: null,
            docKind: "reports",
            title: "报告与用例",
            reloadNonce: externalFocusRequest.seq,
          };
          const activeIdx = cur.tabs.findIndex((t) => t.id === cur.activeTabId);
          if (activeIdx >= 0 && cur.tabs[activeIdx]?.type === "launcher") {
            const nextTabs = [...cur.tabs];
            nextTabs[activeIdx] = newDocTab;
            return { tabs: nextTabs, activeTabId: newDocTab.id };
          }
          return {
            tabs: [...cur.tabs, newDocTab],
            activeTabId: newDocTab.id,
          };
        });
        onChangeTab("report");
      }
    }
  }, [
    activeProject?.rootDir,
    ensureTerminalTabMountedAndFocused,
    externalFocusRequest,
    onChangeTab,
    replaceLauncherOrOpenTab,
    selectedReportPath,
    updateProjectTabs,
  ]);

  // Also bump reloadNonce on matching open doc tab if `reportReloadNonce` increments
  useEffect(() => {
    if (reportReloadNonce === handledReloadNonceRef.current) return;
    handledReloadNonceRef.current = reportReloadNonce;
    if (!selectedReportPath) return;

    updateProjectTabs(projectKey, (cur) => {
      const hit = cur.tabs.find(
        (t) => t.type === "doc" && t.filePath === selectedReportPath
      );
      if (!hit) return cur;
      return {
        ...cur,
        tabs: cur.tabs.map((t) =>
          t.id === hit.id && t.type === "doc"
            ? { ...t, reloadNonce: t.reloadNonce + 1 }
            : t
        ),
      };
    });
  }, [projectKey, reportReloadNonce, selectedReportPath, updateProjectTabs]);

  const removeTabFromProject = useCallback(
    (targetPid: string, tabId: string) => {
      const snapshot =
        panelStateByProjectRef.current[targetPid] ??
        createDefaultLauncherTabState(targetPid);
      const snapshotIdx = snapshot.tabs.findIndex((t) => t.id === tabId);
      if (snapshotIdx < 0) return;

      const snapshotRemaining = snapshot.tabs.filter((t) => t.id !== tabId);
      const fallbackLauncher: WorkPanelTabItem = {
        id: `launcher-${Date.now()}`,
        type: "launcher",
        title: "新标签页",
      };

      let nextActiveTab: WorkPanelTabItem | undefined;
      if (snapshotRemaining.length === 0) {
        nextActiveTab = fallbackLauncher;
      } else if (snapshot.activeTabId === tabId) {
        nextActiveTab =
          snapshotRemaining[snapshotIdx] ??
          snapshotRemaining[snapshotIdx - 1] ??
          snapshotRemaining[0];
      } else {
        nextActiveTab = snapshotRemaining.find((t) => t.id === snapshot.activeTabId);
      }

      updateProjectTabs(targetPid, (cur) => {
        const idx = cur.tabs.findIndex((t) => t.id === tabId);
        if (idx < 0) return cur;
        const remaining = cur.tabs.filter((t) => t.id !== tabId);
        if (remaining.length === 0) {
          return {
            tabs: [fallbackLauncher],
            activeTabId: fallbackLauncher.id,
          };
        }

        if (cur.activeTabId === tabId) {
          const chosen = remaining[idx] ?? remaining[idx - 1] ?? remaining[0];
          return {
            tabs: remaining,
            activeTabId: chosen.id,
          };
        }

        return {
          tabs: remaining,
          activeTabId: cur.activeTabId,
        };
      });

      if (snapshotRemaining.length === 0) {
        if (targetPid === projectKeyRef.current) {
          onClose();
        }
        return;
      }

      if (nextActiveTab) {
        if (nextActiveTab.type === "launcher") {
          setLauncherFocusNonce((n) => n + 1);
        }
        syncParentTabAndDoc(nextActiveTab);
      }
    },
    [onClose, syncParentTabAndDoc, updateProjectTabs]
  );

  const handleRequestCloseTab = useCallback(
    async (tabId: string) => {
      const targetTab = currentTabs.find((t) => t.id === tabId);
      if (!targetTab) return;

      if (targetTab.type === "terminal") {
        const res = await window.qaDesktop.terminalClose({
          projectId: projectKey,
          terminalId: targetTab.terminalId,
          force: false,
        });
        if (!res.closed && res.busy) {
          if (res.state) {
            setTerminalStatesByProject((prev) => ({
              ...prev,
              [projectKey]: {
                ...(prev[projectKey] ?? {}),
                [targetTab.terminalId]: res.state!,
              },
            }));
          }
          setBusyClosePrompt({
            projectId: projectKey,
            tabId: targetTab.id,
            terminalId: targetTab.terminalId,
            title: res.state?.title || targetTab.title,
          });
          return;
        }

        clearTerminalClientCache(projectKey, targetTab.terminalId);
        setTerminalStatesByProject((prev) => {
          const nextMap = { ...(prev[projectKey] ?? {}) };
          delete nextMap[targetTab.terminalId];
          return { ...prev, [projectKey]: nextMap };
        });
        removeTabFromProject(projectKey, tabId);
        return;
      }

      removeTabFromProject(projectKey, tabId);
    },
    [currentTabs, projectKey, removeTabFromProject]
  );

  const handleConfirmForceCloseBusyTerminal = useCallback(async () => {
    if (!busyClosePrompt || closingBusyForce) return;
    const target = busyClosePrompt;
    setClosingBusyForce(true);
    try {
      await window.qaDesktop.terminalClose({
        projectId: target.projectId,
        terminalId: target.terminalId,
        force: true,
      });
      clearTerminalClientCache(target.projectId, target.terminalId);
      setTerminalStatesByProject((prev) => {
        const nextMap = { ...(prev[target.projectId] ?? {}) };
        delete nextMap[target.terminalId];
        return { ...prev, [target.projectId]: nextMap };
      });
      setBusyClosePrompt(null);
      removeTabFromProject(target.projectId, target.tabId);
    } finally {
      setClosingBusyForce(false);
    }
  }, [busyClosePrompt, closingBusyForce, removeTabFromProject]);

  const handleRenameTerminal = useCallback(
    async (terminalId: string, nextTitle: string) => {
      try {
        const updated = await window.qaDesktop.terminalRename({
          projectId: projectKey,
          terminalId,
          title: nextTitle,
        });
        setTerminalStatesByProject((prev) => ({
          ...prev,
          [projectKey]: {
            ...(prev[projectKey] ?? {}),
            [terminalId]: updated,
          },
        }));
        updateProjectTabs(projectKey, (cur) => ({
          ...cur,
          tabs: cur.tabs.map((t) =>
            t.type === "terminal" && t.terminalId === terminalId
              ? { ...t, title: updated.title }
              : t
          ),
        }));
      } catch (err) {
        onToast(err instanceof Error ? err.message : "重命名终端失败");
      }
    },
    [onToast, projectKey, updateProjectTabs]
  );

  const handleCreateTerminalFromLauncher = useCallback(async () => {
    try {
      const created = await window.qaDesktop.terminalCreate({
        projectId: projectKey,
        cwd: activeProject?.rootDir,
      });
      setTerminalStatesByProject((prev) => ({
        ...prev,
        [projectKey]: {
          ...(prev[projectKey] ?? {}),
          [created.terminalId]: created,
        },
      }));
      replaceLauncherOrOpenTab(projectKey, {
        id: `term:${created.terminalId}`,
        type: "terminal",
        terminalId: created.terminalId,
        title: created.title,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : "无法创建新终端实例");
    }
  }, [activeProject?.rootDir, onToast, projectKey, replaceLauncherOrOpenTab]);

  const handleOpenExistingTerminalFromLauncher = useCallback(
    (tm: TerminalSessionState) => {
      replaceLauncherOrOpenTab(projectKey, {
        id: `term:${tm.terminalId}`,
        type: "terminal",
        terminalId: tm.terminalId,
        title: tm.title,
      });
    },
    [projectKey, replaceLauncherOrOpenTab]
  );

  const handleOpenBrowserFromLauncher = useCallback(
    async (rawUrl?: string) => {
      setVisitedBrowser(true);
      replaceLauncherOrOpenTab(projectKey, {
        id: "browser",
        type: "browser",
        title: "浏览器",
      });
      if (rawUrl?.trim()) {
        const navRes = await window.qaDesktop.browserNavigate({
          projectId: projectKey,
          rawUrl: rawUrl.trim(),
        });
        if (!navRes.ok && navRes.error && !navRes.state.loadError) {
          onToast(navRes.error);
        }
      }
    },
    [onToast, projectKey, replaceLauncherOrOpenTab]
  );

  const handleOpenDocsEntryFromLauncher = useCallback(
    (latestDoc: LauncherDocAsset | null) => {
      if (latestDoc) {
        replaceLauncherOrOpenTab(projectKey, {
          id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: "doc",
          filePath: latestDoc.filePath,
          docKind: latestDoc.docKind,
          title: formatDocTabTitle(latestDoc.filePath, latestDoc.docKind),
          reloadNonce: 0,
        });
        return;
      }

      // When 0 docs exist on disk, focus an existing empty doc tab or replace Launcher with an empty-state guide doc tab
      updateProjectTabs(projectKey, (cur) => {
        const existingEmptyDoc = cur.tabs.find((t) => t.type === "doc" && !t.filePath);
        const activeIdx = cur.tabs.findIndex((t) => t.id === cur.activeTabId);
        const activeIsLauncher =
          activeIdx >= 0 && cur.tabs[activeIdx]?.type === "launcher";

        if (existingEmptyDoc) {
          const nextTabs = [...cur.tabs];
          if (activeIsLauncher && existingEmptyDoc.id !== cur.tabs[activeIdx].id) {
            nextTabs.splice(activeIdx, 1);
          }
          return { tabs: nextTabs, activeTabId: existingEmptyDoc.id };
        }

        const emptyTab: WorkPanelTabItem = {
          id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: "doc",
          filePath: null,
          docKind: "reports",
          title: "报告与用例",
          reloadNonce: 0,
        };
        if (activeIsLauncher) {
          const nextTabs = [...cur.tabs];
          nextTabs[activeIdx] = emptyTab;
          return { tabs: nextTabs, activeTabId: emptyTab.id };
        }
        return { tabs: [...cur.tabs, emptyTab], activeTabId: emptyTab.id };
      });
      onChangeTab("report");
    },
    [onChangeTab, projectKey, replaceLauncherOrOpenTab, updateProjectTabs]
  );

  const handleOpenDocFileFromLauncher = useCallback(
    (doc: LauncherDocAsset) => {
      replaceLauncherOrOpenTab(projectKey, {
        id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: "doc",
        filePath: doc.filePath,
        docKind: doc.docKind,
        title: formatDocTabTitle(doc.filePath, doc.docKind),
        reloadNonce: 0,
      });
    },
    [projectKey, replaceLauncherOrOpenTab]
  );

  const handleOpenWaterfallFromLauncher = useCallback(() => {
    setVisitedWaterfall(true);
    replaceLauncherOrOpenTab(projectKey, {
      id: "waterfall",
      type: "waterfall",
      title: "接口与测试透视",
    });
  }, [projectKey, replaceLauncherOrOpenTab]);

  const computeMaxAllowedWidth = () =>
    Math.max(
      MIN_DRAWER_WIDTH,
      window.innerWidth - leftOccupiedWidth - CENTER_PANE_MIN_WIDTH
    );

  const startDragResize = (e: React.MouseEvent) => {
    if (!open || maximized) return;
    e.preventDefault();
    setResizingDrawer(true);
    const startX = e.clientX;
    const startWidth = width;

    const onMove = (moveEv: MouseEvent) => {
      const maxAllowed = computeMaxAllowedWidth();
      const delta = startX - moveEv.clientX;
      const clamped = Math.max(
        MIN_DRAWER_WIDTH,
        Math.min(maxAllowed, startWidth + delta)
      );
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
    onResizeWidth(
      Math.max(MIN_DRAWER_WIDTH, Math.min(maxAllowed, DEFAULT_DRAWER_WIDTH))
    );
  };

  const hasBrowserTab = useMemo(
    () => currentTabs.some((t) => t.type === "browser"),
    [currentTabs]
  );
  const isBrowserActive = activeTabItem?.type === "browser";
  const shouldMountBrowser = visitedBrowser || hasBrowserTab;

  const hasWaterfallTab = useMemo(
    () => currentTabs.some((t) => t.type === "waterfall"),
    [currentTabs]
  );
  const isWaterfallActive = activeTabItem?.type === "waterfall";
  const shouldMountWaterfall = visitedWaterfall || hasWaterfallTab;

  const openTerminalTabs = useMemo(
    () =>
      currentTabs.filter(
        (t): t is Extract<WorkPanelTabItem, { type: "terminal" }> =>
          t.type === "terminal"
      ),
    [currentTabs]
  );

  const openDocTabs = useMemo(
    () =>
      currentTabs.filter(
        (t): t is Extract<WorkPanelTabItem, { type: "doc" }> => t.type === "doc"
      ),
    [currentTabs]
  );

  const openTerminalIdSet = useMemo(
    () => new Set(openTerminalTabs.map((t) => t.terminalId)),
    [openTerminalTabs]
  );

  const openDocPathSet = useMemo(
    () =>
      new Set(
        openDocTabs
          .map((t) => t.filePath)
          .filter((p): p is string => Boolean(p))
      ),
    [openDocTabs]
  );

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
        <WorkPanelTabBar
          isMac={isMac}
          isWindowMaximized={isWindowMaximized}
          maximized={maximized}
          tabs={currentTabs}
          activeTabId={activeTabItem?.id ?? ""}
          terminalStatesById={terminalStatesByProject[projectKey] ?? {}}
          onSelectTab={handleSelectTab}
          onReorderTabs={handleReorderTabs}
          onRequestCloseTab={(tid) => void handleRequestCloseTab(tid)}
          onOpenLauncher={handleOpenLauncher}
          onRenameTerminal={handleRenameTerminal}
          onToggleMaximize={onToggleMaximize}
          onCloseDrawer={onClose}
        />

        {busyClosePrompt && busyClosePrompt.projectId === projectKey && (
          <div className="work-panel-busy-guard" role="alert">
            <div className="work-panel-busy-guard-text">
              <AlertTriangle size={13.5} className="work-panel-busy-guard-icon" />
              <span>
                终端「{busyClosePrompt.title}」正在运行活跃子进程，确认终止子进程树并关闭标签？
              </span>
            </div>
            <div className="work-panel-busy-guard-actions">
              <button
                type="button"
                className="work-panel-busy-cancel-btn"
                disabled={closingBusyForce}
                onClick={() => setBusyClosePrompt(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="work-panel-busy-confirm-btn"
                disabled={closingBusyForce}
                onClick={() => void handleConfirmForceCloseBusyTerminal()}
              >
                {closingBusyForce ? "终止中…" : "终止并关闭"}
              </button>
            </div>
          </div>
        )}

        <div className="work-panel-sheet-wrap">
          <div className="work-panel-sheet">
            {shouldMountBrowser && (
              <div
                className="work-panel-tab-pane"
                hidden={!isBrowserActive}
                style={{
                  display: isBrowserActive ? "flex" : "none",
                  flex: 1,
                  minHeight: 0,
                  flexDirection: "column",
                }}
              >
                <BrowserStageView
                  activeProject={activeProject}
                  isVisible={open && isBrowserActive}
                  onSwitchToTerminal={() =>
                    void ensureTerminalTabMountedAndFocused(
                      projectKey,
                      activeProject?.rootDir
                    )
                  }
                  onToast={onToast}
                />
              </div>
            )}

            {openTerminalTabs.map((tab) => {
              const isTabActive = activeTabItem?.id === tab.id;
              return (
                <div
                  key={`${projectKey}::${tab.terminalId}`}
                  className="work-panel-tab-pane"
                  hidden={!isTabActive}
                  style={{
                    display: isTabActive ? "flex" : "none",
                    flex: 1,
                    minHeight: 0,
                    flexDirection: "column",
                  }}
                >
                  <TerminalView
                    activeProject={activeProject}
                    terminalId={tab.terminalId}
                    isActive={open && isTabActive}
                    onCommandSubmitted={() =>
                      scheduleRefreshProjectTerminals(projectKey)
                    }
                    onToast={onToast}
                  />
                </div>
              );
            })}

            {openDocTabs.map((tab) => {
              const isTabActive = activeTabItem?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  className="work-panel-tab-pane"
                  hidden={!isTabActive}
                  style={{
                    display: isTabActive ? "flex" : "none",
                    flex: 1,
                    minHeight: 0,
                    flexDirection: "column",
                  }}
                >
                  <WorkPanelDocView
                    activeProject={activeProject}
                    initialFilePath={tab.filePath}
                    initialDocKind={tab.docKind}
                    reloadNonce={tab.reloadNonce}
                    isActive={open && isTabActive}
                    onDocResolved={({ filePath, docKind, title }) => {
                      updateProjectTabs(projectKey, (cur) => ({
                        ...cur,
                        tabs: cur.tabs.map((item) =>
                          item.id === tab.id && item.type === "doc"
                            ? {
                                ...item,
                                filePath,
                                docKind,
                                title,
                              }
                            : item
                        ),
                      }));
                      if (isTabActive) {
                        onSelectReportPath(filePath);
                      }
                    }}
                    onToast={onToast}
                  />
                </div>
              );
            })}

            {shouldMountWaterfall && (
              <div
                className="work-panel-tab-pane"
                hidden={!isWaterfallActive}
                style={{
                  display: isWaterfallActive ? "flex" : "none",
                  flex: 1,
                  minHeight: 0,
                  flexDirection: "column",
                }}
              >
                <WorkPanelApiWaterfallView
                  activeProject={activeProject}
                  isActive={open && isWaterfallActive}
                  onToast={onToast}
                />
              </div>
            )}

            {activeTabItem?.type === "launcher" && (
              <div className="work-panel-tab-pane" style={{ display: "flex" }}>
                <WorkPanelLauncherView
                  key={activeTabItem.id}
                  activeProject={activeProject}
                  isActive={open && activeTabItem.type === "launcher"}
                  focusNonce={launcherFocusNonce}
                  openTerminalIds={openTerminalIdSet}
                  openDocPaths={openDocPathSet}
                  isBrowserTabOpen={hasBrowserTab}
                  isWaterfallTabOpen={hasWaterfallTab}
                  browserCurrentUrl={browserUrlByProject[projectKey]}
                  onCreateTerminal={handleCreateTerminalFromLauncher}
                  onOpenExistingTerminal={handleOpenExistingTerminalFromLauncher}
                  onOpenBrowser={handleOpenBrowserFromLauncher}
                  onOpenDocsEntry={handleOpenDocsEntryFromLauncher}
                  onOpenDocFile={handleOpenDocFileFromLauncher}
                  onOpenWaterfall={handleOpenWaterfallFromLauncher}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
};
