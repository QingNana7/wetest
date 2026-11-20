import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import type { ProjectProfile, UiToolBadge } from "../../shared/ipc-types.js";
import {
  evaluateToolCallGuard,
  resolveCanonicalCandidate,
  type GuardBoundaryContext,
} from "../guards/path-secret-guard.js";
import { rewriteWorkspaceAliasInToolArgs } from "../services/composer-attachments.js";

const ALLOWED_METHODS = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

const BLOCKED_CLOUD_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "100.100.100.200",
  "metadata.google.internal",
  "metadata.goog",
  "fd00:ec2::254",
]);

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "api-key",
]);

const SENSITIVE_BODY_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "client_secret",
  "clientsecret",
  "token",
  "access_token",
  "accesstoken",
  "refresh_token",
  "refreshtoken",
  "id_token",
  "api_key",
  "apikey",
  "private_key",
  "privatekey",
  "cookie",
  "sessionid",
]);

const SINGLE_BODY_PREVIEW_LIMIT = 8192;
const CONCURRENT_BODY_PREVIEW_LIMIT = 2048;
const MAX_MULTIPART_FILE_BYTES = 50 * 1024 * 1024; // 50MB

export const HttpProbeParamsSchema = Type.Object({
  method: Type.Optional(
    Type.Union(
      [
        Type.Literal("GET"),
        Type.Literal("POST"),
        Type.Literal("PUT"),
        Type.Literal("PATCH"),
        Type.Literal("DELETE"),
        Type.Literal("HEAD"),
        Type.Literal("OPTIONS"),
      ],
      { description: "HTTP 请求方法（默认 GET）" }
    )
  ),
  url: Type.String({
    description:
      "完整 http(s):// 地址，或以 / 开头的相对接口路径（自动拼接当前绑定项目的 apiBaseUrl || frontendUrl）",
  }),
  headers: Type.Optional(
    Type.Record(Type.String(), Type.String(), {
      description: "附加 HTTP 请求头键值对",
    })
  ),
  body: Type.Optional(
    Type.Unknown({
      description:
        "请求体（字符串原样发送；对象或数组自动 JSON.stringify 并在未指定 Content-Type 时默认附加 application/json；与 multipart 互斥）",
    })
  ),
  multipart: Type.Optional(
    Type.Object(
      {
        fields: Type.Optional(Type.Record(Type.String(), Type.String())),
        files: Type.Optional(
          Type.Array(
            Type.Object({
              field: Type.String({ description: "表单文件字段名" }),
              path: Type.Optional(
                Type.String({
                  description:
                    "项目只读目录或 qa-workspace/attachments/... 内的本地文件路径",
                })
              ),
              filename: Type.Optional(Type.String({ description: "上传文件名" })),
              contentType: Type.Optional(Type.String({ description: "文件 MIME 类型" })),
              content: Type.Optional(
                Type.String({ description: "内联小文本样本内容（与 path 二选一）" })
              ),
            })
          )
        ),
      },
      { description: "Multipart 表单上传载荷（与 body 互斥）" }
    )
  ),
  timeoutMs: Type.Optional(
    Type.Number({
      description: "单路请求超时毫秒数（默认 15000，允许范围 500..60000）",
    })
  ),
  concurrency: Type.Optional(
    Type.Number({
      description: "并发请求路数（默认 1，硬性限制 1..5 整数，用于幂等性与轻量竞态探测）",
    })
  ),
  followRedirects: Type.Optional(
    Type.Boolean({
      description: "是否自动跟随 3xx 重定向（默认 true；设为 false 可捕获 301/302/307 响应头）",
    })
  ),
  useSavedCookies: Type.Optional(
    Type.Boolean({
      description: "同源或绑定域名请求是否自动附加已保存的 storageState.json 登录态 Cookie（默认 true）",
    })
  ),
});

export type HttpProbeParams = Static<typeof HttpProbeParamsSchema>;

export interface HttpProbeDetails {
  badges: UiToolBadge[];
  evidenceRelPath?: string;
  statusSummary: string;
  autoInjectedCookieCount?: number;
}

export interface HttpProbeToolOptions {
  sessionCwd: string;
  projectWorkspaceDir: string;
  guardCtx: GuardBoundaryContext;
  getProjectProfile: () => ProjectProfile | null;
}

interface PlaywrightSavedCookie {
  name?: string;
  value?: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
}

interface PlaywrightStorageState {
  cookies?: PlaywrightSavedCookie[];
  origins?: Array<{ origin?: string }>;
}

interface PreparedMultipartFile {
  field: string;
  filename: string;
  contentType: string;
  bytes: Uint8Array;
  sizeBytes: number;
  sourceLabel: string;
}

