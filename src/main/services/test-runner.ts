import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  DrawerAutoOpenEvent,
  ToastNotice,
  UiToolBadge,
} from "../../shared/ipc-types.js";
import {
  isInsideDirectory,
  resolveCanonicalCandidate,
} from "../guards/path-secret-guard.js";
import {
  buildNodeSubprocessEnv,
  killSubprocessTree,
  resolveHostNodeModulesDir,
  resolvePlaywrightTestCliPath,
  resolveRepoRoot,
  resolveVitestCliPath,
  resolveVitestEntryPath,
} from "../subprocess-env.js";
import type { BrowserCdpHub } from "./browser-cdp-hub.js";
import { rewriteWorkspaceAliasInToolArgs } from "./composer-attachments.js";

export type TestTrack = "auto" | "all" | "api" | "e2e";

export interface TargetSnapshotDiff {
  mutated: boolean;
  added: string[];
  modified: string[];
  deleted: string[];
  scannedFiles: number;
  truncated: boolean;
}

export interface ExecutedCaseRecord {
  track: "api" | "e2e";
  file: string;
  title: string;
  fullTitle: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  error?: string;
  screenshots?: string[];
}

export interface RunTestsDetails {
  badges: UiToolBadge[];
  runId?: string;
  counts: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
  };
  evidencePath?: string;
  targetSnapshotDiff?: TargetSnapshotDiff;
  usedLiveCdpBrowser?: boolean;
  usedSavedAuthState?: boolean;
}

export interface RunTestsExecutionResult {
  isError: boolean;
  text: string;
  details: RunTestsDetails;
  cases: ExecutedCaseRecord[];
}

export interface RunTestsOptions {
  sessionCwd: string;
  projectWorkspaceDir: string;
  effectiveProjectId: string;
  targetRootDir?: string;
  frontendUrl?: string;
  apiBaseUrl?: string;
  browserHub?: BrowserCdpHub;
  getSessionFile?: () => string;
  getActiveProjectId?: () => string;
  onDrawerAutoOpen?: (ev: DrawerAutoOpenEvent) => void;
  onToast?: (notice: ToastNotice) => void;
  track?: TestTrack;
  file?: string;
  caseIds?: string[];
  grep?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const API_TEST_FILE_RE = /\.test\.[cm]?[jt]s$/i;
const E2E_SPEC_FILE_RE = /\.spec\.[cm]?[jt]s$/i;
const MAX_SNAPSHOT_FILES = 10_000;
const MAX_CAPTURED_STDIO_BYTES = 65_536;

const IGNORED_SNAPSHOT_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  "target",
  "__pycache__",
  ".venv",
  "qa-workspace",
]);

