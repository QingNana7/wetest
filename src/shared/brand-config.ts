export type UiThemeMode = "dark" | "light";

/**
 * 全仓唯一品牌、持久化目录与首帧主题配置源。
 * 开源主线定名为 `PiScope`，底层 `storageDirName` 保持 `"pi-qa-harness"` 以无缝继承存量工作区；
 * 派生定制分支仅需修改本文件及对应图标/色阶资源即可完成一键换肤。
 */
export const BRAND_CONFIG = {
  productName: "PiScope",
  storageDirName: "pi-qa-harness",
  defaultTheme: "dark" as const,
  launchBgDark: "#181818",
  launchBgLight: "#ffffff",
  themeStorageKey: "piscope.ui.theme",
} as const;

export const THEME_STORAGE_KEY = BRAND_CONFIG.themeStorageKey;