interface ProbeSlotResult {
  slot: number;
  durationMs: number;
  status?: number;
  statusText?: string;
  redirected?: boolean;
  finalUrl?: string;
  headers?: Record<string, string>;
  bodyByteLength?: number;
  bodyText?: string;
  errorKind?: "TIMEOUT" | "CONN_ERR";
  errorCode?: string;
  errorMessage?: string;
}

function normalizeHostname(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

function isLoopbackHostname(rawHost: string): boolean {
  const bare = normalizeHostname(rawHost);
  return bare === "localhost" || bare === "127.0.0.1" || bare === "::1";
}

function parseBaseUrlSafe(rawBase: string): URL | null {
  const trimmed = rawBase.trim();
  if (!trimmed) return null;
  try {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      const hasPortOnly = /^[a-z0-9.-]+:\d+(\/|$)/i.test(trimmed);
      return new URL(hasPortOnly ? `http://${trimmed}` : trimmed);
    }
    return new URL(`http://${trimmed}`);
  } catch {
    return null;
  }
}

export function resolveProbeTargetUrl(
  rawUrl: string,
  project: ProjectProfile | null
): { ok: true; url: URL } | { ok: false; error: string } {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "参数错误：url 不能为空。" };
  }

  let resolvedUrl: URL;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  const isHostWithPortNoScheme = /^[a-z0-9.-]+:\d+(\/|$)/i.test(trimmed);

  if (schemeMatch && !isHostWithPortNoScheme) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== "http" && scheme !== "https") {
      return {
        ok: false,
        error: `协议安全拦截：http_probe 仅允许访问 http:// 或 https:// 协议，已拒绝 "${trimmed}"。`,
      };
    }
    try {
      resolvedUrl = new URL(trimmed);
    } catch {
      return { ok: false, error: `参数错误：无法解析目标 URL "${trimmed}"。` };
    }
  } else if (isHostWithPortNoScheme) {
    try {
      resolvedUrl = new URL(`http://${trimmed}`);
    } catch {
      return { ok: false, error: `参数错误：无法解析目标 URL "${trimmed}"。` };
    }
  } else {
    const rawBase = (project?.apiBaseUrl || project?.frontendUrl || "").trim();
    if (!rawBase) {
      return {
        ok: false,
        error:
          "缺少基准 URL：当前绑定项目尚未配置后端 API 地址（apiBaseUrl）或前端地址（frontendUrl）。请传入完整 http(s):// 地址，或在左侧项目设置中补充服务地址。",
      };
    }
    const baseObj = parseBaseUrlSafe(rawBase);
    if (!baseObj || (baseObj.protocol !== "http:" && baseObj.protocol !== "https:")) {
      return {
        ok: false,
        error: `配置错误：项目的基准地址 "${rawBase}" 不是合法的 http(s):// URL。`,
      };
    }

    const basePath = baseObj.pathname.replace(/\/+$/, "");
    const relWithSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    const qIdx = relWithSlash.search(/[?#]/);
    const relPathname = qIdx === -1 ? relWithSlash : relWithSlash.slice(0, qIdx);
    const relSuffix = qIdx === -1 ? "" : relWithSlash.slice(qIdx);

    const alreadyHasBasePrefix =
      Boolean(basePath) &&
      basePath !== "/" &&
      (relPathname === basePath || relPathname.startsWith(`${basePath}/`));

    const combinedPath = alreadyHasBasePrefix
      ? `${relPathname}${relSuffix}`
      : `${basePath}${relPathname}${relSuffix}`;

    try {
      resolvedUrl = new URL(combinedPath, baseObj.origin);
    } catch {
      return {
        ok: false,
        error: `参数错误：无法将相对路径 "${trimmed}" 与基准地址 "${rawBase}" 拼接为有效 URL。`,
      };
    }
  }

  if (resolvedUrl.protocol !== "http:" && resolvedUrl.protocol !== "https:") {
    return {
      ok: false,
      error: `协议安全拦截：http_probe 仅允许 http:// 或 https:// 协议，已拒绝 "${resolvedUrl.href}"。`,
    };
  }

  const bareHost = normalizeHostname(resolvedUrl.hostname);
  if (BLOCKED_CLOUD_METADATA_HOSTS.has(bareHost)) {
    return {
      ok: false,
      error: `安全护栏拦截：禁止探测云平台实例元数据敏感地址 "${resolvedUrl.hostname}"。`,
    };
  }

  return { ok: true, url: resolvedUrl };
}

export function isSensitiveHeaderName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return SENSITIVE_HEADER_NAMES.has(lower);
}