function stripAnsi(raw: string): string {
  return raw.replace(/\u001b\[[0-9;]*m/g, "");
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function quoteForNodeOptions(filePath: string): string {
  return /[\s"\\]/.test(filePath)
    ? `"${filePath.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
    : filePath;
}

function clampTimeoutMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return 30_000;
  }
  return Math.min(120_000, Math.max(3_000, Math.round(raw)));
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw new Error("Operation aborted");
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Operation aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface DirectorySnapshot {
  entries: Map<string, string>;
  truncated: boolean;
}

export function computeDirectorySnapshot(
  rootDir: string,
  excludeAbsDir?: string
): DirectorySnapshot {
  const entries = new Map<string, string>();
  let truncated = false;

  if (!rootDir || !fs.existsSync(rootDir)) {
    return { entries, truncated: false };
  }

  const resolvedRoot = path.resolve(rootDir);
  const resolvedExclude = excludeAbsDir ? path.resolve(excludeAbsDir) : undefined;

  const walk = (dir: string): void => {
    if (truncated) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const d of dirents) {
      if (truncated) return;
      if (IGNORED_SNAPSHOT_DIRS.has(d.name)) {
        continue;
      }
      const fullPath = path.join(dir, d.name);
      if (resolvedExclude && isInsideDirectory(fullPath, resolvedExclude)) {
        continue;
      }

      if (d.isDirectory()) {
        walk(fullPath);
        continue;
      }

      if (entries.size >= MAX_SNAPSHOT_FILES) {
        truncated = true;
        return;
      }

      try {
        const st = fs.lstatSync(fullPath);
        const rel = path.relative(resolvedRoot, fullPath).replace(/\\/g, "/");
        entries.set(rel, `${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {
        // Ignore transient race on unreadable file
      }
    }
  };

  walk(resolvedRoot);
  return { entries, truncated };
}

export function diffDirectorySnapshots(
  before: DirectorySnapshot,
  after: DirectorySnapshot
): TargetSnapshotDiff {
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  for (const [rel, fpBefore] of before.entries.entries()) {
    const fpAfter = after.entries.get(rel);
    if (fpAfter === undefined) {
      deleted.push(rel);
    } else if (fpAfter !== fpBefore) {
      modified.push(rel);
    }
  }

  for (const rel of after.entries.keys()) {
    if (!before.entries.has(rel)) {
      added.push(rel);
    }
  }

  added.sort();
  modified.sort();
  deleted.sort();

  return {
    mutated: added.length > 0 || modified.length > 0 || deleted.length > 0,
    added,
    modified,
    deleted,
    scannedFiles: after.entries.size,
    truncated: before.truncated || after.truncated,
  };
}

function discoverSuiteFiles(suitesDir: string): {
  apiFiles: string[];
  e2eFiles: string[];
} {
  const apiFiles: string[] = [];
  const e2eFiles: string[] = [];

  const walk = (dir: string): void => {
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const d of dirents) {
      if (d.name.startsWith(".") || d.name === "node_modules") {
        continue;
      }
      const fullPath = path.join(dir, d.name);
      if (d.isDirectory()) {
        walk(fullPath);
      } else if (d.isFile()) {
        if (API_TEST_FILE_RE.test(d.name)) {
          apiFiles.push(fullPath);
        } else if (E2E_SPEC_FILE_RE.test(d.name)) {
          e2eFiles.push(fullPath);
        }
      }
    }
  };

  walk(suitesDir);
  return { apiFiles, e2eFiles };
}

function resolveSuiteFileArg(
  rawFile: string,
  sessionCwd: string,
  projectWorkspaceDir: string,
  suitesDir: string
): { ok: true; filePath: string } | { ok: false; reason: string } {
  const trimmed = rawFile.trim();
  if (!trimmed) {
    return { ok: false, reason: "安全护栏拦截：file 参数不能为空字符串。" };
  }

  // Block explicit `..` traversal attempts outside suitesDir
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
    const resolvedTraversal = resolveCanonicalCandidate(trimmed, sessionCwd);
    if (!isInsideDirectory(resolvedTraversal, suitesDir)) {
      return {
        ok: false,
        reason: `安全护栏拦截：run_tests 仅允许执行当前项目 suites/ 目录内的测试脚本（越界路径：${rawFile}）。`,
      };
    }
  }

  const tempObj: Record<string, unknown> = { path: trimmed };
  rewriteWorkspaceAliasInToolArgs(tempObj, sessionCwd, projectWorkspaceDir);
  const rewritten = String(tempObj.path);

  const anchorToSuites = (candidateCanonical: string): string => {
    const canonicalSuites = resolveCanonicalCandidate(suitesDir, suitesDir);
    const rel = path.relative(canonicalSuites, candidateCanonical);
    return path.join(suitesDir, rel);
  };

  if (path.isAbsolute(rewritten)) {
    const canonicalAbs = resolveCanonicalCandidate(rewritten, sessionCwd);
    if (!isInsideDirectory(canonicalAbs, suitesDir)) {
      return {
        ok: false,
        reason: `安全护栏拦截：run_tests 仅允许执行当前项目 suites/ 目录内的测试脚本（越界路径：${rawFile}）。`,
      };
    }
    const anchored = anchorToSuites(canonicalAbs);
    if (!fs.existsSync(anchored) || !fs.statSync(anchored).isFile()) {
      return {
        ok: false,
        reason: `未找到指定的测试套件文件：${rawFile}（请确认脚本已落盘至 suites/ 目录）。`,
      };
    }
    return { ok: true, filePath: anchored };
  }

  // Relative path: support `suites/foo.test.ts` or bare `foo.test.ts` inside `suitesDir`
  const normSlashes = rewritten.replace(/\\/g, "/").replace(/^\.\//, "");
  const relCandidate = normSlashes.startsWith("suites/")
    ? resolveCanonicalCandidate(normSlashes, projectWorkspaceDir)
    : resolveCanonicalCandidate(normSlashes, suitesDir);

  if (isInsideDirectory(relCandidate, suitesDir)) {
    const anchored = anchorToSuites(relCandidate);
    if (fs.existsSync(anchored) && fs.statSync(anchored).isFile()) {
      return { ok: true, filePath: anchored };
    }
  }

  // Check if the path points to an existing file outside `suitesDir` (e.g. inside `targetRootDir`)
  const fromSessionCwd = resolveCanonicalCandidate(rewritten, sessionCwd);
  if (!isInsideDirectory(fromSessionCwd, suitesDir)) {
    return {
      ok: false,
      reason: `安全护栏拦截：run_tests 仅允许执行当前项目 suites/ 目录内的测试脚本（目标不在 suites/ 内：${rawFile}）。`,
    };
  }

  return {
    ok: false,
    reason: `未找到指定的测试套件文件：${rawFile}（请先检查 suites/ 目录下的脚本文件名）。`,
  };
}

function hasUsableStorageState(authStatePath: string): boolean {
  try {
    if (!fs.existsSync(authStatePath) || !fs.statSync(authStatePath).isFile()) {
      return false;
    }
    const parsed = JSON.parse(fs.readFileSync(authStatePath, "utf8")) as {
      cookies?: unknown;
      origins?: unknown;
    };
    return Array.isArray(parsed?.cookies) || Array.isArray(parsed?.origins);
  } catch {
    return false;
  }
}

interface SubprocessOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

async function runSubprocessAsync(opts: {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  wallTimeoutMs: number;
  signal?: AbortSignal;
}): Promise<SubprocessOutcome> {
  if (opts.signal?.aborted) {
    throw new Error("Operation aborted");
  }

  return new Promise<SubprocessOutcome>((resolve, reject) => {
    const child = spawn(process.execPath, opts.args, {
      cwd: opts.cwd,
      env: opts.env,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const appendBounded = (prev: string, chunk: Buffer): string => {
      if (prev.length >= MAX_CAPTURED_STDIO_BYTES) return prev;
      const text = chunk.toString("utf8");
      const remaining = MAX_CAPTURED_STDIO_BYTES - prev.length;
      return prev + (text.length > remaining ? text.slice(0, remaining) : text);
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk);
    });

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(wallTimer);
      void killSubprocessTree(child).finally(() => {
        reject(new Error("Operation aborted"));
      });
    };

    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const wallTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      void killSubprocessTree(child);
    }, opts.wallTimeoutMs);

    const cleanup = () => {
      clearTimeout(wallTimer);
      opts.signal?.removeEventListener("abort", onAbort);
    };

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode: code,
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}

