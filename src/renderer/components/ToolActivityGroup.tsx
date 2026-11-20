import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSearch,
  FileText,
  Loader2,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { UiToolCard, UiWorkStep } from "../../shared/ipc-types.js";

export const READONLY_PROBE_TOOLS = new Set(["read", "grep", "find", "ls"]);

export function isCasesDocPath(filePath?: string | null): boolean {
  return Boolean(filePath && /[/\\]cases[/\\]/i.test(filePath));
}

type GroupedBucket =
  | { kind: "readonly-batch"; cards: UiToolCard[] }
  | { kind: "single"; card: UiToolCard };

function formatMs(ms?: number): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export const DisclosureCollapseRail: React.FC<{
  label: string;
  onCollapse: () => void;
  className?: string;
}> = ({ label, onCollapse, className = "" }) => (
  <button
    type="button"
    className={`disclosure-collapse-rail ${className}`.trim()}
    aria-label={label}
    title={label}
    onClick={onCollapse}
  />
);

export const SingleCardRow: React.FC<{
  card: UiToolCard;
  onOpenReport: (reportPath: string) => void;
}> = ({ card, onOpenReport }) => {
  const [open, setOpen] = useState(false);

  const icon =
    card.status === "running" ? (
      <Loader2
        size={13}
        className="icon-spin"
        style={{ color: "var(--ds-text-secondary)" }}
      />
    ) : card.status === "blocked" || card.status === "aborted" ? (
      <ShieldAlert size={13} style={{ color: "var(--ds-status-warn)" }} />
    ) : card.status === "error" ? (
      <ShieldAlert size={13} style={{ color: "var(--ds-status-fail)" }} />
    ) : (
      <CheckCircle2 size={13} style={{ color: "var(--ds-status-pass)" }} />
    );

  const hasRightMeta = Boolean(
    (card.badges && card.badges.length > 0) ||
      card.reportFilePath ||
      card.status === "blocked" ||
      card.status === "aborted" ||
      card.durationMs !== undefined
  );

  return (
    <div className={`tool-row single-tool-row ${card.status} ${open ? "open" : ""}`.trim()}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        className="tool-row-header"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        <span className="tool-row-icon">{icon}</span>
        <span className="tool-row-name mono">{card.toolName}</span>
        {card.summary ? <span className="tool-row-summary">{card.summary}</span> : null}
        <ChevronRight size={12} className={`row-caret ${open ? "open" : ""}`.trim()} />

        {hasRightMeta && (
          <div className="tool-row-right">
            {card.badges &&
              card.badges.map((b, idx) => (
                <span
                  key={`${b.label}-${idx}`}
                  className={b.tone === "neutral" ? "badge-pill" : `badge-pill ${b.tone}`}
                >
                  {b.label}
                </span>
              ))}
            {card.reportFilePath && (
              <button
                type="button"
                className="badge-pill brand"
                style={{ cursor: "pointer" }}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenReport(card.reportFilePath!);
                }}
              >
                <FileText size={11} />{" "}
                {isCasesDocPath(card.reportFilePath) ? "右栏查看用例" : "右栏查看报告"}
              </button>
            )}
            {card.status === "blocked" && <span className="badge-pill warn">已拦截</span>}
            {card.status === "aborted" && <span className="badge-pill warn">已中止</span>}
            {card.durationMs !== undefined && (
              <span className="tool-row-duration">{formatMs(card.durationMs)}</span>
            )}
          </div>
        )}
      </div>

      <div className="tool-row-body" hidden={!open}>
        <DisclosureCollapseRail label="折叠工具输出" onCollapse={() => setOpen(false)} />
        <div className="activity-detail-pre">
          参数: {card.argsPreview}
          {card.resultPreview ? `\n\n输出:\n${card.resultPreview}` : ""}
        </div>
      </div>
    </div>
  );
};

type ActivityBucketKey =
  | "thinking"
  | "search"
  | "read"
  | "list"
  | "write"
  | "edit"
  | "command"
  | "web"
  | "tool";

const ACTIVITY_BUCKET_ORDER: ActivityBucketKey[] = [
  "thinking",
  "search",
  "read",
  "list",
  "write",
  "edit",
  "command",
  "web",
  "tool",
];

const ACTIVITY_BUCKET_LABELS: Record<ActivityBucketKey, string> = {
  thinking: "进行了思考",
  search: "搜索",
  read: "读取文件",
  list: "列出文件",
  write: "写入文件",
  edit: "编辑文件",
  command: "执行命令",
  web: "联网探测",
  tool: "调用工具",
};

function classifyActivityStep(step: ProcessActivityStep): ActivityBucketKey {
  if (step.kind === "thinking") return "thinking";
  const name = step.card.toolName;
  if (name === "grep" || name === "find") return "search";
  if (name === "read") return "read";
  if (name === "ls") return "list";
  if (name === "write") return "write";
  if (name === "edit") return "edit";
  if (name === "bash" || name === "run_tests") return "command";
  if (name === "http_probe") return "web";
  return "tool";
}

