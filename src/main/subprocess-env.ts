import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const esmRequire = createRequire(import.meta.url);

let guiPathHydrated = false;

/**
 * Merges and deduplicates PATH segments across platforms:
 * - Splits by `;` on `win32` and `:` on POSIX;
 * - Strips surrounding whitespace, empty entries, and entries containing newlines;
 * - Preserves `primaryEntries` ahead of `secondaryEntries` so user toolchains
 *   (Homebrew / nvm / conda / cargo / go) shadow `/usr/bin` system stubs;
 * - Deduplicates case-insensitively on `win32` and exact-match on POSIX.
 */
export function mergeEnvPathEntries(
  primaryEntries: string[],
  secondaryEntries: string[],
  platform: NodeJS.Platform = process.platform
): string {
  const sep = platform === "win32" ? ";" : ":";
  const seen = new Set<string>();
  const merged: string[] = [];

  for (const rawGroup of [...primaryEntries, ...secondaryEntries]) {
    if (typeof rawGroup !== "string" || !rawGroup) {
      continue;
    }
    for (const part of rawGroup.split(sep)) {
      const trimmed = part.trim();
      if (!trimmed || trimmed.includes("\n") || trimmed.includes("\r")) {
        continue;
      }
      const dedupeKey = platform === "win32" ? trimmed.toLowerCase() : trimmed;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      merged.push(trimmed);
    }
  }

  return merged.join(sep);
}

function isExecutableAbsoluteFile(candidate: string | undefined): candidate is string {
  if (!candidate || !path.isAbsolute(candidate)) {
    return false;
  }
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) {
      return false;
    }
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Hydrates `process.env.PATH` when launched from macOS Finder / Linux desktop launchers
 * where GUI apps only inherit `/usr/bin:/bin:/usr/sbin:/sbin`.
 */
export function hydrateGuiProcessPath(options?: { forceRefresh?: boolean }): string {
  if (!options?.forceRefresh && guiPathHydrated) {
    return process.env.PATH ?? "";
  }

  if (process.platform === "win32") {
    guiPathHydrated = true;
    return process.env.PATH ?? process.env.Path ?? "";
  }

  const envShell = process.env.SHELL?.trim();
  const probeShell = isExecutableAbsoluteFile(envShell)
    ? envShell
    : isExecutableAbsoluteFile("/bin/zsh")
      ? "/bin/zsh"
      : isExecutableAbsoluteFile("/bin/bash")
        ? "/bin/bash"
        : null;

  const probeCmd = 'printf "__PI_QA_PATH_START__%s__PI_QA_PATH_END__" "$PATH"';
  const sentinelRe = /__PI_QA_PATH_START__([^\r\n]+?)__PI_QA_PATH_END__/;
  let probedDirs: string[] = [];

  if (probeShell) {
    for (const shellFlag of ["-ilc", "-lc"]) {
      try {
        const res = spawnSync(probeShell, [shellFlag, probeCmd], {
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
          timeout: 2500,
          env: {
            ...process.env,
            TERM: "dumb",
            DISABLE_AUTO_UPDATE: "true",
          },
        });
        const combinedOutput = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
        const match = sentinelRe.exec(combinedOutput);
        if (match?.[1]) {
          probedDirs = [match[1]];
          break;
        }
      } catch {
        // Ignore shell probe failures and fall back to next flag / static paths
      }
    }
  }

  const home = os.homedir();
  const fallbackCandidates = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    path.join(home, ".local/bin"),
    path.join(home, ".cargo/bin"),
    path.join(home, "go/bin"),
    path.join(home, ".volta/bin"),
    path.join(home, ".bun/bin"),
  ];
  const existingFallbackDirs = fallbackCandidates.filter((dir) => {
    try {
      return fs.existsSync(dir);
    } catch {
      return false;
    }
  });

  const currentPathDirs = process.env.PATH ? [process.env.PATH] : [];
  const merged = mergeEnvPathEntries(
    probedDirs,
    [...currentPathDirs, ...existingFallbackDirs],
    process.platform
  );

  process.env.PATH = merged;
  guiPathHydrated = true;
  return merged;
}

function toUnpackedAsarPath(rawPath: string): string {
  return rawPath.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
}

/**
 * Resolves the root of the application repository in development, or
 * process.resourcesPath when packaged by electron-builder.
 */
export function resolveRepoRoot(): string {
  // out/main/index.js -> repo root is ../..
  return path.resolve(__dirname, "..", "..");
}

export function resolveBundledSkillsDir(isPackaged: boolean): string {
  if (isPackaged && typeof process.resourcesPath === "string") {
    const packagedSkills = path.join(process.resourcesPath, "skills");
    if (fs.existsSync(packagedSkills)) {
      return packagedSkills;
    }
  }
  return path.join(resolveRepoRoot(), "skills");
}

export function resolveAppIconPngPath(isPackaged: boolean): string | undefined {
  if (isPackaged && typeof process.resourcesPath === "string") {
    const packagedIcon = path.join(process.resourcesPath, "icon.png");
    if (fs.existsSync(packagedIcon)) {
      return packagedIcon;
    }
  }
  const devIcon = path.join(resolveRepoRoot(), "build", "icon.png");
  if (fs.existsSync(devIcon)) {
    return devIcon;
  }
  return undefined;
}

