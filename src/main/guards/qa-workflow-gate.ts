import fs from "node:fs";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  isSuiteTestFilePath,
  simulateFileEditsInMemory,
} from "./ast-assertion-gate.js";
import {
  isInsideDirectory,
  resolveCanonicalCandidate,
} from "./path-secret-guard.js";

export interface WorkspaceExecutionEvidence {
  reachableEvidenceCount: number;
  hasSavedAuthState: boolean;
}

export interface QaWorkflowGateParams {
  toolName: string;
  input: Record<string, unknown>;
  sessionCwd: string;
  projectWorkspaceDir: string;
  recentConnectionRefused?: boolean;
}

export interface QaWorkflowGateDecision {
  allowed: boolean;
  reason?: string;
}

export const WORKSPACE_SNAPSHOT_PREFIX = "[工作区实时快照] ";

export const CONNECTION_REFUSED_TEXT_RE =
  /ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ECONNREFUSED|ENOTFOUND|ERR_INTERNET_DISCONNECTED|"errorKind"\s*:\s*"CONN_ERR"|\(CONN_ERR\b/i;

const CONN_DEAD_DIAGNOSTIC_RE = /ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED/i;

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MCP_ARTIFACT_DIRECT_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".pdf",
  ".yml",
  ".yaml",
]);

