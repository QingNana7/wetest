import React, { useEffect, useState } from "react";

interface AppShellProps {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  onResizeSidebar: (width: number) => void;
  onToggleSidebar: () => void;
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
    const startW = sidebarWidth;

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(220, Math.min(360, startW + (ev.clientX - startX)));
      onResizeSidebar(next);
    };

    const onUp = () => {
      setResizingSidebar(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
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
            title="拖拽调整左侧栏宽度"
          />
        )}
      </div>

      {center}
      {rightDrawer}
      {overlays}
    </div>
  );
};
