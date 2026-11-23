import fs from "node:fs";
import path from "node:path";

export const FORBIDDEN_SHELL_TOOLS = new Set(["bash", "powershell"]);
export const FORBIDDEN_MCP_TOOLS = new Set([
  "mcp__playwright__browser_run_code_unsafe",
  "mcp__playwright__browser_run_code",
]);
export const READ_ONLY_FS_TOOLS = new Set(["read", "grep", "find", "ls"]);
export const MUTATING_FS_TOOLS = new Set(["write", "edit"]);

const ENV_TEMPLATE_ALLOWLIST = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.schema",
  ".env.dist",
]);

const SECRET_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".kdbx",
  ".der",
  ".cer",
]);

const EXACT_SECRET_FILENAMES = new Set([
  ".env",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".git-credentials",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "storagestate.json",
]);

export interface GuardBoundaryContext {
  /** Current working directory passed to Pi built-in tools */
  sessionCwd: string;
  /** Bound target project root directory (100% read-only for the model) */
  targetRootDir?: string;
  /** Isolated qa-workspace/<project-slug> directory */
  projectWorkspaceDir: string;
  /** Built-in + community skill directories (read-only so model can lazily read SKILL.md) */
  skillDirs: string[];
}

export interface GuardCheckDecision {
  allowed: boolean;
  reason?: string;
  resolvedPath?: string;
}

