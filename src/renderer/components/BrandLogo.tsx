import React, { useEffect, useState } from "react";
import logoDarkUrl from "../assets/logo-dark.svg";
import logoLightUrl from "../assets/logo-light.svg";

/**
 * BrandLogo — 监听 html[data-theme] 自动切换深浅色品牌图标资源。
 * 后期参考目标项目替换 Logo 时，只需替换 assets/logo-dark.* 与 assets/logo-light.*。
 */
export const BrandLogo: React.FC<{ title?: string }> = ({ title = "Pi QA Harness" }) => {
  const [isLight, setIsLight] = useState(
    () => document.documentElement.getAttribute("data-theme") === "light"
  );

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

  return (
    <div className="brand-logo-wrap">
      <img
        className="brand-logo-img"
        src={isLight ? logoLightUrl : logoDarkUrl}
        alt={title}
        draggable={false}
      />
      <span className="brand-logo-text">{title}</span>
    </div>
  );
};
