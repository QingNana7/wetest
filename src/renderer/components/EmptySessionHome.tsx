import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, FolderOpen, Pencil, Plus } from "lucide-react";
import type { ProjectProfile } from "../../shared/ipc-types.js";
import { BrandLogo } from "./BrandLogo.js";

export interface EmptySessionHomeProps {
  projects: ProjectProfile[];
  activeProject: ProjectProfile | null;
  onSelectProject: (projectId: string) => void;
  onOpenBindModal: (editProject?: ProjectProfile) => void;
}

function formatCompactUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "未配置";
  return trimmed.replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

/**
 * EmptySessionHome — 对齐 PI-Desktop §15.3 / D206 极简居中纯留白空会话首页：
 * 透明底色、零外框、零快捷技能卡片，仅展示 48px 纯图形品牌标 + HomeProjectSwitcher + 安静 URL 胶囊入口。
 */
export const EmptySessionHome: React.FC<EmptySessionHomeProps> = ({
  projects,
  activeProject,
  onSelectProject,
  onOpenBindModal,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const switcherWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (switcherWrapRef.current?.contains(e.target as Node)) {
        return;
      }
      setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  return (
    <div className="empty-session-home">
      <div className="empty-home-logo">
        <BrandLogo iconOnly size={48} />
      </div>

      <div ref={switcherWrapRef} className="home-project-switcher-wrap">
        {activeProject ? (
          <>
            <button
              type="button"
              className={`home-project-switcher-btn ${menuOpen ? "open" : ""}`}
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              title={activeProject.rootDir}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <FolderOpen size={15} className="home-project-switcher-icon" />
              <span className="home-project-switcher-label">{activeProject.name}</span>
              <ChevronDown
                size={14}
                className={`home-project-switcher-caret ${menuOpen ? "open" : ""}`}
              />
            </button>

            {menuOpen && (
              <div className="home-project-popover" role="listbox" aria-label="切换被测项目">
                <div className="home-project-popover-list">
                  {projects.map((proj) => {
                    const isCurrent = proj.id === activeProject.id;
                    return (
                      <button
                        key={proj.id}
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        className={`home-project-option ${isCurrent ? "active" : ""}`}
                        title={proj.rootDir}
                        onClick={() => {
                          setMenuOpen(false);
                          if (!isCurrent) {
                            onSelectProject(proj.id);
                          }
                        }}
                      >
                        <span className="home-project-option-main">
                          <FolderOpen size={13.5} className="home-project-option-icon" />
                          <span className="home-project-option-name">{proj.name}</span>
                        </span>
                        {isCurrent && <Check size={13.5} className="home-project-option-check" />}
                      </button>
                    );
                  })}
                </div>

                <div className="project-menu-divider" />

                <button
                  type="button"
                  className="home-project-option bind-new"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenBindModal(undefined);
                  }}
                >
                  <span className="home-project-option-main">
                    <Plus size={13.5} className="home-project-option-icon" />
                    <span>绑定新被测项目目录…</span>
                  </span>
                </button>
              </div>
            )}
          </>
        ) : (
          <button
            type="button"
            className="home-project-switcher-btn unbound"
            onClick={() => onOpenBindModal(undefined)}
          >
            <FolderOpen size={15} className="home-project-switcher-icon" />
            <span className="home-project-switcher-label">+ 绑定被测项目目录</span>
          </button>
        )}
      </div>

      {activeProject && (
        <button
          type="button"
          className="home-project-urls-pill"
          title="点击编辑被测项目路径与前后端 URL"
          onClick={() => onOpenBindModal(activeProject)}
        >
          <span>UI {formatCompactUrl(activeProject.frontendUrl)}</span>
          <span className="home-project-urls-dot" aria-hidden="true">
            ·
          </span>
          <span>API {formatCompactUrl(activeProject.apiBaseUrl)}</span>
          <span className="home-project-urls-dot" aria-hidden="true">
            ·
          </span>
          <Pencil size={11} className="home-project-urls-edit-icon" />
        </button>
      )}
    </div>
  );
};