function normalizeForComparison(absPath: string): string {
  const resolved = path.resolve(absPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Resolve symlinks up to the nearest existing ancestor so a symlink inside the
 * project cannot jump outside allowed roots.
 */
export function resolveCanonicalCandidate(rawPath: string, baseCwd: string): string {
  const absCandidate = path.resolve(baseCwd, rawPath);
  const trailingParts: string[] = [];
  let probe = absCandidate;

  while (true) {
    if (fs.existsSync(probe)) {
      try {
        let realExisting: string;
        try {
          realExisting = fs.realpathSync.native(probe);
        } catch {
          realExisting = fs.realpathSync(probe);
        }
        return trailingParts.length > 0
          ? path.join(realExisting, ...trailingParts.reverse())
          : realExisting;
      } catch {
        return absCandidate;
      }
    }
    const parent = path.dirname(probe);
    if (parent === probe) {
      return absCandidate;
    }
    trailingParts.push(path.basename(probe));
    probe = parent;
  }
}

export function isInsideDirectory(candidateAbsPath: string, rootDir: string): boolean {
  const canonicalRoot = resolveCanonicalCandidate(rootDir, rootDir);
  const normCandidate = normalizeForComparison(candidateAbsPath);
  const normRoot = normalizeForComparison(canonicalRoot);

  if (normCandidate === normRoot) return true;
  const rel = path.relative(normRoot, normCandidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Determine whether a filename or relative path segment refers to a sensitive
 * secret/credential/auth-state file. Explicitly allows `.env.example` / `.env.sample` / `.env.template`.
 */
export function isBlockedSecretPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;

  for (let i = 0; i < segments.length; i++) {
    const lower = segments[i].toLowerCase();
    if (lower === ".aws" || lower === ".ssh" || lower === ".gnupg") {
      return true;
    }
    if (lower === "evidence" && i + 1 < segments.length && segments[i + 1].toLowerCase() === "auth") {
      return true;
    }
  }

  const base = segments[segments.length - 1].toLowerCase();

  if (ENV_TEMPLATE_ALLOWLIST.has(base)) {
    return false;
  }

  if (base === ".env" || base.startsWith(".env.")) {
    return true;
  }

  if (EXACT_SECRET_FILENAMES.has(base) || base.startsWith("id_rsa.") || base.startsWith("id_ed25519.")) {
    return true;
  }

  const ext = path.extname(base);
  if (SECRET_EXTENSIONS.has(ext)) {
    return true;
  }

  // Block secret/credential config & data files while allowing example templates
  if (
    (base.includes("secret") || base.includes("credential")) &&
    !base.includes(".example") &&
    !base.includes(".sample") &&
    !base.includes(".template")
  ) {
    return true;
  }

  return false;
}

function isBlockedSecretGlobPattern(pattern: string): boolean {
  if (isBlockedSecretPath(pattern)) {
    return true;
  }
  const stripped = pattern.replace(/[*?[\]{}]+/g, "").trim();
  if (!stripped) return false;
  if (isBlockedSecretPath(stripped)) {
    return true;
  }
  const strippedSegments = stripped.replace(/\\/g, "/").split("/").filter(Boolean);
  const strippedBase = (strippedSegments[strippedSegments.length - 1] ?? "").toLowerCase();
  return strippedBase === "storagestate";
}

export function evaluateToolCallGuard(
  toolName: string,
  input: Record<string, unknown>,
  ctx: GuardBoundaryContext
): GuardCheckDecision {
  if (FORBIDDEN_SHELL_TOOLS.has(toolName)) {
    return {
      allowed: false,
      reason: `安全护栏已拦截：测试 Agent 禁止调用通用命令行工具 "${toolName}"。`,
    };
  }

  if (READ_ONLY_FS_TOOLS.has(toolName)) {
    const rawPath = typeof input.path === "string" && input.path.trim() ? input.path.trim() : ".";
    const resolved = resolveCanonicalCandidate(rawPath, ctx.sessionCwd);

    const allowedReadRoots = [
      ...(ctx.targetRootDir ? [ctx.targetRootDir] : []),
      ctx.projectWorkspaceDir,
      ...ctx.skillDirs,
    ];

    const inAllowedRoot = allowedReadRoots.some((root) => isInsideDirectory(resolved, root));
    if (!inAllowedRoot) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `路径越界拦截：只读工具 "${toolName}" 仅允许访问当前绑定被测项目目录、项目隔离工作区或已注册 Skill 目录（目标：${rawPath}）。`,
      };
    }

    if (
      isBlockedSecretPath(rawPath) ||
      isBlockedSecretPath(resolved) ||
      isBlockedSecretPath(path.basename(resolved))
    ) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `敏感密钥保护拦截：禁止读取密钥、环境变量私钥或登录态明文文件 "${rawPath}"（仅允许读取 .env.example / .env.sample / .env.template）。`,
      };
    }

    const globArg =
      typeof input.glob === "string"
        ? input.glob
        : typeof input.pattern === "string" && toolName === "find"
          ? input.pattern
          : undefined;
    if (globArg && isBlockedSecretGlobPattern(globArg)) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `敏感密钥保护拦截：禁止通过匹配模式 "${globArg}" 枚举敏感密钥或登录态文件。`,
      };
    }

    return { allowed: true, resolvedPath: resolved };
  }

  if (MUTATING_FS_TOOLS.has(toolName)) {
    const rawPath = typeof input.path === "string" ? input.path.trim() : "";
    if (!rawPath) {
      return {
        allowed: false,
        reason: `写保护拦截：工具 "${toolName}" 缺少目标文件路径。`,
      };
    }

    const resolved = resolveCanonicalCandidate(rawPath, ctx.sessionCwd);
    const casesDir = path.join(ctx.projectWorkspaceDir, "cases");
    const suitesDir = path.join(ctx.projectWorkspaceDir, "suites");
    const reportsDir = path.join(ctx.projectWorkspaceDir, "reports");
    const evidenceDir = path.join(ctx.projectWorkspaceDir, "evidence");
    const attachmentsDir = path.join(ctx.projectWorkspaceDir, "attachments");

    if (ctx.targetRootDir && isInsideDirectory(resolved, ctx.targetRootDir)) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `只读红线拦截：严禁修改被测项目目录内的任何文件（"${rawPath}"）。测试用例、测试脚本与报告必须写入 ${casesDir}、${suitesDir} 或 ${reportsDir}。`,
      };
    }

    if (isInsideDirectory(resolved, evidenceDir)) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `证据链防伪拦截：evidence/ 目录由宿主底层自动采集，对测试模型严格只读，禁止写入或篡改（"${rawPath}"）。`,
      };
    }

    if (isInsideDirectory(resolved, attachmentsDir)) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `附件防伪拦截：attachments/ 目录为用户导入只读附件区，禁止模型写入或篡改（"${rawPath}"）。`,
      };
    }

    const inWritableScope =
      isInsideDirectory(resolved, casesDir) ||
      isInsideDirectory(resolved, suitesDir) ||
      isInsideDirectory(resolved, reportsDir);

    if (!inWritableScope) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `写边界拦截：工具 "${toolName}" 仅允许写入 qa-workspace/projects/<项目>/cases/、suites/ 或 reports/ 目录（当前目标：${rawPath}）。`,
      };
    }

    if (
      isBlockedSecretPath(rawPath) ||
      isBlockedSecretPath(resolved) ||
      isBlockedSecretPath(path.basename(resolved))
    ) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `敏感文件拦截：禁止创建或编辑敏感密钥文件名 "${rawPath}"。`,
      };
    }

    return { allowed: true, resolvedPath: resolved };
  }

  if (FORBIDDEN_MCP_TOOLS.has(toolName)) {
    return {
      allowed: false,
      reason: `安全护栏已拦截：禁止调用高危任意代码执行工具 "${toolName}"。`,
    };
  }

  if (toolName.startsWith("mcp__")) {
    return evaluateMcpToolGuard(toolName, input, ctx);
  }

  return { allowed: true };
}