function buildCdpPreloadScriptContent(): string {
  return [
    "if (!global.__PI_QA_CDP_PRELOAD__) {",
    "  global.__PI_QA_CDP_PRELOAD__ = true;",
    '  const Module = require("node:module");',
    '  const path = require("node:path");',
    "  const hostNm = process.env.PI_QA_HOST_NODE_MODULES;",
    "  if (hostNm) {",
    "    process.env.NODE_PATH = process.env.NODE_PATH",
    "      ? hostNm + path.delimiter + process.env.NODE_PATH",
    "      : hostNm;",
    "    Module._initPaths();",
    "    const origResolve = Module._resolveFilename;",
    "    Module._resolveFilename = function (request, parent, isMain, options) {",
    "      if (",
    '        request === "@playwright/test" ||',
    '        request === "playwright" ||',
    '        request === "playwright-core" ||',
    '        request.startsWith("@playwright/test/") ||',
    '        request.startsWith("playwright/") ||',
    '        request.startsWith("playwright-core/")',
    "      ) {",
    "        return origResolve.call(this, request, parent, isMain, {",
    "          ...(options || {}),",
    "          paths: [hostNm],",
    "        });",
    "      }",
    "      try {",
    "        return origResolve.call(this, request, parent, isMain, options);",
    "      } catch (err) {",
    "        try {",
    "          return origResolve.call(this, request, parent, isMain, {",
    "            ...(options || {}),",
    "            paths: [hostNm],",
    "          });",
    "        } catch {",
    "          throw err;",
    "        }",
    "      }",
    "    };",
    "  }",
    "  const cdpEndpoint = process.env.PI_QA_CDP_ENDPOINT;",
    "  if (cdpEndpoint) {",
    '    const isVisualPacing = process.env.PI_QA_VISUAL_PACING === "1";',
    '    const pwCore = require("playwright-core");',
    "    pwCore.chromium.launch = async () => {",
    "      const browser = await pwCore.chromium.connectOverCDP(cdpEndpoint, {",
    "        noDefaults: true,",
    "        slowMo: isVisualPacing ? 420 : 0,",
    "      });",
    "      for (const hostCtx of browser.contexts()) {",
    "        browser._contexts?.delete?.(hostCtx);",
    "        pwCore.chromium._contexts?.delete?.(hostCtx);",
    "        pwCore.chromium._playwright?.selectors?._contextsForSelectors?.delete?.(hostCtx);",
    "      }",
    "      if (isVisualPacing) {",
    "        const origNewContext = browser.newContext.bind(browser);",
    "        browser.newContext = async (...ctxArgs) => {",
    "          const ctx = await origNewContext(...ctxArgs);",
    "          const origClose = ctx.close.bind(ctx);",
    "          ctx.close = async (...closeArgs) => {",
    "            try {",
    "              const hasRealHttpPage = ctx",
    "                .pages()",
    '                .some((pg) => /^https?:\\/\\//i.test(String(pg.url() || "")));',
    "              if (hasRealHttpPage) {",
    "                await new Promise((r) => setTimeout(r, 550));",
    "              }",
    "            } catch {",
    "              // Ignore inspection race on closing context",
    "            }",
    "            return origClose(...closeArgs);",
    "          };",
    "          return ctx;",
    "        };",
    "      }",
    "      return browser;",
    "    };",
    "  }",
    "}",
    "",
  ].join("\n");
}

