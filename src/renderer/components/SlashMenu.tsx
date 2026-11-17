import React from "react";

export interface SlashCandidateItem {
  cmd: string;
  desc: string;
  badge: string;
}

interface SlashMenuProps {
  candidates: SlashCandidateItem[];
  selectedIndex: number;
  onSelect: (cmd: string) => void;
}

export const SlashMenu: React.FC<SlashMenuProps> = ({
  candidates,
  selectedIndex,
  onSelect,
}) => {
  if (candidates.length === 0) return null;

  return (
    <div className="slash-menu-popover">
      <div className="slash-menu-caption">
        按需加载的本地与社区 QA Skills（↑↓ 选择，Enter / Tab 填入）
      </div>
      {candidates.map((item, idx) => (
        <button
          key={item.cmd}
          type="button"
          className={`slash-menu-option ${idx === selectedIndex ? "selected" : ""}`}
          onClick={() => onSelect(item.cmd)}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontWeight: 600,
                color: "var(--ds-accent)",
              }}
            >
              {item.cmd}
            </span>
            <span className="badge-pill">{item.badge}</span>
          </div>
          <div style={{ fontSize: 11.8, color: "var(--ds-text-secondary)" }}>{item.desc}</div>
        </button>
      ))}
    </div>
  );
};
