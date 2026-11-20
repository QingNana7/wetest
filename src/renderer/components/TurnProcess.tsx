import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Sparkles,
} from "lucide-react";
import type { UiToolCard, UiWorkStep } from "../../shared/ipc-types.js";
import {
  isCasesDocPath,
  READONLY_PROBE_TOOLS,
  ReadonlyBatchGroup,
  SingleCardRow,
} from "./ToolActivityGroup.js";

type TimelineBucket =
  | {
      kind: "thinking";
      step: Extract<UiWorkStep, { kind: "thinking" }>;
      autoStreamingOpen: boolean;
    }
  | {
      kind: "commentary";
      step: Extract<UiWorkStep, { kind: "commentary" }>;
    }
  | {
      kind: "readonly-batch";
      id: string;
      cards: UiToolCard[];
    }
  | {
      kind: "single-tool";
      card: UiToolCard;
    };

function formatDurationLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

const ThinkingStepRow: React.FC<{
  step: Extract<UiWorkStep, { kind: "thinking" }>;
  autoStreamingOpen: boolean;
}> = ({ step, autoStreamingOpen }) => {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const expanded = manualOpen !== null ? manualOpen : autoStreamingOpen;
  const oneLine = step.text.replace(/\s+/g, " ").trim().slice(-96);

  return (
    <div className="thinking-summary-box">
      <button
        type="button"
        className="thinking-summary-trigger"
        onClick={() => setManualOpen(!expanded)}
      >
        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Sparkles size={12} style={{ flexShrink: 0 }} />
        <span style={{ flexShrink: 0 }}>
          {autoStreamingOpen ? "正在推理思考…" : `思考摘要 (${step.text.length} 字)`}
        </span>
        {!expanded && <span className="thinking-one-line-preview">{oneLine}</span>}
      </button>
      {expanded && <div className="thinking-expanded-content">{step.text}</div>}
    </div>
  );
};

export interface TurnProcessProps {
  steps: UiWorkStep[];
  isStreaming: boolean;
  hasFinalAnswer: boolean;
  isAborted?: boolean;
  isError?: boolean;
  workStartedAt?: string;
  workDurationMs?: number;
  onOpenReport: (reportPath: string) => void;
}

