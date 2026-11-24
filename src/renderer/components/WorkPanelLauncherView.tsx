import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ClipboardList,
  FileText,
  Globe,
  Search,
  Terminal,
  X,
} from "lucide-react";
import type {
  ProjectProfile,
  ReportFileSummary,
  TerminalSessionState,
  WorkspaceDocKind,
} from "../../shared/ipc-types.js";

export interface LauncherDocAsset extends ReportFileSummary {
  docKind: WorkspaceDocKind;
}

interface WorkPanelLauncherViewProps {
  activeProject: ProjectProfile | null;
  isActive: boolean;
  focusNonce: number;
  openTerminalIds: Set<string>;
  openDocPaths: Set<string>;
  isBrowserTabOpen: boolean;
  isWaterfallTabOpen?: boolean;
  browserCurrentUrl?: string;
  onCreateTerminal: () => Promise<void> | void;
  onOpenExistingTerminal: (term: TerminalSessionState) => void;
  onOpenBrowser: (rawUrl?: string) => Promise<void> | void;
  onOpenDocsEntry: (latestDoc: LauncherDocAsset | null) => void;
  onOpenDocFile: (doc: LauncherDocAsset) => void;
  onOpenWaterfall: () => void;
}

interface SelectableActionEntry {
  key: string;
  execute: () => void;
}

const DEFAULT_VISIBLE_DOCS = 5;

