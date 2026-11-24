import fs from "node:fs";
import path from "node:path";
import type {
  HttpEvidenceReceiptDetail,
  HttpEvidenceSlotResponse,
  RunEvidenceReceiptDetail,
  WaterfallHttpSummary,
  WaterfallIndexPayload,
  WaterfallReceiptPayload,
  WaterfallRunSummary,
  WaterfallTone,
} from "../../shared/ipc-types.js";
import type { ConfigStore } from "../config-store.js";
import {
  isBlockedSecretPath,
  isInsideDirectory,
  resolveCanonicalCandidate,
} from "../guards/path-secret-guard.js";
import { readWorkspaceImageAsDataUrl } from "./markdown-html-exporter.js";

function normalizePathKey(absPath: string): string {
  const resolved = path.resolve(absPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function hasExplicitDotDotSegment(rawPath: string): boolean {
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPath);
}

/**
 * Resolves `<qaWorkspaceRoot>/projects/<slug>` without creating any directory on disk.
 * - `projectId === "_unbound"` -> `_unbound`
 * - `!projectId` (`null` / `""`) -> falls back to active project or `_unbound`
 * - Explicit `projectId` not found in registry -> returns `null` (prevents cross-project fallback)
 */
export function resolveReadOnlyProjectWorkspace(
  configStore: ConfigStore,
  projectId?: string | null
): { effectiveProjectId: string; projectWorkspaceDir: string } | null {
  const trimmed = typeof projectId === "string" ? projectId.trim() : "";

  if (trimmed === "_unbound") {
    return {
      effectiveProjectId: "_unbound",
      projectWorkspaceDir: path.join(configStore.qaWorkspaceRoot, "projects", "_unbound"),
    };
  }

  if (!trimmed) {
    const active = configStore.getActiveProject();
    if (active) {
      return {
        effectiveProjectId: active.id,
        projectWorkspaceDir: path.join(configStore.qaWorkspaceRoot, "projects", active.slug),
      };
    }
    return {
      effectiveProjectId: "_unbound",
      projectWorkspaceDir: path.join(configStore.qaWorkspaceRoot, "projects", "_unbound"),
    };
  }

  const reg = configStore.loadProjectsRegistry();
  const matched = reg.projects.find((p) => p.id === trimmed);
  if (!matched) {
    return null;
  }

  return {
    effectiveProjectId: matched.id,
    projectWorkspaceDir: path.join(configStore.qaWorkspaceRoot, "projects", matched.slug),
  };
}

export function parseRouteAndQuery(rawUrl: string): {
  routePath: string;
  queryString: string;
} {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) {
    return { routePath: "/", queryString: "" };
  }

  try {
    const parsed = new URL(trimmed);
    return {
      routePath: parsed.pathname || "/",
      queryString: parsed.search.startsWith("?") ? parsed.search.slice(1) : parsed.search,
    };
  } catch {
    const hashIdx = trimmed.indexOf("#");
    const withoutHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
    const qIdx = withoutHash.indexOf("?");
    if (qIdx === -1) {
      return { routePath: withoutHash || "/", queryString: "" };
    }
    return {
      routePath: withoutHash.slice(0, qIdx) || "/",
      queryString: withoutHash.slice(qIdx + 1),
    };
  }
}

function hasConcurrentAnomalyWarning(responses: HttpEvidenceSlotResponse[]): boolean {
  for (const r of responses) {
    if (!r.body || typeof r.body !== "object" || Array.isArray(r.body)) {
      continue;
    }
    const obj = r.body as Record<string, unknown>;
    if (obj.ok === false) return true;
    if (typeof obj.warning === "string" && obj.warning.trim().length > 0) return true;
    if (typeof obj.error === "string" && obj.error.trim().length > 0) return true;
  }
  return false;
}

