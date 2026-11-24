import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ImageOff,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type {
  ActiveSessionView,
  HttpEvidenceReceiptDetail,
  HttpEvidenceSlotResponse,
  ProjectProfile,
  RunEvidenceCaseItem,
  RunEvidenceReceiptDetail,
  UiToolCard,
  WaterfallHttpSummary,
  WaterfallReceiptPayload,
  WaterfallRunSummary,
} from "../../shared/ipc-types.js";
import { ThemedSelectDropdown } from "./ThemedSelectDropdown.js";

type WaterfallTrackMode = "http" | "runs";
type HttpInspectorSubTab = "res" | "req" | "hdr" | "slots";

const DEFAULT_TABLE_HEIGHT_PX = 156;
const MIN_TABLE_HEIGHT_PX = 108;
const MAX_TABLE_HEIGHT_RATIO = 0.68;

const receiptDetailCache = new Map<string, WaterfallReceiptPayload>();
const evidenceImageCache = new Map<string, { dataUrl: string; name?: string }>();

function formatByteSize(bytes: number | undefined): string {
  const safe = typeof bytes === "number" && Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
}

function formatShortTime(iso: string): string {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 19) || iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatJsonOrText(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return "<empty>";
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return val;
      }
    }
    return val;
  }
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

function parseQueryEntries(rawUrl: string, fallbackQueryString: string): Array<[string, string]> {
  try {
    const parsed = new URL(rawUrl);
    const entries: Array<[string, string]> = [];
    parsed.searchParams.forEach((v, k) => {
      entries.push([k, v]);
    });
    return entries;
  } catch {
    if (!fallbackQueryString) return [];
    const params = new URLSearchParams(fallbackQueryString);
    const entries: Array<[string, string]> = [];
    params.forEach((v, k) => {
      entries.push([k, v]);
    });
    return entries;
  }
}

function extractCaseIdAndCleanTitle(c: RunEvidenceCaseItem): {
  caseId: string | null;
  cleanTitle: string;
} {
  const idMatch = /\b(TC-[A-Z0-9]+-\d+|TC-\d+)\b/i.exec(c.title) ??
    /\b(TC-[A-Z0-9]+-\d+|TC-\d+)\b/i.exec(c.fullTitle);
  const caseId = idMatch ? idMatch[1].toUpperCase() : null;
  if (!caseId) {
    return { caseId: null, cleanTitle: c.title || c.fullTitle };
  }
  const stripped = (c.title || c.fullTitle)
    .replace(new RegExp(`^\\[?${caseId}\\]?\\s*[:：·\\-–—]?\\s*`, "i"), "")
    .trim();
  return {
    caseId,
    cleanTitle: stripped || c.title || c.fullTitle,
  };
}