function buildActivityGroupSummary(items: ProcessActivityStep[]): {
  phrase: string;
  opsText: string;
} {
  const counts = new Map<ActivityBucketKey, number>();
  let toolCount = 0;
  let thinkingCount = 0;

  for (const item of items) {
    if (item.kind === "tool") {
      toolCount += 1;
    } else {
      thinkingCount += 1;
    }
    const bucket = classifyActivityStep(item);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }

  const present = ACTIVITY_BUCKET_ORDER.filter((key) => (counts.get(key) ?? 0) > 0);
  const topSelected = [...present]
    .sort((a, b) => {
      const diff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0);
      if (diff !== 0) return diff;
      return ACTIVITY_BUCKET_ORDER.indexOf(a) - ACTIVITY_BUCKET_ORDER.indexOf(b);
    })
    .slice(0, 3)
    .sort((a, b) => ACTIVITY_BUCKET_ORDER.indexOf(a) - ACTIVITY_BUCKET_ORDER.indexOf(b));

  const labels = topSelected.map((k) => ACTIVITY_BUCKET_LABELS[k]);
  let phrase = "调用工具";
  if (labels.length === 1) {
    phrase = labels[0];
  } else if (labels.length === 2) {
    phrase = `${labels[0]}并${labels[1]}`;
  } else if (labels.length >= 3) {
    phrase =
      present.length > 3
        ? `${labels[0]}、${labels[1]}、${labels[2]}等`
        : `${labels[0]}、${labels[1]}并${labels[2]}`;
  }

  const opsText = toolCount > 0 ? `${toolCount} 次操作` : `${thinkingCount} 段`;
  return { phrase, opsText };
}

export type ProcessActivityStep = Extract<UiWorkStep, { kind: "thinking" | "tool" }>;

export interface ProcessActivityGroupProps {
  items: ProcessActivityStep[];
  turnActive: boolean;
  groupActive: boolean;
  renderThinking: (
    step: Extract<UiWorkStep, { kind: "thinking" }>,
    idx: number
  ) => React.ReactNode;
  onOpenReport: (reportPath: string) => void;
}

export const ProcessActivityGroup: React.FC<ProcessActivityGroupProps> = ({
  items,
  turnActive,
  groupActive,
  renderThinking,
  onOpenReport,
}) => {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const anyItemRunning = useMemo(
    () =>
      items.some((it) =>
        it.kind === "thinking" ? Boolean(it.isStreaming) : it.card.status === "running"
      ),
    [items]
  );

  const automaticOpen = turnActive || groupActive || anyItemRunning;
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const [holdOpenForReading, setHoldOpenForReading] = useState(false);
  const prevAutomaticOpenRef = useRef(automaticOpen);

  const checkOwnsReadingPosition = useCallback((): boolean => {
    const body = bodyRef.current;
    if (!body) return false;
    const active = document.activeElement;
    if (active && body.contains(active)) return true;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) {
      const anchorIn = sel.anchorNode ? body.contains(sel.anchorNode) : false;
      const focusIn = sel.focusNode ? body.contains(sel.focusNode) : false;
      if (anchorIn || focusIn) return true;
    }
    return false;
  }, []);

  useEffect(() => {
    if (prevAutomaticOpenRef.current && !automaticOpen && manualOpen === null) {
      if (checkOwnsReadingPosition()) {
        setHoldOpenForReading(true);
      }
    } else if (automaticOpen) {
      setHoldOpenForReading(false);
    }
    prevAutomaticOpenRef.current = automaticOpen;
  }, [automaticOpen, checkOwnsReadingPosition, manualOpen]);

  useEffect(() => {
    if (!holdOpenForReading) return;
    const recheck = () => {
      requestAnimationFrame(() => {
        if (!checkOwnsReadingPosition()) {
          setHoldOpenForReading(false);
        }
      });
    };
    document.addEventListener("selectionchange", recheck);
    document.addEventListener("focusout", recheck);
    return () => {
      document.removeEventListener("selectionchange", recheck);
      document.removeEventListener("focusout", recheck);
    };
  }, [checkOwnsReadingPosition, holdOpenForReading]);

  const { phrase, opsText } = useMemo(() => buildActivityGroupSummary(items), [items]);

  if (items.length === 0) return null;

  const isSingleton = items.length === 1;
  const isGroupRunning = groupActive || anyItemRunning;
  const effectiveOpen =
    manualOpen !== null ? manualOpen : automaticOpen || holdOpenForReading;

  const handleToggleHeader = () => {
    setHoldOpenForReading(false);
    setManualOpen(!effectiveOpen);
  };

  const handleCollapseGroup = () => {
    setHoldOpenForReading(false);
    setManualOpen(false);
  };

  return (
    <div className={`process-activity-group ${isSingleton ? "singleton" : "grouped"}`}>
      {!isSingleton && (
        <button
          type="button"
          className="tool-activity-header"
          aria-expanded={effectiveOpen}
          onClick={handleToggleHeader}
        >
          <Sparkles size={13.5} className="tool-activity-icon" />
          <span className={`tool-activity-label ${isGroupRunning ? "running" : ""}`.trim()}>
            {phrase}
          </span>
          {isGroupRunning && <span className="activity-marker" aria-hidden="true" />}
          <span className="turn-sep">·</span>
          <span className="tool-activity-count">{opsText}</span>
          <ChevronRight
            size={12}
            className={`tool-activity-caret ${effectiveOpen ? "open" : ""}`.trim()}
          />
        </button>
      )}

      <div
        ref={bodyRef}
        className={`process-activity-body ${isSingleton ? "singleton" : ""}`.trim()}
        hidden={!isSingleton && !effectiveOpen}
      >
        {!isSingleton && (
          <DisclosureCollapseRail label="折叠活动分组" onCollapse={handleCollapseGroup} />
        )}
        {items.map((item, idx) =>
          item.kind === "thinking" ? (
            renderThinking(item, idx)
          ) : (
            <SingleCardRow
              key={item.card.toolCallId}
              card={item.card}
              onOpenReport={onOpenReport}
            />
          )
        )}
      </div>
    </div>
  );
};