export function summarizeHttpStatusAndTone(
  responses: HttpEvidenceSlotResponse[],
  concurrency: number
): {
  status?: number;
  statusLabel: string;
  tone: WaterfallTone;
  responseSizeBytes: number;
} {
  let responseSizeBytes = 0;
  for (const r of responses) {
    if (typeof r.bodyByteLength === "number" && Number.isFinite(r.bodyByteLength)) {
      responseSizeBytes += Math.max(0, Math.round(r.bodyByteLength));
    } else if (typeof r.body === "string") {
      responseSizeBytes += Buffer.byteLength(r.body, "utf-8");
    } else if (r.body !== undefined && r.body !== null) {
      try {
        responseSizeBytes += Buffer.byteLength(JSON.stringify(r.body), "utf-8");
      } catch {
        // Ignore non-serializable fallback
      }
    }
  }

  if (responses.length === 0) {
    return {
      status: undefined,
      statusLabel: "ERR",
      tone: "fail",
      responseSizeBytes,
    };
  }

  const effectiveConcurrency = Math.max(1, Math.round(concurrency || responses.length));
  const hasNetworkOr5xx = responses.some(
    (r) => r.status === undefined || Boolean(r.errorKind) || (r.status ?? 0) >= 500
  );
  const has4xx = responses.some(
    (r) => typeof r.status === "number" && r.status >= 400 && r.status < 500
  );

  if (effectiveConcurrency <= 1) {
    const first = responses[0];
    if (!first || first.status === undefined || Boolean(first.errorKind)) {
      return {
        status: undefined,
        statusLabel: "ERR",
        tone: "fail",
        responseSizeBytes,
      };
    }
    const code = first.status;
    const tone: WaterfallTone =
      code >= 500 ? "fail" : code >= 400 ? "warn" : "pass";
    return {
      status: code,
      statusLabel: String(code),
      tone,
      responseSizeBytes,
    };
  }

  const countsByKey = new Map<string, number>();
  for (const r of responses) {
    const key =
      r.status !== undefined && !r.errorKind ? String(r.status) : "ERR";
    countsByKey.set(key, (countsByKey.get(key) ?? 0) + 1);
  }

  const statusLabel = Array.from(countsByKey.entries())
    .map(([key, count]) => `${key}×${count}`)
    .join("/");

  const firstNumericStatus = responses.find((r) => typeof r.status === "number")?.status;

  let tone: WaterfallTone = "pass";
  if (hasNetworkOr5xx) {
    tone = "fail";
  } else if (
    has4xx ||
    countsByKey.size > 1 ||
    hasConcurrentAnomalyWarning(responses)
  ) {
    tone = "warn";
  }

  return {
    status: firstNumericStatus,
    statusLabel,
    tone,
    responseSizeBytes,
  };
}

interface CandidateReceiptFile {
  anchoredFilePath: string;
  name: string;
  mtimeMs: number;
}

