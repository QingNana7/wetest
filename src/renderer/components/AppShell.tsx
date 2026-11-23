import React, { useEffect, useState } from "react";

export const DEFAULT_SIDEBAR_WIDTH = 256;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 360;
const AUTO_COLLAPSE_THRESHOLD = 160;

interface AppShellProps {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  onResizeSidebar: (width: number) => void;
  onToggleSidebar: () => void;
  onCollapseSidebar?: () => void;
  onToggleDrawer: () => void;
  sidebar: React.ReactNode;
  center: React.ReactNode;
  rightDrawer: React.ReactNode;
  overlays?: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  sidebarCollapsed,
  sidebarWidth,
  onResizeSidebar,
  onToggleSidebar,
  onCollapseSidebar,
  onToggleDrawer,
  sidebar,
  center,
  rightDrawer,
  overlays,
}) => {
  const [resizingSidebar, setResizingSidebar] = useState(false);

  // Global workbench shortcuts: Cmd/Ctrl+B toggles left sidebar, Cmd/Ctrl+J toggles right WorkPanel
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        onToggleSidebar();
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        onToggleDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onToggleSidebar, onToggleDrawer]);

  const startResizeSidebar = (e: React.MouseEvent) => {
    e.preventDefault();
    setResizingSidebar(true);
    const startX = e.clientX;
    const startW = Math.max(MIN_SIDEBAR_WIDTH, sidebarWidth);
    let collapsedDuringDrag = false;

    const cleanup = () => {
      setResizingSidebar(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    const onMove = (ev: MouseEvent) => {
      if (collapsedDuringDrag) return;
      const rawWidth = startW + (ev.clientX - startX);
      if (rawWidth < AUTO_COLLAPSE_THRESHOLD) {
        collapsedDuringDrag = true;
        if (sidebarWidth < MIN_SIDEBAR_WIDTH) {
          onResizeSidebar(Math.max(MIN_SIDEBAR_WIDTH, DEFAULT_SIDEBAR_WIDTH));
        }
        cleanup();
        if (onCollapseSidebar) {
          onCollapseSidebar();
        } else {
          onToggleSidebar();
        }
        return;
      }
      const next = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, rawWidth));
      onResizeSidebar(next);
    };

    const onUp = () => {
      cleanup();
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <div className="app-shell">
      <div
        className={`sidebar-container ${sidebarCollapsed ? "collapsed" : ""} ${
          resizingSidebar ? "resizing" : ""
        }`}
        style={{ width: sidebarWidth, minWidth: sidebarWidth }}
      >
        {sidebar}
        {!sidebarCollapsed && (
          <div
            className="sidebar-resize-handle"
            onMouseDown={startResizeSidebar}
            onDoubleClick={() => onResizeSidebar(DEFAULT_SIDEBAR_WIDTH)}
            title={`拖拽调整左侧栏宽度（双击重置为 ${DEFAULT_SIDEBAR_WIDTH}px，拖窄自动收起）`}
          />
        )}
      </div>

      {center}
      {rightDrawer}
      {overlays}
    </div>
  );
};