export function isSensitiveBodyKey(key: string): boolean {
  const lower = key.trim().toLowerCase();
  return SENSITIVE_BODY_KEYS.has(lower);
}

export function redactHeadersMap(
  headers?: Record<string, string>
): Record<string, string> | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (isSensitiveHeaderName(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = typeof v === "string" ? v : String(v ?? "");
    }
  }
  return out;
}

export function redactSensitiveJsonValue(val: unknown, depth = 0): unknown {
  if (depth > 16 || val === null || val === undefined) return val;
  if (Array.isArray(val)) {
    return val.map((item) => redactSensitiveJsonValue(item, depth + 1));
  }
  if (typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (isSensitiveBodyKey(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveJsonValue(v, depth + 1);
      }
    }
    return out;
  }
  return val;
}

function redactBodyForReceiptAndPreview(rawBody: unknown): unknown {
  if (rawBody === undefined || rawBody === null) return rawBody;
  if (typeof rawBody === "string") {
    const trimmed = rawBody.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsed = JSON.parse(trimmed);
        return redactSensitiveJsonValue(parsed);
      } catch {
        return rawBody;
      }
    }
    return rawBody;
  }
  return redactSensitiveJsonValue(rawBody);
}

export function redactHttpProbeArgsForPreview(
  args: Record<string, unknown>
): Record<string, unknown> {
  const clone: Record<string, unknown> = { ...args };
  if (clone.headers && typeof clone.headers === "object" && !Array.isArray(clone.headers)) {
    clone.headers = redactHeadersMap(clone.headers as Record<string, string>);
  }
  if ("body" in clone && clone.body !== undefined) {
    clone.body = redactBodyForReceiptAndPreview(clone.body);
  }
  if (clone.multipart && typeof clone.multipart === "object" && !Array.isArray(clone.multipart)) {
    const mp = { ...(clone.multipart as Record<string, unknown>) };
    if (mp.fields && typeof mp.fields === "object" && !Array.isArray(mp.fields)) {
      mp.fields = redactSensitiveJsonValue(mp.fields);
    }
    if (Array.isArray(mp.files)) {
      mp.files = mp.files.map((f) => {
        if (!f || typeof f !== "object") return f;
        const item = { ...(f as Record<string, unknown>) };
        if (typeof item.content === "string" && item.content.length > 120) {
          item.content = `${item.content.slice(0, 120)}… (${item.content.length} chars)`;
        }
        return item;
      });
    }
    clone.multipart = mp;
  }
  return clone;
}

function cookieDomainMatches(cookieDomainRaw: string, targetHost: string): boolean {
  const cd = cookieDomainRaw.trim().toLowerCase();
  if (!cd) return false;
  if (cd.startsWith(".")) {
    const bare = cd.slice(1);
    if (!bare) return false;
    return targetHost === bare || targetHost.endsWith(`.${bare}`);
  }
  return targetHost === cd;
}

function cookiePathMatches(cookiePathRaw: string | undefined, requestPathname: string): boolean {
  const cookiePath = cookiePathRaw && cookiePathRaw.startsWith("/") ? cookiePathRaw : "/";
  const reqPath = requestPathname || "/";
  if (reqPath === cookiePath) return true;
  if (reqPath.startsWith(cookiePath)) {
    if (cookiePath.endsWith("/")) return true;
    if (reqPath[cookiePath.length] === "/") return true;
  }
  return false;
}

function parseExplicitCookiePairs(
  rawCookieHeader: string | undefined
): { names: Set<string>; pairs: string[] } {
  const names = new Set<string>();
  const pairs: string[] = [];
  if (!rawCookieHeader) return { names, pairs };
  for (const part of rawCookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = trimmed.slice(0, eqIdx).trim();
    if (!name) continue;
    names.add(name);
    pairs.push(trimmed);
  }
  return { names, pairs };
}

