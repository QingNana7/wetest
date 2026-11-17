import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import type { UiToolCard } from "../../shared/ipc-types.js";
import { ToolActivityGroup } from "./ToolActivityGroup.js";

interface AssistantTurnProps {
  thinkingText?: string;
  toolCards?: UiToolCard[];
  text: string;
  isStreaming?: boolean;
  onOpenReport: (reportPath: string) => void;
}

export const AssistantTurn: React.FC<AssistantTurnProps> = ({
  thinkingText,
  toolCards,
  text,
  isStreaming = false,
  onOpenReport,
}) => {
  const [thinkingExpanded, setThinkingExpanded] = useState(false);

  const singleLinePreview = thinkingText
    ? thinkingText.replace(/\s+/g, " ").trim().slice(-96)
    : "";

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
            <Sparkles size={12} />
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
    </div>
  );
};