function collectSafeDirectJsonFiles(
  allowedDir: string,
  suffixFilter = ".json"
): CandidateReceiptFile[] {
  if (!fs.existsSync(allowedDir)) {
    return [];
  }

  let stDir: fs.Stats;
  try {
    stDir = fs.statSync(allowedDir);
  } catch {
    return [];
  }
  if (!stDir.isDirectory()) {
    return [];
  }

  const canonicalDir = resolveCanonicalCandidate(allowedDir, allowedDir);
  const normCanonicalDir = normalizePathKey(canonicalDir);

  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(allowedDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const out: CandidateReceiptFile[] = [];
  for (const d of dirents) {
    const lowerName = d.name.toLowerCase();
    if (!lowerName.endsWith(suffixFilter)) continue;
    if (d.name.startsWith(".")) continue;
    if (isBlockedSecretPath(d.name)) continue;

    const rawCandidate = path.join(allowedDir, d.name);
    if (isBlockedSecretPath(rawCandidate)) continue;

    const canonicalFile = resolveCanonicalCandidate(rawCandidate, allowedDir);
    if (
      !isInsideDirectory(canonicalFile, canonicalDir) ||
      normalizePathKey(path.dirname(canonicalFile)) !== normCanonicalDir ||
      isBlockedSecretPath(canonicalFile) ||
      isBlockedSecretPath(path.basename(canonicalFile))
    ) {
      continue;
    }

    let st: fs.Stats;
    try {
      st = fs.statSync(canonicalFile);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;

    out.push({
      anchoredFilePath: path.join(allowedDir, path.basename(canonicalFile)),
      name: d.name,
      mtimeMs: st.mtimeMs,
    });
  }

  return out;
}

function validateEvidenceReceiptPath(
  projectWorkspaceDir: string,
  rawFilePath: string
): { kind: "http" | "run"; anchoredPath: string; canonicalPath: string } {
  const trimmed = typeof rawFilePath === "string" ? rawFilePath.trim() : "";
  if (!trimmed || trimmed.includes("\0")) {
    throw new Error("安全拦截：缺少有效的证据收据文件路径");
  }

  if (hasExplicitDotDotSegment(trimmed)) {
    throw new Error("安全拦截：禁止通过 .. 越界访问证据目录");
  }

  if (isBlockedSecretPath(trimmed)) {
    throw new Error("安全拦截：禁止访问敏感密钥或登录态文件");
  }

  if (!fs.existsSync(projectWorkspaceDir)) {
    throw new Error("安全拦截：当前项目的证据目录不存在");
  }

  const normPosix = trimmed.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  const rewritten = normPosix.startsWith("qa-workspace/")
    ? path.join(projectWorkspaceDir, normPosix.slice("qa-workspace/".length))
    : trimmed;

  if (hasExplicitDotDotSegment(rewritten) || isBlockedSecretPath(rewritten)) {
    throw new Error("安全拦截：非法的证据收据路径");
  }

  const canonicalCandidate = resolveCanonicalCandidate(rewritten, projectWorkspaceDir);
  if (
    !isInsideDirectory(canonicalCandidate, projectWorkspaceDir) ||
    isBlockedSecretPath(canonicalCandidate) ||
    isBlockedSecretPath(path.basename(canonicalCandidate))
  ) {
    throw new Error("安全拦截：仅允许读取当前绑定项目隔离工作区内的非敏感证据收据");
  }

  if (path.extname(canonicalCandidate).toLowerCase() !== ".json") {
    throw new Error("安全拦截：仅允许读取 .json 格式的证据收据");
  }

  const httpDir = path.join(projectWorkspaceDir, "evidence", "http");
  const runsDir = path.join(projectWorkspaceDir, "evidence", "runs");

  let matchedKind: "http" | "run" | null = null;
  let matchedAllowedDir = "";

  if (fs.existsSync(httpDir)) {
    const canonicalHttpDir = resolveCanonicalCandidate(httpDir, httpDir);
    if (
      isInsideDirectory(canonicalCandidate, canonicalHttpDir) &&
      normalizePathKey(path.dirname(canonicalCandidate)) ===
        normalizePathKey(canonicalHttpDir)
    ) {
      matchedKind = "http";
      matchedAllowedDir = httpDir;
    }
  }

  if (!matchedKind && fs.existsSync(runsDir)) {
    const canonicalRunsDir = resolveCanonicalCandidate(runsDir, runsDir);
    if (
      isInsideDirectory(canonicalCandidate, canonicalRunsDir) &&
      normalizePathKey(path.dirname(canonicalCandidate)) ===
        normalizePathKey(canonicalRunsDir)
    ) {
      matchedKind = "run";
      matchedAllowedDir = runsDir;
    }
  }

  if (!matchedKind) {
    throw new Error(
      "安全拦截：仅允许读取当前项目 evidence/http/*.json 或 evidence/runs/*.json 收据"
    );
  }

  let st: fs.Stats;
  try {
    st = fs.statSync(canonicalCandidate);
  } catch {
    throw new Error("证据收据文件不存在");
  }
  if (!st.isFile()) {
    throw new Error("目标路径不是有效的证据收据文件");
  }

  return {
    kind: matchedKind,
    anchoredPath: path.join(matchedAllowedDir, path.basename(canonicalCandidate)),
    canonicalPath: canonicalCandidate,
  };
}

function normalizeHttpReceiptDetail(raw: unknown): HttpEvidenceReceiptDetail | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const reqObj =
    obj.request && typeof obj.request === "object" && !Array.isArray(obj.request)
      ? (obj.request as Record<string, unknown>)
      : null;
  if (!reqObj || typeof reqObj.url !== "string") return null;

  const rawResponses = Array.isArray(obj.responses) ? obj.responses : [];
  const responses: HttpEvidenceSlotResponse[] = rawResponses
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object" && !Array.isArray(item))
    )
    .map((r, idx) => ({
      slot: typeof r.slot === "number" ? r.slot : idx + 1,
      durationMs:
        typeof r.durationMs === "number" && Number.isFinite(r.durationMs)
          ? Math.max(0, Math.round(r.durationMs))
          : 0,
      status: typeof r.status === "number" ? r.status : undefined,
      statusText: typeof r.statusText === "string" ? r.statusText : undefined,
      redirected: typeof r.redirected === "boolean" ? r.redirected : undefined,
      finalUrl: typeof r.finalUrl === "string" ? r.finalUrl : undefined,
      headers:
        r.headers && typeof r.headers === "object" && !Array.isArray(r.headers)
          ? (r.headers as Record<string, string>)
          : undefined,
      bodyByteLength:
        typeof r.bodyByteLength === "number" ? r.bodyByteLength : undefined,
      body: r.body,
      errorKind: typeof r.errorKind === "string" ? r.errorKind : undefined,
      errorCode: typeof r.errorCode === "string" ? r.errorCode : undefined,
      errorMessage: typeof r.errorMessage === "string" ? r.errorMessage : undefined,
    }));

  const concurrency =
    typeof reqObj.concurrency === "number" && reqObj.concurrency >= 1
      ? Math.round(reqObj.concurrency)
      : Math.max(1, responses.length);

  return {
    capturedAt: typeof obj.capturedAt === "string" ? obj.capturedAt : "",
    request: {
      method:
        typeof reqObj.method === "string" && reqObj.method.trim()
          ? reqObj.method.trim().toUpperCase()
          : "GET",
      url: reqObj.url,
      concurrency,
      timeoutMs: typeof reqObj.timeoutMs === "number" ? reqObj.timeoutMs : undefined,
      followRedirects:
        typeof reqObj.followRedirects === "boolean"
          ? reqObj.followRedirects
          : undefined,
      autoInjectedCookieCount:
        typeof reqObj.autoInjectedCookieCount === "number"
          ? Math.max(0, Math.round(reqObj.autoInjectedCookieCount))
          : 0,
      headers:
        reqObj.headers &&
        typeof reqObj.headers === "object" &&
        !Array.isArray(reqObj.headers)
          ? (reqObj.headers as Record<string, string>)
          : undefined,
      body: reqObj.body,
      multipart:
        reqObj.multipart &&
        typeof reqObj.multipart === "object" &&
        !Array.isArray(reqObj.multipart)
          ? (reqObj.multipart as HttpEvidenceReceiptDetail["request"]["multipart"])
          : undefined,
    },
    totalDurationMs:
      typeof obj.totalDurationMs === "number" && Number.isFinite(obj.totalDurationMs)
        ? Math.max(0, Math.round(obj.totalDurationMs))
        : 0,
    responses,
  };
}

