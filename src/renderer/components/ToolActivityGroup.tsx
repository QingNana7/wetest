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

const READONLY_PROBE_TOOLS = new Set(["read", "grep", "find", "ls"]);

type GroupedBucket =
  | { kind: "readonly-batch"; cards: UiToolCard[] }
  | { kind: "single"; card: UiToolCard };

function formatMs(ms?: number): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

const SingleCardRow: React.FC<{
  card: UiToolCard;
  onOpenReport: (reportPath: string) => void;
}> = ({ card, onOpenReport }) => {
  const [open, setOpen] = useState(false);

  const icon =
    card.status === "running" ? (
      <Loader2 size={13} style={{ color: "var(--ds-accent)" }} />
    ) : card.status === "blocked" ? (
      <ShieldAlert size={13} style={{ color: "var(--ds-status-warn)" }} />
    ) : card.status === "error" ? (
      <ShieldAlert size={13} style={{ color: "var(--ds-status-fail)" }} />
    ) : (
      <CheckCircle2 size={13} style={{ color: "var(--ds-status-pass)" }} />
    );

  return (
    <div className={`activity-group-card ${card.status}`}>
      <div className="activity-group-header" onClick={() => setOpen((v) => !v)}>
        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
          {icon}
          <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>
            {card.toolName}
          </span>
          <span
            style={{
              color: "var(--ds-text-muted)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {card.summary}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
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
              <FileText size={11} /> 右栏查看报告
            </button>
          )}
          {card.status === "blocked" && <span className="badge-pill warn">已拦截</span>}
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

const ReadonlyBatchGroup: React.FC<{ cards: UiToolCard[] }> = ({ cards }) => {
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
        <span style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
          {anyRunning ? (
            <Loader2 size={13} style={{ color: "var(--ds-accent)" }} />
          ) : (
            <FileSearch size={13} style={{ color: "var(--ds-status-pass)" }} />
          )}
          <span style={{ fontWeight: 500, color: "var(--ds-text-primary)" }}>
            {anyRunning
              ? `正在只读探查项目 (${cards.length} 项)…`
              : `已只读探查 ${cards.length} 处项目文档/源码`}
          </span>
          <span
            style={{
              color: "var(--ds-text-faint)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {cards.map((c) => `${c.toolName}(${c.summary})`).join(" · ")}
          </span>
        </span>

        <span style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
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
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    cursor: "pointer",
                  }}
                  onClick={() => setOpenSubId(subOpen ? null : c.toolCallId)}
                >
                  <span>
                    <code style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                      {c.toolName}
                    </code>{" "}
                    <span style={{ color: "var(--ds-text-muted)" }}>{c.summary}</span>
                  </span>
                  <span style={{ fontSize: 11, color: "var(--ds-text-faint)" }}>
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