export const ReadonlyBatchGroup: React.FC<{ cards: UiToolCard[] }> = ({ cards }) => {
  const [expanded, setExpanded] = useState(false);
  const [openSubId, setOpenSubId] = useState<string | null>(null);

  const anyRunning = cards.some((c) => c.status === "running");
  const totalMs = cards.reduce((acc, c) => acc + (c.durationMs ?? 0), 0);

  return (
    <div className="activity-group-card">
      <button
        type="button"
        className="activity-group-header"
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="activity-header-left">
          <span className="activity-header-icon">
            {anyRunning ? (
              <Loader2
                size={13}
                className="icon-spin"
                style={{ color: "var(--ds-text-secondary)" }}
              />
            ) : (
              <FileSearch size={13} style={{ color: "var(--ds-status-pass)" }} />
            )}
          </span>
          <span className="activity-header-title">
            {anyRunning
              ? `正在只读探查项目 (${cards.length} 项)…`
              : `已只读探查 ${cards.length} 处项目文档/源码`}
          </span>
          <span className="activity-header-preview">
            {cards.map((c) => `${c.toolName}(${c.summary})`).join(" · ")}
          </span>
        </span>

        <span className="activity-header-right">
          {totalMs > 0 && (
            <span style={{ fontSize: 11, color: "var(--ds-text-faint)" }}>
              {formatMs(totalMs)}
            </span>
          )}
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
      </button>

      {expanded && (
        <div className="activity-group-items">
          {cards.map((c) => {
            const subOpen = openSubId === c.toolCallId;
            return (
              <div key={c.toolCallId} className="activity-sub-item">
                <div
                  className="activity-sub-item-head"
                  onClick={() => setOpenSubId(subOpen ? null : c.toolCallId)}
                >
                  <span className="activity-sub-item-left">
                    <code style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                      {c.toolName}
                    </code>
                    <span style={{ color: "var(--ds-text-muted)" }}>{c.summary}</span>
                  </span>
                  <span
                    style={{
                      fontSize: 11,
                      color: "var(--ds-text-faint)",
                      flexShrink: 0,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {c.status === "aborted" ? "已中止 " : ""}
                    {formatMs(c.durationMs)} {subOpen ? "▾" : "▸"}
                  </span>
                </div>
                {subOpen && (
                  <div className="activity-detail-pre">
                    参数: {c.argsPreview}
                    {c.resultPreview ? `\n\n输出:\n${c.resultPreview}` : ""}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const ToolActivityGroup: React.FC<{
  cards: UiToolCard[];
  onOpenReport: (reportPath: string) => void;
}> = ({ cards, onOpenReport }) => {
  const buckets = useMemo<GroupedBucket[]>(() => {
    const out: GroupedBucket[] = [];
    let currentBatch: UiToolCard[] = [];

    const flushBatch = () => {
      if (currentBatch.length === 0) return;
      if (currentBatch.length === 1) {
        out.push({ kind: "single", card: currentBatch[0] });
      } else {
        out.push({ kind: "readonly-batch", cards: currentBatch });
      }
      currentBatch = [];
    };

    for (const card of cards) {
      const canGroup =
        READONLY_PROBE_TOOLS.has(card.toolName) &&
        card.status !== "blocked" &&
        card.status !== "error" &&
        !card.reportFilePath;

      if (canGroup) {
        currentBatch.push(card);
      } else {
        flushBatch();
        out.push({ kind: "single", card });
      }
    }
    flushBatch();
    return out;
  }, [cards]);

  if (buckets.length === 0) return null;

  return (
    <div className="activity-groups-list">
      {buckets.map((b, idx) =>
        b.kind === "readonly-batch" ? (
          <ReadonlyBatchGroup key={`batch-${idx}`} cards={b.cards} />
        ) : (
          <SingleCardRow
            key={b.card.toolCallId}
            card={b.card}
            onOpenReport={onOpenReport}
          />
        )
      )}
    </div>
  );
};
