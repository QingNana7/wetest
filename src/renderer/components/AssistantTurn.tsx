import React, { useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  Check,
  Copy,
  GitFork,
  RotateCcw,
  Trash2,
  Undo2,
} from "lucide-react";
import type { UiToolCard, UiWorkStep } from "../../shared/ipc-types.js";
import { MARKDOWN_PROSE_COMPONENTS } from "./MarkdownCodeBlock.js";
import { TurnProcess } from "./TurnProcess.js";

interface AssistantTurnProps {
  entryId?: string;
  workSteps?: UiWorkStep[];
  workStartedAt?: string;
  workDurationMs?: number;
  thinkingText?: string;
  toolCards?: UiToolCard[];
  text: string;
  isStreaming?: boolean;
  sessionStreaming?: boolean;
  isAborted?: boolean;
  isError?: boolean;
  errorMessage?: string;
  ownerUserEntryId?: string;
  ownerUserText?: string;
  onOpenReport: (reportPath: string) => void;
  onForkTurn?: (entryId: string) => Promise<void>;
  onRetryTurn?: (ownerUserEntryId: string, ownerUserText: string) => Promise<void>;
  onRetractToComposer?: (ownerUserEntryId: string) => Promise<void>;
  onDeleteTurn?: (ownerUserEntryId: string) => Promise<void>;
}

export const AssistantTurn: React.FC<AssistantTurnProps> = ({
  entryId,
  workSteps,
  workStartedAt,
  workDurationMs,
  thinkingText,
  toolCards,
  text,
  isStreaming = false,
  sessionStreaming = false,
  isAborted = false,
  isError = false,
  errorMessage,
  ownerUserEntryId,
  ownerUserText,
  onOpenReport,
  onForkTurn,
  onRetryTurn,
  onRetractToComposer,
  onDeleteTurn,
}) => {
  const [copied, setCopied] = useState(false);
  const [isForking, setIsForking] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const resolvedSteps = useMemo<UiWorkStep[]>(() => {
    if (workSteps) return workSteps;
    const fallback: UiWorkStep[] = [];
    if (thinkingText?.trim()) {
      fallback.push({
        id: "fallback-thinking",
        kind: "thinking",
        text: thinkingText.trim(),
        isStreaming: isStreaming && !text && (!toolCards || toolCards.length === 0),
      });
    }
    for (const card of toolCards ?? []) {
      fallback.push({
        id: `tool-${card.toolCallId}`,
        kind: "tool",
        card,
      });
    }
    return fallback;
  }, [isStreaming, text, thinkingText, toolCards, workSteps]);

  const copyableText = useMemo(() => {
    if (text && text.trim()) return text.trim();
    for (let i = resolvedSteps.length - 1; i >= 0; i--) {
      const st = resolvedSteps[i];
      if (st.kind === "commentary" && st.text.trim()) {
        return st.text.trim();
      }
    }
    return "";
  }, [resolvedSteps, text]);

  const hasFinalAnswer = Boolean(text && text.trim().length > 0);
  const showInterruptedBar = !isStreaming && (isAborted || isError);
  const showCompletedFooter =
    !isStreaming && !isAborted && !isError && (hasFinalAnswer || resolvedSteps.length > 0);
  const canActOnTurn = Boolean(ownerUserEntryId) && !sessionStreaming;

  const handleCopyAnswer = async () => {
    if (!copyableText) return;
    try {
      await navigator.clipboard.writeText(copyableText);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleFork = async () => {
    if (!entryId || !onForkTurn || sessionStreaming || isForking) return;
    setIsForking(true);
    try {
      await onForkTurn(entryId);
    } finally {
      setIsForking(false);
    }
  };

  return (
    <div className="assistant-turn-block">
      {/* 统一 Work 过程时间轴（思考 / 中间过渡说明 / 探查与浏览器工具，答复生成时自动折叠） */}
      <TurnProcess
        steps={resolvedSteps}
        isStreaming={isStreaming}
        hasFinalAnswer={hasFinalAnswer}
        isAborted={isAborted}
        isError={isError}
        workStartedAt={workStartedAt}
        workDurationMs={workDurationMs}
        onOpenReport={onOpenReport}
      />

      {/* 独立展示在 Work 容器正下方的最终回答 Markdown */}
      {hasFinalAnswer && (
        <div className="prose-markdown assistant-turn-answer" data-quote-zone="chat">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={MARKDOWN_PROSE_COMPONENTS}
          >
            {text}
          </ReactMarkdown>
        </div>
      )}

      {/* 已完成助手回合悬停底栏：Copy / Fork / Regenerate (PI-Desktop §8.3 D137) */}
      {showCompletedFooter && (
        <div className="assistant-turn-footer">
          <button
            type="button"
            className="user-action-btn"
            data-tooltip={copied ? "已复制" : "复制"}
            aria-label="复制回答"
            disabled={!copyableText}
            onClick={() => void handleCopyAnswer()}
          >
            {copied ? (
              <Check size={13.5} style={{ color: "var(--ds-status-pass)" }} />
            ) : (
              <Copy size={13.5} />
            )}
          </button>

          <button
            type="button"
            className="user-action-btn"
            data-tooltip="从此回答分叉新会话"
            aria-label="从此回答分叉新会话"
            disabled={!entryId || sessionStreaming || !onForkTurn || isForking}
            onClick={() => void handleFork()}
          >
            <GitFork size={13.5} />
          </button>

          <button
            type="button"
            className="user-action-btn"
            data-tooltip="重新生成"
            aria-label="重新生成"
            disabled={!canActOnTurn || !ownerUserText || !onRetryTurn}
            onClick={() => {
              if (ownerUserEntryId && ownerUserText && onRetryTurn) {
                void onRetryTurn(ownerUserEntryId, ownerUserText);
              }
            }}
          >
            <RotateCcw size={13.5} />
          </button>
        </div>
      )}

      {/* 中止 / 异常恢复操作栏（一键撤回输入框、重新生成或删除本轮） */}
      {showInterruptedBar && (
        <div className={`turn-interrupted-bar ${isAborted ? "aborted" : "error"}`}>
          <div className="turn-interrupted-info">
            <AlertTriangle
              size={14}
              style={{
                color: isAborted ? "var(--ds-status-warn)" : "var(--ds-status-fail)",
                flexShrink: 0,
              }}
            />
            <span>
              {isAborted
                ? "已手动中止本次生成"
                : `请求未完成：${errorMessage || "模型响应异常"}`}
            </span>
          </div>

          {ownerUserEntryId && (
            <div className="turn-interrupted-actions">
              {onRetractToComposer && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!canActOnTurn}
                  title="删除本轮中止记录并将提问放回输入框重新编辑"
                  onClick={() => void onRetractToComposer(ownerUserEntryId)}
                >
                  <Undo2 size={12.5} /> 撤回至输入框
                </button>
              )}

              {onRetryTurn && ownerUserText && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!canActOnTurn}
                  title="基于本轮提问创建新分支重新生成"
                  onClick={() => void onRetryTurn(ownerUserEntryId, ownerUserText)}
                >
                  <RotateCcw size={12.5} /> 重新生成
                </button>
              )}

              {onDeleteTurn && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!canActOnTurn}
                  title="直接移除本轮提问与中断记录"
                  onClick={() => void onDeleteTurn(ownerUserEntryId)}
                >
                  <Trash2 size={12.5} /> 删除本轮
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