/**
 * Resolves host `node_modules` directory, mapping `app.asar` to `app.asar.unpacked`
 * so external zero-`package.json` test suites can resolve `@playwright/test` and `vitest`.
 */
export function resolveHostNodeModulesDir(): string {
  const pkgJsonPath = esmRequire.resolve("playwright-core/package.json");
  const rawNodeModulesDir = path.dirname(path.dirname(pkgJsonPath));
  return toUnpackedAsarPath(rawNodeModulesDir);
}

/**
 * Resolves `@playwright/mcp` CLI entry script (`cli.js`), automatically mapping
 * `app.asar` to `app.asar.unpacked` when packaged by `electron-builder` so
 * `process.execPath` with `ELECTRON_RUN_AS_NODE=1` can execute it directly.
 */
export function resolvePlaywrightMcpCliPath(): string {
  const pkgJsonPath = esmRequire.resolve("@playwright/mcp/package.json");
  const rawCliPath = path.join(path.dirname(pkgJsonPath), "cli.js");
  return toUnpackedAsarPath(rawCliPath);
}

/**
 * Resolves `@playwright/test` CLI entry script (`cli.js`) with `app.asar.unpacked` mapping.
 */
export function resolvePlaywrightTestCliPath(): string {
  const pkgJsonPath = esmRequire.resolve("@playwright/test/package.json");
  const rawCliPath = path.join(path.dirname(pkgJsonPath), "cli.js");
  return toUnpackedAsarPath(rawCliPath);
}

/**
 * Resolves `vitest` CLI entry script (`vitest.mjs`) with `app.asar.unpacked` mapping.
 */
export function resolveVitestCliPath(): string {
  const pkgJsonPath = esmRequire.resolve("vitest/package.json");
  const rawCliPath = path.join(path.dirname(pkgJsonPath), "vitest.mjs");
  return toUnpackedAsarPath(rawCliPath);
}

/**
 * Resolves `vitest` ESM runtime entry (`dist/index.js`) with `app.asar.unpacked` mapping.
 */
export function resolveVitestEntryPath(): string {
  const pkgJsonPath = esmRequire.resolve("vitest/package.json");
  const rawEntryPath = path.join(path.dirname(pkgJsonPath), "dist", "index.js");
  return toUnpackedAsarPath(rawEntryPath);
}

/**
 * Mandatory Electron subprocess env helper:
 * When spawning Node CLI scripts (such as `@playwright/mcp` or Vitest/Playwright)
 * through `process.execPath` inside Electron, `ELECTRON_RUN_AS_NODE=1` prevents
 * Electron from accidentally opening blank GUI windows on Windows/macOS.
 */
export function buildNodeSubprocessEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    ELECTRON_RUN_AS_NODE: "1",
  };
}

/**
 * Mandatory cross-platform terminal env helper:
 * Injects `FORCE_COLOR=1` so Vitest/Playwright/CLI output retains rich ANSI colors
 * over child_process pipes without requiring C++ native PTY compilation.
 */
export function buildTerminalSubprocessEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    FORCE_COLOR: "1",
  };
}

/**
 * Cross-platform non-blocking subprocess tree termination helper:
 * - Windows: invokes `taskkill /PID <pid> /T /F` asynchronously;
 * - macOS / Linux: sends `SIGTERM` to the process group (`-pid`) / child, then
 *   escalates to `SIGKILL` if any member survives.
 */
export async function killSubprocessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid || !Number.isInteger(pid) || pid <= 0) {
    return;
  }

  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(done, 1500);
      try {
        const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
        killer.once("close", () => {
          clearTimeout(timer);
          done();
        });
        killer.once("error", () => {
          clearTimeout(timer);
          try {
            child.kill("SIGKILL");
          } catch {
            // Already exited
          }
          done();
        });
      } catch {
        clearTimeout(timer);
        try {
          child.kill("SIGKILL");
        } catch {
          // Already exited
        }
        done();
      }
    });
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }

  if (child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 200);
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  try {
    process.kill(-pid, 0);
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, 0);
      process.kill(pid, "SIGKILL");
    } catch {
      // Cleanly exited
    }
  }
}

/**
 * Resolves preferred system browser channel (`msedge` on Windows / `chrome` when installed)
 * so Windows users can run UI exploration out-of-the-box without downloading Chromium first.
 */
export function detectPreferredBrowserChannel(
  preference: "auto" | "msedge" | "chrome" | "chromium"
): "msedge" | "chrome" | undefined {
  if (preference === "msedge" || preference === "chrome") {
    return preference;
  }
  if (preference === "chromium") {
    return undefined;
  }

  if (process.platform === "win32") {
    const winEdgeCandidates = [
      path.join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
      path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
    ];
    if (winEdgeCandidates.some((p) => fs.existsSync(p))) {
      return "msedge";
    }
    const winChromeCandidates = [
      path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
      path.join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
    ];
    if (winChromeCandidates.some((p) => p && fs.existsSync(p))) {
      return "chrome";
    }
  } else if (process.platform === "darwin") {
    if (fs.existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")) {
      return "chrome";
    }
    if (fs.existsSync("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")) {
      return "msedge";
    }
  }

  return undefined;
}
