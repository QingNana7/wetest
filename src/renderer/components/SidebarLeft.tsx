import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  MoreHorizontal,
  Moon,
  PanelLeftClose,
  Pencil,
  Plus,
  Settings,
  Sun,
  Trash2,
  Unlink,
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
  appVersion: string;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onCollapseSidebar: () => void;
  onOpenBindModal: (editProject?: ProjectProfile) => void;
  onRequestUnbindProject: (project: ProjectProfile) => void;
  onSelectProject: (projectId: string) => void;
  onCreateSession: (targetProjectId?: string) => void;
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

interface ProjectMenuState {
  project: ProjectProfile;
  anchorRect: { top: number; bottom: number; left: number; right: number };
  left: number;
  top: number;
}

export const SidebarLeft: React.FC<SidebarLeftProps> = ({
  isMac,
  projects,
  activeProject,
  sessionsByProject,
  activeSessionFile,
  activeModelLabel,
  appVersion,
  theme,
  onToggleTheme,
  onCollapseSidebar,
  onOpenBindModal,
  onRequestUnbindProject,
  onSelectProject,
  onCreateSession,
  onSwitchSession,
  onRenameSession,
  onDeleteSession,
  onOpenModelSettings,
}) => {
  const [editingSession, setEditingSession] = useState<{
    projectId: string;
    filePath: string;
    originalTitle: string;
  } | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameCommitLockRef = useRef(false);

  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [armedDeleteFile, setArmedDeleteFile] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [projectMenu, setProjectMenu] = useState<ProjectMenuState | null>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);

  // Focus & select inline session rename input when activated
  useEffect(() => {
    if (editingSession && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingSession]);

  // Auto-disarm two-click delete after 3500ms, outside click, or Escape
  useEffect(() => {
    if (!armedDeleteFile) return;
    const timer = window.setTimeout(() => {
      setArmedDeleteFile(null);
    }, 3500);
    const onWindowClick = () => setArmedDeleteFile(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setArmedDeleteFile(null);
      }
    };
    window.addEventListener("click", onWindowClick);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("click", onWindowClick);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [armedDeleteFile]);

  // Dismiss session right-click context menu on outside click, Escape, or resize
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setCtxMenu(null);
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [ctxMenu]);

  // Clamp session context menu inside viewport
  useLayoutEffect(() => {
    if (!ctxMenu || !ctxMenuRef.current) return;
    const rect = ctxMenuRef.current.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    const clampedX = Math.max(8, Math.min(ctxMenu.x, maxLeft));
    const clampedY = Math.max(8, Math.min(ctxMenu.y, maxTop));
    if (clampedX !== ctxMenu.x || clampedY !== ctxMenu.y) {
      setCtxMenu((prev) => (prev ? { ...prev, x: clampedX, y: clampedY } : null));
    }
  }, [ctxMenu]);

  // Dismiss fixed project menu on outside click, Escape, or window resize
  useEffect(() => {
    if (!projectMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (projectMenuRef.current && projectMenuRef.current.contains(e.target as Node)) {
        return;
      }
      setProjectMenu(null);
    };
    const onResize = () => setProjectMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setProjectMenu(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [projectMenu]);

  // Viewport-safe clamping for fixed project menu popover
  useLayoutEffect(() => {
    if (!projectMenu || !projectMenuRef.current) return;
    const popRect = projectMenuRef.current.getBoundingClientRect();
    const margin = 8;
    const nextLeft = Math.max(
      margin,
      Math.min(projectMenu.anchorRect.left, window.innerWidth - popRect.width - margin)
    );
    let nextTop = projectMenu.anchorRect.bottom + 4;
    if (nextTop + popRect.height > window.innerHeight - margin) {
      nextTop = Math.max(margin, projectMenu.anchorRect.top - popRect.height - 4);
    }
    if (nextLeft !== projectMenu.left || nextTop !== projectMenu.top) {
      setProjectMenu((prev) => (prev ? { ...prev, left: nextLeft, top: nextTop } : null));
    }
  }, [projectMenu]);

  const toggleGroupCollapse = (groupId: string) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  };

  const beginSessionRename = (projectId: string, session: SessionSummary) => {
    setArmedDeleteFile(null);
    renameCommitLockRef.current = false;
    setDraftTitle(session.title);
    setEditingSession({
      projectId,
      filePath: session.filePath,
      originalTitle: session.title,
    });
  };

  const cancelSessionRename = () => {
    renameCommitLockRef.current = true;
    setEditingSession(null);
    setDraftTitle("");
  };

  const commitSessionRename = () => {
    if (renameCommitLockRef.current) return;
    renameCommitLockRef.current = true;
    const target = editingSession;
    const trimmed = draftTitle.trim();
    setEditingSession(null);
    if (!target || !trimmed || trimmed === target.originalTitle) {
      return;
    }
    onRenameSession(target.projectId, target.filePath, trimmed);
  };

  const openOrToggleProjectMenu = (project: ProjectProfile, btnEl: HTMLButtonElement) => {
    setCtxMenu(null);
    setArmedDeleteFile(null);
    if (projectMenu?.project.id === project.id) {
      setProjectMenu(null);
      return;
    }
    const r = btnEl.getBoundingClientRect();
    setProjectMenu({
      project,
      anchorRect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
      left: Math.max(8, r.left),
      top: r.bottom + 4,
    });
  };

  const groupsToRender: Array<{
    projectId: string;
    project: ProjectProfile | null;
    label: string;
    sessions: SessionSummary[];
  }> =
    projects.length > 0
      ? projects.map((p) => ({
          projectId: p.id,
          project: p,
          label: p.name,
          sessions: sessionsByProject[p.id] ?? [],
        }))
      : [
          {
            projectId: "_unbound",
            project: null,
            label: "临时会话",
            sessions: sessionsByProject._unbound ?? [],
          },
        ];

  const cleanVersion = (appVersion || "0.4.0").replace(/^v/i, "");

  return (
    <>
      <div className={`sidebar-header drag ${isMac ? "mac-inset" : ""}`}>
        <BrandLogo />
        <div className="no-drag">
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

      {/* PROJECTS [+] 紧凑分组栏头 */}
      <div className="sidebar-section-bar">
        <span className="sidebar-section-label">PROJECTS</span>
        <button
          type="button"
          className="sidebar-mini-icon-btn"
          title="绑定新被测项目目录"
          onClick={() => onOpenBindModal(undefined)}
        >
          <Plus size={14} />
        </button>
      </div>

      {/* 按项目分组的可折叠目录树与极简会话列表 */}
      <div
        className="sidebar-threads-scroll"
        onScroll={() => {
          if (projectMenu) setProjectMenu(null);
          if (ctxMenu) setCtxMenu(null);
        }}
      >
        {projects.length === 0 && (
          <div className="sidebar-empty-projects">
            <button
              type="button"
              className="sidebar-empty-action-btn primary"
              onClick={() => onOpenBindModal(undefined)}
            >
              <FolderOpen size={13} />
              <span>+ 绑定被测项目目录</span>
            </button>
            <button
              type="button"
              className="sidebar-empty-action-btn"
              onClick={() => onCreateSession("_unbound")}
            >
              <Plus size={13} />
              <span>+ 新建临时会话</span>
            </button>
          </div>
        )}

        {groupsToRender.map((group) => {
          const isGroupCollapsed = Boolean(collapsedGroups[group.projectId]);
          const hasRunningInProject = group.sessions.some((s) => s.isStreaming);
          const proj = group.project;
          const isActiveProjectGroup = Boolean(proj && proj.id === activeProject?.id);
          const isMenuOpenForProj = Boolean(proj && projectMenu?.project.id === proj.id);

          return (
            <div key={group.projectId} className="project-thread-group">
              {proj ? (
                <div
                  className={`project-tree-header ${isActiveProjectGroup ? "active" : ""} ${
                    isMenuOpenForProj ? "menu-open" : ""
                  }`}
                  title={`${proj.name}\n${proj.rootDir}`}
                  onClick={() => {
                    if (proj.id !== activeProject?.id) {
                      setCollapsedGroups((prev) => ({ ...prev, [proj.id]: false }));
                      onSelectProject(proj.id);
                    } else {
                      toggleGroupCollapse(proj.id);
                    }
                  }}
                >
                  <div className="project-tree-main">
                    <span
                      className="project-tree-chevron"
                      role="button"
                      tabIndex={-1}
                      aria-label={isGroupCollapsed ? "展开项目会话" : "折叠项目会话"}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleGroupCollapse(proj.id);
                      }}
                    >
                      {isGroupCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    </span>
                    <FolderOpen size={13.5} className="project-tree-folder-icon" />
                    <span className="project-tree-name">{proj.name}</span>
                    {hasRunningInProject && (
                      <span className="pulse-dot" title="该项目下有测试会话正在后台运行" />
                    )}
                  </div>

                  <div className="project-tree-actions">
                    <button
                      type="button"
                      className="sidebar-row-action-btn"
                      title="在该项目下新建测试会话"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCollapsedGroups((prev) => ({ ...prev, [proj.id]: false }));
                        onCreateSession(proj.id);
                      }}
                    >
                      <Plus size={13.5} />
                    </button>
                    <button
                      type="button"
                      className={`sidebar-row-action-btn ${isMenuOpenForProj ? "active" : ""}`}
                      title="项目详情与操作"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        openOrToggleProjectMenu(proj, e.currentTarget);
                      }}
                    >
                      <MoreHorizontal size={14} />
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  className="project-group-header"
                  onClick={() => toggleGroupCollapse(group.projectId)}
                >
                  <span className="project-tree-main">
                    {isGroupCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <span className="project-tree-name">{group.label}</span>
                  </span>
                  {hasRunningInProject && (
                    <span className="pulse-dot" title="有测试会话正在后台运行" />
                  )}
                </div>
              )}

              {!isGroupCollapsed && (
                <div className={proj ? "project-sessions-list" : "unbound-sessions-list"}>
                  {proj && group.sessions.length === 0 ? (
                    <button
                      type="button"
                      className="project-empty-session-hint"
                      onClick={() => onCreateSession(proj.id)}
                    >
                      + 新建测试会话
                    </button>
                  ) : (
                    group.sessions.map((s) => {
                      const isActive = s.filePath === activeSessionFile;
                      const isEditing = editingSession?.filePath === s.filePath;
                      const isArmedDelete = armedDeleteFile === s.filePath;

                      return (
                        <div
                          key={s.filePath}
                          className={`session-item ${proj ? "indented" : ""} ${
                            isActive ? "active" : ""
                          } ${isArmedDelete ? "armed-delete" : ""}`}
                          onMouseLeave={() => {
                            if (isArmedDelete) {
                              setArmedDeleteFile(null);
                            }
                          }}
                          onClick={() => {
                            if (!isEditing) {
                              onSwitchSession(group.projectId, s.filePath);
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setProjectMenu(null);
                            setArmedDeleteFile(null);
                            setCtxMenu({
                              x: e.clientX,
                              y: e.clientY,
                              projectId: group.projectId,
                              session: s,
                            });
                          }}
                        >
                          {isEditing ? (
                            <input
                              ref={renameInputRef}
                              type="text"
                              className="session-inline-rename-input"
                              value={draftTitle}
                              aria-label="重命名会话"
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setDraftTitle(e.target.value)}
                              onBlur={() => commitSessionRename()}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) {
                                  return;
                                }
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  commitSessionRename();
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  cancelSessionRename();
                                }
                              }}
                            />
                          ) : (
                            <>
                              <div className="session-item-title" title={s.title}>
                                {s.title}
                              </div>

                              {s.isStreaming && !isArmedDelete && (
                                <span className="pulse-dot session-pulse" title="流式运行中" />
                              )}

                              <div
                                className={`session-item-actions ${
                                  isArmedDelete ? "always-visible" : ""
                                }`}
                              >
                                {isArmedDelete ? (
                                  <button
                                    type="button"
                                    className="session-delete-confirm-btn"
                                    title="再次点击确认删除该会话"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setArmedDeleteFile(null);
                                      onDeleteSession(group.projectId, s.filePath);
                                    }}
                                  >
                                    确认?
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="sidebar-row-action-btn"
                                      title="重命名会话"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        beginSessionRename(group.projectId, s);
                                      }}
                                    >
                                      <Pencil size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      className="sidebar-row-action-btn danger"
                                      title="删除会话"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setArmedDeleteFile(s.filePath);
                                      }}
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  </>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 极简底栏：左侧 [设置 + ☀/☾]，右侧版本号徽章 */}
      <div className="sidebar-footer">
        <div className="sidebar-footer-left">
          <button
            type="button"
            className="sidebar-footer-settings-btn"
            onClick={onOpenModelSettings}
            title={`模型服务与生态设置（当前模型：${activeModelLabel}）`}
          >
            <Settings size={13.5} />
            <span>设置</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
            onClick={onToggleTheme}
          >
            {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
        <span className="sidebar-version-badge" title={`当前版本 v${cleanVersion}`}>
          v{cleanVersion}
        </span>
      </div>

      {/* position: fixed 项目详情与操作浮层菜单 */}
      {projectMenu && (
        <div
          ref={projectMenuRef}
          className="project-menu-popover"
          style={{ left: projectMenu.left, top: projectMenu.top }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="project-menu-meta">
            <div className="project-menu-title">{projectMenu.project.name}</div>
            <div className="project-menu-path" title={projectMenu.project.rootDir}>
              {projectMenu.project.rootDir}
            </div>
            <div className="project-menu-urls">
              <div
                className="project-menu-url-line"
                title={projectMenu.project.frontendUrl || "未配置前端 URL"}
              >
                <span className="project-menu-url-key">UI</span>
                <span>
                  {projectMenu.project.frontendUrl
                    ? projectMenu.project.frontendUrl.replace(/^https?:\/\//, "")
                    : "未配置"}
                </span>
              </div>
              <div
                className="project-menu-url-line"
                title={projectMenu.project.apiBaseUrl || "未配置后端 API URL"}
              >
                <span className="project-menu-url-key">API</span>
                <span>
                  {projectMenu.project.apiBaseUrl
                    ? projectMenu.project.apiBaseUrl.replace(/^https?:\/\//, "")
                    : "未配置"}
                </span>
              </div>
            </div>
          </div>

          <div className="project-menu-divider" />

          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const target = projectMenu.project;
              setProjectMenu(null);
              onOpenBindModal(target);
            }}
          >
            <Pencil size={13} /> 编辑路径与 URL
          </button>
          <button
            type="button"
            className="context-menu-item danger"
            onClick={() => {
              const target = projectMenu.project;
              setProjectMenu(null);
              onRequestUnbindProject(target);
            }}
          >
            <Unlink size={13} /> 解绑移除项目…
          </button>
        </div>
      )}

      {/* 右键会话菜单 */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          className="context-menu-floating"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const { projectId, session } = ctxMenu;
              setCtxMenu(null);
              beginSessionRename(projectId, session);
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
