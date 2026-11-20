import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ComposerAttachment,
  ComposerPasteFileInput,
  UiMessageAttachment,
} from "../../shared/ipc-types.js";
import {
  isBlockedSecretPath,
  isInsideDirectory,
  resolveCanonicalCandidate,
} from "../guards/path-secret-guard.js";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20MB per file
export const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB max for inline LLM ImageContent
export const MAX_COMPOSER_ATTACHMENTS = 10;

export const DIALOG_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];
export const DIALOG_FILE_EXTENSIONS = [
  "md",
  "txt",
  "json",
  "yaml",
  "yml",
  "csv",
  "har",
  "log",
  "pdf",
  "html",
  "xml",
];

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

const FILE_MIME_BY_EXT: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".csv": "text/csv",
  ".har": "application/json",
  ".log": "text/plain",
  ".pdf": "application/pdf",
  ".html": "text/html",
  ".xml": "application/xml",
};

const DEFAULT_EXT_BY_MIME: Record<string, { ext: string; baseStem: string }> = {
  "image/png": { ext: ".png", baseStem: "screenshot" },
  "image/jpeg": { ext: ".jpg", baseStem: "screenshot" },
  "image/jpg": { ext: ".jpg", baseStem: "screenshot" },
  "image/webp": { ext: ".webp", baseStem: "screenshot" },
  "image/gif": { ext: ".gif", baseStem: "screenshot" },
  "image/svg+xml": { ext: ".svg", baseStem: "diagram" },
  "text/markdown": { ext: ".md", baseStem: "reference" },
  "text/plain": { ext: ".txt", baseStem: "reference" },
  "application/json": { ext: ".json", baseStem: "reference" },
  "application/yaml": { ext: ".yaml", baseStem: "reference" },
  "text/yaml": { ext: ".yaml", baseStem: "reference" },
  "text/csv": { ext: ".csv", baseStem: "reference" },
  "application/pdf": { ext: ".pdf", baseStem: "reference" },
  "text/html": { ext: ".html", baseStem: "reference" },
  "application/xml": { ext: ".xml", baseStem: "reference" },
  "text/xml": { ext: ".xml", baseStem: "reference" },
};

const UUID_PREFIX_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(.+)$/i;

const ATTACHMENT_TAG_LINE_RE =
  /^\s*\[(附加截图|附加参考文件):\s*(qa-workspace\/attachments\/[^\]]+?)\]\s*$/;

const PI_IMAGE_NOTE_LINE_RE =
  /^\s*\[Image(?:\s+converted\s+from\s+[^\]]+|:\s*original\s+[^\]]+)\]\s*$/i;

export interface AttachmentImportOutcome {
  attachments: ComposerAttachment[];
  rejected: Array<{ name: string; reason: string }>;
}

export interface InlinePromptImage {
  type: "image";
  mimeType: string;
  data: string;
}

function normalizeMime(rawMime?: string): string {
  if (!rawMime) return "";
  return rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function inferAttachmentKindAndMime(
  fileName: string,
  explicitMime?: string
): { kind: "image" | "file"; mimeType: string; ext: string } | null {
  const ext = path.extname(fileName).toLowerCase();
  if (ext && IMAGE_MIME_BY_EXT[ext]) {
    return { kind: "image", mimeType: IMAGE_MIME_BY_EXT[ext], ext };
  }
  if (ext && FILE_MIME_BY_EXT[ext]) {
    return { kind: "file", mimeType: FILE_MIME_BY_EXT[ext], ext };
  }

  const cleanMime = normalizeMime(explicitMime);
  const mapped = cleanMime ? DEFAULT_EXT_BY_MIME[cleanMime] : undefined;
  if (mapped) {
    if (IMAGE_MIME_BY_EXT[mapped.ext]) {
      return { kind: "image", mimeType: IMAGE_MIME_BY_EXT[mapped.ext], ext: mapped.ext };
    }
    if (FILE_MIME_BY_EXT[mapped.ext]) {
      return { kind: "file", mimeType: FILE_MIME_BY_EXT[mapped.ext], ext: mapped.ext };
    }
  }
  return null;
}

export function sanitizeAttachmentFileName(rawName: string, fallbackExt: string): string {
  const base = path.basename(rawName.replace(/\\/g, "/")).trim();
  const parsed = path.parse(base);
  const ext = (parsed.ext || fallbackExt).toLowerCase();
  const rawStem = parsed.ext ? parsed.name : base || "attachment";

  const cleanStem = rawStem
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]+/g, "-")
    .replace(/^[.\-_]+|[.\-_]+$/g, "")
    .slice(0, 72);

  return `${cleanStem || "attachment"}${ext}`;
}