function parseVitestReport(
  vitestJsonPath: string,
  suitesDir: string,
  filterRegex: RegExp | null
): { ok: boolean; cases: ExecutedCaseRecord[]; fatalError?: string } {
  if (!fs.existsSync(vitestJsonPath)) {
    return { ok: false, cases: [], fatalError: "Vitest 未生成 JSON 结果文件。" };
  }

  let parsed: {
    testResults?: Array<{
      name?: string;
      status?: string;
      message?: string;
      assertionResults?: Array<{
        ancestorTitles?: string[];
        fullName?: string;
        title?: string;
        status?: string;
        duration?: number;
        failureMessages?: string[];
      }>;
    }>;
  };

  try {
    parsed = JSON.parse(fs.readFileSync(vitestJsonPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      cases: [],
      fatalError: `解析 Vitest JSON 报告失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const canonicalSuitesDir = resolveCanonicalCandidate(suitesDir, suitesDir);
  const cases: ExecutedCaseRecord[] = [];
  for (const suiteRes of parsed.testResults ?? []) {
    const rawFile = suiteRes.name
      ? resolveCanonicalCandidate(suiteRes.name, canonicalSuitesDir)
      : canonicalSuitesDir;
    const relFile = isInsideDirectory(rawFile, canonicalSuitesDir)
      ? `suites/${path.relative(canonicalSuitesDir, rawFile).replace(/\\/g, "/")}`
      : path.basename(rawFile);

    const assertions = suiteRes.assertionResults ?? [];
    if (assertions.length === 0 && suiteRes.status === "failed") {
      cases.push({
        track: "api",
        file: relFile,
        title: path.basename(relFile),
        fullTitle: `${relFile} (套件加载异常)`,
        status: "failed",
        durationMs: 0,
        error: stripAnsi(suiteRes.message ?? "测试文件加载或顶层初始化失败").trim(),
      });
      continue;
    }

    for (const ar of assertions) {
      const title = ar.title ?? "unnamed";
      const fullTitle =
        ar.fullName?.trim() ||
        [...(ar.ancestorTitles ?? []), title].filter(Boolean).join(" › ");

      // When `-t` filter is used, Vitest reports non-matching tests with status `skipped` / `pending`.
      // Exclude tests that did not match `filterRegex` so counts reflect only targeted cases.
      if (
        filterRegex &&
        (ar.status === "skipped" || ar.status === "pending" || ar.status === "todo") &&
        !filterRegex.test(fullTitle) &&
        !filterRegex.test(title)
      ) {
        continue;
      }

      const normStatus: "passed" | "failed" | "skipped" =
        ar.status === "passed"
          ? "passed"
          : ar.status === "failed"
            ? "failed"
            : "skipped";

      const rawErr = (ar.failureMessages ?? []).join("\n").trim();
      cases.push({
        track: "api",
        file: relFile,
        title,
        fullTitle,
        status: normStatus,
        durationMs: typeof ar.duration === "number" ? Math.max(0, Math.round(ar.duration)) : 0,
        error: rawErr ? stripAnsi(rawErr).slice(0, 2400) : undefined,
      });
    }
  }

  return { ok: true, cases };
}

interface PwJsonSuite {
  title?: string;
  file?: string;
  suites?: PwJsonSuite[];
  specs?: Array<{
    title?: string;
    file?: string;
    ok?: boolean;
    tests?: Array<{
      status?: string;
      results?: Array<{
        status?: string;
        duration?: number;
        error?: { message?: string; stack?: string };
        errors?: Array<{ message?: string; stack?: string }>;
        attachments?: Array<{
          name?: string;
          contentType?: string;
          path?: string;
        }>;
      }>;
    }>;
  }>;
}

function parsePlaywrightReport(
  pwJsonPath: string,
  suitesDir: string,
  screenshotsArchiveDir: string,
  runId: string,
  hasActiveFilter: boolean
): { ok: boolean; cases: ExecutedCaseRecord[]; fatalError?: string } {
  if (!fs.existsSync(pwJsonPath)) {
    return { ok: false, cases: [], fatalError: "Playwright 未生成 JSON 结果文件。" };
  }

  let parsed: {
    suites?: PwJsonSuite[];
    errors?: Array<{ message?: string; stack?: string }>;
  };

  try {
    parsed = JSON.parse(fs.readFileSync(pwJsonPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      cases: [],
      fatalError: `解析 Playwright JSON 报告失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const canonicalSuitesDir = resolveCanonicalCandidate(suitesDir, suitesDir);
  const cases: ExecutedCaseRecord[] = [];
  let screenshotSeq = 0;

  const walkSuite = (suite: PwJsonSuite, parentTitles: string[], fallbackFile?: string): void => {
    const suiteFile = suite.file || fallbackFile;
    const nextTitles =
      suite.title && suite.title !== suite.file
        ? [...parentTitles, suite.title]
        : parentTitles;

    for (const spec of suite.specs ?? []) {
      const rawSpecFile = spec.file || suiteFile || "unknown.spec.ts";
      const canonicalSpec = path.isAbsolute(rawSpecFile)
        ? resolveCanonicalCandidate(rawSpecFile, canonicalSuitesDir)
        : resolveCanonicalCandidate(path.join(canonicalSuitesDir, rawSpecFile), canonicalSuitesDir);
      const relFile = isInsideDirectory(canonicalSpec, canonicalSuitesDir)
        ? `suites/${path.relative(canonicalSuitesDir, canonicalSpec).replace(/\\/g, "/")}`
        : rawSpecFile.startsWith("suites/")
          ? rawSpecFile
          : `suites/${path.basename(rawSpecFile)}`;

      const specTitle = spec.title ?? "unnamed";
      const fullTitle = [...nextTitles, specTitle].filter(Boolean).join(" › ");

      const tests = spec.tests ?? [];
      if (tests.length === 0) {
        cases.push({
          track: "e2e",
          file: relFile,
          title: specTitle,
          fullTitle,
          status: spec.ok ? "passed" : "skipped",
          durationMs: 0,
        });
        continue;
      }

      for (const t of tests) {
        const results = t.results ?? [];
        const lastRes = results[results.length - 1];
        const status: "passed" | "failed" | "skipped" =
          t.status === "skipped" || lastRes?.status === "skipped"
            ? "skipped"
            : spec.ok || t.status === "expected" || lastRes?.status === "passed"
              ? "passed"
              : "failed";

        let errorText: string | undefined;
        if (status === "failed") {
          const errRaw =
            lastRes?.error?.stack ||
            lastRes?.error?.message ||
            lastRes?.errors?.map((e) => e.stack || e.message).filter(Boolean).join("\n") ||
            "Playwright 用例执行失败";
          errorText = stripAnsi(errRaw).trim().slice(0, 2400);
        }

        const archivedScreenshots: string[] = [];
        if (status === "failed" && Array.isArray(lastRes?.attachments)) {
          for (const att of lastRes.attachments) {
            if (
              att?.path &&
              fs.existsSync(att.path) &&
              (att.contentType === "image/png" || att.name === "screenshot")
            ) {
              try {
                fs.mkdirSync(screenshotsArchiveDir, { recursive: true });
                screenshotSeq += 1;
                const safeSlug = specTitle
                  .replace(/[^a-zA-Z0-9_-]+/g, "-")
                  .replace(/^-+|-+$/g, "")
                  .slice(0, 36) || "case";
                const fileName = `${runId}-${safeSlug}-${screenshotSeq}.png`;
                const destAbs = path.join(screenshotsArchiveDir, fileName);
                fs.copyFileSync(att.path, destAbs);
                archivedScreenshots.push(`qa-workspace/evidence/runs/screenshots/${fileName}`);
              } catch {
                // Non-fatal screenshot copy failure
              }
            }
          }
        }

        cases.push({
          track: "e2e",
          file: relFile,
          title: specTitle,
          fullTitle,
          status,
          durationMs:
            typeof lastRes?.duration === "number" ? Math.max(0, Math.round(lastRes.duration)) : 0,
          error: errorText,
          screenshots: archivedScreenshots.length > 0 ? archivedScreenshots : undefined,
        });
      }
    }

    for (const child of suite.suites ?? []) {
      walkSuite(child, nextTitles, suiteFile);
    }
  };

  for (const rootSuite of parsed.suites ?? []) {
    walkSuite(rootSuite, []);
  }

  if (cases.length === 0 && Array.isArray(parsed.errors) && parsed.errors.length > 0) {
    const onlyNoTestsFound =
      hasActiveFilter &&
      parsed.errors.every((e) => /no tests found/i.test(stripAnsi(e.message ?? "")));
    if (!onlyNoTestsFound) {
      const combinedErr = parsed.errors
        .map((e) => stripAnsi(e.stack || e.message || "").trim())
        .filter(Boolean)
        .join("\n");
      cases.push({
        track: "e2e",
        file: "suites/*.spec.ts",
        title: "Playwright 套件加载异常",
        fullTitle: "Playwright 套件加载异常",
        status: "failed",
        durationMs: 0,
        error: combinedErr.slice(0, 2400) || "Playwright 执行出错",
      });
    }
  }

  return { ok: true, cases };
}

export async function executeDualTrackTests(
  opts: RunTestsOptions
): Promise<RunTestsExecutionResult> {
  const startedAtMs = Date.now();
  const suitesDir = path.resolve(opts.projectWorkspaceDir, "suites");
  fs.mkdirSync(suitesDir, { recursive: true });

  const requestedTrack: TestTrack = opts.track ?? "auto";
  const clampedTimeoutMs = clampTimeoutMs(opts.timeoutMs);

  // 1. Validate optional `file` boundary strictly inside `suites/`
  let singleSuiteFile: string | undefined;
  if (typeof opts.file === "string" && opts.file.trim()) {
    const resolvedFile = resolveSuiteFileArg(
      opts.file,
      opts.sessionCwd,
      opts.projectWorkspaceDir,
      suitesDir
    );
    if (!resolvedFile.ok) {
      return {
        isError: true,
        text: resolvedFile.reason,
        details: {
          badges: [{ label: "BLOCKED", tone: "fail" }],
          counts: { total: 0, passed: 0, failed: 0, skipped: 0 },
        },
        cases: [],
      };
    }
    singleSuiteFile = resolvedFile.filePath;
  }

  // 2. Build combined regex filter from `caseIds` and `grep`
  const validCaseIds = (opts.caseIds ?? []).map((id) => id.trim()).filter(Boolean);
  const trimmedGrep = opts.grep?.trim() ?? "";
  if (trimmedGrep) {
    try {
      new RegExp(trimmedGrep);
    } catch (err) {
      return {
        isError: true,
        text: `参数错误：grep 正则表达式不合法（${err instanceof Error ? err.message : String(err)}）。`,
        details: {
          badges: [{ label: "BAD GREP", tone: "fail" }],
          counts: { total: 0, passed: 0, failed: 0, skipped: 0 },
        },
        cases: [],
      };
    }
  }

  const caseIdsAlt = validCaseIds.map(escapeRegExp).join("|");
  const combinedPattern =
    caseIdsAlt && trimmedGrep
      ? `(?=[\\s\\S]*(?:${caseIdsAlt}))(?=[\\s\\S]*(?:${trimmedGrep}))`
      : caseIdsAlt || trimmedGrep || "";
  const compiledFilterRegex = combinedPattern ? new RegExp(combinedPattern) : null;

  // 3. Discover matching files in `suites/`
  let selectedApiFiles: string[] = [];
  let selectedE2eFiles: string[] = [];

  if (singleSuiteFile) {
    const isApi = API_TEST_FILE_RE.test(singleSuiteFile);
    const isE2e = E2E_SPEC_FILE_RE.test(singleSuiteFile);
    if (!isApi && !isE2e) {
      return {
        isError: true,
        text: `不支持的测试文件后缀："${path.basename(singleSuiteFile)}"（API 轨需为 *.test.ts，E2E 轨需为 *.spec.ts）。`,
        details: {
          badges: [{ label: "INVALID FILE", tone: "fail" }],
          counts: { total: 0, passed: 0, failed: 0, skipped: 0 },
        },
        cases: [],
      };
    }
    if (requestedTrack === "api" && !isApi) {
      return {
        isError: true,
        text: `参数冲突：track="api" 仅执行 *.test.ts 文件，但指定了 "${path.basename(singleSuiteFile)}"。`,
        details: {
          badges: [{ label: "TRACK MISMATCH", tone: "fail" }],
          counts: { total: 0, passed: 0, failed: 0, skipped: 0 },
        },
        cases: [],
      };
    }
    if (requestedTrack === "e2e" && !isE2e) {
      return {
        isError: true,
        text: `参数冲突：track="e2e" 仅执行 *.spec.ts 文件，但指定了 "${path.basename(singleSuiteFile)}"。`,
        details: {
          badges: [{ label: "TRACK MISMATCH", tone: "fail" }],
          counts: { total: 0, passed: 0, failed: 0, skipped: 0 },
        },
        cases: [],
      };
    }
    if (isApi) selectedApiFiles = [singleSuiteFile];
    if (isE2e) selectedE2eFiles = [singleSuiteFile];
  } else {
    const discovered = discoverSuiteFiles(suitesDir);
    if (requestedTrack === "api") {
      selectedApiFiles = discovered.apiFiles;
    } else if (requestedTrack === "e2e") {
      selectedE2eFiles = discovered.e2eFiles;
    } else {
      selectedApiFiles = discovered.apiFiles;
      selectedE2eFiles = discovered.e2eFiles;
    }
  }

  if (selectedApiFiles.length === 0 && selectedE2eFiles.length === 0) {
    return {
      isError: true,
      text: `未在 ${suitesDir} 下发现匹配的测试套件脚本（*.test.ts / *.spec.ts）。请遵循四步测试纪律：首次测试先使用 http_probe 或右栏受控浏览器真实探路核实，再生成对应标准脚本落盘至 suites/。`,
      details: {
        badges: [{ label: "0 SUITES", tone: "warn" }],
        counts: { total: 0, passed: 0, failed: 0, skipped: 0 },
      },
      cases: [],
    };
  }

  // 4. Snapshot target project root BEFORE running suites
  const beforeSnapshot = opts.targetRootDir
    ? computeDirectorySnapshot(opts.targetRootDir, opts.projectWorkspaceDir)
    : undefined;

  const safeIso = new Date().toISOString().replace(/[:.]/g, "-");
  const runId = `${safeIso}-${crypto.randomBytes(3).toString("hex")}`;
  const runtimeRootDir = path.join(opts.projectWorkspaceDir, ".runner-runtime");
  const runtimeRunDir = path.join(runtimeRootDir, runId);
  const runsEvidenceDir = path.join(opts.projectWorkspaceDir, "evidence", "runs");
  const screenshotsArchiveDir = path.join(runsEvidenceDir, "screenshots");
  fs.mkdirSync(runtimeRunDir, { recursive: true });
  fs.mkdirSync(runsEvidenceDir, { recursive: true });

  const frontendUrl = opts.frontendUrl?.trim() || "";
  const apiBaseUrl = opts.apiBaseUrl?.trim() || "";
  const effectiveBaseUrl = frontendUrl || apiBaseUrl || "";
  const authStatePath = path.join(
    opts.projectWorkspaceDir,
    "evidence",
    "auth",
    "storageState.json"
  );
  const hasSavedAuth = hasUsableStorageState(authStatePath);

  const hostNodeModulesDir = resolveHostNodeModulesDir();
  const baseRunnerEnv = buildNodeSubprocessEnv({
    CI: "1",
    FORCE_COLOR: "0",
    SUT_BASE_URL: effectiveBaseUrl,
    SUT_FRONTEND_URL: frontendUrl,
    SUT_API_BASE_URL: apiBaseUrl,
  });

  const allCases: ExecutedCaseRecord[] = [];
  const runnerErrors: string[] = [];
  let usedLiveCdpBrowser = false;
  let targetSnapshotDiff: TargetSnapshotDiff | undefined;

  const canonicalSuitesDir = resolveCanonicalCandidate(suitesDir, suitesDir);
  const canonicalRuntimeRootDir = resolveCanonicalCandidate(runtimeRootDir, runtimeRootDir);
  const canonicalRuntimeRunDir = resolveCanonicalCandidate(runtimeRunDir, runtimeRunDir);

  try {
    // 5A. Execute API Track (Vitest)
    if (selectedApiFiles.length > 0) {
      const vitestJsonPath = path.join(canonicalRuntimeRunDir, "vitest-report.json");
      const vitestConfigPath = path.join(canonicalRuntimeRunDir, "vitest.config.mjs");
      const vitestEntryPath = resolveVitestEntryPath();
      const relIncludes = selectedApiFiles.map((f) =>
        path
          .relative(canonicalSuitesDir, resolveCanonicalCandidate(f, canonicalSuitesDir))
          .replace(/\\/g, "/")
      );

      const vitestConfigContent = [
        "export default {",
        `  root: ${JSON.stringify(canonicalSuitesDir)},`,
        `  cacheDir: ${JSON.stringify(path.join(canonicalRuntimeRunDir, "vite-cache"))},`,
        "  resolve: {",
        `    alias: [{ find: /^vitest$/, replacement: ${JSON.stringify(vitestEntryPath)} }],`,
        "  },",
        "  server: {",
        "    fs: {",
        "      strict: false,",
        `      allow: ${JSON.stringify([
          canonicalSuitesDir,
          suitesDir,
          canonicalRuntimeRunDir,
          canonicalRuntimeRootDir,
          resolveRepoRoot(),
          hostNodeModulesDir,
        ])},`,
        "    },",
        "  },",
        "  test: {",
        `    root: ${JSON.stringify(canonicalSuitesDir)},`,
        `    include: ${JSON.stringify(relIncludes)},`,
        "    fileParallelism: false,",
        `    testTimeout: ${clampedTimeoutMs},`,
        `    hookTimeout: ${clampedTimeoutMs},`,
        '    reporters: ["default", "json"],',
        `    outputFile: { json: ${JSON.stringify(vitestJsonPath)} },`,
        "    watch: false,",
        "  },",
        "};",
        "",
      ].join("\n");
      fs.writeFileSync(vitestConfigPath, vitestConfigContent, "utf8");

      const vitestArgs = [
        resolveVitestCliPath(),
        "run",
        "--config",
        vitestConfigPath,
        ...(combinedPattern ? ["-t", combinedPattern] : []),
      ];

      const wallTimeoutMs = Math.max(
        clampedTimeoutMs * Math.max(selectedApiFiles.length, 2) + 30_000,
        90_000
      );

      const apiOutcome = await runSubprocessAsync({
        args: vitestArgs,
        cwd: canonicalSuitesDir,
        env: {
          ...baseRunnerEnv,
          NODE_PATH: baseRunnerEnv.NODE_PATH
            ? `${hostNodeModulesDir}${path.delimiter}${baseRunnerEnv.NODE_PATH}`
            : hostNodeModulesDir,
        },
        wallTimeoutMs,
        signal: opts.signal,
      });

      if (apiOutcome.timedOut) {
        runnerErrors.push(`API 轨 (Vitest) 执行总超时（>${Math.round(wallTimeoutMs / 1000)}s）。`);
      } else if (fs.existsSync(vitestJsonPath)) {
        const parsedApi = parseVitestReport(vitestJsonPath, suitesDir, compiledFilterRegex);
        if (parsedApi.ok) {
          allCases.push(...parsedApi.cases);
        } else if (parsedApi.fatalError) {
          runnerErrors.push(parsedApi.fatalError);
        }
      } else if (
        !compiledFilterRegex ||
        !/no test files found|no tests found/i.test(
          stripAnsi(`${apiOutcome.stdout}\n${apiOutcome.stderr}`)
        )
      ) {
        const stderrPreview = stripAnsi(apiOutcome.stderr || apiOutcome.stdout).trim().slice(0, 1200);
        runnerErrors.push(
          `API 轨 (Vitest) 启动或执行异常（exit=${apiOutcome.exitCode ?? "null"}）：${stderrPreview || "无输出"}`
        );
      }
    }

    // 5B. Execute E2E Track (Playwright Test over live CDP browser)
    const visualPacing = Boolean(opts.browserHub?.getVisualPacing());
    const rawSessionFile = opts.getSessionFile?.() ?? "";
    const effectiveSessionKey = rawSessionFile || `__run_tests__:${opts.effectiveProjectId}`;
    let e2eBrowserToolBegun = false;
    let e2eBrowserFinalized = false;

    try {
      if (selectedE2eFiles.length > 0) {
        let cdpEndpoint: string | undefined;

        if (opts.browserHub) {
          const stageState = await opts.browserHub.ensureStarted(opts.effectiveProjectId);
          cdpEndpoint =
            stageState.cdpEndpoint ??
            opts.browserHub.getCdpHttpEndpoint(opts.effectiveProjectId);
          usedLiveCdpBrowser = Boolean(cdpEndpoint);

          await opts.browserHub.beginAgentBrowserTool(
            opts.effectiveProjectId,
            effectiveSessionKey
          );
          e2eBrowserToolBegun = true;

          const currentActivePid =
            opts.getActiveProjectId?.() ?? opts.effectiveProjectId;
          if (currentActivePid === opts.effectiveProjectId && opts.onDrawerAutoOpen) {
            opts.onDrawerAutoOpen({
              tab: "browser",
              reason: "正在执行 Playwright UI 套件 (run_tests)",
            });
            if (visualPacing) {
              await sleepWithAbort(240, opts.signal);
            }
          }
        }

        const preloadPath = path.join(runtimeRunDir, "cdp-preload.cjs");
        fs.writeFileSync(preloadPath, buildCdpPreloadScriptContent(), "utf8");

        const pwJsonPath = path.join(runtimeRunDir, "playwright-report.json");
        const pwConfigPath = path.join(runtimeRunDir, "playwright.config.cjs");
        const relMatches = selectedE2eFiles.map((f) =>
          path.relative(suitesDir, f).replace(/\\/g, "/")
        );

        const effectivePwTimeoutMs = visualPacing
          ? Math.max(clampedTimeoutMs, 6_000)
          : clampedTimeoutMs;

        const pwConfigObj: Record<string, unknown> = {
          testDir: suitesDir,
          testMatch: relMatches,
          workers: 1,
          retries: 0,
          timeout: effectivePwTimeoutMs,
          outputDir: path.join(runtimeRunDir, "pw-artifacts"),
          reporter: [["json", { outputFile: pwJsonPath }]],
          use: {
            ...(effectiveBaseUrl ? { baseURL: effectiveBaseUrl } : {}),
            ...(hasSavedAuth ? { storageState: authStatePath } : {}),
            screenshot: "only-on-failure",
            trace: "off",
          },
        };
        fs.writeFileSync(
          pwConfigPath,
          `module.exports = ${JSON.stringify(pwConfigObj, null, 2)};\n`,
          "utf8"
        );

        const pwArgs = [
          "--require",
          preloadPath,
          resolvePlaywrightTestCliPath(),
          "test",
          "--config",
          pwConfigPath,
          ...(combinedPattern ? ["-g", combinedPattern] : []),
        ];

        const quotedPreload = quoteForNodeOptions(preloadPath);
        const existingNodeOpts = baseRunnerEnv.NODE_OPTIONS?.trim() ?? "";
        const mergedNodeOpts = `${existingNodeOpts} --require ${quotedPreload}`.trim();

        const wallTimeoutMs = Math.max(
          effectivePwTimeoutMs * Math.max(selectedE2eFiles.length, 2) + 35_000,
          90_000
        );

        const e2eOutcome = await runSubprocessAsync({
          args: pwArgs,
          cwd: runtimeRunDir,
          env: {
            ...baseRunnerEnv,
            PI_QA_HOST_NODE_MODULES: hostNodeModulesDir,
            PI_QA_VISUAL_PACING: visualPacing ? "1" : "0",
            ...(cdpEndpoint ? { PI_QA_CDP_ENDPOINT: cdpEndpoint } : {}),
            NODE_OPTIONS: mergedNodeOpts,
          },
          wallTimeoutMs,
          signal: opts.signal,
        });

        if (e2eOutcome.timedOut) {
          runnerErrors.push(
            `E2E 轨 (Playwright) 执行总超时（>${Math.round(wallTimeoutMs / 1000)}s）。`
          );
        } else if (fs.existsSync(pwJsonPath)) {
          const parsedE2e = parsePlaywrightReport(
            pwJsonPath,
            suitesDir,
            screenshotsArchiveDir,
            runId,
            Boolean(compiledFilterRegex)
          );
          if (parsedE2e.ok) {
            allCases.push(...parsedE2e.cases);
          } else if (parsedE2e.fatalError) {
            runnerErrors.push(parsedE2e.fatalError);
          }
        } else if (
          !compiledFilterRegex ||
          !/no tests found/i.test(stripAnsi(`${e2eOutcome.stdout}\n${e2eOutcome.stderr}`))
        ) {
          const stderrPreview = stripAnsi(e2eOutcome.stderr || e2eOutcome.stdout)
            .trim()
            .slice(0, 1200);
          runnerErrors.push(
            `E2E 轨 (Playwright) 启动或执行异常（exit=${e2eOutcome.exitCode ?? "null"}）：${stderrPreview || "无输出"}`
          );
        }
      }
    } catch (e2eErr) {
      if (e2eBrowserToolBegun && !e2eBrowserFinalized) {
        e2eBrowserFinalized = true;
        opts.browserHub?.endAgentBrowserTool(opts.effectiveProjectId, effectiveSessionKey);
        void opts.browserHub?.captureActiveFrame(opts.effectiveProjectId).catch(() => undefined);
      }
      throw e2eErr;
    }

    // 6. Snapshot target project root AFTER running suites (BEFORE idle tab parking navigation!)
    if (opts.targetRootDir && beforeSnapshot) {
      const afterSnapshot = computeDirectorySnapshot(
        opts.targetRootDir,
        opts.projectWorkspaceDir
      );
      targetSnapshotDiff = diffDirectorySnapshots(beforeSnapshot, afterSnapshot);
      if (targetSnapshotDiff.mutated) {
        opts.onToast?.({
          id: crypto.randomUUID(),
          level: "warning",
          message: `安全告警：测试套件运行期间检测到被测目录文件发生变动（+${targetSnapshotDiff.added.length} / ~${targetSnapshotDiff.modified.length} / -${targetSnapshotDiff.deleted.length}）`,
        });
      }
    }

    // 6B. Finalize E2E browser run & park idle `about:blank` persistent tab onto tested page
    if (e2eBrowserToolBegun && !e2eBrowserFinalized && opts.browserHub) {
      e2eBrowserFinalized = true;
      await opts.browserHub
        .finalizeAgentBrowserRun(opts.effectiveProjectId, effectiveSessionKey)
        .catch(() => undefined);
    }
  } finally {
    try {
      fs.rmSync(runtimeRunDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race
    }
  }

  // 7. Compute counts & badges
  const passed = allCases.filter((c) => c.status === "passed").length;
  const failed = allCases.filter((c) => c.status === "failed").length;
  const skipped = allCases.filter((c) => c.status === "skipped").length;
  const total = passed + failed + skipped;

  const badges: UiToolBadge[] = [];
  if (passed > 0) {
    badges.push({ label: `PASS ${passed}`, tone: "pass" });
  }
  if (failed > 0) {
    badges.push({ label: `FAIL ${failed}`, tone: "fail" });
  }
  if (passed === 0 && failed === 0) {
    if (skipped > 0) {
      badges.push({ label: `SKIP ${skipped}`, tone: "warn" });
    } else if (runnerErrors.length > 0) {
      badges.push({ label: "RUNNER ERR", tone: "fail" });
    } else {
      badges.push({ label: "0 MATCH", tone: "warn" });
    }
  }

  const durationMs = Math.max(0, Date.now() - startedAtMs);
  const receiptFileName = `${runId}-run.json`;
  const receiptAbsPath = path.join(runsEvidenceDir, receiptFileName);
  const evidenceRelPath = `qa-workspace/evidence/runs/${receiptFileName}`;

  const receiptPayload = {
    runId,
    timestamp: new Date().toISOString(),
    durationMs,
    track: requestedTrack,
    filter: {
      file: opts.file,
      caseIds: validCaseIds.length > 0 ? validCaseIds : undefined,
      grep: trimmedGrep || undefined,
    },
    counts: { total, passed, failed, skipped },
    badges,
    usedLiveCdpBrowser,
    usedSavedAuthState: selectedE2eFiles.length > 0 && hasSavedAuth,
    targetSnapshotDiff,
    runnerErrors: runnerErrors.length > 0 ? runnerErrors : undefined,
    cases: allCases,
  };
  fs.writeFileSync(receiptAbsPath, JSON.stringify(receiptPayload, null, 2), "utf8");

  const isRunnerError = total === 0 && runnerErrors.length > 0;

  // 8. Build concise, actionable Chinese summary for the QA Agent
  const lines: string[] = [];
  lines.push(
    `测试套件执行完成（耗时 ${durationMs}ms）｜总计 ${total} 条：通过 ${passed} / 失败 ${failed} / 跳过 ${skipped}`
  );
  lines.push(`运行证据回执：${evidenceRelPath}`);

  if (selectedE2eFiles.length > 0) {
    lines.push(
      `E2E 浏览器模式：${usedLiveCdpBrowser ? "已桥接右栏受控浏览器实时直播 (connectOverCDP)" : "独立浏览器"}｜登录态复用：${hasSavedAuth ? "已自动注入 storageState.json" : "无已存登录态"}`
    );
  }

  if (targetSnapshotDiff) {
    if (targetSnapshotDiff.mutated) {
      const changedPreview = [
        ...targetSnapshotDiff.added.map((p) => `+${p}`),
        ...targetSnapshotDiff.modified.map((p) => `~${p}`),
        ...targetSnapshotDiff.deleted.map((p) => `-${p}`),
      ]
        .slice(0, 12)
        .join(", ");
      lines.push(
        `⚠️ 被测项目目录快照告警：运行期间检测到被测目录发生文件变动（新增 ${targetSnapshotDiff.added.length} / 修改 ${targetSnapshotDiff.modified.length} / 删除 ${targetSnapshotDiff.deleted.length}：${changedPreview}）。请核查被测后端服务是否把上传文件或日志写进了源码目录！`
      );
    } else {
      lines.push("被测项目目录快照校验：通过（0 文件篡改）");
    }
  }

  if (runnerErrors.length > 0) {
    lines.push("", "### 运行器异常信息", ...runnerErrors.map((e) => `- ${e}`));
  }

  if (total === 0 && runnerErrors.length === 0) {
    lines.push(
      "",
      `⚠️ 未匹配到任何可执行用例（筛选条件：${validCaseIds.length > 0 ? `caseIds=[${validCaseIds.join(", ")}]` : ""}${trimmedGrep ? ` grep="${trimmedGrep}"` : ""}）。请核对 suites/ 下脚本中的用例标题是否包含对应 TC-xxx 编号。`
    );
  } else if (allCases.length > 0) {
    lines.push("", "### 用例执行明细");
    for (const c of allCases) {
      const tag =
        c.status === "passed" ? "[PASS]" : c.status === "failed" ? "[FAIL]" : "[SKIP]";
      lines.push(`- ${tag} (${c.track.toUpperCase()}) ${c.file} :: ${c.fullTitle} (${c.durationMs}ms)`);
      if (c.status === "failed" && c.error) {
        const indentedErr = c.error
          .split("\n")
          .slice(0, 14)
          .map((l) => `    ${l}`)
          .join("\n");
        lines.push(indentedErr);
      }
      if (c.screenshots && c.screenshots.length > 0) {
        lines.push(`    失败截图证据：${c.screenshots.join(", ")}`);
      }
    }
  }

  if (failed > 0) {
    lines.push(
      "",
      "### 失败四类归因纪律提醒",
      "- 请按「测试断言 <-> 项目契约文档 <-> 源码只读实现」做三方核对：",
      "  1. `FAIL_PRODUCT`（产品真缺陷）：**严禁修改脚本放宽断言抹绿**！请定位被测源码文件与行号，连同上方失败证据路径写入《测试报告》；",
      "  2. `FAIL_AUTOMATION`（页面选择器或契约已正常改版导致脚本过时）：允许使用 `edit` 更新 `suites/` 脚本后重跑；",
      "  3. `ENV_BLOCKED`（服务拒绝连接或登录态过期）：立即停止刷屏，引导用户在右栏终端启动服务或在浏览器重新保存登录态；",
      "  4. `REQUIREMENT_GAP`（需求文档未定义或有歧义）：向用户提问确认。"
    );
  }

  return {
    isError: isRunnerError,
    text: lines.join("\n"),
    details: {
      badges,
      runId,
      counts: { total, passed, failed, skipped },
      evidencePath: evidenceRelPath,
      targetSnapshotDiff,
      usedLiveCdpBrowser,
      usedSavedAuthState: selectedE2eFiles.length > 0 && hasSavedAuth,
    },
    cases: allCases,
  };
}
