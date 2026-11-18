import fs from "node:fs";
import path from "node:path";
import {
  createMcpExtension,
  type ExtensionAPI,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { resolvePlaywrightMcpCliPath } from "../subprocess-env.js";
import type { BrowserCdpHub } from "./browser-cdp-hub.js";

export interface PlaywrightMcpConfigParams {
  cdpEndpoint: string;
  projectWorkspaceDir: string;
}

/**
 * Builds the stdio configuration for `@playwright/mcp` sharing the right-drawer
 * controlled browser over `--cdp-endpoint`.
 *
 * Security & Electron invariants:
 * 1. Spawns via `process.execPath` with `{ ELECTRON_RUN_AS_NODE: "1" }` so packaged
 *    Windows `.exe` / macOS `.app` never require system Node.js or pop blank windows.
 * 2. Never spreads full `process.env` into `env` (Pi MCP expands `!cmd` / `${VAR}` values).
 * 3. Directs `--output-dir` and `cwd` into `qa-workspace/projects/<slug>` so auto-named
 *    screenshots never pollute the 100% read-only bound target project directory.
 * 4. Sets `exposure: "direct"` while hiding `browser_run_code_unsafe` / `browser_run_code`
 *    to prevent arbitrary server-side JS execution from bypassing `path-secret-guard.ts`.
 */
export function buildPlaywrightMcpServerConfig(params: PlaywrightMcpConfigParams) {
  const mcpArtifactsDir = path.join(
    params.projectWorkspaceDir,
    "evidence",
    "mcp-artifacts"
  );
  fs.mkdirSync(mcpArtifactsDir, { recursive: true });

  const cliPath = resolvePlaywrightMcpCliPath();

  return {
    command: process.execPath,
    args: [
      cliPath,
      "--cdp-endpoint",
      params.cdpEndpoint,
      "--output-dir",
      mcpArtifactsDir,
    ],
    cwd: params.projectWorkspaceDir,
    env: {
      ELECTRON_RUN_AS_NODE: "1",
    },
    exposure: "direct" as const,
    toolExposure: {
      browser_run_code_unsafe: "hidden" as const,
      browser_run_code: "hidden" as const,
    },
    description:
      "Playwright MCP browser automation sharing the right-drawer live controlled browser",
    timeout: 60,
  };
}

export interface PlaywrightMcpBridgeOptions {
  agentHomeDir: string;
  projectWorkspaceDir: string;
  initialCdpEndpoint?: string;
  browserHub: BrowserCdpHub;
}

export function createPlaywrightMcpExtensionFactories(
  options: PlaywrightMcpBridgeOptions
): ExtensionFactory[] {
  let registeredEndpoint = options.initialCdpEndpoint;

  const registerBridgeExtension: ExtensionFactory = (pi: ExtensionAPI) => {
    if (registeredEndpoint) {
      pi.registerMcpServer(
        "playwright",
        buildPlaywrightMcpServerConfig({
          cdpEndpoint: registeredEndpoint,
          projectWorkspaceDir: options.projectWorkspaceDir,
        })
      );
    }

    // Hot-reconnect safety: if controlled browser restarted onto a new ephemeral CDP port,
    // re-register before the next turn so `@playwright/mcp` follows seamlessly.
    pi.on("before_agent_start", async () => {
      try {
        const state = await options.browserHub.ensureStarted();
        if (state.cdpEndpoint && state.cdpEndpoint !== registeredEndpoint) {
          registeredEndpoint = state.cdpEndpoint;
          pi.registerMcpServer(
            "playwright",
            buildPlaywrightMcpServerConfig({
              cdpEndpoint: registeredEndpoint,
              projectWorkspaceDir: options.projectWorkspaceDir,
            })
          );
        }
      } catch {
        // Graceful degradation on headless environments without any browser installed
      }
    });
  };

  const mcpRuntimeExtension = createMcpExtension({
    // Isolate strictly from user's global `~/.pi/agent/mcp.json` and untrusted SUT `.pi/mcp.json`
    loadConfig: () => ({
      servers: [],
      errors: [],
      autoEnableCodemode: false,
    }),
    logPath: path.join(options.agentHomeDir, "mcp.log"),
    startupWaitMs: 15_000,
  });

  return [registerBridgeExtension, mcpRuntimeExtension];
}