function evaluateMcpToolGuard(
  toolName: string,
  input: Record<string, unknown>,
  ctx: GuardBoundaryContext
): GuardCheckDecision {
  // 1. Block non-http(s) URL schemes (e.g. file:///etc/passwd, javascript:, data:) on navigation tools
  if (typeof input.url === "string" && input.url.trim()) {
    const rawUrl = input.url.trim();
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(rawUrl);
    if (schemeMatch) {
      const scheme = schemeMatch[1].toLowerCase();
      // Allow localhost:3000 (where schemeMatch[1] is "localhost" followed by digits)
      const isHostPort = /^[a-z0-9.-]+:\d+(\/|$)/i.test(rawUrl);
      if (!isHostPort && scheme !== "http" && scheme !== "https") {
        return {
          allowed: false,
          reason: `协议安全拦截：浏览器工具 "${toolName}" 仅允许访问 http:// 或 https:// 地址，已拦截 "${rawUrl}"。`,
        };
      }
    }
  }

  // 2. Validate local upload / drop file paths (e.g. mcp__playwright__browser_file_upload, browser_drop)
  const uploadCandidates: string[] = [];
  for (const key of ["paths", "filePaths", "files"]) {
    const val = input[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" && item.trim()) {
          uploadCandidates.push(item.trim());
        }
      }
    }
  }
  const isUploadLikeTool =
    toolName.includes("file_upload") || toolName.endsWith("_upload") || toolName.endsWith("_drop");
  if (isUploadLikeTool) {
    for (const singleKey of ["path", "file", "filePath"]) {
      const val = input[singleKey];
      if (typeof val === "string" && val.trim()) {
        uploadCandidates.push(val.trim());
      }
    }
  }

  if (uploadCandidates.length > 0) {
    const allowedReadRoots = [
      ...(ctx.targetRootDir ? [ctx.targetRootDir] : []),
      ctx.projectWorkspaceDir,
      ...ctx.skillDirs,
    ];

    for (const rawUploadPath of uploadCandidates) {
      const resolved = resolveCanonicalCandidate(rawUploadPath, ctx.sessionCwd);
      const inAllowedRoot = allowedReadRoots.some((root) => isInsideDirectory(resolved, root));
      if (!inAllowedRoot) {
        return {
          allowed: false,
          resolvedPath: resolved,
          reason: `路径越界拦截：浏览器文件上传工具 "${toolName}" 禁止读取绑定项目与工作区之外的文件（目标：${rawUploadPath}）。`,
        };
      }
      if (
        isBlockedSecretPath(rawUploadPath) ||
        isBlockedSecretPath(resolved) ||
        isBlockedSecretPath(path.basename(resolved))
      ) {
        return {
          allowed: false,
          resolvedPath: resolved,
          reason: `敏感密钥保护拦截：禁止通过浏览器上传敏感密钥、登录态或 .env 文件 "${rawUploadPath}"。`,
        };
      }
    }
  }

  // 3. Validate explicit output `filename` parameter on MCP tools (e.g. browser_take_screenshot / browser_snapshot)
  // Note: `@playwright/mcp` is spawned with `cwd: ctx.projectWorkspaceDir`, so relative `filename`
  // values resolve strictly against `ctx.projectWorkspaceDir`.
  if (typeof input.filename === "string" && input.filename.trim()) {
    const rawFilename = input.filename.trim();
    const resolvedFromWorkspace = resolveCanonicalCandidate(rawFilename, ctx.projectWorkspaceDir);
    const casesDir = path.join(ctx.projectWorkspaceDir, "cases");
    const suitesDir = path.join(ctx.projectWorkspaceDir, "suites");
    const reportsDir = path.join(ctx.projectWorkspaceDir, "reports");
    const evidenceDir = path.join(ctx.projectWorkspaceDir, "evidence");

    if (ctx.targetRootDir && isInsideDirectory(resolvedFromWorkspace, ctx.targetRootDir)) {
      return {
        allowed: false,
        resolvedPath: resolvedFromWorkspace,
        reason: `只读红线拦截：严禁通过 "${toolName}" 将文件保存至被测项目目录（"${rawFilename}"）。`,
      };
    }

    if (isInsideDirectory(resolvedFromWorkspace, evidenceDir)) {
      return {
        allowed: false,
        resolvedPath: resolvedFromWorkspace,
        reason: `证据链防伪拦截：evidence/ 目录对模型只读；截图取证请省略 filename 参数由宿主自动归档，或保存至 reports/ 目录（"${rawFilename}"）。`,
      };
    }

    const inWritableScope =
      isInsideDirectory(resolvedFromWorkspace, casesDir) ||
      isInsideDirectory(resolvedFromWorkspace, suitesDir) ||
      isInsideDirectory(resolvedFromWorkspace, reportsDir);

    if (!inWritableScope) {
      return {
        allowed: false,
        resolvedPath: resolvedFromWorkspace,
        reason: `写边界拦截：工具 "${toolName}" 显式指定 filename 时仅允许写入 cases/、suites/ 或 reports/ 目录（当前目标：${rawFilename}）。`,
      };
    }

    if (
      isBlockedSecretPath(rawFilename) ||
      isBlockedSecretPath(resolvedFromWorkspace) ||
      isBlockedSecretPath(path.basename(resolvedFromWorkspace))
    ) {
      return {
        allowed: false,
        resolvedPath: resolvedFromWorkspace,
        reason: `敏感文件拦截：禁止保存为敏感密钥文件名 "${rawFilename}"。`,
      };
    }

    return { allowed: true, resolvedPath: resolvedFromWorkspace };
  }

  return { allowed: true };
}

