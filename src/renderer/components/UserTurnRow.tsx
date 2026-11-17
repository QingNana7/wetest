import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pencil,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { SkillItem, UiChatMessage } from "../../shared/ipc-types.js";

interface UserTurnRowProps {
  message: UiChatMessage;
  skills: SkillItem[];
  isStreaming: boolean;
  keepFooterVisible?: boolean;
  onEditMessage: (entryId: string, newText: string) => Promise<boolean>;
  onSwitchRevision: (targetEntryId: string) => Promise<void>;
  onDeleteTurn: (entryId: string) => Promise<void>;
}

function formatMessageTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const UserTurnRow: React.FC<UserTurnRowProps> = ({
  message,
  skills,
  isStreaming,
  keepFooterVisible = false,
  onEditMessage,
  onSwitchRevision,
  onDeleteTurn,
}) => {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.text);
  const [submitting, setSubmitting] = useState(false);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) {
      setDraft(message.text);
    }
  }, [message.text, editing]);

  useEffect(() => {
    if (editing && editTextareaRef.current) {
      const el = editTextareaRef.current;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editing]);

  const revisionCount = message.revisionCount ?? 1;
  const activeRevision = message.activeRevision ?? 1;
  const siblingIds = message.siblingEntryIds ?? [];
  const hasMultipleRevisions = revisionCount > 1 && siblingIds.length === revisionCount;
  const canMutate = Boolean(message.entryId) && !isStreaming && !submitting;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSaveEdit = async () => {
    if (!message.entryId || !draft.trim() || submitting || isStreaming) return;
    setSubmitting(true);
    const ok = await onEditMessage(message.entryId, draft.trim());
    setSubmitting(false);
    if (ok) {
      setEditing(false);
    }
  };

  // Highlight leading `/skill-name` token as a command chip like PI-Desktop
  const renderBubbleContent = () => {
    const match = message.text.match(/^\/([a-zA-Z0-9_-]+)(\s+[\s\S]*)?$/);
    if (match && skills.some((s) => s.name === match[1])) {
      return (
        <>
          <code className="chat-command-chip">/{match[1]}</code>
          {match[2] ? match[2].replace(/^\s/, "") : ""}
        </>
      );
    }
    return message.text;
  };

  if (editing) {
    return (
      <div className="user-turn-row">
        <div className="user-edit-card">
          <textarea
            ref={editTextareaRef}
            className="user-edit-textarea"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setDraft(message.text);
                setEditing(false);
              } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void handleSaveEdit();
              }
            }}
          />
          <div className="user-edit-actions">
            <span style={{ fontSize: 11.5, color: "var(--ds-text-faint)" }}>
              保存后将基于此节点创建新分支重新回复（原分支仍可通过 &lt; 1/2 &gt; 切换）
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="btn-secondary"
                disabled={submitting}
                onClick={() => {
                  setDraft(message.text);
                  setEditing(false);
                }}
              >
                <X size={12.5} /> 取消
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!draft.trim() || submitting || isStreaming}
                onClick={() => void handleSaveEdit()}
              >
                <Send size={12} /> 保存并重发
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="user-turn-row">
      <div className="user-turn-bubble">{renderBubbleContent()}</div>

      <div
        className={`user-turn-footer ${
          keepFooterVisible || hasMultipleRevisions ? "always-visible" : ""
        }`}
      >
        <span className="user-turn-timestamp">
          {formatMessageTimestamp(message.timestamp)}
        </span>

        {hasMultipleRevisions && (
          <div className="user-revision-pager" aria-label="消息分支版本">
            <button
              type="button"
              className="user-action-btn"
              data-tooltip="上一分支"
              disabled={isStreaming || activeRevision <= 1}
              onClick={() => {
                const prevId = siblingIds[activeRevision - 2];
                if (prevId) void onSwitchRevision(prevId);
              }}
            >
              <ChevronLeft size={13} />
            </button>
            <span className="user-revision-label">
              {activeRevision} / {revisionCount}
            </span>
            <button
              type="button"
              className="user-action-btn"
              data-tooltip="下一分支"
              disabled={isStreaming || activeRevision >= revisionCount}
              onClick={() => {
                const nextId = siblingIds[activeRevision];
                if (nextId) void onSwitchRevision(nextId);
              }}
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}

        <button
          type="button"
          className="user-action-btn"
          data-tooltip={copied ? "已复制" : "复制"}
          aria-label="复制"
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <Check size={13} style={{ color: "var(--ds-status-pass)" }} />
          ) : (
            <Copy size={13} />
          )}
        </button>

        <button
          type="button"
          className="user-action-btn"
          data-tooltip="编辑"
          aria-label="编辑消息"
          disabled={!canMutate}
          onClick={() => {
            setDraft(message.text);
            setEditing(true);
          }}
        >
          <Pencil size={13} />
        </button>

        <button
          type="button"
          className="user-action-btn danger"
          data-tooltip="删除"
          aria-label="删除本轮消息"
          disabled={!canMutate}
          onClick={() => {
            if (message.entryId) {
              void onDeleteTurn(message.entryId);
            }
          }}
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
};