function normalizeRunReceiptDetail(
  raw: unknown,
  fallbackId: string
): RunEvidenceReceiptDetail | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawCounts =
    obj.counts && typeof obj.counts === "object" && !Array.isArray(obj.counts)
      ? (obj.counts as Record<string, unknown>)
      : null;

  const rawCases = Array.isArray(obj.cases) ? obj.cases : [];
  const cases: RunEvidenceReceiptDetail["cases"] = rawCases
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object" && !Array.isArray(item))
    )
    .map((c) => {
      const status: "passed" | "failed" | "skipped" =
        c.status === "failed"
          ? "failed"
          : c.status === "skipped"
            ? "skipped"
            : "passed";
      const track: "api" | "e2e" = c.track === "e2e" ? "e2e" : "api";
      return {
        track,
        file: typeof c.file === "string" ? c.file : "suites/unknown",
        title: typeof c.title === "string" ? c.title : "unnamed",
        fullTitle:
          typeof c.fullTitle === "string" && c.fullTitle.trim()
            ? c.fullTitle
            : typeof c.title === "string"
              ? c.title
              : "unnamed",
        status,
        durationMs:
          typeof c.durationMs === "number" && Number.isFinite(c.durationMs)
            ? Math.max(0, Math.round(c.durationMs))
            : 0,
        error: typeof c.error === "string" ? c.error : undefined,
        screenshots: Array.isArray(c.screenshots)
          ? c.screenshots.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
          : undefined,
      };
    });

  const passed =
    typeof rawCounts?.passed === "number"
      ? rawCounts.passed
      : cases.filter((c) => c.status === "passed").length;
  const failed =
    typeof rawCounts?.failed === "number"
      ? rawCounts.failed
      : cases.filter((c) => c.status === "failed").length;
  const skipped =
    typeof rawCounts?.skipped === "number"
      ? rawCounts.skipped
      : cases.filter((c) => c.status === "skipped").length;
  const total =
    typeof rawCounts?.total === "number"
      ? rawCounts.total
      : passed + failed + skipped;

  const rawDiff =
    obj.targetSnapshotDiff &&
    typeof obj.targetSnapshotDiff === "object" &&
    !Array.isArray(obj.targetSnapshotDiff)
      ? (obj.targetSnapshotDiff as Record<string, unknown>)
      : undefined;

  return {
    runId:
      typeof obj.runId === "string" && obj.runId.trim()
        ? obj.runId.trim()
        : fallbackId,
    timestamp: typeof obj.timestamp === "string" ? obj.timestamp : "",
    durationMs:
      typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs)
        ? Math.max(0, Math.round(obj.durationMs))
        : 0,
    track: typeof obj.track === "string" ? obj.track : "auto",
    filter:
      obj.filter && typeof obj.filter === "object" && !Array.isArray(obj.filter)
        ? (obj.filter as RunEvidenceReceiptDetail["filter"])
        : undefined,
    counts: { total, passed, failed, skipped },
    badges: Array.isArray(obj.badges)
      ? (obj.badges as RunEvidenceReceiptDetail["badges"])
      : undefined,
    usedLiveCdpBrowser: Boolean(obj.usedLiveCdpBrowser),
    usedSavedAuthState: Boolean(obj.usedSavedAuthState),
    targetSnapshotDiff: rawDiff
      ? {
          mutated: Boolean(rawDiff.mutated),
          added: Array.isArray(rawDiff.added)
            ? rawDiff.added.filter((x): x is string => typeof x === "string")
            : [],
          modified: Array.isArray(rawDiff.modified)
            ? rawDiff.modified.filter((x): x is string => typeof x === "string")
            : [],
          deleted: Array.isArray(rawDiff.deleted)
            ? rawDiff.deleted.filter((x): x is string => typeof x === "string")
            : [],
          scannedFiles:
            typeof rawDiff.scannedFiles === "number" ? rawDiff.scannedFiles : 0,
          truncated: Boolean(rawDiff.truncated),
        }
      : undefined,
    runnerErrors: Array.isArray(obj.runnerErrors)
      ? obj.runnerErrors.filter((e): e is string => typeof e === "string" && Boolean(e.trim()))
      : undefined,
    cases,
  };
}

