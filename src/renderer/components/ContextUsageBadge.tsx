import React, { useEffect, useRef, useState } from "react";
import { Minimize2 } from "lucide-react";
import type { ContextUsageInfo, SessionBillingStats } from "../../shared/ipc-types.js";

interface ContextUsageBadgeProps {
  usage?: ContextUsageInfo;
  stats?: SessionBillingStats;
  isCompacting: boolean;
  isStreaming: boolean;
  onCompact: () => Promise<void>;
}

export const ContextUsageBadge: React.FC<ContextUsageBadgeProps> = ({
  usage,
  stats,
  isCompacting,
  isStreaming,
  onCompact,
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDocClick);
    return () => window.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const pct =
    usage?.percent !== null && usage?.percent !== undefined
      ? Math.max(0, Math.min(100, usage.percent))
      : 0;
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (pct / 100) * circumference;
  const ringStroke = pct >= 80 ? "var(--ds-status-warn)" : "var(--ds-accent)";

  return (
    <div className="context-usage-wrap" ref={wrapRef}>
      <button
        type="button"
        className="context-ring-trigger"
        title="查看上下文 Token 占用与费用估算"
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16">
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke="var(--ds-border-default)"
            strokeWidth="2"
          />
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke={ringStroke}
            strokeWidth="2"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            transform="rotate(-90 8 8)"
          />
        </svg>
        <span>
          {isCompacting
            ? "压缩中…"
            : usage?.percent !== null && usage?.percent !== undefined
              ? `${Math.round(pct)}%`
              : "0%"}
        </span>
      </button>

      {open && (
        <div className="context-inspector-popover">
          <div style={{ fontWeight: 600, fontSize: 12.5 }}>会话上下文与 Token 统计</div>

          <div className="context-stat-row">
            <span>当前上下文占用</span>
            <span style={{ fontFamily: "var(--font-mono)" }}>
              {usage?.tokens !== null && usage?.tokens !== undefined
                ? `${usage.tokens.toLocaleString()} / ${(usage.contextWindow || 0).toLocaleString()}`
                : "尚未产生"}
            </span>
          </div>

          <div className="context-stat-row">
            <span>本会话累计 Tokens</span>
            <span style={{ fontFamily: "var(--font-mono)" }}>
              {(stats?.totalTokens ?? 0).toLocaleString()}
            </span>
          </div>

          <div className="context-stat-row">
            <span>估算 API 费用</span>
            <span style={{ fontFamily: "var(--font-mono)" }}>
              ${(stats?.costUsd ?? 0).toFixed(4)}
            </span>
          </div>

          <button
            type="button"
            className="btn-primary"
            style={{ width: "100%", justifyContent: "center", marginTop: 4 }}
            disabled={isCompacting || isStreaming}
            onClick={async () => {
              setOpen(false);
              await onCompact();
            }}
          >
            <Minimize2 size={12.5} /> 一键压缩上下文 (/compact)
          </button>
        </div>
      )}
    </div>
  );
};