export const TurnProcess: React.FC<TurnProcessProps> = ({
  steps,
  isStreaming,
  hasFinalAnswer,
  isAborted = false,
  isError = false,
  workStartedAt,
  workDurationMs,
  onOpenReport,
}) => {
  const containerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const mountMsRef = useRef<number>(Date.now());

  const toolSteps = useMemo(
    () => steps.filter((s): s is Extract<UiWorkStep, { kind: "tool" }> => s.kind === "tool"),
    [steps]
  );
  const toolCount = toolSteps.length;
  const hasRunningTool = useMemo(
    () => toolSteps.some((s) => s.card.status === "running"),
    [toolSteps]
  );
  const latestReportPath = useMemo(() => {
    for (let i = toolSteps.length - 1; i >= 0; i--) {
      if (toolSteps[i].card.reportFilePath) {
        return toolSteps[i].card.reportFilePath;
      }
    }
    return undefined;
  }, [toolSteps]);

  const isWorkActive = isStreaming && (!hasFinalAnswer || hasRunningTool);
  const automaticOpen =
    (isStreaming && (!hasFinalAnswer || hasRunningTool)) ||
    (!hasFinalAnswer && (isError || isAborted));

  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const [holdOpenForReading, setHoldOpenForReading] = useState(false);
  const prevAutomaticOpenRef = useRef(automaticOpen);

  const checkOwnsReadingPosition = useCallback((): boolean => {
    const body = bodyRef.current;
    if (!body) return false;
    const active = document.activeElement;
    if (active && body.contains(active)) {
      return true;
    }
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

  // Live 1s elapsed timer while work is actively executing
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!isWorkActive) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [isWorkActive]);

  const durationLabel = useMemo(() => {
    if (isWorkActive) {
      const baseMs = workStartedAt ? Date.parse(workStartedAt) : mountMsRef.current;
      const elapsedSec = Math.max(1, Math.floor(Math.max(0, nowMs - baseMs) / 1000));
      return `${elapsedSec}s`;
    }
    if (workDurationMs !== undefined && workDurationMs > 0) {
      return formatDurationLabel(workDurationMs);
    }
    return "";
  }, [isWorkActive, nowMs, workDurationMs, workStartedAt]);

  const buckets = useMemo<TimelineBucket[]>(() => {
    const out: TimelineBucket[] = [];
    let pendingReadonly: UiToolCard[] = [];

    const flushReadonly = () => {
      if (pendingReadonly.length === 0) return;
      if (pendingReadonly.length === 1) {
        out.push({ kind: "single-tool", card: pendingReadonly[0] });
      } else {
        out.push({
          kind: "readonly-batch",
          id: `batch-${pendingReadonly[0].toolCallId}`,
          cards: pendingReadonly,
        });
      }
      pendingReadonly = [];
    };

    steps.forEach((step, idx) => {
      if (step.kind === "tool") {
        const card = step.card;
        const canBatch =
          READONLY_PROBE_TOOLS.has(card.toolName) &&
          card.status !== "blocked" &&
          card.status !== "error" &&
          !card.reportFilePath;
        if (canBatch) {
          pendingReadonly.push(card);
        } else {
          flushReadonly();
          out.push({ kind: "single-tool", card });
        }
        return;
      }

      flushReadonly();
      if (step.kind === "thinking") {
        const isLastStep = idx === steps.length - 1;
        out.push({
          kind: "thinking",
          step,
          autoStreamingOpen:
            Boolean(step.isStreaming) ||
            (isWorkActive && isLastStep && !hasRunningTool),
        });
      } else {
        out.push({ kind: "commentary", step });
      }
    });

    flushReadonly();
    return out;
  }, [hasRunningTool, isWorkActive, steps]);

  const canExpand = buckets.length > 0;
  const effectiveOpen =
    canExpand && (manualOpen !== null ? manualOpen : automaticOpen || holdOpenForReading);

  const handleToggleHeader = () => {
    if (!canExpand) return;
    setHoldOpenForReading(false);
    setManualOpen(!effectiveOpen);
  };

  const handleCollapseViaRail = () => {
    const el = containerRef.current;
    const topBefore = el?.getBoundingClientRect().top ?? 100;
    setHoldOpenForReading(false);
    setManualOpen(false);
    if (el && topBefore < 52) {
      requestAnimationFrame(() => {
        el.scrollIntoView({ block: "nearest" });
      });
    }
  };

  if (steps.length === 0 && (!isStreaming || hasFinalAnswer || isAborted || isError)) {
    return null;
  }

  const headerTitle = isWorkActive
    ? toolCount > 0 || hasRunningTool
      ? "正在执行测试工作…"
      : "正在思考…"
    : isAborted
      ? "已中止工作过程"
      : isError
        ? "执行过程异常"
        : "已完成工作过程";

  return (
    <section
      ref={containerRef}
      className={`turn-process ${effectiveOpen ? "open" : "collapsed"} ${
        isAborted ? "aborted" : isError ? "error" : ""
      }`}
    >
      <div
        role={canExpand ? "button" : undefined}
        tabIndex={canExpand ? 0 : undefined}
        className={`turn-process-header ${canExpand ? "interactive" : ""}`}
        onClick={handleToggleHeader}
        onKeyDown={(e) => {
          if (!canExpand) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleToggleHeader();
          }
        }}
      >
        <div className="turn-process-header-left">
          {isWorkActive ? (
            <span className="pulse-dot" />
          ) : isAborted || isError ? (
            <AlertTriangle
              size={13}
              style={{
                color: isAborted ? "var(--ds-status-warn)" : "var(--ds-status-fail)",
                flexShrink: 0,
              }}
            />
          ) : (
            <CheckCircle2
              size={13}
              style={{ color: "var(--ds-status-pass)", flexShrink: 0 }}
            />
          )}

          <span className="turn-process-title">{headerTitle}</span>

          {durationLabel && (
            <span className="turn-process-meta">· {durationLabel}</span>
          )}

          {toolCount > 0 && (
            <span className="turn-process-meta">· {toolCount} 次工具调用</span>
          )}
        </div>

        <div className="turn-process-header-right">
          {latestReportPath && (
            <button
              type="button"
              className="badge-pill brand turn-process-report-pill"
              onClick={(e) => {
                e.stopPropagation();
                onOpenReport(latestReportPath);
              }}
            >
              <FileText size={11} />{" "}
              {isCasesDocPath(latestReportPath) ? "右栏查看用例" : "右栏查看报告"}
            </button>
          )}

          {canExpand && (
            <span className="turn-process-chevron">
              {effectiveOpen ? <ChevronDown size={13.5} /> : <ChevronRight size={13.5} />}
            </span>
          )}
        </div>
      </div>

      {effectiveOpen && (
        <div ref={bodyRef} className="turn-process-body">
          <button
            type="button"
            className="turn-process-rail"
            aria-label="收起工作过程"
            title="点击收起工作过程"
            onClick={handleCollapseViaRail}
          >
            <span className="turn-process-rail-line" />
          </button>

          <div className="turn-process-timeline">
            {buckets.map((bucket, idx) => {
              if (bucket.kind === "thinking") {
                return (
                  <ThinkingStepRow
                    key={bucket.step.id || `think-${idx}`}
                    step={bucket.step}
                    autoStreamingOpen={bucket.autoStreamingOpen}
                  />
                );
              }
              if (bucket.kind === "commentary") {
                return (
                  <div
                    key={bucket.step.id || `comm-${idx}`}
                    className="turn-process-commentary"
                  >
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {bucket.step.text}
                    </ReactMarkdown>
                  </div>
                );
              }
              if (bucket.kind === "readonly-batch") {
                return <ReadonlyBatchGroup key={bucket.id} cards={bucket.cards} />;
              }
              return (
                <SingleCardRow
                  key={bucket.card.toolCallId}
                  card={bucket.card}
                  onOpenReport={onOpenReport}
                />
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