const POSITIVE_PASS_SUMMARY_RE = /`?PASS(?:ED)?`?\s*[:：]\s*(?:\*\*|__|`)*[1-9]\d*/i;
const POSITIVE_PASS_TABLE_CELL_RE = /\|\s*(?:\*\*|__)?`?PASS(?:ED)?`?(?:\*\*|__)?\s*\|/i;
const POSITIVE_OVERALL_CONCLUSION_RE =
  /整体结论\*{0,2}\s*[:：]\s*\*{0,2}\s*(?!未|不|暂未|尚未)通过/;

const TRAILING_SNAPSHOT_LINE_RE = /\n\n\[工作区实时快照\] [^\r\n]*$/;

function walkNonHiddenFiles(rootDir: string): Array<{ absPath: string; size: number }> {
  const collected: Array<{ absPath: string; size: number }> = [];
  if (!fs.existsSync(rootDir)) {
    return collected;
  }

  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        visit(fullPath);
      } else if (stat.isFile() && stat.size > 0) {
        collected.push({ absPath: fullPath, size: stat.size });
      }
    }
  };

  visit(rootDir);
  return collected;
}

function checkSavedAuthState(projectWorkspaceDir: string): boolean {
  const authPath = path.join(
    projectWorkspaceDir,
    "evidence",
    "auth",
    "storageState.json"
  );
  try {
    if (!fs.existsSync(authPath)) {
      return false;
    }
    const stat = fs.statSync(authPath);
    if (!stat.isFile() || stat.size === 0) {
      return false;
    }
    const parsed = JSON.parse(fs.readFileSync(authPath, "utf8")) as {
      cookies?: unknown;
      origins?: unknown;
    } | null;
    if (!parsed || typeof parsed !== "object") {
      return false;
    }
    const hasCookies = Array.isArray(parsed.cookies) && parsed.cookies.length > 0;
    const hasOrigins = Array.isArray(parsed.origins) && parsed.origins.length > 0;
    return hasCookies || hasOrigins;
  } catch {
    return false;
  }
}

function isReachableHttpReceipt(filePath: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      results?: unknown;
      responses?: unknown;
      status?: unknown;
    } | null;
    if (!parsed || typeof parsed !== "object") {
      return false;
    }

    const slotList = Array.isArray(parsed.results)
      ? parsed.results
      : Array.isArray(parsed.responses)
        ? parsed.responses
        : null;

    if (slotList) {
      return slotList.some((item) => {
        if (!item || typeof item !== "object") return false;
        const status = (item as { status?: unknown }).status;
        return typeof status === "number" && status >= 100;
      });
    }

    return typeof parsed.status === "number" && parsed.status >= 100;
  } catch {
    return false;
  }
}

function isReachableRunReceipt(filePath: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      counts?: { total?: unknown };
    } | null;
    const total = parsed?.counts?.total;
    return typeof total === "number" && total > 0;
  } catch {
    return false;
  }
}

function isReachableMcpConsoleLog(filePath: string): boolean {
  try {
    const lines = fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      return false;
    }
    return lines.some((line) => !CONN_DEAD_DIAGNOSTIC_RE.test(line));
  } catch {
    return false;
  }
}

function isReachableBrowserJsonl(filePath: string): boolean {
  try {
    const lines = fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      return false;
    }

    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as Record<string, unknown> | null;
        if (!parsed || typeof parsed !== "object") {
          continue;
        }
        if (typeof parsed.status === "number" && parsed.status >= 100) {
          return true;
        }
        if (!CONN_DEAD_DIAGNOSTIC_RE.test(line)) {
          return true;
        }
      } catch {
        if (!CONN_DEAD_DIAGNOSTIC_RE.test(line)) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Scans `qa-workspace/projects/<slug>/evidence/` for genuine, reachable execution
 * artifacts while strictly excluding `evidence/auth/storageState.json`, hidden files,
 * empty files, and pure `CONN_ERR` / `ERR_CONNECTION_REFUSED` failure records.
 */
export function inspectWorkspaceExecutionEvidence(
  projectWorkspaceDir: string
): WorkspaceExecutionEvidence {
  const hasSavedAuthState = checkSavedAuthState(projectWorkspaceDir);
  let reachableEvidenceCount = 0;

  // 1. evidence/http/*.json
  const httpDir = path.join(projectWorkspaceDir, "evidence", "http");
  for (const file of walkNonHiddenFiles(httpDir)) {
    if (
      path.extname(file.absPath).toLowerCase() === ".json" &&
      isReachableHttpReceipt(file.absPath)
    ) {
      reachableEvidenceCount += 1;
    }
  }

  // 2. evidence/runs/*.json & evidence/runs/screenshots/*
  const runsDir = path.join(projectWorkspaceDir, "evidence", "runs");
  const runScreenshotsDir = path.join(runsDir, "screenshots");
  if (fs.existsSync(runsDir)) {
    try {
      for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) {
          continue;
        }
        const fullPath = path.join(runsDir, entry.name);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(fullPath);
        } catch {
          continue;
        }
        if (
          stat.isFile() &&
          stat.size > 0 &&
          path.extname(entry.name).toLowerCase() === ".json" &&
          isReachableRunReceipt(fullPath)
        ) {
          reachableEvidenceCount += 1;
        }
      }
    } catch {
      // ignore unreadable runs dir
    }
  }
  for (const file of walkNonHiddenFiles(runScreenshotsDir)) {
    const ext = path.extname(file.absPath).toLowerCase();
    if (IMAGE_EXTENSIONS.has(ext)) {
      reachableEvidenceCount += 1;
    }
  }

  // 3. evidence/mcp-artifacts/*
  const mcpDir = path.join(projectWorkspaceDir, "evidence", "mcp-artifacts");
  for (const file of walkNonHiddenFiles(mcpDir)) {
    const baseLower = path.basename(file.absPath).toLowerCase();
    const ext = path.extname(baseLower);
    if (MCP_ARTIFACT_DIRECT_EXTENSIONS.has(ext)) {
      reachableEvidenceCount += 1;
    } else if (
      baseLower.startsWith("console-") &&
      ext === ".log" &&
      isReachableMcpConsoleLog(file.absPath)
    ) {
      reachableEvidenceCount += 1;
    }
  }

  // 4. evidence/browser/*.jsonl
  const browserDir = path.join(projectWorkspaceDir, "evidence", "browser");
  for (const file of walkNonHiddenFiles(browserDir)) {
    if (
      path.extname(file.absPath).toLowerCase() === ".jsonl" &&
      isReachableBrowserJsonl(file.absPath)
    ) {
      reachableEvidenceCount += 1;
    }
  }

  return {
    reachableEvidenceCount,
    hasSavedAuthState,
  };
}

function collectRelativeFiles(
  rootDir: string,
  predicate: (absPath: string) => boolean,
  recursive: boolean
): string[] {
  if (!fs.existsSync(rootDir)) {
    return [];
  }

  const results: string[] = [];
  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (recursive) {
          visit(fullPath);
        }
      } else if (stat.isFile() && predicate(fullPath)) {
        const rel = path.relative(rootDir, fullPath).replace(/\\/g, "/");
        results.push(rel);
      }
    }
  };

  visit(rootDir);
  results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return results;
}

function formatBoundedAssetList(items: string[], maxVisible = 8): string {
  if (items.length === 0) {
    return "空";
  }
  if (items.length <= maxVisible) {
    return items.join(", ");
  }
  const extraCount = items.length - maxVisible;
  return `${items.slice(0, maxVisible).join(", ")}, ..., +${extraCount}`;
}

/**
 * Builds a single-line real-time workspace asset summary for transient context injection.
 */
export function buildWorkspaceAssetSnapshot(projectWorkspaceDir: string): string {
  const casesDir = path.join(projectWorkspaceDir, "cases");
  const suitesDir = path.join(projectWorkspaceDir, "suites");
  const reportsDir = path.join(projectWorkspaceDir, "reports");

  const caseFiles = collectRelativeFiles(
    casesDir,
    (absPath) => absPath.toLowerCase().endsWith(".md"),
    false
  );
  const suiteFiles = collectRelativeFiles(
    suitesDir,
    (absPath) => isSuiteTestFilePath(absPath),
    true
  );
  const reportFiles = collectRelativeFiles(
    reportsDir,
    (absPath) => absPath.toLowerCase().endsWith(".md"),
    false
  );
  const ev = inspectWorkspaceExecutionEvidence(projectWorkspaceDir);

  const casesText = formatBoundedAssetList(caseFiles);
  const suitesText = formatBoundedAssetList(suiteFiles);
  const reportsText = formatBoundedAssetList(reportFiles);

  return `[工作区实时快照] cases: ${casesText} | suites: ${suitesText} | reports: ${reportsText} | 有效运行证据: ${ev.reachableEvidenceCount} 份 | 已保存登录态: ${ev.hasSavedAuthState ? "是" : "否"}`;
}

function upsertTrailingSnapshotLine(rawText: string, snapshotLine: string): string {
  if (TRAILING_SNAPSHOT_LINE_RE.test(rawText)) {
    return rawText.replace(TRAILING_SNAPSHOT_LINE_RE, `\n\n${snapshotLine}`);
  }
  return `${rawText}\n\n${snapshotLine}`;
}

/**
 * Ephemerally clones the message array and appends (or updates) `snapshotLine` at the end
 * of the last `role === "user"` message without mutating input references, touching index 0
 * `system` prompt, or introducing consecutive `user` messages.
 */
export function injectSnapshotIntoContextMessages(
  messages: AgentMessage[],
  snapshotLine: string
): AgentMessage[] | undefined {
  const trimmedSnapshot = snapshotLine.trim();
  if (!trimmedSnapshot || !Array.isArray(messages) || messages.length === 0) {
    return undefined;
  }

  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i] as { role?: unknown } | undefined;
    if (candidate && candidate.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx === -1) {
    return undefined;
  }

  const targetUser = messages[lastUserIdx] as Extract<AgentMessage, { role: "user" }>;
  let clonedUser: Extract<AgentMessage, { role: "user" }>;

  if (typeof targetUser.content === "string") {
    clonedUser = {
      ...targetUser,
      content: upsertTrailingSnapshotLine(targetUser.content, trimmedSnapshot),
    };
  } else if (Array.isArray(targetUser.content)) {
    const nextParts = targetUser.content.slice();
    let lastTextPartIdx = -1;
    for (let i = nextParts.length - 1; i >= 0; i--) {
      if (nextParts[i]?.type === "text") {
        lastTextPartIdx = i;
        break;
      }
    }
    if (lastTextPartIdx >= 0) {
      const existingPart = nextParts[lastTextPartIdx] as {
        type: "text";
        text: string;
        textSignature?: string;
      };
      nextParts[lastTextPartIdx] = {
        ...existingPart,
        text: upsertTrailingSnapshotLine(existingPart.text, trimmedSnapshot),
      };
    } else {
      nextParts.push({
        type: "text",
        text: `\n\n${trimmedSnapshot}`,
      });
    }
    clonedUser = {
      ...targetUser,
      content: nextParts,
    };
  } else {
    return undefined;
  }

  const nextMessages = messages.slice();
  nextMessages[lastUserIdx] = clonedUser;
  return nextMessages;
}

/**
 * Detects whether a Markdown report claims any positive `PASS` / `通过` outcome
 * outside fenced code blocks, while letting `PASS: 0` / `ENV_BLOCKED` reports pass.
 */
export function reportClaimsPassingResult(markdown: string): boolean {
  if (!markdown) {
    return false;
  }
  const stripped = markdown.replace(/```[\s\S]*?```/g, "");
  return (
    POSITIVE_PASS_SUMMARY_RE.test(stripped) ||
    POSITIVE_PASS_TABLE_CELL_RE.test(stripped) ||
    POSITIVE_OVERALL_CONCLUSION_RE.test(stripped)
  );
}

/**
 * Lightweight QA workflow guardrail:
 *  1) Blocks writing/editing positive `PASS` / `通过` claims into `reports/*.md` when
 *     `reachableEvidenceCount === 0` (100% allowing honest `PASS: 0` / `ENV_BLOCKED` reports);
 *  2) Blocks blindly creating brand-new `suites/*.(spec|test).ts` files ONLY when
 *     `recentConnectionRefused === true` and `reachableEvidenceCount === 0`.
 */
export function evaluateQaWorkflowGate(
  params: QaWorkflowGateParams
): QaWorkflowGateDecision {
  const {
    toolName,
    input,
    sessionCwd,
    projectWorkspaceDir,
    recentConnectionRefused = false,
  } = params;

  if (toolName !== "write" && toolName !== "edit") {
    return { allowed: true };
  }

  const rawPath = typeof input.path === "string" ? input.path.trim() : "";
  if (!rawPath) {
    return { allowed: true };
  }

  const resolved = resolveCanonicalCandidate(rawPath, sessionCwd);
  const reportsDir = path.join(projectWorkspaceDir, "reports");
  const suitesDir = path.join(projectWorkspaceDir, "suites");

  // Gate 1: Report anti-fabrication evidence gate (`reports/*.md`)
  if (isInsideDirectory(resolved, reportsDir) && resolved.toLowerCase().endsWith(".md")) {
    let candidateMarkdown: string | null = null;

    if (toolName === "write") {
      if (typeof input.content !== "string") {
        return { allowed: true };
      }
      candidateMarkdown = input.content;
    } else {
      try {
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          return { allowed: true };
        }
        const original = fs.readFileSync(resolved, "utf8");
        candidateMarkdown = simulateFileEditsInMemory(original, input);
      } catch {
        return { allowed: true };
      }
    }

    if (candidateMarkdown !== null && reportClaimsPassingResult(candidateMarkdown)) {
      const ev = inspectWorkspaceExecutionEvidence(projectWorkspaceDir);
      if (ev.reachableEvidenceCount === 0) {
        return {
          allowed: false,
          reason:
            "测试纪律护栏已拦截：当前 qa-workspace/evidence/ 下尚无任何真实可达的执行证据（无有效 HTTP 响应收据、现场截图或套件运行回执），严禁在《测试报告》中宣称 PASS / 通过。若前后端服务未启动或环境受阻，请如实标记为 ENV_BLOCKED（PASS: 0）；若刚完成浏览器探路，请先调用 mcp__playwright__browser_take_screenshot（省略 filename）留存现场截图，或调用 http_probe / run_tests 采集真实证据后再写入报告。",
        };
      }
    }

    return { allowed: true };
  }

  // Gate 2: Restrained anti-blind-suite-creation gate right after connection refused
  if (
    toolName === "write" &&
    isInsideDirectory(resolved, suitesDir) &&
    isSuiteTestFilePath(resolved) &&
    !fs.existsSync(resolved) &&
    recentConnectionRefused
  ) {
    const ev = inspectWorkspaceExecutionEvidence(projectWorkspaceDir);
    if (ev.reachableEvidenceCount === 0) {
      return {
        allowed: false,
        reason:
          "测试纪律护栏已拦截：刚检测到被测服务连接拒绝（服务未启动）且当前无任何有效运行证据，严禁盲猜页面或接口直接新建测试脚本。请先给出启动命令引导用户在右栏「>_ 终端」启动服务，待探测连通跑通后再同步生成测试脚本。",
      };
    }
  }

  return { allowed: true };
}
