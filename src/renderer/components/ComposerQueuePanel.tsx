import React from "react";
import { ArrowDown, ArrowUp, Paperclip, Pencil, X, Zap } from "lucide-react";
import type { QueuedPromptItem } from "../../shared/ipc-types.js";

export interface ComposerQueuePanelProps {
  queuedPrompts: QueuedPromptItem[];
  onReorderQueuedPrompt: (id: string, direction: "up" | "down") => Promise<void>;
  onRemoveQueuedPrompt: (id: string) => Promise<void>;
  onEditQueuedRow: (item: QueuedPromptItem) => Promise<void>;
  onSendQueuedNow: (item: QueuedPromptItem) => Promise<void>;
}

export const ComposerQueuePanel: React.FC<ComposerQueuePanelProps> = ({
  queuedPrompts,
  onReorderQueuedPrompt,
  onRemoveQueuedPrompt,
  onEditQueuedRow,
  onSendQueuedNow,
}) => {
  if (queuedPrompts.length === 0) {
    return null;
  }

  const firstNormalQueueIdx = queuedPrompts.findIndex((q) => !q.promoted);
  let lastNormalQueueIdx = -1;
  for (let i = queuedPrompts.length - 1; i >= 0; i--) {
    if (!queuedPrompts[i].promoted) {
      lastNormalQueueIdx = i;
      break;
    }
  }

  return (
    <div className="composer-queue-panel">
      <div className="composer-queue-header">
        <span className="composer-queue-title">
          待发送消息 ({queuedPrompts.length})
        </span>
        <span className="composer-queue-hint">Option/Alt+Enter 立即插话发送</span>
      </div>
      <div className="composer-queue-list">
        {queuedPrompts.map((item, idx) => {
          const canMoveUp =
            !item.promoted && firstNormalQueueIdx >= 0 && idx > firstNormalQueueIdx;
          const canMoveDown =
            !item.promoted && lastNormalQueueIdx >= 0 && idx < lastNormalQueueIdx;
          const summaryBody =
            item.rawInputText.trim() ||
            (item.selectedSkill ? "" : item.text) ||
            (item.attachments?.length ? "请结合所附文件/截图进行分析与测试" : "");

          return (
            <div key={item.id} className="composer-queue-row">
              <div className="composer-queue-summary">
                <span className="composer-queue-index">{idx + 1}</span>
                {item.selectedSkill && (
                  <code className="composer-queue-skill-tag">
                    /{item.selectedSkill}
                  </code>
                )}
                {summaryBody && (
                  <span className="composer-queue-text" title={summaryBody}>
                    {summaryBody}
                  </span>
                )}
                {item.attachments && item.attachments.length > 0 && (
                  <span
                    className="composer-queue-attach-badge"
                    title={item.attachments.map((a) => a.name).join(", ")}
                  >
                    <Paperclip size={11} />
                    <span>{item.attachments.length}</span>
                  </span>
                )}
              </div>

              <div className="composer-queue-actions">
                <button
                  type="button"
                  className="composer-queue-icon-btn"
                  title="上移顺序"
                  aria-label="上移顺序"
                  disabled={!canMoveUp}
                  onClick={() => void onReorderQueuedPrompt(item.id, "up")}
                >
                  <ArrowUp size={12.5} />
                </button>
                <button
                  type="button"
                  className="composer-queue-icon-btn"
                  title="下移顺序"
                  aria-label="下移顺序"
                  disabled={!canMoveDown}
                  onClick={() => void onReorderQueuedPrompt(item.id, "down")}
                >
                  <ArrowDown size={12.5} />
                </button>
                <button
                  type="button"
                  className="composer-queue-send-now-btn"
                  title="立即转向插话至当前运行回合 (Steer)"
                  onClick={() => void onSendQueuedNow(item)}
                >
                  <Zap size={11} />
                  <span>立即发送</span>
                </button>
                <button
                  type="button"
                  className="composer-queue-icon-btn"
                  title="撤回至输入框重新编辑"
                  aria-label="编辑待发送消息"
                  onClick={() => void onEditQueuedRow(item)}
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  className="composer-queue-icon-btn danger"
                  title="从待发送队列移除"
                  aria-label="移除待发送消息"
                  onClick={() => void onRemoveQueuedPrompt(item.id)}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
