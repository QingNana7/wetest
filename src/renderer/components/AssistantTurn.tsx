import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import type { UiToolCard } from "../../shared/ipc-types.js";
import { ToolActivityGroup } from "./ToolActivityGroup.js";

interface AssistantTurnProps {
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
  onRetryTurn?: (ownerUserEntryId: string, ownerUserText: string) => Promise<void>;
  onRetractToComposer?: (ownerUserEntryId: string) => Promise<void>;
  onDeleteTurn?: (ownerUserEntryId: string) => Promise<void>;
}

export const AssistantTurn: React.FC<AssistantTurnProps> = ({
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
  onRetryTurn,
  onRetractToComposer,
  onDeleteTurn,
}) => {
  const [thinkingExpanded, setThinkingExpanded] = useState(false);

  const singleLinePreview = thinkingText
    ? thinkingText.replace(/\s+/g, " ").trim().slice(-96)
    : "";

  const showInterruptedBar = !isStreaming && (isAborted || isError);
  const canActOnTurn = Boolean(ownerUserEntryId) && !sessionStreaming;

  return (
    <div className="assistant-turn-block">
      {/* 单行摘要可点开的 Thinking 块 */}
      {thinkingText && (
        <div className="thinking-summary-box">
          <button
            type="button"
            className="thinking-summary-trigger"
            onClick={() => setThinkingExpanded((v) => !v)}
          >
            {thinkingExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <Sparkles size={12} style={{ flexShrink: 0 }} />
            <span style={{ flexShrink: 0 }}>
              {isStreaming && !text ? "正在推理思考" : `思考摘要 (${thinkingText.length} 字)`}
            </span>
            {!thinkingExpanded && (
              <span className="thinking-one-line-preview">{singleLinePreview}</span>
            )}
          </button>
          {thinkingExpanded && (
            <div className="thinking-expanded-content">{thinkingText}</div>
          )}
        </div>
      )}

      {/* 连续工具自动聚合与 QA 证据折叠卡 */}
      {toolCards && toolCards.length > 0 && (
        <ToolActivityGroup cards={toolCards} onOpenReport={onOpenReport} />
      )}

      {/* 助手无外框 Markdown 流式排版 */}
      {text ? (
        <div className="prose-markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
        </div>
      ) : (
        isStreaming && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              color: "var(--ds-text-muted)",
              fontSize: 12.5,
            }}
          >
            <span className="pulse-dot" /> 正在处理工具调用与响应…
          </div>
        )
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
