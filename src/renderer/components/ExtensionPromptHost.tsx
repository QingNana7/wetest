import React, { useEffect, useState } from "react";
import type {
  ExtensionDialogRequest,
  ExtensionDialogResponse,
} from "../../shared/ipc-types.js";

interface ExtensionPromptHostProps {
  queue: ExtensionDialogRequest[];
  onRespondFront: (res: ExtensionDialogResponse) => void;
}

/**
 * ExtensionPromptHost — 按 FIFO 队列处理 Pi ExtensionUIContext 弹窗请求，
 * 绑定全局 Escape 键自动返回取消值，防止任何扩展弹窗造成死锁。
 */
export const ExtensionPromptHost: React.FC<ExtensionPromptHostProps> = ({
  queue,
  onRespondFront,
}) => {
  const current = queue[0] ?? null;
  const [inputValue, setInputValue] = useState("");

  useEffect(() => {
    setInputValue(current?.placeholder ?? "");
  }, [current?.requestId]);

  useEffect(() => {
    if (!current) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onRespondFront({ requestId: current.requestId, cancelled: true });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [current?.requestId, onRespondFront]);

  if (!current) return null;

  return (
    <div className="dialog-backdrop">
      <div className="dialog-card" style={{ maxWidth: 460 }}>
        <div className="dialog-header">
          <span>{current.title}</span>
          {queue.length > 1 && (
            <span className="badge-pill">队列剩余 {queue.length}</span>
          )}
        </div>

        <div className="dialog-body">
          {current.message && (
            <div style={{ color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>
              {current.message}
            </div>
          )}

          {current.kind === "select" && current.options && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {current.options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className="btn-secondary"
                  style={{ justifyContent: "flex-start", height: 33 }}
                  onClick={() =>
                    onRespondFront({
                      requestId: current.requestId,
                      cancelled: false,
                      value: opt,
                    })
                  }
                >
                  {opt}
                </button>
              ))}
            </div>
          )}

          {current.kind === "input" && (
            <input
              className="form-input"
              autoFocus
              placeholder={current.placeholder}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  onRespondFront({
                    requestId: current.requestId,
                    cancelled: false,
                    value: inputValue,
                  });
                }
              }}
            />
          )}
        </div>

        <div className="dialog-footer">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => onRespondFront({ requestId: current.requestId, cancelled: true })}
          >
            取消 (Esc)
          </button>

          {current.kind === "confirm" && (
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                onRespondFront({
                  requestId: current.requestId,
                  cancelled: false,
                  value: true,
                })
              }
            >
              确认
            </button>
          )}

          {current.kind === "input" && (
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                onRespondFront({
                  requestId: current.requestId,
                  cancelled: false,
                  value: inputValue,
                })
              }
            >
              提交
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
