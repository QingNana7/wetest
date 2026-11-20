import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSearch,
  FileText,
  Loader2,
  ShieldAlert,
} from "lucide-react";
import type { UiToolCard } from "../../shared/ipc-types.js";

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

export const SingleCardRow: React.FC<{
  card: UiToolCard;
  onOpenReport: (reportPath: string) => void;
}> = ({ card, onOpenReport }) => {
  const [open, setOpen] = useState(false);

  const icon =
    card.status === "running" ? (
      <Loader2 size={13} style={{ color: "var(--ds-accent)" }} />
    ) : card.status === "blocked" || card.status === "aborted" ? (
      <ShieldAlert size={13} style={{ color: "var(--ds-status-warn)" }} />
    ) : card.status === "error" ? (
      <ShieldAlert size={13} style={{ color: "var(--ds-status-fail)" }} />
    ) : (
      <CheckCircle2 size={13} style={{ color: "var(--ds-status-pass)" }} />
    );

  return (
    <div className={`activity-group-card ${card.status}`}>
      <div className="activity-group-header" onClick={() => setOpen((v) => !v)}>
        <div className="activity-header-left">
          <span className="activity-header-icon">{icon}</span>
          <span className="activity-header-title mono">{card.toolName}</span>
          <span className="activity-header-preview">{card.summary}</span>
        </div>

        <div className="activity-header-right">
          {card.badges &&
            card.badges.map((b, idx) => (
              <span
                key={`${b.label}-${idx}`}
                className={b.tone === "neutral" ? "badge-pill" : `badge-pill ${b.tone}`}
              >
                {b.label}
              </span>
            ))}
          {card.durationMs !== undefined && (
            <span style={{ fontSize: 11, color: "var(--ds-text-faint)" }}>
              {formatMs(card.durationMs)}
            </span>
          )}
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
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </div>
      </div>

      {open && (
        <div className="activity-group-items">
          <div className="activity-sub-item">
            <div className="activity-detail-pre">
              参数: {card.argsPreview}
              {card.resultPreview ? `\n\n输出:\n${card.resultPreview}` : ""}
            </div>
          </div>
        </div>
      )}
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
              <Loader2 size={13} style={{ color: "var(--ds-accent)" }} />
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
