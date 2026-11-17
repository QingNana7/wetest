/// <reference types="vite/client" />
import type { QaDesktopApi } from "../shared/ipc-types.js";

declare global {
  interface Window {
    qaDesktop: QaDesktopApi;
  }
}

export {};