export function stripAttachmentUuidPrefix(diskBaseName: string): string {
  const match = UUID_PREFIX_RE.exec(diskBaseName);
  return match ? match[1] : diskBaseName;
}

function ensureAttachmentsDir(projectWorkspaceDir: string): string {
  const dir = path.join(projectWorkspaceDir, "attachments");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function importAttachmentsFromPaths(
  filePaths: string[],
  projectWorkspaceDir: string
): AttachmentImportOutcome {
  const attachmentsDir = ensureAttachmentsDir(projectWorkspaceDir);
  const attachments: ComposerAttachment[] = [];
  const rejected: Array<{ name: string; reason: string }> = [];

  const capped = filePaths.slice(0, MAX_COMPOSER_ATTACHMENTS);
  if (filePaths.length > MAX_COMPOSER_ATTACHMENTS) {
    rejected.push({
      name: `超出数量 (${filePaths.length})`,
      reason: `单次最多导入 ${MAX_COMPOSER_ATTACHMENTS} 个附件，多余文件已忽略。`,
    });
  }

  for (const rawFilePath of capped) {
    const trimmed = typeof rawFilePath === "string" ? rawFilePath.trim() : "";
    if (!trimmed) continue;
    const baseLabel = path.basename(trimmed) || trimmed;

    if (isBlockedSecretPath(trimmed) || isBlockedSecretPath(baseLabel)) {
      rejected.push({
        name: baseLabel,
        reason: `敏感密钥保护拦截：禁止导入密钥或环境变量文件 "${baseLabel}"。`,
      });
      continue;
    }

    const resolvedSrc = resolveCanonicalCandidate(trimmed, process.cwd());
    if (isBlockedSecretPath(resolvedSrc) || isBlockedSecretPath(path.basename(resolvedSrc))) {
      rejected.push({
        name: baseLabel,
        reason: `敏感密钥保护拦截：禁止导入密钥或环境变量文件 "${baseLabel}"。`,
      });
      continue;
    }

    let st: fs.Stats;
    try {
      st = fs.statSync(resolvedSrc);
    } catch {
      rejected.push({
        name: baseLabel,
        reason: `无法读取所选文件 "${baseLabel}"（文件不存在或无权限）。`,
      });
      continue;
    }

    if (!st.isFile()) {
      rejected.push({
        name: baseLabel,
        reason: `仅支持导入普通文件："${baseLabel}"。`,
      });
      continue;
    }

    if (st.size > MAX_ATTACHMENT_BYTES) {
      rejected.push({
        name: baseLabel,
        reason: `文件 "${baseLabel}" 超过 20MB 上限，已跳过导入。`,
      });
      continue;
    }

    const kindMeta = inferAttachmentKindAndMime(baseLabel);
    if (!kindMeta) {
      rejected.push({
        name: baseLabel,
        reason: `不支持的附件后缀 "${baseLabel}"（支持常见图片与 md/txt/json/yaml/csv/har/log/pdf/html/xml）。`,
      });
      continue;
    }

    const safeName = sanitizeAttachmentFileName(baseLabel, kindMeta.ext);
    if (isBlockedSecretPath(safeName)) {
      rejected.push({
        name: baseLabel,
        reason: `敏感密钥保护拦截：禁止导入 "${baseLabel}"。`,
      });
      continue;
    }

    const id = crypto.randomUUID();
    const diskName = `${id}-${safeName}`;
    const dstPath = path.join(attachmentsDir, diskName);
    fs.copyFileSync(resolvedSrc, dstPath);

    let previewDataUrl: string | undefined;
    if (kindMeta.kind === "image") {
      const bytes = fs.readFileSync(dstPath);
      previewDataUrl = `data:${kindMeta.mimeType};base64,${bytes.toString("base64")}`;
    }

    attachments.push({
      id,
      name: safeName,
      kind: kindMeta.kind,
      mimeType: kindMeta.mimeType,
      sizeBytes: st.size,
      workspaceRelPath: `qa-workspace/attachments/${diskName}`,
      previewDataUrl,
    });
  }

  return { attachments, rejected };
}

export function importAttachmentsFromPastedBytes(
  files: ComposerPasteFileInput[],
  projectWorkspaceDir: string
): AttachmentImportOutcome {
  const attachmentsDir = ensureAttachmentsDir(projectWorkspaceDir);
  const attachments: ComposerAttachment[] = [];
  const rejected: Array<{ name: string; reason: string }> = [];

  if (!Array.isArray(files) || files.length === 0) {
    return { attachments, rejected };
  }

  const capped = files.slice(0, MAX_COMPOSER_ATTACHMENTS);
  if (files.length > MAX_COMPOSER_ATTACHMENTS) {
    rejected.push({
      name: `超出数量 (${files.length})`,
      reason: `单次最多导入 ${MAX_COMPOSER_ATTACHMENTS} 个附件，多余文件已忽略。`,
    });
  }

  for (let idx = 0; idx < capped.length; idx++) {
    const item = capped[idx];
    if (!item || typeof item.dataBase64 !== "string") continue;

    const cleanMime = normalizeMime(item.mimeType);
    const defaultMapping = cleanMime ? DEFAULT_EXT_BY_MIME[cleanMime] : undefined;
    const rawName = item.name?.trim() || "";
    const fallbackDisplay =
      rawName ||
      (defaultMapping
        ? `${defaultMapping.baseStem}-${idx + 1}${defaultMapping.ext}`
        : `pasted-file-${idx + 1}`);

    if (
      (rawName && isBlockedSecretPath(rawName)) ||
      isBlockedSecretPath(fallbackDisplay)
    ) {
      rejected.push({
        name: fallbackDisplay,
        reason: `敏感密钥保护拦截：禁止导入密钥或环境变量文件 "${fallbackDisplay}"。`,
      });
      continue;
    }

    const kindMeta = inferAttachmentKindAndMime(fallbackDisplay, cleanMime);
    if (!kindMeta) {
      rejected.push({
        name: fallbackDisplay,
        reason: `不支持的粘贴文件类型 "${fallbackDisplay}"（支持常见图片与测试参考文本/文档）。`,
      });
      continue;
    }

    const rawBase64 = item.dataBase64.includes(",")
      ? (item.dataBase64.split(",")[1] ?? "")
      : item.dataBase64;
    const buf = Buffer.from(rawBase64, "base64");

    if (buf.byteLength > MAX_ATTACHMENT_BYTES) {
      rejected.push({
        name: fallbackDisplay,
        reason: `文件 "${fallbackDisplay}" 超过 20MB 上限，已跳过导入。`,
      });
      continue;
    }

    if (kindMeta.kind === "image" && buf.byteLength === 0) {
      rejected.push({
        name: fallbackDisplay,
        reason: `剪贴板图片 "${fallbackDisplay}" 数据为空，无法导入。`,
      });
      continue;
    }

    const safeName = sanitizeAttachmentFileName(fallbackDisplay, kindMeta.ext);
    if (isBlockedSecretPath(safeName)) {
      rejected.push({
        name: fallbackDisplay,
        reason: `敏感密钥保护拦截：禁止导入 "${fallbackDisplay}"。`,
      });
      continue;
    }

    const id = crypto.randomUUID();
    const diskName = `${id}-${safeName}`;
    const dstPath = path.join(attachmentsDir, diskName);
    fs.writeFileSync(dstPath, buf);

    const previewDataUrl =
      kindMeta.kind === "image"
        ? `data:${kindMeta.mimeType};base64,${buf.toString("base64")}`
        : undefined;

    attachments.push({
      id,
      name: safeName,
      kind: kindMeta.kind,
      mimeType: kindMeta.mimeType,
      sizeBytes: buf.byteLength,
      workspaceRelPath: `qa-workspace/attachments/${diskName}`,
      previewDataUrl,
    });
  }

  return { attachments, rejected };
}

export function resolvePromptAttachments(
  rawAttachments: Array<ComposerAttachment | UiMessageAttachment>,
  projectWorkspaceDir: string,
  modelSupportsImage: boolean
): {
  images: InlinePromptImage[];
  trailerLines: string[];
  uiAttachments: UiMessageAttachment[];
} {
  const attachmentsRoot = path.resolve(projectWorkspaceDir, "attachments");
  const images: InlinePromptImage[] = [];
  const trailerLines: string[] = [];
  const uiAttachments: UiMessageAttachment[] = [];

  for (const att of rawAttachments.slice(0, MAX_COMPOSER_ATTACHMENTS)) {
    if (!att || typeof att.workspaceRelPath !== "string" || !att.workspaceRelPath.trim()) {
      throw new Error("附件缺少有效的工作区相对路径");
    }

    const normalizedRel = att.workspaceRelPath
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .replace(/^qa-workspace\//, "");

    const resolvedPath = resolveCanonicalCandidate(normalizedRel, projectWorkspaceDir);
    if (
      !isInsideDirectory(resolvedPath, attachmentsRoot) ||
      path.resolve(resolvedPath) === attachmentsRoot
    ) {
      throw new Error(
        `安全拦截：附件路径必须严格位于当前项目隔离目录 attachments/ 内（拒绝访问 "${att.workspaceRelPath}"）。`
      );
    }

    if (
      isBlockedSecretPath(resolvedPath) ||
      isBlockedSecretPath(path.basename(resolvedPath)) ||
      isBlockedSecretPath(stripAttachmentUuidPrefix(path.basename(resolvedPath)))
    ) {
      throw new Error(
        `敏感密钥保护拦截：禁止投递敏感文件 "${path.basename(resolvedPath)}"。`
      );
    }

    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
      throw new Error(`附件文件不存在或已被移除：${att.name || path.basename(resolvedPath)}`);
    }

    const st = fs.statSync(resolvedPath);
    if (st.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(`附件 "${att.name}" 超过 20MB 上限`);
    }

    const relFromAttachments = path
      .relative(attachmentsRoot, resolvedPath)
      .split(path.sep)
      .join("/");
    const canonicalWorkspaceRel = `qa-workspace/attachments/${relFromAttachments}`;

    const inferred = inferAttachmentKindAndMime(
      path.basename(resolvedPath),
      att.mimeType
    );
    const effectiveKind = inferred?.kind ?? att.kind;
    const effectiveMime = inferred?.mimeType ?? att.mimeType ?? "application/octet-stream";
    const displayName =
      att.name?.trim() || stripAttachmentUuidPrefix(path.basename(resolvedPath));

    let previewDataUrl = att.previewDataUrl;
    const isNonSvgImage =
      effectiveKind === "image" &&
      effectiveMime !== "image/svg+xml" &&
      !resolvedPath.toLowerCase().endsWith(".svg");

    if (effectiveKind === "image") {
      const bytes = fs.readFileSync(resolvedPath);
      const base64Data = bytes.toString("base64");
      if (!previewDataUrl) {
        previewDataUrl = `data:${effectiveMime};base64,${base64Data}`;
      }
      if (isNonSvgImage && st.size <= MAX_INLINE_IMAGE_BYTES && modelSupportsImage) {
        images.push({
          type: "image",
          mimeType: effectiveMime,
          data: base64Data,
        });
      }
      trailerLines.push(`[附加截图: ${canonicalWorkspaceRel}]`);
    } else {
      trailerLines.push(`[附加参考文件: ${canonicalWorkspaceRel}]`);
    }

    uiAttachments.push({
      name: displayName,
      kind: effectiveKind,
      mimeType: effectiveMime,
      workspaceRelPath: canonicalWorkspaceRel,
      previewDataUrl,
    });
  }

  return { images, trailerLines, uiAttachments };
}

export function extractAttachmentsAndCleanText(
  displayNormalizedText: string,
  rawImageBlocks: Array<{ mimeType: string; data: string }>,
  projectWorkspaceDir?: string
): { cleanText: string; attachments: UiMessageAttachment[] } {
  const lines = displayNormalizedText.split(/\r?\n/);
  const keptLines: string[] = [];
  const attachments: UiMessageAttachment[] = [];
  let imgCursor = 0;

  const attachmentsRoot = projectWorkspaceDir
    ? path.resolve(projectWorkspaceDir, "attachments")
    : undefined;

  for (const line of lines) {
    const tagMatch = ATTACHMENT_TAG_LINE_RE.exec(line);
    if (tagMatch) {
      const tagType = tagMatch[1];
      const relPath = tagMatch[2].trim();
      const diskBase = path.posix.basename(relPath);
      const cleanName = stripAttachmentUuidPrefix(diskBase);
      const inferred = inferAttachmentKindAndMime(cleanName);
      const kind: "image" | "file" =
        tagType === "附加截图" ? "image" : (inferred?.kind ?? "file");
      const mimeType =
        inferred?.mimeType ??
        (kind === "image" ? "image/png" : "application/octet-stream");

      let previewDataUrl: string | undefined;
      if (kind === "image") {
        if (imgCursor < rawImageBlocks.length) {
          const block = rawImageBlocks[imgCursor++];
          previewDataUrl = `data:${block.mimeType || mimeType};base64,${block.data}`;
        } else if (attachmentsRoot && projectWorkspaceDir) {
          const localRel = relPath.replace(/^qa-workspace\//, "");
          const candidate = resolveCanonicalCandidate(localRel, projectWorkspaceDir);
          if (
            isInsideDirectory(candidate, attachmentsRoot) &&
            !isBlockedSecretPath(candidate) &&
            fs.existsSync(candidate)
          ) {
            try {
              const st = fs.statSync(candidate);
              if (st.isFile() && st.size <= MAX_ATTACHMENT_BYTES) {
                const bytes = fs.readFileSync(candidate);
                previewDataUrl = `data:${mimeType};base64,${bytes.toString("base64")}`;
              }
            } catch {
              // Ignore preview read errors
            }
          }
        }
      }

      attachments.push({
        name: cleanName,
        kind,
        mimeType,
        workspaceRelPath: relPath,
        previewDataUrl,
      });
      continue;
    }

    if (PI_IMAGE_NOTE_LINE_RE.test(line)) {
      continue;
    }

    keptLines.push(line);
  }

  // Also restore any standalone `ImageContent` blocks that had no textual `[附加截图: ...]` tag
  while (imgCursor < rawImageBlocks.length) {
    const idx = imgCursor;
    const block = rawImageBlocks[imgCursor++];
    const cleanMime = normalizeMime(block.mimeType) || "image/png";
    const ext = DEFAULT_EXT_BY_MIME[cleanMime]?.ext ?? ".png";
    attachments.push({
      name: `screenshot-${idx + 1}${ext}`,
      kind: "image",
      mimeType: cleanMime,
      workspaceRelPath: "",
      previewDataUrl: `data:${cleanMime};base64,${block.data}`,
    });
  }

  const cleanText = keptLines.join("\n").trim();
  return { cleanText, attachments };
}

const WORKSPACE_KNOWN_SUBDIRS = new Set([
  "sessions",
  "cases",
  "suites",
  "reports",
  "evidence",
  "attachments",
]);

function sameResolvedPath(a: string, b: string): boolean {
  const normA = path.resolve(a);
  const normB = path.resolve(b);
  return process.platform === "win32"
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

function sameSlugSegment(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Normalizes `qa-workspace/...`, `qa-workspace/<slug>/...`, and `qa-workspace/projects/<slug>/...`
 * arguments on FS tools and MCP browser upload/output tools to the active project's isolated
 * `projectWorkspaceDir`. When `sessionCwd !== projectWorkspaceDir`, never falls back to a stale
 * `qa-workspace/` folder inside the external read-only repository.
 */
export function rewriteWorkspaceAliasInToolArgs(
  inputObj: Record<string, unknown>,
  sessionCwd: string,
  projectWorkspaceDir: string
): void {
  const resolvedWsDir = path.resolve(projectWorkspaceDir);
  const projectSlug = path.basename(resolvedWsDir);
  const wsParentDir = path.dirname(resolvedWsDir);
  const qaWorkspaceRoot =
    path.basename(wsParentDir).toLowerCase() === "projects"
      ? path.dirname(wsParentDir)
      : wsParentDir;
  const cwdIsWorkspace = sameResolvedPath(sessionCwd, resolvedWsDir);

  const expandOne = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    const posix = trimmed.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");

    if (posix === "qa-workspace" || posix === "qa-workspace/") {
      if (cwdIsWorkspace) {
        const directCandidate = path.resolve(sessionCwd, trimmed);
        if (fs.existsSync(directCandidate)) {
          return raw;
        }
      }
      return resolvedWsDir;
    }

    if (!posix.startsWith("qa-workspace/")) {
      return raw;
    }

    if (cwdIsWorkspace) {
      const directCandidate = path.resolve(sessionCwd, trimmed);
      if (fs.existsSync(directCandidate)) {
        return raw;
      }
    }

    const afterPrefix = posix.slice("qa-workspace/".length).replace(/\/+$/, "");
    if (!afterPrefix) {
      return resolvedWsDir;
    }

    if (afterPrefix === "projects") {
      return path.join(qaWorkspaceRoot, "projects");
    }

    if (afterPrefix.startsWith("projects/")) {
      const afterProjects = afterPrefix.slice("projects/".length);
      const slashIdx = afterProjects.indexOf("/");
      const targetSlug = slashIdx === -1 ? afterProjects : afterProjects.slice(0, slashIdx);
      const rest = slashIdx === -1 ? "" : afterProjects.slice(slashIdx + 1);
      if (sameSlugSegment(targetSlug, projectSlug)) {
        return rest ? path.join(resolvedWsDir, rest) : resolvedWsDir;
      }
      return path.join(qaWorkspaceRoot, "projects", afterProjects);
    }

    const slashIdx = afterPrefix.indexOf("/");
    const firstSeg = slashIdx === -1 ? afterPrefix : afterPrefix.slice(0, slashIdx);
    const rest = slashIdx === -1 ? "" : afterPrefix.slice(slashIdx + 1);

    if (sameSlugSegment(firstSeg, projectSlug)) {
      if (!WORKSPACE_KNOWN_SUBDIRS.has(firstSeg.toLowerCase())) {
        return rest ? path.join(resolvedWsDir, rest) : resolvedWsDir;
      }
      // Edge case: project slug itself matches a known subdir name (e.g. "cases")
      const nextSeg = rest.split("/")[0]?.toLowerCase() ?? "";
      if (nextSeg && WORKSPACE_KNOWN_SUBDIRS.has(nextSeg)) {
        return path.join(resolvedWsDir, rest);
      }
    }

    return path.join(resolvedWsDir, afterPrefix);
  };

  if (typeof inputObj.path === "string" && inputObj.path.trim()) {
    inputObj.path = expandOne(inputObj.path);
  }
  for (const singleKey of ["file", "filePath", "filename"]) {
    if (typeof inputObj[singleKey] === "string" && (inputObj[singleKey] as string).trim()) {
      inputObj[singleKey] = expandOne(inputObj[singleKey] as string);
    }
  }
  for (const arrKey of ["paths", "filePaths", "files"]) {
    const val = inputObj[arrKey];
    if (Array.isArray(val)) {
      inputObj[arrKey] = val.map((item) =>
        typeof item === "string" ? expandOne(item) : item
      );
    }
  }
}