export function detectDirectNavigableUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (/^https?:\/\/.+/i.test(trimmed)) return trimmed;
  if (/^localhost(?::\d{1,5})?(?:\/.*)?$/i.test(trimmed)) return trimmed;
  if (/^127\.0\.0\.1(?::\d{1,5})?(?:\/.*)?$/.test(trimmed)) return trimmed;
  if (/^\[::1\](?::\d{1,5})?(?:\/.*)?$/.test(trimmed)) return trimmed;
  if (/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*:\d{1,5}(?:\/.*)?$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export const WorkPanelLauncherView: React.FC<WorkPanelLauncherViewProps> = ({
  activeProject,
  isActive,
  focusNonce,
  openTerminalIds,
  openDocPaths,
  isBrowserTabOpen,
  isWaterfallTabOpen = false,
  browserCurrentUrl,
  onCreateTerminal,
  onOpenExistingTerminal,
  onOpenBrowser,
  onOpenDocsEntry,
  onOpenDocFile,
  onOpenWaterfall,
}) => {
  const projectKey = activeProject?.id ?? "_unbound";
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [docsExpanded, setDocsExpanded] = useState(false);
  const [docs, setDocs] = useState<LauncherDocAsset[]>([]);
  const [terminals, setTerminals] = useState<TerminalSessionState[]>([]);
  const [waterfallCounts, setWaterfallCounts] = useState<{
    httpCount: number;
    runCount: number;
  }>({ httpCount: 0, runCount: 0 });

  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLElement | null>>({});
  const isComposingRef = useRef(false);

  const refreshAssets = useCallback(async () => {
    const targetPid = projectKey;
    const [reportList, caseList, termList, waterfallIndex] = await Promise.all([
      window.qaDesktop.listReports(targetPid, "reports").catch(() => []),
      window.qaDesktop.listReports(targetPid, "cases").catch(() => []),
      window.qaDesktop.terminalList(targetPid).catch(() => []),
      window.qaDesktop
        .listWaterfallIndex(targetPid)
        .catch(() => ({ projectId: targetPid, httpRequests: [], suiteRuns: [] })),
    ]);
    const mergedDocs: LauncherDocAsset[] = [
      ...reportList.map((r) => ({ ...r, docKind: "reports" as const })),
      ...caseList.map((c) => ({ ...c, docKind: "cases" as const })),
    ].sort((a, b) => {
      const tsB = Date.parse(b.updatedAt) || 0;
      const tsA = Date.parse(a.updatedAt) || 0;
      return tsB - tsA;
    });
    setDocs(mergedDocs);
    setTerminals(termList);
    setWaterfallCounts({
      httpCount: waterfallIndex.httpRequests.length,
      runCount: waterfallIndex.suiteRuns.length,
    });
  }, [projectKey]);

  useEffect(() => {
    setQuery("");
    setSelectedIndex(0);
    setDocsExpanded(false);
    setWaterfallCounts({ httpCount: 0, runCount: 0 });
  }, [projectKey]);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    void refreshAssets().then(() => {
      if (cancelled) return;
    });
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
    };
  }, [focusNonce, isActive, refreshAssets]);

  useEffect(() => {
    if (!isActive) return;
    const unsub = window.qaDesktop.onTerminalState((st) => {
      if (st.projectId !== projectKey) return;
      setTerminals((prev) => {
        const idx = prev.findIndex((t) => t.terminalId === st.terminalId);
        if (idx < 0) return [...prev, st];
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          ...st,
          hasActiveSubprocess: st.hasActiveSubprocess ?? next[idx].hasActiveSubprocess,
        };
        return next;
      });
    });
    return unsub;
  }, [isActive, projectKey]);

  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const directUrl = useMemo(() => detectDirectNavigableUrl(trimmedQuery), [trimmedQuery]);

  const browserSubtitle = useMemo(() => {
    const liveUrl =
      browserCurrentUrl && browserCurrentUrl !== "about:blank"
        ? browserCurrentUrl
        : "";
    if (liveUrl) {
      return isBrowserTabOpen ? `已开启 · ${liveUrl}` : liveUrl;
    }
    if (activeProject?.frontendUrl?.trim()) {
      return isBrowserTabOpen
        ? `已开启 · ${activeProject.frontendUrl.trim()}`
        : activeProject.frontendUrl.trim();
    }
    return isBrowserTabOpen ? "已开启实时画布" : "打开受控实时画布";
  }, [activeProject?.frontendUrl, browserCurrentUrl, isBrowserTabOpen]);

  const waterfallSubtitle = useMemo(() => {
    if (waterfallCounts.httpCount > 0 || waterfallCounts.runCount > 0) {
      const countsText = `HTTP ${waterfallCounts.httpCount} 条 · 套件 ${waterfallCounts.runCount} 轮`;
      return isWaterfallTabOpen ? `已开启 · ${countsText}` : countsText;
    }
    return isWaterfallTabOpen
      ? "已开启 · 查看 HTTP 调用链、并发竞态与套件结果"
      : "查看 HTTP 调用链、并发竞态与套件结果";
  }, [isWaterfallTabOpen, waterfallCounts.httpCount, waterfallCounts.runCount]);

  const coreEntries = useMemo(() => {
    const all = [
      {
        key: "core-new-terminal",
        label: "新建终端",
        keywords: "terminal shell zsh bash powershell cmd 终端 命令行",
        subtitle: "启动独立 Shell 进程",
        icon: <Terminal size={14} />,
        disabled: false,
        execute: () => void onCreateTerminal(),
      },
      {
        key: "core-browser",
        label: "受控浏览器",
        keywords: `browser chrome edge web ui 浏览器 ${browserSubtitle}`,
        subtitle: browserSubtitle,
        icon: <Globe size={14} />,
        disabled: false,
        execute: () => void onOpenBrowser(),
      },
      {
        key: "core-docs",
        label: "报告与用例",
        keywords: "reports cases markdown html 测试报告 测试用例 文档 导出",
        subtitle: "浏览与导出文档",
        icon: <FileText size={14} />,
        disabled: false,
        execute: () => onOpenDocsEntry(docs[0] ?? null),
      },
      {
        key: "core-api-waterfall",
        label: "接口与测试透视",
        keywords: `api http probe waterfall suite runs 并发 竞态 接口 套件 测试透视 瀑布流 ${waterfallSubtitle}`,
        subtitle: waterfallSubtitle,
        icon: <Activity size={14} />,
        disabled: false,
        execute: () => onOpenWaterfall(),
      },
    ];
    if (!normalizedQuery) return all;
    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(normalizedQuery) ||
        item.subtitle.toLowerCase().includes(normalizedQuery) ||
        item.keywords.toLowerCase().includes(normalizedQuery)
    );
  }, [
    browserSubtitle,
    docs,
    normalizedQuery,
    onCreateTerminal,
    onOpenBrowser,
    onOpenDocsEntry,
    onOpenWaterfall,
    waterfallSubtitle,
  ]);

  const filteredDocs = useMemo(() => {
    if (!normalizedQuery) return docs;
    return docs.filter((d) => {
      const kindWord = d.docKind === "cases" ? "测试用例 cases" : "测试报告 reports";
      return (
        d.name.toLowerCase().includes(normalizedQuery) ||
        kindWord.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [docs, normalizedQuery]);

  const visibleDocs = useMemo(
    () => (docsExpanded ? filteredDocs : filteredDocs.slice(0, DEFAULT_VISIBLE_DOCS)),
    [docsExpanded, filteredDocs]
  );

  const filteredTerminals = useMemo(() => {
    if (!normalizedQuery) return terminals;
    return terminals.filter((tm) => {
      const hay = `${tm.title} ${tm.lastCommand ?? ""} ${tm.shellLabel} ${tm.terminalId}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [normalizedQuery, terminals]);

  const selectableItems = useMemo<SelectableActionEntry[]>(() => {
    const items: SelectableActionEntry[] = [];
    if (directUrl) {
      items.push({
        key: "direct-url",
        execute: () => void onOpenBrowser(directUrl),
      });
    }
    for (const c of coreEntries) {
      if (!c.disabled && c.execute) {
        items.push({
          key: c.key,
          execute: c.execute,
        });
      }
    }
    for (const d of visibleDocs) {
      items.push({
        key: `doc-${d.filePath}`,
        execute: () => onOpenDocFile(d),
      });
    }
    for (const tm of filteredTerminals) {
      items.push({
        key: `term-${tm.terminalId}`,
        execute: () => onOpenExistingTerminal(tm),
      });
    }
    return items;
  }, [
    coreEntries,
    directUrl,
    filteredTerminals,
    onOpenBrowser,
    onOpenDocFile,
    onOpenExistingTerminal,
    visibleDocs,
  ]);

  const clampedSelectedIndex =
    selectableItems.length === 0
      ? -1
      : Math.min(Math.max(0, selectedIndex), selectableItems.length - 1);

  const selectedKey =
    clampedSelectedIndex >= 0 ? selectableItems[clampedSelectedIndex]?.key ?? null : null;

  const indexByKey = useMemo(() => {
    const map = new Map<string, number>();
    selectableItems.forEach((item, idx) => {
      map.set(item.key, idx);
    });
    return map;
  }, [selectableItems]);

  useEffect(() => {
    if (!selectedKey) return;
    rowRefs.current[selectedKey]?.scrollIntoView({
      block: "nearest",
    });
  }, [selectedKey]);

  const handleOmniboxKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

    if (e.key === "ArrowDown") {
      if (selectableItems.length === 0) return;
      e.preventDefault();
      setSelectedIndex((prev) => {
        const base = Math.min(Math.max(0, prev), selectableItems.length - 1);
        return (base + 1) % selectableItems.length;
      });
      return;
    }

    if (e.key === "ArrowUp") {
      if (selectableItems.length === 0) return;
      e.preventDefault();
      setSelectedIndex((prev) => {
        const base = Math.min(Math.max(0, prev), selectableItems.length - 1);
        return (base - 1 + selectableItems.length) % selectableItems.length;
      });
      return;
    }

    if (e.key === "Enter") {
      if (clampedSelectedIndex >= 0 && selectableItems[clampedSelectedIndex]) {
        e.preventDefault();
        selectableItems[clampedSelectedIndex].execute();
      }
      return;
    }

    if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
      setSelectedIndex(0);
    }
  };

  const hasAnySearchMatch =
    Boolean(directUrl) ||
    coreEntries.length > 0 ||
    filteredDocs.length > 0 ||
    filteredTerminals.length > 0;

  return (
    <div className="launcher-scroll-root">
      <div className="launcher-container">
        {/* 1. Top Omnibox Pill */}
        <div className="launcher-omnibox">
          <Search size={14} className="launcher-omnibox-icon" />
          <input
            ref={inputRef}
            type="text"
            className="launcher-omnibox-input"
            value={query}
            placeholder="搜索报告、终端，或输入 localhost:5173 回车直达…"
            aria-label="搜索工作区资产或输入网址回车直达"
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onKeyDown={handleOmniboxKeyDown}
          />
          {query && (
            <button
              type="button"
              className="launcher-omnibox-clear"
              title="清空搜索"
              aria-label="清空搜索"
              onClick={() => {
                setQuery("");
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>

        {/* 2. Core Actions + Dynamic Direct URL Row */}
        {(directUrl || coreEntries.length > 0) && (
          <div className="launcher-group-list" role="listbox" aria-label="快捷打开入口">
            {directUrl && (
              <button
                ref={(el) => {
                  rowRefs.current["direct-url"] = el;
                }}
                type="button"
                role="option"
                aria-selected={selectedKey === "direct-url"}
                className={`launcher-row ${selectedKey === "direct-url" ? "selected" : ""}`}
                onMouseEnter={() => {
                  const idx = indexByKey.get("direct-url");
                  if (idx !== undefined) setSelectedIndex(idx);
                }}
                onClick={() => void onOpenBrowser(directUrl)}
              >
                <span className="launcher-row-left">
                  <span className="launcher-row-icon accent">
                    <Globe size={14} />
                  </span>
                  <span className="launcher-row-title">
                    在受控浏览器打开{" "}
                    <span className="launcher-url-inline">{directUrl}</span>
                  </span>
                </span>
                <span className="launcher-row-hint">回车直达</span>
              </button>
            )}

            {coreEntries.map((entry) => {
              const isSelected = selectedKey === entry.key;
              if (entry.disabled) {
                return (
                  <div
                    key={entry.key}
                    aria-disabled="true"
                    className="launcher-row disabled"
                  >
                    <span className="launcher-row-left">
                      <span className="launcher-row-icon">{entry.icon}</span>
                      <span className="launcher-row-title">{entry.label}</span>
                    </span>
                    <span className="launcher-soon-pill">{entry.subtitle}</span>
                  </div>
                );
              }

              return (
                <button
                  key={entry.key}
                  ref={(el) => {
                    rowRefs.current[entry.key] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`launcher-row ${isSelected ? "selected" : ""}`}
                  onMouseEnter={() => {
                    const idx = indexByKey.get(entry.key);
                    if (idx !== undefined) setSelectedIndex(idx);
                  }}
                  onClick={() => entry.execute?.()}
                >
                  <span className="launcher-row-left">
                    <span className="launcher-row-icon">{entry.icon}</span>
                    <span className="launcher-row-title">{entry.label}</span>
                  </span>
                  <span className="launcher-row-hint">{entry.subtitle}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 3. Workspace Asset Group 1: Reports & Cases */}
        {(!normalizedQuery || filteredDocs.length > 0) && (
          <div className="launcher-section">
            <div className="launcher-section-header">
              <span>报告与用例</span>
              <span className="launcher-count-pill">{filteredDocs.length}</span>
            </div>

            {filteredDocs.length === 0 ? (
              <div className="launcher-empty-inline">
                暂无已落盘的测试报告或用例清单
              </div>
            ) : (
              <div className="launcher-group-list">
                {visibleDocs.map((doc) => {
                  const rowKey = `doc-${doc.filePath}`;
                  const isSelected = selectedKey === rowKey;
                  const isAlreadyOpen = openDocPaths.has(doc.filePath);
                  return (
                    <button
                      key={doc.filePath}
                      ref={(el) => {
                        rowRefs.current[rowKey] = el;
                      }}
                      type="button"
                      className={`launcher-row compact ${isSelected ? "selected" : ""}`}
                      title={doc.filePath}
                      onMouseEnter={() => {
                        const idx = indexByKey.get(rowKey);
                        if (idx !== undefined) setSelectedIndex(idx);
                      }}
                      onClick={() => onOpenDocFile(doc)}
                    >
                      <span className="launcher-row-left">
                        <span className="launcher-row-icon">
                          {doc.docKind === "cases" ? (
                            <ClipboardList size={13.5} />
                          ) : (
                            <FileText size={13.5} />
                          )}
                        </span>
                        <span className="launcher-row-doc-name">{doc.name}</span>
                      </span>
                      <span className="launcher-row-hint">
                        {isAlreadyOpen
                          ? "已打开"
                          : doc.docKind === "cases"
                            ? "测试用例"
                            : "测试报告"}
                      </span>
                    </button>
                  );
                })}

                {filteredDocs.length > DEFAULT_VISIBLE_DOCS && (
                  <button
                    type="button"
                    className="launcher-expand-btn"
                    onClick={() => setDocsExpanded((v) => !v)}
                  >
                    {docsExpanded
                      ? "收起"
                      : `展开全部 (共 ${filteredDocs.length} 篇)`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 4. Workspace Asset Group 2: Project Terminal Instances */}
        {(!normalizedQuery || filteredTerminals.length > 0) && (
          <div className="launcher-section">
            <div className="launcher-section-header">
              <span>项目终端实例</span>
              <span className="launcher-count-pill">{filteredTerminals.length}</span>
            </div>

            {filteredTerminals.length === 0 ? (
              <div className="launcher-empty-inline">
                当前项目尚未开启终端实例，点击上方「新建终端」即可启动
              </div>
            ) : (
              <div className="launcher-group-list">
                {filteredTerminals.map((tm) => {
                  const rowKey = `term-${tm.terminalId}`;
                  const isSelected = selectedKey === rowKey;
                  const isOpen = openTerminalIds.has(tm.terminalId);
                  const isBusy = Boolean(tm.running && tm.hasActiveSubprocess);
                  const statusLabel = isBusy
                    ? isOpen
                      ? "运行中 · 已打开"
                      : "运行中"
                    : isOpen
                      ? "已打开"
                      : "空闲";

                  return (
                    <button
                      key={tm.terminalId}
                      ref={(el) => {
                        rowRefs.current[rowKey] = el;
                      }}
                      type="button"
                      className={`launcher-row compact ${isSelected ? "selected" : ""}`}
                      title={`${tm.title} · ${tm.cwd}`}
                      onMouseEnter={() => {
                        const idx = indexByKey.get(rowKey);
                        if (idx !== undefined) setSelectedIndex(idx);
                      }}
                      onClick={() => onOpenExistingTerminal(tm)}
                    >
                      <span className="launcher-row-left">
                        <span className="launcher-row-icon">
                          <Terminal size={13.5} />
                        </span>
                        <span className="launcher-term-title">{tm.title}</span>
                        <span className="launcher-term-cmd">
                          {tm.lastCommand || `${tm.shellLabel} 就绪`}
                        </span>
                      </span>
                      <span
                        className={`launcher-row-hint ${isBusy ? "status-running" : ""}`}
                      >
                        {statusLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {normalizedQuery && !hasAnySearchMatch && (
          <div className="launcher-no-results">
            未找到与「{trimmedQuery}」匹配的快捷入口、文档或终端实例
          </div>
        )}
      </div>
    </div>
  );
};
