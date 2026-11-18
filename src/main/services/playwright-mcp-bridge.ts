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
 * Builds the stdio configuration for `@playwright/mcp` sharing the project's
 * isolated right-drawer controlled browser over `--cdp-endpoint`.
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
  projectId: string;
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

    // Lazy startup + hot-reconnect safety (after MAX_PROJECT_BROWSERS idle eviction
    // or preferredBrowserChannel switch): ensure project's isolated browser is up
    // and `@playwright/mcp` tools are connected before the LLM turn starts.
    pi.on("before_agent_start", async () => {
      try {
        const state = await options.browserHub.ensureStarted(options.projectId);
        if (state.cdpEndpoint && state.cdpEndpoint !== registeredEndpoint) {
          registeredEndpoint = state.cdpEndpoint;
          pi.registerMcpServer(
            "playwright",
            buildPlaywrightMcpServerConfig({
              cdpEndpoint: registeredEndpoint,
              projectWorkspaceDir: options.projectWorkspaceDir,
            })
          );
          const deadline = Date.now() + 10_000;
          while (Date.now() < deadline) {
            if (pi.getAllTools().some((t) => t.name === "mcp__playwright__browser_navigate")) {
              break;
            }
            await new Promise((r) => setTimeout(r, 60));
          }
        }
      } catch {
        // Graceful degradation on headless environments without any browser installed
      }
    });
  };

  const mcpRuntimeExtension = createMcpExtension({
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
