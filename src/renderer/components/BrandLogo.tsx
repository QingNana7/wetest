import React, { useEffect, useState } from "react";
import { BRAND_CONFIG } from "../../shared/brand-config.js";
import logoDarkUrl from "../assets/logo-dark.svg";
import logoLightUrl from "../assets/logo-light.svg";

export interface BrandLogoProps {
  title?: string;
  iconOnly?: boolean;
  size?: number;
}

/**
 * BrandLogo — 监听 html[data-theme] 自动切换深浅色品牌图标资源，并同步窗口文档标题。
 * 支持默认侧栏顶栏（24px + 文字）与空态纯图形标（iconOnly + 自定义尺寸）复用。
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  title = BRAND_CONFIG.productName,
  iconOnly = false,
  size,
}) => {
  const [isLight, setIsLight] = useState(
    () => document.documentElement.getAttribute("data-theme") === "light"
  );

  useEffect(() => {
    if (title) {
      document.title = title;
    }
  }, [title]);

  useEffect(() => {
    const root = document.documentElement;
    const syncTheme = () => {
      setIsLight(root.getAttribute("data-theme") === "light");
    };
    syncTheme();

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "attributes" && m.attributeName === "data-theme") {
          syncTheme();
        }
      }
    });

    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  const imgStyle: React.CSSProperties | undefined =
    size !== undefined
      ? {
          width: `${size}px`,
          height: `${size}px`,
          ...(size > 24 ? { borderRadius: "var(--radius-md)" } : {}),
        }
      : undefined;

  return (
    <div className={iconOnly ? "brand-logo-wrap icon-only" : "brand-logo-wrap"}>
      <img
        className="brand-logo-img"
        src={isLight ? logoLightUrl : logoDarkUrl}
        alt={title}
        style={imgStyle}
        draggable={false}
      />
      {!iconOnly && <span className="brand-logo-text">{title}</span>}
    </div>
  );
};