function matchSavedStorageStateCookies(
  targetUrl: URL,
  projectWorkspaceDir: string,
  project: ProjectProfile | null,
  explicitCookieHeader: string | undefined
): { mergedCookieHeader?: string; autoInjectedCount: number } {
  const explicit = parseExplicitCookiePairs(explicitCookieHeader);
  const authStatePath = path.join(projectWorkspaceDir, "evidence", "auth", "storageState.json");
  if (!fs.existsSync(authStatePath)) {
    return {
      mergedCookieHeader: explicit.pairs.length > 0 ? explicit.pairs.join("; ") : undefined,
      autoInjectedCount: 0,
    };
  }

  let parsedState: PlaywrightStorageState;
  try {
    parsedState = JSON.parse(fs.readFileSync(authStatePath, "utf-8")) as PlaywrightStorageState;
  } catch {
    return {
      mergedCookieHeader: explicit.pairs.length > 0 ? explicit.pairs.join("; ") : undefined,
      autoInjectedCount: 0,
    };
  }

  const targetHost = normalizeHostname(targetUrl.hostname);
  const trustedHosts = new Set<string>();
  for (const candidateUrl of [project?.apiBaseUrl, project?.frontendUrl]) {
    if (!candidateUrl) continue;
    const u = parseBaseUrlSafe(candidateUrl);
    if (u) trustedHosts.add(normalizeHostname(u.hostname));
  }
  for (const orig of Array.isArray(parsedState.origins) ? parsedState.origins : []) {
    if (orig?.origin) {
      const u = parseBaseUrlSafe(orig.origin);
      if (u) trustedHosts.add(normalizeHostname(u.hostname));
    }
  }

  const isEligibleTargetHost =
    isLoopbackHostname(targetHost) ||
    trustedHosts.has(targetHost) ||
    [...trustedHosts].some((th) => th && !isLoopbackHostname(th) && targetHost.endsWith(`.${th}`));

  if (!isEligibleTargetHost) {
    return {
      mergedCookieHeader: explicit.pairs.length > 0 ? explicit.pairs.join("; ") : undefined,
      autoInjectedCount: 0,
    };
  }

  const nowMs = Date.now();
  const isHttps = targetUrl.protocol === "https:";
  const injectedPairs: string[] = [];

  for (const c of Array.isArray(parsedState.cookies) ? parsedState.cookies : []) {
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    const value = typeof c?.value === "string" ? c.value : "";
    const domain = typeof c?.domain === "string" ? c.domain : "";
    if (!name || !domain) continue;
    if (explicit.names.has(name)) continue;
    if (c.secure === true && !isHttps) continue;
    if (typeof c.expires === "number" && c.expires > 0 && c.expires * 1000 <= nowMs) {
      continue;
    }
    if (!cookieDomainMatches(domain, targetHost)) continue;
    if (!cookiePathMatches(c.path, targetUrl.pathname)) continue;

    explicit.names.add(name);
    injectedPairs.push(`${name}=${value}`);
  }

  const allPairs = [...explicit.pairs, ...injectedPairs];
  return {
    mergedCookieHeader: allPairs.length > 0 ? allPairs.join("; ") : undefined,
    autoInjectedCount: injectedPairs.length,
  };
}

function buildRouteSlug(targetUrl: URL): string {
  const cleaned = targetUrl.pathname
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return cleaned || "root";
}

function inferMimeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".json": "application/json",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".pdf": "application/pdf",
    ".html": "text/html",
    ".xml": "application/xml",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
  };
  return map[ext] ?? "application/octet-stream";
}

export function computeHttpProbeBadges(
  results: ProbeSlotResult[],
  concurrency: number
): UiToolBadge[] {
  if (results.length === 0) return [];

  const toneForStatus = (status: number): UiToolBadge["tone"] => {
    if (status >= 200 && status <= 299) return "pass";
    if (status >= 300 && status <= 499) return "warn";
    return "fail";
  };

  if (concurrency <= 1) {
    const first = results[0];
    if (first.status !== undefined) {
      const tone = toneForStatus(first.status);
      const label =
        first.status === 200
          ? "200 OK"
          : `${first.status}`;
      return [{ label, tone }];
    }
    return [
      {
        label: first.errorKind === "TIMEOUT" ? "TIMEOUT" : "CONN_ERR",
        tone: "fail",
      },
    ];
  }

  const groups = new Map<string, { count: number; tone: UiToolBadge["tone"] }>();
  for (const r of results) {
    if (r.status !== undefined) {
      const key = String(r.status);
      const prev = groups.get(key);
      groups.set(key, {
        count: (prev?.count ?? 0) + 1,
        tone: toneForStatus(r.status),
      });
    } else {
      const key = r.errorKind === "TIMEOUT" ? "TIMEOUT" : "CONN_ERR";
      const prev = groups.get(key);
      groups.set(key, {
        count: (prev?.count ?? 0) + 1,
        tone: "fail",
      });
    }
  }

  const badges: UiToolBadge[] = [];
  for (const [key, info] of groups.entries()) {
    if (badges.length >= 3) break;
    badges.push({
      label: `${key} ×${info.count}`,
      tone: info.tone,
    });
  }
  return badges;
}