export function listProjectWaterfallIndex(
  configStore: ConfigStore,
  projectId?: string | null,
  limitPerTrack = 120
): WaterfallIndexPayload {
  const clampedLimit = Math.max(1, Math.min(500, Math.round(limitPerTrack || 120)));
  const ws = resolveReadOnlyProjectWorkspace(configStore, projectId);
  if (!ws || !fs.existsSync(ws.projectWorkspaceDir)) {
    return {
      projectId: ws?.effectiveProjectId ?? (projectId || "_unbound"),
      httpRequests: [],
      suiteRuns: [],
    };
  }

  const httpDir = path.join(ws.projectWorkspaceDir, "evidence", "http");
  const runsDir = path.join(ws.projectWorkspaceDir, "evidence", "runs");

  // 1. Scan HTTP receipts: take latest `clampedLimit` and sort ascending by `capturedAt`
  const httpCandidates = collectSafeDirectJsonFiles(httpDir, ".json");
  if (httpCandidates.length > clampedLimit * 3) {
    httpCandidates.sort(
      (a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name)
    );
    httpCandidates.length = clampedLimit * 3;
  }

  const parsedHttp: Array<{ item: WaterfallHttpSummary; sortTs: number; name: string }> = [];
  for (const cand of httpCandidates) {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(fs.readFileSync(cand.anchoredFilePath, "utf-8"));
    } catch {
      continue;
    }
    const detail = normalizeHttpReceiptDetail(rawJson);
    if (!detail) continue;

    const { routePath, queryString } = parseRouteAndQuery(detail.request.url);
    const { status, statusLabel, tone, responseSizeBytes } =
      summarizeHttpStatusAndTone(detail.responses, detail.request.concurrency);

    const parsedTs = Date.parse(detail.capturedAt);
    const sortTs = Number.isFinite(parsedTs) ? parsedTs : cand.mtimeMs;
    const capturedAt = detail.capturedAt || new Date(cand.mtimeMs).toISOString();

    parsedHttp.push({
      sortTs,
      name: cand.name,
      item: {
        id: path.basename(cand.name, ".json"),
        filePath: cand.anchoredFilePath,
        capturedAt,
        method: detail.request.method,
        url: detail.request.url,
        routePath,
        queryString,
        concurrency: detail.request.concurrency,
        totalDurationMs: detail.totalDurationMs,
        autoInjectedCookieCount: detail.request.autoInjectedCookieCount ?? 0,
        responseSizeBytes,
        status,
        statusLabel,
        tone,
      },
    });
  }

  // Pick latest `clampedLimit` items first, then return in ascending `capturedAt` order (latest at end)
  parsedHttp.sort((a, b) => b.sortTs - a.sortTs || b.name.localeCompare(a.name));
  const latestHttp = parsedHttp.slice(0, clampedLimit);
  latestHttp.sort((a, b) => a.sortTs - b.sortTs || a.name.localeCompare(b.name));
  const httpRequests = latestHttp.map((entry) => entry.item);

  // 2. Scan Suite Run receipts (`evidence/runs/*-run.json`), sorted descending by `timestamp`
  const runCandidates = collectSafeDirectJsonFiles(runsDir, "-run.json");
  if (runCandidates.length > clampedLimit * 3) {
    runCandidates.sort(
      (a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name)
    );
    runCandidates.length = clampedLimit * 3;
  }

  const parsedRuns: Array<{ item: WaterfallRunSummary; sortTs: number; name: string }> = [];
  for (const cand of runCandidates) {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(fs.readFileSync(cand.anchoredFilePath, "utf-8"));
    } catch {
      continue;
    }
    const fallbackRunId = cand.name.replace(/-run\.json$/i, "");
    const detail = normalizeRunReceiptDetail(rawJson, fallbackRunId);
    if (!detail) continue;

    const parsedTs = Date.parse(detail.timestamp);
    const sortTs = Number.isFinite(parsedTs) ? parsedTs : cand.mtimeMs;
    const timestamp = detail.timestamp || new Date(cand.mtimeMs).toISOString();

    parsedRuns.push({
      sortTs,
      name: cand.name,
      item: {
        runId: detail.runId,
        filePath: cand.anchoredFilePath,
        timestamp,
        durationMs: detail.durationMs,
        track: detail.track,
        counts: detail.counts,
        snapshotMutated: Boolean(detail.targetSnapshotDiff?.mutated),
        usedLiveCdpBrowser: Boolean(detail.usedLiveCdpBrowser),
        usedSavedAuthState: Boolean(detail.usedSavedAuthState),
        hasRunnerError: Boolean(detail.runnerErrors?.length),
      },
    });
  }

  parsedRuns.sort((a, b) => b.sortTs - a.sortTs || b.name.localeCompare(a.name));
  const suiteRuns = parsedRuns.slice(0, clampedLimit).map((entry) => entry.item);

  return {
    projectId: ws.effectiveProjectId,
    httpRequests,
    suiteRuns,
  };
}