function normalizeSuiteDisplayFile(rawFile: string): string {
  const norm = (rawFile || "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm) return "suites/unknown";
  return norm.startsWith("suites/") ? norm : `suites/${norm}`;
}

function computeSlotVisualTone(
  slot: HttpEvidenceSlotResponse,
  totalSlots: number
): "pass" | "warn" | "fail" | "muted" {
  if (slot.status === undefined || Boolean(slot.errorKind) || (slot.status ?? 0) >= 500) {
    return "fail";
  }
  if (slot.status >= 400 && slot.status < 500) {
    return totalSlots > 1 ? "muted" : "warn";
  }
  if (slot.body && typeof slot.body === "object" && !Array.isArray(slot.body)) {
    const obj = slot.body as Record<string, unknown>;
    if (obj.ok === false || Boolean(obj.warning) || Boolean(obj.error)) {
      return "warn";
    }
  }
  return "pass";
}

function buildEvidenceToolFingerprint(view: ActiveSessionView): string {
  const tokens: string[] = [];
  const collectCard = (card: UiToolCard) => {
    if (card.toolName !== "http_probe" && card.toolName !== "run_tests") return;
    if (card.status === "running") return;
    tokens.push(`${card.toolCallId}:${card.status}:${card.completedAt ?? ""}`);
  };

  for (const c of view.liveToolCards ?? []) {
    collectCard(c);
  }

  const tailMsg = view.messages[view.messages.length - 1];
  if (tailMsg) {
    for (const c of tailMsg.toolCards ?? []) {
      collectCard(c);
    }
    for (const step of tailMsg.workSteps ?? []) {
      if (step.kind === "tool") {
        collectCard(step.card);
      }
    }
  }

  return tokens.join("|");
}

interface FailureScreenshotThumbProps {
  projectId: string;
  receiptFilePath: string;
  imageSrc: string;
  refreshNonce: number;
  onZoom: (img: { name: string; dataUrl: string }) => void;
}

const FailureScreenshotThumb: React.FC<FailureScreenshotThumbProps> = ({
  projectId,
  receiptFilePath,
  imageSrc,
  refreshNonce,
  onZoom,
}) => {
  const cacheKey = `${projectId}::${receiptFilePath}::${imageSrc}`;
  const cached = evidenceImageCache.get(cacheKey);

  const [loading, setLoading] = useState(!cached);
  const [dataUrl, setDataUrl] = useState<string | null>(cached?.dataUrl ?? null);
  const [name, setName] = useState<string>(
    cached?.name || imageSrc.split("/").pop() || "失败截图"
  );
  const [reason, setReason] = useState<string | null>(null);

  useEffect(() => {
    const hit = evidenceImageCache.get(cacheKey);
    if (hit) {
      setLoading(false);
      setDataUrl(hit.dataUrl);
      setName(hit.name || imageSrc.split("/").pop() || "失败截图");
      setReason(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setReason(null);

    void window.qaDesktop
      .readEvidenceImage({
        projectId,
        receiptFilePath,
        imageSrc,
      })
      .then((res) => {
        if (cancelled) return;
        setLoading(false);
        if (res.ok && res.dataUrl) {
          if (evidenceImageCache.size > 80) {
            const firstKey = evidenceImageCache.keys().next().value;
            if (firstKey) evidenceImageCache.delete(firstKey);
          }
          evidenceImageCache.set(cacheKey, {
            dataUrl: res.dataUrl,
            name: res.name,
          });
          setDataUrl(res.dataUrl);
          setName(res.name || imageSrc.split("/").pop() || "失败截图");
        } else {
          setDataUrl(null);
          setReason(res.reason || "无法读取截图");
        }
      })
      .catch(() => {
        if (cancelled) return;
        setLoading(false);
        setDataUrl(null);
        setReason("读取截图异常");
      });

    return () => {
      cancelled = true;
    };
  }, [cacheKey, imageSrc, projectId, receiptFilePath, refreshNonce]);

  if (loading) {
    return (
      <span className="waterfall-shot-fallback">
        <Loader2 size={12} className="spin" />
        <span>加载截图…</span>
      </span>
    );
  }

  if (!dataUrl) {
    return (
      <span className="waterfall-shot-fallback" role="note">
        <ImageOff size={12} />
        <span>{reason || "截图不可用"}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      className="waterfall-shot-thumb-btn"
      title={`点击放大查看失败截图：${name}`}
      onClick={() => onZoom({ name, dataUrl })}
    >
      <img src={dataUrl} alt={name} className="waterfall-shot-thumb-img" />
      <span className="waterfall-shot-thumb-caption">{name}</span>
    </button>
  );
};

export interface WorkPanelApiWaterfallViewProps {
  activeProject: ProjectProfile | null;
  isActive: boolean;
  onToast?: (msg: string) => void;
}

export const WorkPanelApiWaterfallView: React.FC<WorkPanelApiWaterfallViewProps> = ({
  activeProject,
  isActive,
  onToast,
}) => {
  const projectKey = activeProject?.id ?? "_unbound";

  const [trackMode, setTrackMode] = useState<WaterfallTrackMode>("http");
  const [httpRequests, setHttpRequests] = useState<WaterfallHttpSummary[]>([]);
  const [suiteRuns, setSuiteRuns] = useState<WaterfallRunSummary[]>([]);

  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [onlyFailedCases, setOnlyFailedCases] = useState(false);

  const [selectedReqId, setSelectedReqId] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<HttpInspectorSubTab>("res");
  const [selectedSlot, setSelectedSlot] = useState<number>(1);
  const [selectedRunFilePath, setSelectedRunFilePath] = useState<string | null>(null);

  const [httpDetail, setHttpDetail] = useState<HttpEvidenceReceiptDetail | null>(null);
  const [httpDetailLoading, setHttpDetailLoading] = useState(false);
  const [runDetail, setRunDetail] = useState<RunEvidenceReceiptDetail | null>(null);
  const [runDetailLoading, setRunDetailLoading] = useState(false);

  const [collapsedFailedKeys, setCollapsedFailedKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [snapshotDiffExpanded, setSnapshotDiffExpanded] = useState(false);
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [imgRefreshNonce, setImgRefreshNonce] = useState(0);
  const [lightboxImage, setLightboxImage] = useState<{
    name: string;
    dataUrl: string;
  } | null>(null);

  const [tableHeightPx, setTableHeightPx] = useState<number>(DEFAULT_TABLE_HEIGHT_PX);
  const [draggingSplit, setDraggingSplit] = useState(false);

  const netSplitRef = useRef<HTMLDivElement | null>(null);
  const reqTablePaneRef = useRef<HTMLDivElement | null>(null);
  const reqRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const userPinnedReqIdRef = useRef<string | null>(null);
  const userPinnedRunPathRef = useRef<string | null>(null);
  const indexSeqRef = useRef(0);
  const httpDetailSeqRef = useRef(0);
  const runDetailSeqRef = useRef(0);
  const lastToolFingerprintRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Close screenshot lightbox on Escape
  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setLightboxImage(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxImage]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const refreshWaterfallIndex = useCallback(
    async (opts?: { forceClearCache?: boolean }) => {
      const seq = ++indexSeqRef.current;
      if (opts?.forceClearCache) {
        receiptDetailCache.clear();
        evidenceImageCache.clear();
        setImgRefreshNonce((n) => n + 1);
      }

      try {
        const payload = await window.qaDesktop.listWaterfallIndex(projectKey);
        if (seq !== indexSeqRef.current) return;

        setHttpRequests(payload.httpRequests);
        setSuiteRuns(payload.suiteRuns);

        // Maintain pinned HTTP request or default to latest chronological item (at tail)
        setSelectedReqId((prevId) => {
          const pinned = userPinnedReqIdRef.current;
          if (pinned && payload.httpRequests.some((r) => r.id === pinned)) {
            return pinned;
          }
          userPinnedReqIdRef.current = null;
          if (payload.httpRequests.length === 0) return null;
          const latest = payload.httpRequests[payload.httpRequests.length - 1];
          if (prevId && payload.httpRequests.some((r) => r.id === prevId) && !opts?.forceClearCache) {
            return latest.id;
          }
          return latest.id;
        });

        // Maintain pinned Suite Run or default to latest batch (at index 0)
        setSelectedRunFilePath((prevPath) => {
          const pinnedRun = userPinnedRunPathRef.current;
          if (pinnedRun && payload.suiteRuns.some((r) => r.filePath === pinnedRun)) {
            return pinnedRun;
          }
          userPinnedRunPathRef.current = null;
          if (payload.suiteRuns.length === 0) return null;
          const latestRun = payload.suiteRuns[0];
          if (prevPath && payload.suiteRuns.some((r) => r.filePath === prevPath)) {
            return latestRun.filePath;
          }
          return latestRun.filePath;
        });

        // Auto-switch initial view if HTTP is empty and suite runs exist on first load
        if (
          payload.httpRequests.length === 0 &&
          payload.suiteRuns.length > 0 &&
          !userPinnedReqIdRef.current &&
          !userPinnedRunPathRef.current
        ) {
          setTrackMode((cur) => (cur === "http" ? "runs" : cur));
        }
      } catch (err) {
        if (seq !== indexSeqRef.current) return;
        onToast?.(err instanceof Error ? err.message : "读取测试透视索引失败");
      }
    },
    [onToast, projectKey]
  );

  // Reset per-project pins on project switch
  useEffect(() => {
    userPinnedReqIdRef.current = null;
    userPinnedRunPathRef.current = null;
    lastToolFingerprintRef.current = null;
    setOnlyAbnormal(false);
    setSearchQuery("");
    setOnlyFailedCases(false);
    setSelectedReqId(null);
    setSelectedRunFilePath(null);
    setHttpDetail(null);
    setRunDetail(null);
    setCollapsedFailedKeys(new Set());
    setSnapshotDiffExpanded(false);
    setLightboxImage(null);
    if (isActive) {
      void refreshWaterfallIndex();
    }
  }, [projectKey]);

  // Refresh whenever tab becomes active
  useEffect(() => {
    if (!isActive) return;
    void refreshWaterfallIndex();
  }, [isActive, refreshWaterfallIndex]);

  // Event-driven 180ms debounced refresh on `http_probe` / `run_tests` completion (zero polling)
  useEffect(() => {
    const unsub = window.qaDesktop.onSessionUpdate((view) => {
      const viewPid = view.projectId || "_unbound";
      if (viewPid !== projectKey) return;

      const fp = buildEvidenceToolFingerprint(view);
      if (lastToolFingerprintRef.current === null) {
        lastToolFingerprintRef.current = fp;
        if (!fp || !view.isStreaming) {
          return;
        }
      } else if (fp === lastToolFingerprintRef.current) {
        return;
      } else {
        lastToolFingerprintRef.current = fp;
        if (!fp) return;
      }

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (isActive) {
          void refreshWaterfallIndex();
        }
      }, 180);
    });
    return unsub;
  }, [isActive, projectKey, refreshWaterfallIndex]);

  const abnormalCount = useMemo(
    () => httpRequests.filter((r) => r.tone !== "pass").length,
    [httpRequests]
  );

  const visibleRequests = useMemo(() => {
    const normQ = searchQuery.trim().toLowerCase();
    return httpRequests.filter((r) => {
      if (onlyAbnormal && r.tone === "pass") return false;
      if (!normQ) return true;
      const hay = `${r.method} ${r.routePath} ${r.queryString} ${r.url} ${r.statusLabel} ${r.status ?? ""}`.toLowerCase();
      return hay.includes(normQ);
    });
  }, [httpRequests, onlyAbnormal, searchQuery]);

  const activeRequest = useMemo<WaterfallHttpSummary | null>(() => {
    if (visibleRequests.length === 0) return null;
    if (selectedReqId) {
      const hit = visibleRequests.find((r) => r.id === selectedReqId);
      if (hit) return hit;
    }
    return visibleRequests[visibleRequests.length - 1] ?? null;
  }, [selectedReqId, visibleRequests]);

  // Keep `slots` subTab valid when switching to single-slot requests
  useEffect(() => {
    if (!activeRequest) return;
    if (activeRequest.concurrency <= 1 && subTab === "slots") {
      setSubTab("res");
    }
    setSelectedSlot((prev) =>
      prev >= 1 && prev <= activeRequest.concurrency ? prev : 1
    );
  }, [activeRequest, subTab]);

  // Auto-scroll latest/active HTTP row into view inside `.waterfall-req-table-pane` only
  useEffect(() => {
    if (!isActive || trackMode !== "http" || !activeRequest) return;
    if (userPinnedReqIdRef.current) return;
    const paneEl = reqTablePaneRef.current;
    const rowEl = reqRowRefs.current[activeRequest.id];
    if (!paneEl || !rowEl || paneEl.clientHeight <= 0) return;

    const rowTop = rowEl.offsetTop;
    const rowBottom = rowTop + rowEl.offsetHeight;
    const viewTop = paneEl.scrollTop;
    const viewBottom = viewTop + paneEl.clientHeight;

    if (rowTop < viewTop) {
      paneEl.scrollTop = rowTop;
    } else if (rowBottom > viewBottom) {
      paneEl.scrollTop = rowBottom - paneEl.clientHeight;
    }
  }, [activeRequest?.id, isActive, trackMode]);

  // Load selected HTTP receipt detail on demand
  useEffect(() => {
    if (!activeRequest) {
      setHttpDetail(null);
      setHttpDetailLoading(false);
      return;
    }

    const targetPath = activeRequest.filePath;
    const cached = receiptDetailCache.get(targetPath);
    if (cached && cached.kind === "http") {
      setHttpDetail(cached.receipt);
      setHttpDetailLoading(false);
      return;
    }

    const seq = ++httpDetailSeqRef.current;
    setHttpDetailLoading(true);

    void window.qaDesktop
      .readWaterfallReceipt({
        projectId: projectKey,
        filePath: targetPath,
      })
      .then((res) => {
        if (seq !== httpDetailSeqRef.current) return;
        setHttpDetailLoading(false);
        if (res.kind === "http") {
          if (receiptDetailCache.size > 160) {
            const oldest = receiptDetailCache.keys().next().value;
            if (oldest) receiptDetailCache.delete(oldest);
          }
          receiptDetailCache.set(targetPath, res);
          setHttpDetail(res.receipt);
        }
      })
      .catch(() => {
        if (seq !== httpDetailSeqRef.current) return;
        setHttpDetailLoading(false);
        setHttpDetail(null);
      });
  }, [activeRequest?.filePath, imgRefreshNonce, projectKey]);

  const selectedRun = useMemo<WaterfallRunSummary | null>(() => {
    if (suiteRuns.length === 0) return null;
    if (selectedRunFilePath) {
      const hit = suiteRuns.find((r) => r.filePath === selectedRunFilePath);
      if (hit) return hit;
    }
    return suiteRuns[0] ?? null;
  }, [selectedRunFilePath, suiteRuns]);

  // Load selected Suite Run receipt detail on demand
  useEffect(() => {
    if (!selectedRun) {
      setRunDetail(null);
      setRunDetailLoading(false);
      return;
    }

    const targetPath = selectedRun.filePath;
    const cached = receiptDetailCache.get(targetPath);
    if (cached && cached.kind === "run") {
      setRunDetail(cached.receipt);
      setRunDetailLoading(false);
      return;
    }

    const seq = ++runDetailSeqRef.current;
    setRunDetailLoading(true);

    void window.qaDesktop
      .readWaterfallReceipt({
        projectId: projectKey,
        filePath: targetPath,
      })
      .then((res) => {
        if (seq !== runDetailSeqRef.current) return;
        setRunDetailLoading(false);
        if (res.kind === "run") {
          if (receiptDetailCache.size > 160) {
            const oldest = receiptDetailCache.keys().next().value;
            if (oldest) receiptDetailCache.delete(oldest);
          }
          receiptDetailCache.set(targetPath, res);
          setRunDetail(res.receipt);
        }
      })
      .catch(() => {
        if (seq !== runDetailSeqRef.current) return;
        setRunDetailLoading(false);
        setRunDetail(null);
      });
  }, [imgRefreshNonce, projectKey, selectedRun?.filePath]);

  const maxHttpDurationMs = useMemo(
    () => Math.max(1, ...httpRequests.map((r) => r.totalDurationMs)),
    [httpRequests]
  );

  const activeSlotResponse = useMemo<HttpEvidenceSlotResponse | null>(() => {
    if (!httpDetail || httpDetail.responses.length === 0) return null;
    return (
      httpDetail.responses.find((s) => s.slot === selectedSlot) ??
      httpDetail.responses[0] ??
      null
    );
  }, [httpDetail, selectedSlot]);

  const activeResponseBytes = useMemo(() => {
    if (activeRequest && activeRequest.concurrency > 1 && activeSlotResponse) {
      if (typeof activeSlotResponse.bodyByteLength === "number") {
        return activeSlotResponse.bodyByteLength;
      }
    }
    return activeRequest?.responseSizeBytes ?? 0;
  }, [activeRequest, activeSlotResponse]);

  const queryEntries = useMemo(() => {
    if (!activeRequest) return [];
    return parseQueryEntries(
      httpDetail?.request.url ?? activeRequest.url,
      activeRequest.queryString
    );
  }, [activeRequest, httpDetail?.request.url]);

  const sortedRunCases = useMemo<RunEvidenceCaseItem[]>(() => {
    if (!runDetail) return [];
    const rank = (s: RunEvidenceCaseItem["status"]) =>
      s === "failed" ? 0 : s === "skipped" ? 1 : 2;
    const indexed = runDetail.cases.map((item, idx) => ({ item, idx }));
    indexed.sort((a, b) => rank(a.item.status) - rank(b.item.status) || a.idx - b.idx);
    const ordered = indexed.map((x) => x.item);
    return onlyFailedCases
      ? ordered.filter((c) => c.status === "failed")
      : ordered;
  }, [onlyFailedCases, runDetail]);

  const failedCasesCount = selectedRun?.counts.failed ?? 0;
  const snapshotMutated = Boolean(
    runDetail?.targetSnapshotDiff?.mutated ?? selectedRun?.snapshotMutated
  );

  const handleSplitterMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = netSplitRef.current;
    if (!container) return;

    setDraggingSplit(true);
    const startY = e.clientY;
    const startHeight = tableHeightPx;

    const onMove = (moveEv: MouseEvent) => {
      const totalH = container.clientHeight || 360;
      const maxH = Math.max(
        MIN_TABLE_HEIGHT_PX + 24,
        Math.round(totalH * MAX_TABLE_HEIGHT_RATIO)
      );
      const next = Math.max(
        MIN_TABLE_HEIGHT_PX,
        Math.min(maxH, startHeight + (moveEv.clientY - startY))
      );
      setTableHeightPx(next);
    };

    const onUp = () => {
      setDraggingSplit(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const buildCurrentSubTabCopyText = useCallback((): string => {
    if (!activeRequest || !httpDetail) return "";
    if (subTab === "res") {
      if (!activeSlotResponse) return "";
      if (activeSlotResponse.status === undefined || activeSlotResponse.errorKind) {
        return [
          `Method: ${httpDetail.request.method} ${httpDetail.request.url}`,
          `ErrorKind: ${activeSlotResponse.errorKind ?? "CONN_ERR"}`,
          ...(activeSlotResponse.errorCode ? [`ErrorCode: ${activeSlotResponse.errorCode}`] : []),
          `Message: ${activeSlotResponse.errorMessage ?? "连接失败"}`,
        ].join("\n");
      }
      return formatJsonOrText(activeSlotResponse.body);
    }

    if (subTab === "req") {
      const parts: string[] = [];
      if (queryEntries.length > 0) {
        parts.push(
          `// Query 参数\n${JSON.stringify(Object.fromEntries(queryEntries), null, 2)}`
        );
      }
      if (httpDetail.request.body !== undefined) {
        parts.push(formatJsonOrText(httpDetail.request.body));
      } else if (httpDetail.request.multipart) {
        parts.push(formatJsonOrText(httpDetail.request.multipart));
      }
      return parts.join("\n\n") || "// 无 Query 参数与 Body 载荷";
    }

    if (subTab === "hdr") {
      return JSON.stringify(
        {
          requestHeaders: httpDetail.request.headers ?? {},
          responseHeaders: activeSlotResponse?.headers ?? {},
        },
        null,
        2
      );
    }

    return httpDetail.responses
      .map(
        (s) =>
          `#${s.slot}\t${s.status ?? s.errorKind ?? "ERR"}\t${s.durationMs}ms`
      )
      .join("\n");
  }, [activeRequest, activeSlotResponse, httpDetail, queryEntries, subTab]);

  const handleCopyInspectorText = async () => {
    const text = buildCurrentSubTabCopyText();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFeedback(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedFeedback(false);
      }, 1400);
    } catch {
      onToast?.("复制失败，请直接划词复制");
    }
  };

  return (
    <div
      className="waterfall-root"
      data-quote-zone="waterfall"
      hidden={!isActive}
    >
      {/* Top Compact Toolbar */}
      <div className="waterfall-topbar">
        <div className="waterfall-topbar-left">
          <div className="waterfall-track-seg" role="tablist" aria-label="透视模式切换">
            <button
              type="button"
              role="tab"
              aria-selected={trackMode === "http"}
              className={`waterfall-track-seg-btn ${trackMode === "http" ? "active" : ""}`}
              onClick={() => setTrackMode("http")}
            >
              接口请求 ({httpRequests.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={trackMode === "runs"}
              className={`waterfall-track-seg-btn ${trackMode === "runs" ? "active" : ""}`}
              onClick={() => setTrackMode("runs")}
            >
              套件结果 (
              {selectedRun
                ? `${selectedRun.counts.passed}✓ ${selectedRun.counts.failed}✗`
                : suiteRuns.length}
              )
            </button>
          </div>

          {trackMode === "http" ? (
            <>
              <button
                type="button"
                className={`waterfall-filter-pill ${onlyAbnormal ? "active" : ""}`}
                onClick={() => setOnlyAbnormal((v) => !v)}
              >
                仅看异常 ({abnormalCount})
              </button>

              <div className="waterfall-search-box">
                <Search size={11.5} className="waterfall-search-icon" />
                <input
                  type="text"
                  className="waterfall-search-input"
                  value={searchQuery}
                  placeholder="过滤路由 / 状态码…"
                  aria-label="按请求方法、路由或状态码过滤"
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="waterfall-search-clear"
                    title="清空过滤词"
                    aria-label="清空过滤词"
                    onClick={() => setSearchQuery("")}
                  >
                    <X size={10.5} />
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              {suiteRuns.length > 1 && selectedRun && (
                <ThemedSelectDropdown
                  variant="field"
                  className="waterfall-run-dropdown"
                  value={selectedRun.filePath}
                  options={suiteRuns.map((r) => ({
                    value: r.filePath,
                    label: `${formatShortTime(r.timestamp)} · ${r.counts.passed}✓ ${r.counts.failed}✗ · ${r.durationMs}ms`,
                  }))}
                  title="切换历史套件运行批次"
                  ariaLabel="切换历史套件运行批次"
                  popoverMinWidth={236}
                  onChange={(nextPath) => {
                    userPinnedRunPathRef.current = nextPath;
                    setSelectedRunFilePath(nextPath);
                    setCollapsedFailedKeys(new Set());
                    setSnapshotDiffExpanded(false);
                  }}
                />
              )}

              <button
                type="button"
                className={`waterfall-filter-pill ${onlyFailedCases ? "active" : ""}`}
                onClick={() => setOnlyFailedCases((v) => !v)}
              >
                仅看失败 ({failedCasesCount})
              </button>
            </>
          )}
        </div>

        <div className="waterfall-topbar-right">
          {trackMode === "http" ? (
            <span className="waterfall-top-meta">按调用时间序</span>
          ) : selectedRun ? (
            snapshotMutated ? (
              <button
                type="button"
                className="waterfall-snapshot-mutated-btn"
                title="点击展开查看运行期间被测目录变动文件列表"
                onClick={() => setSnapshotDiffExpanded((v) => !v)}
              >
                <AlertTriangle size={11.5} />
                <span>目录快照变动 · {selectedRun.durationMs}ms</span>
              </button>
            ) : (
              <span className="waterfall-snapshot-ok">
                目录快照 0 篡改 · {selectedRun.durationMs}ms
              </span>
            )
          ) : null}

          <button
            type="button"
            className="waterfall-refresh-btn"
            title="刷新证据收据索引"
            aria-label="刷新证据收据索引"
            onClick={() => void refreshWaterfallIndex({ forceClearCache: true })}
          >
            <RefreshCw size={12.5} />
          </button>
        </div>
      </div>

      {/* Expandable Target Directory Snapshot Mutation Diff Banner */}
      {trackMode === "runs" &&
        snapshotMutated &&
        snapshotDiffExpanded &&
        runDetail?.targetSnapshotDiff && (
          <div className="waterfall-snapshot-diff-banner" role="alert">
            <div className="waterfall-snapshot-diff-title">
              <span>
                被测源码目录变动明细（新增 {runDetail.targetSnapshotDiff.added.length} / 修改{" "}
                {runDetail.targetSnapshotDiff.modified.length} / 删除{" "}
                {runDetail.targetSnapshotDiff.deleted.length}）
              </span>
            </div>
            <div className="waterfall-code-surface">
              {[
                ...runDetail.targetSnapshotDiff.added.map((p) => `+ ${p}`),
                ...runDetail.targetSnapshotDiff.modified.map((p) => `~ ${p}`),
                ...runDetail.targetSnapshotDiff.deleted.map((p) => `- ${p}`),
              ].join("\n") || "已检测到目录快照指纹变化"}
            </div>
          </div>
        )}

      {/* Main Content Area */}
      {trackMode === "http" ? (
        httpRequests.length === 0 ? (
          <div className="waterfall-empty-state">
            <Activity size={26} style={{ color: "var(--ds-accent)" }} />
            <div className="waterfall-empty-title">暂无 HTTP 接口探测收据</div>
            <div className="waterfall-empty-desc">
              当测试助手调用 <code>http_probe</code> 执行串行写后读回查或 2~5
              路并发竞态验证时，脱敏收据将自动归档至{" "}
              <code>evidence/http/</code> 并在此实时展示。
            </div>
          </div>
        ) : visibleRequests.length === 0 ? (
          <div className="waterfall-empty-state">
            <div className="waterfall-empty-title">无匹配的接口请求</div>
            <div className="waterfall-empty-desc">
              当前筛选条件下没有命中记录，可关闭「仅看异常」或清空过滤词查看完整调用链。
            </div>
          </div>
        ) : (
          <div
            ref={netSplitRef}
            className="waterfall-net-split"
            style={
              {
                "--waterfall-top-pane-h": `${tableHeightPx}px`,
              } as React.CSSProperties
            }
          >
            {/* Top / Left Compact Request Stream */}
            <div
              ref={reqTablePaneRef}
              className="waterfall-req-table-pane"
              role="listbox"
              aria-label="HTTP 调用链列表"
            >
              {visibleRequests.map((req) => {
                const isSelected = activeRequest?.id === req.id;
                const barWidthPct = Math.max(
                  12,
                  Math.round((req.totalDurationMs / maxHttpDurationMs) * 100)
                );

                return (
                  <div
                    key={req.id}
                    ref={(el) => {
                      reqRowRefs.current[req.id] = el;
                    }}
                    role="option"
                    tabIndex={0}
                    aria-selected={isSelected}
                    title={`${req.method} ${req.url} · ${formatShortTime(req.capturedAt)}`}
                    className={`waterfall-req-row ${isSelected ? "selected" : ""}`}
                    onClick={() => {
                      userPinnedReqIdRef.current = req.id;
                      setSelectedReqId(req.id);
                      if (req.concurrency <= 1 && subTab === "slots") {
                        setSubTab("res");
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        userPinnedReqIdRef.current = req.id;
                        setSelectedReqId(req.id);
                      }
                    }}
                  >
                    <div className="waterfall-req-row-left">
                      <span className={`waterfall-status-badge tone-${req.tone}`}>
                        {req.statusLabel}
                      </span>
                      <span className="waterfall-req-method">{req.method}</span>
                      <span className={`waterfall-req-route tone-${req.tone}`}>
                        {req.routePath}
                        {req.queryString ? `?${req.queryString}` : ""}
                      </span>
                      {req.concurrency > 1 && (
                        <span className="waterfall-concurrency-pill">
                          ×{req.concurrency}并发
                        </span>
                      )}
                    </div>

                    <div className="waterfall-req-row-right">
                      <div className="waterfall-mini-bar-track">
                        <div
                          className={`waterfall-mini-bar-fill tone-${req.tone}`}
                          style={{ width: `${barWidthPct}%` }}
                        />
                      </div>
                      <span className="waterfall-req-ms">{req.totalDurationMs}ms</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Draggable Horizontal Splitter (visible in < 680px compact drawer mode) */}
            <div
              className={`waterfall-splitter-h ${draggingSplit ? "dragging" : ""}`}
              title="上下拖拽调整请求表高度（双击恢复默认高度）"
              onMouseDown={handleSplitterMouseDown}
              onDoubleClick={() => setTableHeightPx(DEFAULT_TABLE_HEIGHT_PX)}
            />

            {/* Bottom / Right Segmented Detail Inspector */}
            <div className="waterfall-inspector-pane">
              <div className="waterfall-subtab-bar">
                <div className="waterfall-subtab-list" role="tablist" aria-label="接口收据详情分段">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={subTab === "res"}
                    className={`waterfall-subtab-btn ${subTab === "res" ? "active" : ""}`}
                    onClick={() => setSubTab("res")}
                  >
                    响应 ({formatByteSize(activeResponseBytes)})
                    {activeRequest && activeRequest.concurrency > 1
                      ? ` · Slot #${activeSlotResponse?.slot ?? selectedSlot}`
                      : ""}
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={subTab === "req"}
                    className={`waterfall-subtab-btn ${subTab === "req" ? "active" : ""}`}
                    onClick={() => setSubTab("req")}
                  >
                    请求载荷
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={subTab === "hdr"}
                    className={`waterfall-subtab-btn ${subTab === "hdr" ? "active" : ""}`}
                    onClick={() => setSubTab("hdr")}
                  >
                    {(activeRequest?.autoInjectedCookieCount ?? 0) > 0
                      ? `Headers · Cookie×${activeRequest?.autoInjectedCookieCount}`
                      : "Headers"}
                  </button>

                  {activeRequest && activeRequest.concurrency > 1 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={subTab === "slots"}
                      className={`waterfall-subtab-btn ${subTab === "slots" ? "active" : ""}`}
                      onClick={() => setSubTab("slots")}
                    >
                      ⚡ 并发 {activeRequest.concurrency} 路
                    </button>
                  )}
                </div>

                <div className="waterfall-subtab-actions">
                  <span className="waterfall-quote-hint">划词弹 ❝ 引用</span>
                  <button
                    type="button"
                    className={`waterfall-copy-btn ${copiedFeedback ? "copied" : ""}`}
                    title="复制当前分段详情内容"
                    aria-label="复制当前分段详情内容"
                    onClick={() => void handleCopyInspectorText()}
                  >
                    {copiedFeedback ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedFeedback ? "已复制" : "复制"}</span>
                  </button>
                </div>
              </div>

              <div className="waterfall-inspector-body">
                {httpDetailLoading && !httpDetail ? (
                  <div className="waterfall-code-surface waterfall-code-muted">
                    正在读取脱敏收据详情…
                  </div>
                ) : !httpDetail || !activeRequest ? (
                  <div className="waterfall-code-surface waterfall-code-muted">
                    未能读取该请求的证据收据文件
                  </div>
                ) : subTab === "res" ? (
                  <>
                    {activeRequest.concurrency > 1 && httpDetail.responses.length > 1 && (
                      <div className="waterfall-slot-quickbar">
                        <span className="waterfall-slot-quickbar-label">查看分路：</span>
                        {httpDetail.responses.map((s) => {
                          const isCurSlot =
                            (activeSlotResponse?.slot ?? selectedSlot) === s.slot;
                          return (
                            <button
                              key={s.slot}
                              type="button"
                              className={`waterfall-slot-pill ${isCurSlot ? "active" : ""}`}
                              onClick={() => setSelectedSlot(s.slot)}
                            >
                              <span>Slot #{s.slot}</span>
                              <span>·</span>
                              <span>{s.status ?? s.errorKind ?? "ERR"}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {!activeSlotResponse ? (
                      <div className="waterfall-code-surface waterfall-code-muted">
                        // 无响应记录
                      </div>
                    ) : activeSlotResponse.status === undefined ||
                      Boolean(activeSlotResponse.errorKind) ? (
                      <div className="waterfall-code-surface waterfall-error-surface">
                        {[
                          `errorKind: ${activeSlotResponse.errorKind ?? "CONN_ERR"}`,
                          ...(activeSlotResponse.errorCode
                            ? [`errorCode: ${activeSlotResponse.errorCode}`]
                            : []),
                          `errorMessage: ${activeSlotResponse.errorMessage ?? "网络连接失败"}`,
                          `durationMs: ${activeSlotResponse.durationMs}ms`,
                        ].join("\n")}
                      </div>
                    ) : (
                      <div className="waterfall-code-surface">
                        {formatJsonOrText(activeSlotResponse.body) || "<empty>"}
                      </div>
                    )}
                  </>
                ) : subTab === "req" ? (
                  queryEntries.length === 0 &&
                  httpDetail.request.body === undefined &&
                  !httpDetail.request.multipart ? (
                    <div className="waterfall-code-surface waterfall-code-muted">
                      // 无 Query 参数与 Body 载荷
                    </div>
                  ) : (
                    <>
                      {queryEntries.length > 0 && (
                        <div className="waterfall-section-block">
                          <div className="waterfall-section-label">
                            <span>URL Query 参数 ({queryEntries.length})</span>
                          </div>
                          <div className="waterfall-kv-box">
                            {queryEntries.map(([k, v], idx) => (
                              <div key={`${k}-${idx}`} className="waterfall-kv-row">
                                <span className="waterfall-kv-key">{k}:</span>
                                <span className="waterfall-kv-val">{v || '""'}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {httpDetail.request.body !== undefined && (
                        <div className="waterfall-section-block">
                          <div className="waterfall-section-label">
                            <span>请求体载荷 (已脱敏)</span>
                          </div>
                          <div className="waterfall-code-surface">
                            {formatJsonOrText(httpDetail.request.body)}
                          </div>
                        </div>
                      )}

                      {httpDetail.request.multipart && (
                        <div className="waterfall-section-block">
                          <div className="waterfall-section-label">
                            <span>Multipart 表单与文件附件</span>
                          </div>
                          {httpDetail.request.multipart.fields &&
                            Object.keys(httpDetail.request.multipart.fields).length > 0 && (
                              <div className="waterfall-code-surface">
                                {formatJsonOrText(httpDetail.request.multipart.fields)}
                              </div>
                            )}
                          {httpDetail.request.multipart.files &&
                            httpDetail.request.multipart.files.length > 0 && (
                              <div className="waterfall-kv-box">
                                {httpDetail.request.multipart.files.map((f, idx) => (
                                  <div key={`${f.field}-${idx}`} className="waterfall-kv-row">
                                    <span className="waterfall-kv-key">{f.field}:</span>
                                    <span className="waterfall-kv-val">
                                      {f.filename} ({f.contentType},{" "}
                                      {formatByteSize(f.sizeBytes)}) · {f.source}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                        </div>
                      )}
                    </>
                  )
                ) : subTab === "hdr" ? (
                  <>
                    <div className="waterfall-section-block">
                      <div className="waterfall-section-label">
                        <span>请求头 (Request Headers)</span>
                        {(httpDetail.request.autoInjectedCookieCount ?? 0) > 0 && (
                          <span className="waterfall-cookie-tag">
                            已自动复用登录态 Cookie ×
                            {httpDetail.request.autoInjectedCookieCount}
                          </span>
                        )}
                      </div>
                      <div className="waterfall-code-surface">
                        {httpDetail.request.headers &&
                        Object.keys(httpDetail.request.headers).length > 0
                          ? formatJsonOrText(httpDetail.request.headers)
                          : "// 无附加请求头"}
                      </div>
                    </div>

                    <div className="waterfall-section-block">
                      <div className="waterfall-section-label">
                        <span>
                          响应头 (Response Headers
                          {activeRequest.concurrency > 1 && activeSlotResponse
                            ? ` · Slot #${activeSlotResponse.slot}`
                            : ""}
                          )
                        </span>
                      </div>
                      <div className="waterfall-code-surface">
                        {activeSlotResponse?.headers &&
                        Object.keys(activeSlotResponse.headers).length > 0
                          ? formatJsonOrText(activeSlotResponse.headers)
                          : "// 无响应头"}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="waterfall-slots-list">
                    {httpDetail.responses.map((slotItem) => {
                      const maxSlotMs = Math.max(
                        1,
                        httpDetail.totalDurationMs,
                        ...httpDetail.responses.map((x) => x.durationMs)
                      );
                      const barPct = Math.max(
                        14,
                        Math.round((slotItem.durationMs / maxSlotMs) * 100)
                      );
                      const slotTone = computeSlotVisualTone(
                        slotItem,
                        httpDetail.responses.length
                      );
                      const isCur =
                        (activeSlotResponse?.slot ?? selectedSlot) === slotItem.slot;

                      return (
                        <div
                          key={slotItem.slot}
                          role="button"
                          tabIndex={0}
                          className={`waterfall-slot-row ${isCur ? "active" : ""}`}
                          title={`点击查看 Slot #${slotItem.slot} 的响应详情`}
                          onClick={() => {
                            setSelectedSlot(slotItem.slot);
                            setSubTab("res");
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelectedSlot(slotItem.slot);
                              setSubTab("res");
                            }
                          }}
                        >
                          <span className="waterfall-slot-idx">#{slotItem.slot}</span>
                          <div className="waterfall-slot-bar-track">
                            <div
                              className={`waterfall-slot-bar-fill tone-${slotTone}`}
                              style={{ width: `${barPct}%` }}
                            />
                          </div>
                          <span className={`waterfall-slot-status tone-${slotTone}`}>
                            {slotItem.status ?? slotItem.errorKind ?? "ERR"}
                          </span>
                          <span className="waterfall-slot-ms">{slotItem.durationMs}ms</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )
      ) : suiteRuns.length === 0 ? (
        <div className="waterfall-empty-state">
          <Activity size={26} style={{ color: "var(--ds-accent)" }} />
          <div className="waterfall-empty-title">暂无测试套件运行回执</div>
          <div className="waterfall-empty-desc">
            当测试助手调用 <code>run_tests</code> 执行 <code>suites/*.test.ts</code> 或{" "}
            <code>suites/*.spec.ts</code> 时，结构化用例回执与失败截图将归档至{" "}
            <code>evidence/runs/</code> 并在失败置顶视图展示。
          </div>
        </div>
      ) : runDetailLoading && !runDetail ? (
        <div className="waterfall-runs-scroll">
          <div className="waterfall-code-surface waterfall-code-muted">
            正在加载套件执行回执…
          </div>
        </div>
      ) : !runDetail || !selectedRun ? (
        <div className="waterfall-empty-state">
          <div className="waterfall-empty-title">无法解析该轮套件回执</div>
        </div>
      ) : (
        <div className="waterfall-runs-scroll">
          {runDetail.runnerErrors && runDetail.runnerErrors.length > 0 && (
            <div className="waterfall-runner-err-card">
              <div className="waterfall-runner-err-header">
                <AlertTriangle size={13.5} />
                <span>运行器异常 ({runDetail.runnerErrors.length})</span>
              </div>
              <div className="waterfall-code-surface waterfall-error-surface">
                {runDetail.runnerErrors.join("\n\n")}
              </div>
            </div>
          )}

          {sortedRunCases.length === 0 ? (
            <div className="waterfall-empty-state">
              <div className="waterfall-empty-title">
                {onlyFailedCases ? "本轮无失败用例" : "本轮未匹配到可执行用例"}
              </div>
              <div className="waterfall-empty-desc">
                {onlyFailedCases
                  ? `全部 ${selectedRun.counts.passed} 条通过用例已隐藏，点击顶栏「仅看失败」即可展开查看。`
                  : "请检查测试筛选条件或 suites/ 目录下的脚本。"}
              </div>
            </div>
          ) : (
            sortedRunCases.map((c, idx) => {
              const { caseId, cleanTitle } = extractCaseIdAndCleanTitle(c);
              const caseKey = `${c.track}::${c.file}::${c.fullTitle}::${idx}`;

              if (c.status === "failed") {
                const isCollapsed = collapsedFailedKeys.has(caseKey);
                return (
                  <div key={caseKey} className="waterfall-case-fail-card">
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={!isCollapsed}
                      className="waterfall-case-fail-header"
                      title={c.fullTitle}
                      onClick={() => {
                        setCollapsedFailedKeys((prev) => {
                          const next = new Set(prev);
                          if (next.has(caseKey)) next.delete(caseKey);
                          else next.add(caseKey);
                          return next;
                        });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setCollapsedFailedKeys((prev) => {
                            const next = new Set(prev);
                            if (next.has(caseKey)) next.delete(caseKey);
                            else next.add(caseKey);
                            return next;
                          });
                        }
                      }}
                    >
                      <div className="waterfall-case-fail-title-wrap">
                        {isCollapsed ? (
                          <ChevronRight size={13} style={{ flexShrink: 0 }} />
                        ) : (
                          <ChevronDown size={13} style={{ flexShrink: 0 }} />
                        )}
                        <span style={{ flexShrink: 0 }}>✗</span>
                        {caseId && (
                          <span className="waterfall-case-id-badge">{caseId}</span>
                        )}
                        <span className="waterfall-case-title-text">{cleanTitle}</span>
                      </div>
                      <span className="waterfall-case-ms">{c.durationMs}ms</span>
                    </div>

                    {!isCollapsed && (
                      <>
                        <div className="waterfall-case-file-meta">
                          文件：{normalizeSuiteDisplayFile(c.file)}
                        </div>
                        {c.error && (
                          <div className="waterfall-code-surface waterfall-error-surface">
                            {c.error}
                          </div>
                        )}
                        {c.screenshots && c.screenshots.length > 0 && (
                          <div className="waterfall-screenshots-row">
                            {c.screenshots.map((shotSrc, sIdx) => (
                              <FailureScreenshotThumb
                                key={`${shotSrc}-${sIdx}`}
                                projectId={projectKey}
                                receiptFilePath={selectedRun.filePath}
                                imageSrc={shotSrc}
                                refreshNonce={imgRefreshNonce}
                                onZoom={(img) => setLightboxImage(img)}
                              />
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              }

              const isPassed = c.status === "passed";
              return (
                <div
                  key={caseKey}
                  className="waterfall-case-line-row"
                  title={`${normalizeSuiteDisplayFile(c.file)} · ${c.fullTitle}`}
                >
                  <div className="waterfall-case-line-left">
                    <span
                      className={
                        isPassed
                          ? "waterfall-case-mark-pass"
                          : "waterfall-case-mark-skip"
                      }
                    >
                      {isPassed ? "✓" : "○"}
                    </span>
                    {caseId && (
                      <span className="waterfall-case-id-badge">{caseId}</span>
                    )}
                    <span className="waterfall-case-title-text">{cleanTitle}</span>
                  </div>
                  <span className="waterfall-case-ms">{c.durationMs}ms</span>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Portal Lightbox to document.body so container-type: inline-size never traps position: fixed */}
      {lightboxImage &&
        createPortal(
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
                aria-label="关闭失败截图预览"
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
          </div>,
          document.body
        )}
    </div>
  );
};