function extractNetworkErrorDetail(err: unknown): { code?: string; message: string } {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    const code =
      typeof cause?.code === "string"
        ? cause.code
        : typeof (err as Error & { code?: string }).code === "string"
          ? (err as Error & { code?: string }).code
          : undefined;
    const causeMsg = typeof cause?.message === "string" ? cause.message : "";
    const combined =
      code && !err.message.includes(code)
        ? `${code}: ${causeMsg || err.message}`
        : causeMsg && err.message === "fetch failed"
          ? `${err.message} (${causeMsg})`
          : err.message;
    return { code, message: combined };
  }
  return { message: String(err) };
}

export function createHttpProbeToolDefinition(options: HttpProbeToolOptions) {
  const { sessionCwd, projectWorkspaceDir, guardCtx, getProjectProfile } = options;

  return defineTool<typeof HttpProbeParamsSchema, HttpProbeDetails>({
    name: "http_probe",
    label: "HTTP 接口探测",
    description:
      "在主进程直发受控 HTTP/API 请求（无视浏览器 CORS，支持纯后端与全栈项目），支持 JSON 请求体、Multipart 文件上传、1..5 路轻量并发竞态探测、自动附加同源已保存的 storageState.json Cookie（零明文回显），并自动将脱敏请求/响应收据归档至只读 evidence/http/*.json。",
    promptSnippet:
      "主进程直发受控 HTTP/API 请求（支持 JSON、Multipart 文件上传、1..5 路并发竞态探测、自动复用同源登录态 Cookie 并生成 evidence/http/*.json 只读证据收据）",
    promptGuidelines: [
      "测试后端 API、执行写后读回查（POST + GET）或验证 2..5 路并发幂等/防超卖竞态时，优先调用 http_probe 工具，而非借用浏览器 evaluate(fetch) 绕弯。",
      "当 http_probe 遇到连接拒绝（ECONNREFUSED）等服务未启动错误时，立即按 ENV_BLOCKED 给出启动命令并引导用户在右栏「>_ 终端」启动服务，严禁盲目重试刷屏。",
    ],
    parameters: HttpProbeParamsSchema,
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) {
        throw new Error("Operation aborted");
      }

      const method = (params.method ?? "GET").toUpperCase();
      if (!ALLOWED_METHODS.has(method)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `参数校验错误：不支持的 HTTP 方法 "${method}"。`,
            },
          ],
          details: { badges: [], statusSummary: "INVALID_METHOD" } satisfies HttpProbeDetails,
        };
      }

      const rawConcurrency = params.concurrency ?? 1;
      if (
        typeof rawConcurrency !== "number" ||
        !Number.isInteger(rawConcurrency) ||
        rawConcurrency < 1 ||
        rawConcurrency > 5
      ) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `参数校验错误：concurrency 必须为 1..5 之间的整数（当前传入：${String(params.concurrency)}），严禁发起超出范围的高并发压测。`,
            },
          ],
          details: { badges: [], statusSummary: "INVALID_CONCURRENCY" } satisfies HttpProbeDetails,
        };
      }
      const concurrency = rawConcurrency;

      if (params.body !== undefined && params.multipart !== undefined) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "参数校验错误：body 与 multipart 参数互斥，请仅传其一。",
            },
          ],
          details: { badges: [], statusSummary: "INVALID_BODY" } satisfies HttpProbeDetails,
        };
      }

      if (
        (method === "GET" || method === "HEAD") &&
        (params.body !== undefined || params.multipart !== undefined)
      ) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `参数校验错误：${method} 请求不允许携带 body 或 multipart 载荷。`,
            },
          ],
          details: { badges: [], statusSummary: "INVALID_BODY_FOR_GET" } satisfies HttpProbeDetails,
        };
      }

      const currentProject = getProjectProfile();
      const urlRes = resolveProbeTargetUrl(params.url, currentProject);
      if (!urlRes.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: urlRes.error }],
          details: { badges: [], statusSummary: "INVALID_URL" } satisfies HttpProbeDetails,
        };
      }
      const targetUrl = urlRes.url;

      // Validate and preload any `multipart.files` through workspace alias + read security guard
      const preparedFiles: PreparedMultipartFile[] = [];
      if (params.multipart?.files && params.multipart.files.length > 0) {
        for (const item of params.multipart.files) {
          const field = item.field?.trim();
          if (!field) {
            return {
              isError: true,
              content: [{ type: "text", text: "参数错误：multipart.files 缺少字段名 field。" }],
              details: { badges: [], statusSummary: "INVALID_MULTIPART" } satisfies HttpProbeDetails,
            };
          }

          if (typeof item.path === "string" && item.path.trim()) {
            const tempObj: Record<string, unknown> = { path: item.path.trim() };
            rewriteWorkspaceAliasInToolArgs(tempObj, sessionCwd, projectWorkspaceDir);
            const rewrittenPath = String(tempObj.path);
            const guardDecision = evaluateToolCallGuard(
              "read",
              { path: rewrittenPath },
              guardCtx
            );
            if (!guardDecision.allowed) {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: `安全护栏拦截：${guardDecision.reason ?? `禁止上传文件 "${item.path}"`}`,
                  },
                ],
                details: { badges: [], statusSummary: "BLOCKED" } satisfies HttpProbeDetails,
              };
            }

            const absFile =
              guardDecision.resolvedPath ??
              resolveCanonicalCandidate(rewrittenPath, sessionCwd);
            let st: fs.Stats;
            try {
              st = fs.statSync(absFile);
            } catch {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: `文件读取错误：multipart 上传目标文件不存在或不可访问（"${item.path}"）。`,
                  },
                ],
                details: { badges: [], statusSummary: "FILE_NOT_FOUND" } satisfies HttpProbeDetails,
              };
            }
            if (!st.isFile()) {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: `文件读取错误：multipart 上传目标不是普通文件（"${item.path}"）。`,
                  },
                ],
                details: { badges: [], statusSummary: "NOT_A_FILE" } satisfies HttpProbeDetails,
              };
            }
            if (st.size > MAX_MULTIPART_FILE_BYTES) {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: `文件读取错误：multipart 文件超过 50MB 上限（"${item.path}"）。`,
                  },
                ],
                details: { badges: [], statusSummary: "FILE_TOO_LARGE" } satisfies HttpProbeDetails,
              };
            }

            const buf = fs.readFileSync(absFile);
            const filename = item.filename?.trim() || path.basename(absFile);
            const contentType = item.contentType?.trim() || inferMimeFromFilename(filename);
            preparedFiles.push({
              field,
              filename,
              contentType,
              bytes: new Uint8Array(buf),
              sizeBytes: st.size,
              sourceLabel: item.path.trim(),
            });
          } else if (typeof item.content === "string") {
            const filename = item.filename?.trim() || `${field}.txt`;
            const contentType = item.contentType?.trim() || inferMimeFromFilename(filename);
            const buf = Buffer.from(item.content, "utf-8");
            preparedFiles.push({
              field,
              filename,
              contentType,
              bytes: new Uint8Array(buf),
              sizeBytes: buf.byteLength,
              sourceLabel: "[inline-content]",
            });
          } else {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `参数错误：multipart.files 条目 "${field}" 必须提供本地路径 path 或文本内容 content。`,
                },
              ],
              details: { badges: [], statusSummary: "INVALID_MULTIPART" } satisfies HttpProbeDetails,
            };
          }
        }
      }

      const clampedTimeoutMs = Math.min(
        60000,
        Math.max(500, Math.round(params.timeoutMs ?? 15000))
      );
      const followRedirects = params.followRedirects !== false;
      const useSavedCookies = params.useSavedCookies !== false;

      // Build outgoing headers & merge saved cookies without mutating caller input or leaking values
      const callerHeaders: Record<string, string> = {};
      let explicitCookieHeader: string | undefined;
      let hasExplicitContentType = false;

      for (const [k, v] of Object.entries(params.headers ?? {})) {
        const cleanKey = k.trim();
        if (!cleanKey) continue;
        const lower = cleanKey.toLowerCase();
        if (lower === "cookie") {
          explicitCookieHeader = v;
        } else {
          if (lower === "content-type") {
            hasExplicitContentType = true;
          }
          callerHeaders[cleanKey] = v;
        }
      }

      let mergedCookieHeader = explicitCookieHeader;
      let autoInjectedCookieCount = 0;
      if (useSavedCookies) {
        const cookieMatch = matchSavedStorageStateCookies(
          targetUrl,
          projectWorkspaceDir,
          currentProject,
          explicitCookieHeader
        );
        mergedCookieHeader = cookieMatch.mergedCookieHeader;
        autoInjectedCookieCount = cookieMatch.autoInjectedCount;
      } else if (explicitCookieHeader) {
        const explicit = parseExplicitCookiePairs(explicitCookieHeader);
        mergedCookieHeader = explicit.pairs.length > 0 ? explicit.pairs.join("; ") : undefined;
      }

      let serializedBodyString: string | undefined;
      if (params.body !== undefined && !params.multipart) {
        if (typeof params.body === "string") {
          serializedBodyString = params.body;
        } else {
          serializedBodyString = JSON.stringify(params.body);
          if (!hasExplicitContentType) {
            callerHeaders["Content-Type"] = "application/json";
          }
        }
      }

      if (params.multipart) {
        // Remove manual Content-Type so native `fetch` generates the exact multipart boundary
        for (const key of Object.keys(callerHeaders)) {
          if (key.toLowerCase() === "content-type") {
            delete callerHeaders[key];
          }
        }
      }

      const buildOutgoingHeaders = (): Record<string, string> => {
        const out = { ...callerHeaders };
        if (mergedCookieHeader) {
          out.Cookie = mergedCookieHeader;
        }
        return out;
      };

      const buildRequestBody = (): BodyInit | undefined => {
        if (params.multipart) {
          const fd = new FormData();
          for (const [fk, fv] of Object.entries(params.multipart.fields ?? {})) {
            fd.append(fk, String(fv));
          }
          for (const pf of preparedFiles) {
            const blob = new Blob([pf.bytes as BlobPart], { type: pf.contentType });
            fd.append(pf.field, blob, pf.filename);
          }
          return fd;
        }
        return serializedBodyString;
      };

      const runSlot = async (slotIndex: number): Promise<ProbeSlotResult> => {
        if (signal?.aborted) {
          throw new Error("Operation aborted");
        }
        const timeoutSignal = AbortSignal.timeout(clampedTimeoutMs);
        const combinedSignal = signal
          ? AbortSignal.any([signal, timeoutSignal])
          : timeoutSignal;

        const slotStart = performance.now();
        try {
          const resp = await fetch(targetUrl.href, {
            method,
            headers: buildOutgoingHeaders(),
            body: buildRequestBody(),
            redirect: followRedirects ? "follow" : "manual",
            signal: combinedSignal,
          });

          const rawBuf = Buffer.from(await resp.arrayBuffer());
          const durationMs = Math.round(performance.now() - slotStart);
          const respHeaders: Record<string, string> = {};
          resp.headers.forEach((val, key) => {
            respHeaders[key] = val;
          });

          return {
            slot: slotIndex + 1,
            durationMs,
            status: resp.status,
            statusText: resp.statusText,
            redirected: resp.redirected,
            finalUrl: resp.url || targetUrl.href,
            headers: respHeaders,
            bodyByteLength: rawBuf.byteLength,
            bodyText: rawBuf.toString("utf-8"),
          };
        } catch (err) {
          if (signal?.aborted) {
            throw new Error("Operation aborted");
          }
          const durationMs = Math.round(performance.now() - slotStart);
          if (timeoutSignal.aborted) {
            return {
              slot: slotIndex + 1,
              durationMs,
              errorKind: "TIMEOUT",
              errorCode: "ETIMEDOUT",
              errorMessage: `请求超时（超过 ${clampedTimeoutMs}ms）`,
            };
          }
          const netDetail = extractNetworkErrorDetail(err);
          return {
            slot: slotIndex + 1,
            durationMs,
            errorKind: "CONN_ERR",
            errorCode: netDetail.code,
            errorMessage: netDetail.message,
          };
        }
      };

      const overallStart = performance.now();
      const results = await Promise.all(
        Array.from({ length: concurrency }, (_, idx) => runSlot(idx))
      );
      const totalElapsedMs = Math.round(performance.now() - overallStart);

      if (signal?.aborted) {
        throw new Error("Operation aborted");
      }

      // Build sanitized read-only receipt and persist under `evidence/http/`
      const evidenceHttpDir = path.join(projectWorkspaceDir, "evidence", "http");
      fs.mkdirSync(evidenceHttpDir, { recursive: true });

      const safeIso = new Date().toISOString().replace(/[:.]/g, "-");
      const shortRand = crypto.randomBytes(2).toString("hex");
      const routeSlug = buildRouteSlug(targetUrl);
      const receiptFilename = `${safeIso}-${shortRand}-${method}-${routeSlug}.json`;
      const receiptAbsPath = path.join(evidenceHttpDir, receiptFilename);
      const evidenceRelPath = `qa-workspace/evidence/http/${receiptFilename}`;

      const redactedOutgoingHeaders = redactHeadersMap(buildOutgoingHeaders()) ?? {};

      const receiptPayload = {
        capturedAt: new Date().toISOString(),
        request: {
          method,
          url: targetUrl.href,
          concurrency,
          timeoutMs: clampedTimeoutMs,
          followRedirects,
          autoInjectedCookieCount,
          headers: redactedOutgoingHeaders,
          body:
            params.body !== undefined
              ? redactBodyForReceiptAndPreview(params.body)
              : undefined,
          multipart: params.multipart
            ? {
                fields: params.multipart.fields
                  ? redactSensitiveJsonValue(params.multipart.fields)
                  : undefined,
                files: preparedFiles.map((pf) => ({
                  field: pf.field,
                  filename: pf.filename,
                  contentType: pf.contentType,
                  sizeBytes: pf.sizeBytes,
                  source: pf.sourceLabel,
                })),
              }
            : undefined,
        },
        totalDurationMs: totalElapsedMs,
        responses: results.map((r) => {
          if (r.status === undefined) {
            return {
              slot: r.slot,
              durationMs: r.durationMs,
              errorKind: r.errorKind,
              errorCode: r.errorCode,
              errorMessage: r.errorMessage,
            };
          }
          const redactedRespHeaders = redactHeadersMap(r.headers) ?? {};
          const rawText = r.bodyText ?? "";
          let sanitizedBody: unknown = rawText.slice(0, 65536);
          const trimmedBody = rawText.trim();
          if (
            (trimmedBody.startsWith("{") && trimmedBody.endsWith("}")) ||
            (trimmedBody.startsWith("[") && trimmedBody.endsWith("]"))
          ) {
            try {
              sanitizedBody = redactSensitiveJsonValue(JSON.parse(trimmedBody));
            } catch {
              sanitizedBody = rawText.slice(0, 65536);
            }
          }
          return {
            slot: r.slot,
            durationMs: r.durationMs,
            status: r.status,
            statusText: r.statusText,
            redirected: r.redirected,
            finalUrl: r.finalUrl,
            headers: redactedRespHeaders,
            bodyByteLength: r.bodyByteLength,
            body: sanitizedBody,
          };
        }),
      };

      fs.writeFileSync(receiptAbsPath, JSON.stringify(receiptPayload, null, 2), "utf-8");

      const badges = computeHttpProbeBadges(results, concurrency);
      const statusSummary = badges.map((b) => b.label).join(", ") || "DONE";
      const allNetworkFailed = results.every((r) => r.status === undefined);

      // Build clear, model-friendly output text (redacting sensitive headers, zero cookie echo, keeping controlled body preview)
      const previewCharLimit =
        concurrency === 1 ? SINGLE_BODY_PREVIEW_LIMIT : CONCURRENT_BODY_PREVIEW_LIMIT;

      const lines: string[] = [
        `HTTP 探测结果: ${method} ${targetUrl.href}${concurrency > 1 ? ` (并发 ×${concurrency})` : ""}`,
        `总耗时: ${totalElapsedMs}ms | 自动注入登录态 Cookie 数: ${autoInjectedCookieCount} | 证据收据: ${evidenceRelPath}`,
      ];

      if (Object.keys(redactedOutgoingHeaders).length > 0) {
        lines.push(`请求头 (已脱敏): ${JSON.stringify(redactedOutgoingHeaders)}`);
      }

      for (const r of results) {
        lines.push("");
        const prefix = concurrency > 1 ? `[请求 #${r.slot}] ` : "";
        if (r.status === undefined) {
          lines.push(
            `${prefix}网络异常 (${r.errorKind ?? "CONN_ERR"}, ${r.durationMs}ms): ${r.errorMessage ?? "连接失败"}`
          );
          continue;
        }

        const safeRespHeaders = redactHeadersMap(r.headers) ?? {};
        lines.push(
          `${prefix}状态码: ${r.status}${r.statusText ? ` ${r.statusText}` : ""} (${r.durationMs}ms, ${r.bodyByteLength ?? 0} bytes)`
        );
        if (r.headers?.location) {
          lines.push(`${prefix}Location: ${r.headers.location}`);
        }
        lines.push(`${prefix}响应头 (已脱敏): ${JSON.stringify(safeRespHeaders)}`);

        const rawBodyText = r.bodyText ?? "";
        if (!rawBodyText) {
          lines.push(`${prefix}响应体: <empty>`);
        } else if (rawBodyText.length <= previewCharLimit) {
          lines.push(`${prefix}响应体:\n${rawBodyText}`);
        } else {
          lines.push(
            `${prefix}响应体 (前 ${previewCharLimit} 字符，共 ${r.bodyByteLength ?? rawBodyText.length} 字节，脱敏归档见 ${evidenceRelPath}):\n${rawBodyText.slice(0, previewCharLimit)}\n...[已截断]`
          );
        }
      }

      if (allNetworkFailed) {
        lines.push("");
        lines.push(
          "提示 (ENV_BLOCKED)：目标服务当前无法连接或超时。请立即暂停盲目重试或继续刷屏写脚本，先结合已读项目配置给出建议启动命令，主动引导用户在右栏「>_ 终端」页签启动被测服务。"
        );
      }

      return {
        isError: allNetworkFailed,
        content: [{ type: "text", text: lines.join("\n") }],
        details: {
          badges,
          evidenceRelPath,
          statusSummary,
          autoInjectedCookieCount,
        } satisfies HttpProbeDetails,
      };
    },
  });
}
