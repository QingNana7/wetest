import React, { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  MessageSquare,
  Moon,
  PanelLeftClose,
  Pencil,
  Plus,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import type { ProjectProfile, SessionSummary } from "../../shared/ipc-types.js";
import { BrandLogo } from "./BrandLogo.js";

interface SidebarLeftProps {
  isMac: boolean;
  projects: ProjectProfile[];
  activeProject: ProjectProfile | null;
  sessionsByProject: Record<string, SessionSummary[]>;
  activeSessionFile: string | null;
  activeModelLabel: string;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onCollapseSidebar: () => void;
  onOpenBindModal: (editProject?: ProjectProfile) => void;
  onSelectProject: (projectId: string) => void;
  onCreateSession: () => void;
  onSwitchSession: (projectId: string, sessionFile: string) => void;
  onRenameSession: (projectId: string, sessionFile: string, title: string) => void;
  onDeleteSession: (projectId: string, sessionFile: string) => void;
  onOpenModelSettings: () => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  projectId: string;
  session: SessionSummary;
}

export const SidebarLeft: React.FC<SidebarLeftProps> = ({
  isMac,
  projects,
  activeProject,
  sessionsByProject,
  activeSessionFile,
  activeModelLabel,
  theme,
  onToggleTheme,
  onCollapseSidebar,
  onOpenBindModal,
  onSelectProject,
  onCreateSession,
  onSwitchSession,
  onRenameSession,
  onDeleteSession,
  onOpenModelSettings,
}) => {
  const [editingFile, setEditingFile] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [ctxMenu]);

  const groupsToRender =
    projects.length > 0
      ? projects.map((p) => ({
          projectId: p.id,
          label: p.name,
          sessions: sessionsByProject[p.id] ?? [],
        }))
      : [
          {
            projectId: "_unbound",
            label: "未绑定项目会话",
            sessions: sessionsByProject._unbound ?? [],
          },
        ];

  return (
    <>
      <div className={`sidebar-header drag ${isMac ? "mac-inset" : ""}`}>
        <BrandLogo />
        <div className="no-drag" style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <button
            type="button"
            className="icon-btn"
            title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
            onClick={onToggleTheme}
          >
            {theme === "dark" ? <Sun size={14.5} /> : <Moon size={14.5} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            title="收起左侧栏 (Cmd/Ctrl+B)"
            onClick={onCollapseSidebar}
          >
            <PanelLeftClose size={14.5} />
          </button>
        </div>
      </div>

      {/* 顶部当前绑定项目工作区卡片 */}
      <div className="project-card-section">
        {activeProject ? (
          <div className="project-card">
            <div className="project-card-top">
              <FolderOpen size={13.5} />
              <select
                className="project-select"
                value={activeProject.id}
                onChange={(e) => {
                  if (e.target.value === "__new__") {
                    onOpenBindModal(undefined);
                  } else {
                    onSelectProject(e.target.value);
                  }
                }}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="__new__">+ 绑定其他被测项目…</option>
              </select>
              <button
                type="button"
                className="icon-btn"
                title="编辑项目路径与运行 URL"
                onClick={() => onOpenBindModal(activeProject)}
              >
                <Pencil size={12} />
              </button>
            </div>
            <div className="project-meta-path" title={activeProject.rootDir}>
              {activeProject.rootDir}
            </div>
            <div className="project-urls-row">
              <span className="badge-pill pass">只读保护</span>
              {activeProject.frontendUrl && (
                <span className="badge-pill" title={activeProject.frontendUrl}>
                  UI: {activeProject.frontendUrl.replace(/^https?:\/\//, "")}
                </span>
              )}
              {activeProject.apiBaseUrl && (
                <span className="badge-pill" title={activeProject.apiBaseUrl}>
                  API: {activeProject.apiBaseUrl.replace(/^https?:\/\//, "")}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="project-card">
            <div className="form-hint">尚未绑定被测项目根目录</div>
            <button
              type="button"
              className="btn-primary"
              style={{ justifyContent: "center", width: "100%" }}
              onClick={() => onOpenBindModal(undefined)}
            >
              <FolderOpen size={13.5} /> 绑定被测项目目录
            </button>
          </div>
        )}
      </div>

      <button type="button" className="new-session-btn" onClick={onCreateSession}>
        <Plus size={14.5} /> 新建测试会话
      </button>

      {/* 按项目分组的会话列表 + ProjectRunIndicator 呼吸灯 */}
      <div className="sidebar-threads-scroll">
        {groupsToRender.map((group) => {
          const isGroupCollapsed = Boolean(collapsedGroups[group.projectId]);
          const hasRunningInProject = group.sessions.some((s) => s.isStreaming);

          return (
            <div key={group.projectId} className="project-thread-group">
              <div
                className="project-group-header"
                onClick={() =>
                  setCollapsedGroups((prev) => ({
                    ...prev,
                    [group.projectId]: !prev[group.projectId],
                  }))
                }
              >
                <span style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                  {isGroupCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {group.label} ({group.sessions.length})
                  </span>
                </span>
                {hasRunningInProject && (
                  <span className="pulse-dot" title="该项目下有测试会话正在后台运行" />
                )}
              </div>

              {!isGroupCollapsed &&
                group.sessions.map((s) => {
                  const isActive = s.filePath === activeSessionFile;
                  const isEditing = editingFile === s.filePath;

                  return (
                    <div
                      key={s.filePath}
                      className={`session-item ${isActive ? "active" : ""}`}
                      onClick={() => {
                        if (!isEditing) onSwitchSession(group.projectId, s.filePath);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setCtxMenu({
                          x: e.clientX,
                          y: e.clientY,
                          projectId: group.projectId,
                          session: s,
                        });
                      }}
                    >
                      <MessageSquare size={13} style={{ flexShrink: 0, opacity: 0.72 }} />
                      {isEditing ? (
                        <input
                          className="form-input"
                          style={{ height: 24, fontSize: 12, flex: 1 }}
                          autoFocus
                          value={draftTitle}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              if (draftTitle.trim()) {
                                onRenameSession(group.projectId, s.filePath, draftTitle.trim());
                              }
                              setEditingFile(null);
                            } else if (e.key === "Escape") {
                              setEditingFile(null);
                            }
                          }}
                          onBlur={() => {
                            if (draftTitle.trim()) {
                              onRenameSession(group.projectId, s.filePath, draftTitle.trim());
                            }
                            setEditingFile(null);
                          }}
                        />
                      ) : (
                        <div className="session-item-title" title={`${s.title}（右键重命名/删除）`}>
                          {s.title}
                        </div>
                      )}

                      {s.isStreaming && <span className="pulse-dot" title="流式运行中" />}
                    </div>
                  );
                })}
            </div>
          );
        })}
      </div>

      {/* 底部模型与生态配置栏 */}
      <div className="sidebar-footer">
        <button
          type="button"
          className="btn-secondary"
          style={{ flex: 1, justifyContent: "space-between", overflow: "hidden" }}
          onClick={onOpenModelSettings}
          title="打开模型厂商、API Key 与社区 Skill 设置"
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontSize: 11.5,
            }}
          >
            {activeModelLabel}
          </span>
          <Settings size={13} style={{ flexShrink: 0 }} />
        </button>
      </div>

      {/* 右键会话菜单 */}
      {ctxMenu && (
        <div
          className="context-menu-floating"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              setDraftTitle(ctxMenu.session.title);
              setEditingFile(ctxMenu.session.filePath);
              setCtxMenu(null);
            }}
          >
            <Pencil size={13} /> 重命名会话
          </button>
          <button
            type="button"
            className="context-menu-item danger"
            onClick={() => {
              const { projectId, session } = ctxMenu;
              setCtxMenu(null);
              onDeleteSession(projectId, session.filePath);
            }}
          >
            <Trash2 size={13} /> 删除该会话
          </button>
        </div>
      )}
    </>
  );
};
