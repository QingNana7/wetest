import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  ChevronRight,
  FileText,
  Sparkles,
} from "lucide-react";
import type { UiWorkStep } from "../../shared/ipc-types.js";
import { MARKDOWN_PROSE_COMPONENTS } from "./MarkdownCodeBlock.js";
import {
  DisclosureCollapseRail,
  isCasesDocPath,
  ProcessActivityGroup,
  type ProcessActivityStep,
} from "./ToolActivityGroup.js";

type TimelineChunk =
  | {
      kind: "activity";
      id: string;
      items: ProcessActivityStep[];
    }
  | {
      kind: "commentary";
      id: string;
      step: Extract<UiWorkStep, { kind: "commentary" }>;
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

export const WorkingIndicator: React.FC = () => {
  const mountMsRef = useRef<number>(Date.now());
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    mountMsRef.current = Date.now();
    setElapsed(0);
    const timer = setInterval(() => {
      const sec = Math.floor(Math.max(0, Date.now() - mountMsRef.current) / 1000);
      setElapsed(sec);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="working-indicator" role="status" aria-live="polite">
      <span className="working-indicator-mark" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="working-indicator-label">执行中</span>
      {elapsed > 0 && (
        <span className="working-elapsed">{formatDurationLabel(elapsed * 1000)}</span>
      )}
    </div>
  );
};

const ThinkingStepRow: React.FC<{
  step: Extract<UiWorkStep, { kind: "thinking" }>;
  autoStreamingOpen: boolean;
}> = ({ step, autoStreamingOpen }) => {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const expanded = manualOpen !== null ? manualOpen : autoStreamingOpen;

  return (
    <div className={`tool-row thinking-row ${expanded ? "open" : ""}`.trim()}>
      <button
        type="button"
        className="tool-row-header"
        aria-expanded={expanded}
        onClick={() => setManualOpen(!expanded)}
      >
        <Sparkles size={14} className="tool-row-icon" />
        <span
          className={`tool-row-name ${
            autoStreamingOpen && !expanded ? "thinking-shimmer" : ""
          }`.trim()}
        >
          思考
        </span>
        <ChevronRight size={12} className={`row-caret ${expanded ? "open" : ""}`.trim()} />
      </button>

      <div className="thinking-row-body" hidden={!expanded}>
        <DisclosureCollapseRail
          label="隐藏思考过程"
          onCollapse={() => setManualOpen(false)}
        />
        <div className="prose-markdown thinking-prose" data-quote-zone="chat">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={MARKDOWN_PROSE_COMPONENTS}
          >
            {step.text}
          </ReactMarkdown>
        </div>
      </div>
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

  const latestReportPath = useMemo(() => {
    for (let i = toolSteps.length - 1; i >= 0; i--) {
      if (toolSteps[i].card.reportFilePath) {
        return toolSteps[i].card.reportFilePath;
      }
    }
    return undefined;
  }, [toolSteps]);

  const isWorkActive = isStreaming;
  const automaticOpen = isStreaming || (!hasFinalAnswer && (isError || isAborted));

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
      const parsedStart = workStartedAt ? Date.parse(workStartedAt) : NaN;
      const baseMs = Number.isFinite(parsedStart) ? parsedStart : mountMsRef.current;
      const elapsedSec = Math.floor(Math.max(0, nowMs - baseMs) / 1000);
      return elapsedSec > 0 ? formatDurationLabel(elapsedSec * 1000) : "";
    }
    if (workDurationMs !== undefined && workDurationMs > 0) {
      return formatDurationLabel(workDurationMs);
    }
    return "";
  }, [isWorkActive, nowMs, workDurationMs, workStartedAt]);

  const chunks = useMemo<TimelineChunk[]>(() => {
    const out: TimelineChunk[] = [];
    let pendingActivity: ProcessActivityStep[] = [];
    let activityOrdinal = 0;
    let commentaryOrdinal = 0;

    const flushActivity = () => {
      if (pendingActivity.length === 0) return;
      out.push({
        kind: "activity",
        id: `activity-chunk-${activityOrdinal++}`,
        items: pendingActivity,
      });
      pendingActivity = [];
    };

    for (const step of steps) {
      if (step.kind === "commentary") {
        flushActivity();
        out.push({
          kind: "commentary",
          id: `commentary-chunk-${commentaryOrdinal++}`,
          step,
        });
      } else {
        pendingActivity.push(step);
      }
    }

    flushActivity();
    return out;
  }, [steps]);

  if (steps.length === 0) {
    return null;
  }

  const effectiveOpen =
    manualOpen !== null ? manualOpen : automaticOpen || holdOpenForReading;

  const handleToggleHeader = () => {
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

  const lastStep = steps[steps.length - 1];
  const thinkingNow = Boolean(
    isWorkActive && lastStep?.kind === "thinking" && lastStep.isStreaming
  );
  const headerTitle = isError
    ? "失败"
    : isAborted
      ? "已停止"
      : isWorkActive
        ? thinkingNow
          ? "思考"
          : "执行中"
        : "运行完成";

  return (
    <section
      ref={containerRef}
      className={`turn-process ${effectiveOpen ? "open" : "collapsed"} ${
        isAborted ? "aborted" : isError ? "error" : ""
      }`.trim()}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={effectiveOpen}
        className="turn-process-header interactive"
        onClick={handleToggleHeader}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleToggleHeader();
          }
        }}
      >
        <div className="turn-process-header-left">
          {isError || isAborted ? (
            <AlertTriangle
              size={14}
              style={{
                color: isAborted ? "var(--ds-status-warn)" : "var(--ds-status-fail)",
                flexShrink: 0,
              }}
            />
          ) : (
            <Sparkles size={14} className="tool-activity-icon" />
          )}

          <span className={`turn-process-title ${isWorkActive ? "running" : ""}`.trim()}>
            {headerTitle}
          </span>

          {isWorkActive && <span className="activity-marker" aria-hidden="true" />}

          {durationLabel && (
            <>
              <span className="turn-sep">·</span>
              <span className="turn-process-meta">{durationLabel}</span>
            </>
          )}

          {toolCount > 0 && (
            <>
              <span className="turn-sep">·</span>
              <span className="turn-process-meta">{toolCount} 个工具</span>
            </>
          )}

          <ChevronRight
            size={12}
            className={`tool-activity-caret ${effectiveOpen ? "open" : ""}`.trim()}
          />
        </div>

        {latestReportPath && (
          <div className="turn-process-header-right">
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
          </div>
        )}
      </div>

      <div ref={bodyRef} className="turn-process-body" hidden={!effectiveOpen}>
        <DisclosureCollapseRail
          className="turn-process-rail"
          label="折叠整轮处理过程"
          onCollapse={handleCollapseViaRail}
        />

        <div className="turn-process-timeline">
          {chunks.map((chunk, idx) => {
            if (chunk.kind === "commentary") {
              return (
                <div
                  key={chunk.id}
                  className="prose-markdown turn-process-commentary"
                  data-quote-zone="chat"
                >
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={MARKDOWN_PROSE_COMPONENTS}
                  >
                    {chunk.step.text}
                  </ReactMarkdown>
                </div>
              );
            }
            const isLastChunk = idx === chunks.length - 1;
            return (
              <ProcessActivityGroup
                key={chunk.id}
                items={chunk.items}
                turnActive={isWorkActive}
                groupActive={isWorkActive && isLastChunk}
                onOpenReport={onOpenReport}
                renderThinking={(tStep, tIdx) => (
                  <ThinkingStepRow
                    key={`think-${tIdx}`}
                    step={tStep}
                    autoStreamingOpen={Boolean(tStep.isStreaming)}
                  />
                )}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
};