function extractCandidatePathFromToolLine(toolName: string, trimmedLine: string): string {
  if (toolName === "grep") {
    const matchLine = /^(.+?):\d+:/.exec(trimmedLine);
    if (matchLine) {
      return matchLine[1].replace(/[\\/]+$/, "");
    }
    const contextLine = /^(.+?)-\d+-(?:\s|$)/.exec(trimmedLine);
    if (contextLine) {
      return contextLine[1].replace(/[\\/]+$/, "");
    }
    const colonFallback = /^((?:[a-zA-Z]:[\\/])?[^:]+):/.exec(trimmedLine);
    if (colonFallback) {
      return colonFallback[1].replace(/[\\/]+$/, "");
    }
  }
  return trimmedLine.replace(/[\\/]+$/, "");
}

/**
 * Scrubs lines referencing blocked secret files from directory-wide `grep` / `find` / `ls` results
 * so secrets inside `.env`, `*.pem`, or `evidence/auth/storageState.json` can never leak through wildcard searches.
 */
export function scrubSecretPathsFromToolOutput(toolName: string, text: string): string {
  if (!READ_ONLY_FS_TOOLS.has(toolName) || toolName === "read" || !text) {
    return text;
  }

  const lines = text.split(/\r?\n/);
  const filtered = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    const candidateToken = extractCandidatePathFromToolLine(toolName, trimmed);
    if (candidateToken && isBlockedSecretPath(candidateToken)) {
      const displayBase = path.posix.basename(candidateToken.replace(/\\/g, "/")) || candidateToken;
      return `[REDACTED_SECRET_FILE: ${displayBase}]`;
    }
    return line;
  });
  return filtered.join("\n");
}
