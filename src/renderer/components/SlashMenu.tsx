import React from "react";

export interface SlashCandidateItem {
  cmd: string;
  desc: string;
  badge: string;
  badgeTone?: "neutral" | "brand" | "pass";
}

interface SlashMenuProps {
  menuRef?: React.RefObject<HTMLDivElement | null>;
  mode?: "button" | "slash";
  candidates: SlashCandidateItem[];
  selectedIndex: number;
  onSelect: (cmd: string) => void;
  onHoverIndex?: (idx: number) => void;
}

export const SlashMenu: React.FC<SlashMenuProps> = ({
  menuRef,
  mode = "slash",
  candidates,
  selectedIndex,
  onSelect,
  onHoverIndex,
}) => {
  if (candidates.length === 0) return null;

  return (
    <div ref={menuRef} className="slash-menu-popover">
      <div className="slash-menu-caption">
        {mode === "button"
          ? "选择 QA 技能挂载为顶部胶囊，或执行系统命令（再点按钮 / Esc 收起）"
          : "按需加载的本地与社区 QA Skills（↑↓ 选择，Enter / Tab 选用，Esc 收起）"}
      </div>
      {candidates.map((item, idx) => (
        <button
          key={item.cmd}
          type="button"
          className={`slash-menu-option ${idx === selectedIndex ? "selected" : ""}`}
          onMouseEnter={() => onHoverIndex?.(idx)}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(item.cmd);
          }}
          onClick={(e) => {
            if (e.detail === 0) {
              onSelect(item.cmd);
            }
          }}
        >
          <div className="slash-menu-option-head">
            <span className="slash-menu-option-cmd">{item.cmd}</span>
            <span
              className={
                item.badgeTone && item.badgeTone !== "neutral"
                  ? `badge-pill ${item.badgeTone}`
                  : "badge-pill"
              }
            >
              {item.badge}
            </span>
          </div>
          <div className="slash-menu-option-desc">{item.desc}</div>
        </button>
      ))}
    </div>
  );
};