export function readProjectEvidenceReceipt(
  configStore: ConfigStore,
  projectId: string | null | undefined,
  filePath: string
): WaterfallReceiptPayload {
  const ws = resolveReadOnlyProjectWorkspace(configStore, projectId);
  if (!ws) {
    throw new Error("安全拦截：未找到对应的绑定项目隔离工作区");
  }

  const validated = validateEvidenceReceiptPath(ws.projectWorkspaceDir, filePath);
  const rawText = fs.readFileSync(validated.canonicalPath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `证据收据 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (validated.kind === "http") {
    const detail = normalizeHttpReceiptDetail(parsed);
    if (!detail) {
      throw new Error("HTTP 证据收据结构不合法");
    }
    return {
      kind: "http",
      filePath: validated.anchoredPath,
      receipt: detail,
    };
  }

  const fallbackRunId = path
    .basename(validated.anchoredPath, ".json")
    .replace(/-run$/i, "");
  const runDetail = normalizeRunReceiptDetail(parsed, fallbackRunId);
  if (!runDetail) {
    throw new Error("测试套件运行证据收据结构不合法");
  }
  return {
    kind: "run",
    filePath: validated.anchoredPath,
    receipt: runDetail,
  };
}

export function readProjectEvidenceScreenshot(
  configStore: ConfigStore,
  projectId: string | null | undefined,
  receiptFilePath: string,
  imageSrc: string
): { ok: boolean; dataUrl?: string; name?: string; reason?: string } {
  const ws = resolveReadOnlyProjectWorkspace(configStore, projectId);
  if (!ws) {
    return { ok: false, reason: "安全拦截：未找到对应的绑定项目隔离工作区" };
  }

  let validatedReceipt: ReturnType<typeof validateEvidenceReceiptPath>;
  try {
    validatedReceipt = validateEvidenceReceiptPath(
      ws.projectWorkspaceDir,
      receiptFilePath
    );
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "非法的运行收据路径",
    };
  }

  if (validatedReceipt.kind !== "run") {
    return {
      ok: false,
      reason: "安全拦截：仅允许从当前项目 evidence/runs/ 运行收据解析失败截图",
    };
  }

  const res = readWorkspaceImageAsDataUrl(
    imageSrc ?? "",
    validatedReceipt.anchoredPath,
    ws.projectWorkspaceDir
  );

  return {
    ok: res.ok,
    dataUrl: res.dataUrl,
    name: res.resolvedName,
    reason: res.reason,
  };
}
