export type UiThemeMode = "dark" | "light";

/**
 * 全仓唯一品牌、持久化目录与首帧主题配置源。
 * 参赛定制分支定名为 `WeTest`，底层 `storageDirName` 独立隔离为 `"wetest"` 并默认启用清爽蓝白浅色主题。
 */
export const BRAND_CONFIG = {
  productName: "WeTest",
  storageDirName: "wetest",
  defaultTheme: "light" as const,
  launchBgDark: "#111827",
  launchBgLight: "#ffffff",
  themeStorageKey: "wetest.ui.theme",
} as const;

export const THEME_STORAGE_KEY = BRAND_CONFIG.themeStorageKey;
