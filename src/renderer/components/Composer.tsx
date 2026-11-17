import React, { useEffect, useMemo, useState } from "react";
import { Clock, Cpu, Send, Square, Zap } from "lucide-react";
import type {
  ActiveSessionView,
  QaThinkingLevel,
  SkillItem,
} from "../../shared/ipc-types.js";
import { ContextUsageBadge } from "./ContextUsageBadge.js";
import { SlashMenu, type SlashCandidateItem } from "./SlashMenu.js";

interface ComposerProps {
  input: string;
  onChangeInput: (val: string) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  sessionView: ActiveSessionView | null;
  skills: SkillItem[];
  onOpenModelSettings: () => void;
  onChangeThinkingLevel: (level: QaThinkingLevel) => Promise<void>;
  onSendPrompt: (text: string, streamingBehavior?: "steer" | "followUp") => Promise<void>;
  onAbort: () => Promise<void>;
  onCompact: () => Promise<void>;
}

export const Composer: React.FC<ComposerProps> = ({
  input,
  onChangeInput,
  textareaRef,
  sessionView,
  skills,
  onOpenModelSettings,
  onChangeThinkingLevel,
  onSendPrompt,
  onAbort,
  onCompact,
}) => {
  const [slashIndex, setSlashIndex] = useState(0);
  const isStreaming = Boolean(sessionView?.isStreaming);
  const isCompacting = Boolean(sessionView?.isCompacting);

  const slashCandidates = useMemo<SlashCandidateItem[]>(() => {
    const trimmed = input.trimStart();
    if (!trimmed.startsWith("/") || trimmed.includes(" ") || trimmed.includes("\n")) {
      return [];
    }
    const query = trimmed.slice(1).toLowerCase();
    const items: SlashCandidateItem[] = [
      ...skills.map((s) => ({
        cmd: `/${s.name}`,
        desc: s.description,
        badge: s.source === "local" ? "内置 QA Skill" : s.source,
      })),
      {
        cmd: "/compact",
        desc: "压缩当前会话历史与网页快照，释放上下文窗口",
        badge: "系统命令",
      },
    ];
    return items.filter((item) => item.cmd.slice(1).toLowerCase().includes(query));
  }, [input, skills]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashCandidates.length]);

  const applyCandidate = (cmd: string) => {
    onChangeInput(cmd === "/compact" ? "/compact" : `${cmd} `);
    textareaRef.current?.focus();
  };

  const triggerSubmit = async (behavior?: "steer" | "followUp") => {
    const trimmed = input.trim();
    if (!trimmed) return;
    onChangeInput("");
    await onSendPrompt(trimmed, behavior);
  };

  return (
    <div className="composer-dock-wrap">
      <div className="composer-capsule">
        <SlashMenu
          candidates={slashCandidates}
          selectedIndex={slashIndex}
          onSelect={applyCandidate}
        />

        {sessionView &&
          (sessionView.queuedSteering.length > 0 || sessionView.queuedFollowUp.length > 0) && (
            <div className="queued-pills-bar">
              {sessionView.queuedSteering.map((q, i) => (
                <span key={`steer-${i}`} className="badge-pill brand">
                  ⚡ 插话纠偏已就绪: {q.slice(0, 44)}
                </span>
              ))}
              {sessionView.queuedFollowUp.map((q, i) => (
                <span key={`follow-${i}`} className="badge-pill">
                  🕒 排队追问: {q.slice(0, 44)}
                </span>
              ))}
            </div>
          )}

        <textarea
          ref={textareaRef}
          className="composer-textarea"
          placeholder={
            isStreaming
              ? "运行中：继续打字按 Enter 触发插话纠偏 (Steer)，或点击右侧「停止」急停…"
              : "自由对话驱动测试，或输入 / 唤醒 QA Skill（Enter 发送，Shift+Enter 换行）…"
          }
          value={input}
          onChange={(e) => onChangeInput(e.target.value)}
          onKeyDown={(e) => {
            if (slashCandidates.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSlashIndex((i) => (i + 1) % slashCandidates.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSlashIndex(
                  (i) => (i - 1 + slashCandidates.length) % slashCandidates.length
                );
                return;
              }
              if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                e.preventDefault();
                applyCandidate(slashCandidates[slashIndex].cmd);
                return;
              }
            }

            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void triggerSubmit(isStreaming ? "steer" : undefined);
            }
          }}
        />

        <div className="composer-bottom-bar">
          <div className="composer-left-controls">
            <button
              type="button"
              className="composer-pill-btn"
              title="呼出 / 斜杠技能选择器"
              onClick={() => {
                onChangeInput(input.startsWith("/") ? input : `/${input}`);
                textareaRef.current?.focus();
              }}
            >
              <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700 }}>/</span>
              <span>Skills ({skills.length})</span>
            </button>

            <button
              type="button"
              className="composer-pill-btn"
              onClick={onOpenModelSettings}
              title="点击切换模型或配置厂商 API Key"
            >
              <Cpu size={12} />
              <span>{sessionView?.activeModelLabel ?? "配置模型"}</span>
            </button>

            <select
              className="composer-pill-btn"
              value={sessionView?.thinkingLevel ?? "medium"}
              onChange={(e) => void onChangeThinkingLevel(e.target.value as QaThinkingLevel)}
              title="推理思考强度"
            >
              <option value="off">思考: Off</option>
              <option value="low">思考: Low</option>
              <option value="medium">思考: Medium</option>
              <option value="high">思考: High</option>
            </select>
          </div>

          <div className="composer-right-controls">
            <ContextUsageBadge
              usage={sessionView?.contextUsage}
              stats={sessionView?.sessionStats}
              isCompacting={isCompacting}
              isStreaming={isStreaming}
              onCompact={onCompact}
            />

            {isStreaming ? (
              <>
                {input.trim().length > 0 && (
                  <>
                    <button
                      type="button"
                      className="composer-pill-btn"
                      title="排队在本轮结束后执行 (followUp)"
                      onClick={() => void triggerSubmit("followUp")}
                    >
                      <Clock size={12} /> 排队
                    </button>
                    <button
                      type="button"
                      className="send-round-btn"
                      title="插入当前回合实时纠偏 (steer)"
                      onClick={() => void triggerSubmit("steer")}
                    >
                      <Zap size={12} /> 插话
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="stop-run-btn"
                  title="立即中止当前运行 (abort)"
                  onClick={() => void onAbort()}
                >
                  <Square size={11} fill="currentColor" /> 停止
                </button>
              </>
            ) : (
              <button
                type="button"
                className="send-round-btn"
                disabled={!input.trim()}
                onClick={() => void triggerSubmit()}
              >
                <Send size={12} /> 发送
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
