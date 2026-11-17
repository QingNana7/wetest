import fs from "node:fs";
import path from "node:path";

export const FORBIDDEN_SHELL_TOOLS = new Set(["bash", "powershell"]);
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
        const realExisting = fs.realpathSync(probe);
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
 * secret/credential file. Explicitly allows `.env.example` / `.env.sample` / `.env.template`.
 */
export function isBlockedSecretPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;

  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (lower === ".aws" || lower === ".ssh" || lower === ".gnupg") {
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

    if (isBlockedSecretPath(rawPath) || isBlockedSecretPath(path.basename(resolved))) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `敏感密钥保护拦截：禁止读取密钥或环境变量私钥文件 "${rawPath}"（仅允许读取 .env.example / .env.sample / .env.template）。`,
      };
    }

    const globArg = typeof input.glob === "string" ? input.glob : typeof input.pattern === "string" && toolName === "find" ? input.pattern : undefined;
    if (globArg && isBlockedSecretPath(globArg)) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `敏感密钥保护拦截：禁止通过匹配模式 "${globArg}" 枚举敏感密钥文件。`,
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
    const suitesDir = path.join(ctx.projectWorkspaceDir, "suites");
    const reportsDir = path.join(ctx.projectWorkspaceDir, "reports");
    const evidenceDir = path.join(ctx.projectWorkspaceDir, "evidence");

    if (ctx.targetRootDir && isInsideDirectory(resolved, ctx.targetRootDir)) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `只读红线拦截：严禁修改被测项目目录内的任何文件（"${rawPath}"）。测试代码与报告必须写入 ${suitesDir} 或 ${reportsDir}。`,
      };
    }

    if (isInsideDirectory(resolved, evidenceDir)) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `证据链防伪拦截：evidence/ 目录由宿主底层自动采集，对测试模型严格只读，禁止写入或篡改（"${rawPath}"）。`,
      };
    }

    const inWritableScope =
      isInsideDirectory(resolved, suitesDir) || isInsideDirectory(resolved, reportsDir);

    if (!inWritableScope) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `写边界拦截：工具 "${toolName}" 仅允许写入 qa-workspace/<项目>/suites/ 或 reports/ 目录（当前目标：${rawPath}）。`,
      };
    }

    if (isBlockedSecretPath(rawPath) || isBlockedSecretPath(path.basename(resolved))) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `敏感文件拦截：禁止创建或编辑敏感密钥文件名 "${rawPath}"。`,
      };
    }

    return { allowed: true, resolvedPath: resolved };
  }

  return { allowed: true };
}

/**
 * Scrubs lines referencing blocked secret files from directory-wide `grep` / `find` / `ls` results
 * so secrets inside `.env` or `*.pem` can never leak through wildcard searches.
 */
export function scrubSecretPathsFromToolOutput(toolName: string, text: string): string {
  if (!READ_ONLY_FS_TOOLS.has(toolName) || toolName === "read" || !text) {
    return text;
  }

  const lines = text.split(/\r?\n/);
  const filtered = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    // Match `path/to/.env:12:...` (grep) or `path/to/.env` (find/ls)
    const candidateToken = trimmed.split(":")[0]?.replace(/\/$/, "") ?? "";
    if (candidateToken && isBlockedSecretPath(candidateToken)) {
      return `[REDACTED_SECRET_FILE: ${path.basename(candidateToken)}]`;
    }
    return line;
  });
  return filtered.join("\n");
}
