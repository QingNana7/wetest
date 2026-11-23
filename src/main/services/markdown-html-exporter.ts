import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND_CONFIG } from "../../shared/brand-config.js";
import type { WorkspaceDocKind } from "../../shared/ipc-types.js";
import {
  isBlockedSecretPath,
  isInsideDirectory,
  resolveCanonicalCandidate,
} from "../guards/path-secret-guard.js";
import { MAX_ATTACHMENT_BYTES, rewriteWorkspaceAliasInToolArgs } from "./composer-attachments.js";

const SUPPORTED_IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

const ALLOWED_WORKSPACE_IMAGE_SUBDIRS = ["evidence", "reports", "cases", "attachments"] as const;

export interface WorkspaceImageReadResult {
  ok: boolean;
  dataUrl?: string;
  resolvedName?: string;
  reason?: string;
}

export interface RenderStandaloneHtmlInput {
  title: string;
  markdown: string;
  markdownFilePath: string;
  projectWorkspaceDir: string;
  docKind?: WorkspaceDocKind;
}

export function resolveWorkspaceDocOwner(
  markdownFilePath: string,
  qaWorkspaceRoot: string
): {
  resolvedDocPath: string;
  projectWorkspaceDir: string;
  docKind: WorkspaceDocKind;
} {
  const trimmed = typeof markdownFilePath === "string" ? markdownFilePath.trim() : "";
  if (!trimmed) {
    throw new Error("缺少文档路径参数");
  }
  const resolvedDoc = resolveCanonicalCandidate(trimmed, qaWorkspaceRoot);
  if (
    !isInsideDirectory(resolvedDoc, qaWorkspaceRoot) ||
    isBlockedSecretPath(trimmed) ||
    isBlockedSecretPath(resolvedDoc) ||
    isBlockedSecretPath(path.basename(resolvedDoc))
  ) {
    throw new Error("安全拦截：仅允许访问工作区内的非敏感测试报告或用例文档");
  }

  const projectsDir = path.join(path.resolve(qaWorkspaceRoot), "projects");
  if (!isInsideDirectory(resolvedDoc, projectsDir)) {
    throw new Error("安全拦截：文档必须位于项目隔离目录 qa-workspace/projects/<slug>/ 下");
  }

  const canonicalProjectsRoot = resolveCanonicalCandidate(projectsDir, projectsDir);
  const relFromProjects = path.relative(canonicalProjectsRoot, resolvedDoc);
  const parts = relFromProjects.split(path.sep).filter(Boolean);
  const slug = parts[0];
  const subDir = (parts[1] ?? "").toLowerCase();

  if (!slug || parts.length < 3 || (subDir !== "reports" && subDir !== "cases")) {
    throw new Error("安全拦截：仅允许在 reports/ 或 cases/ 文档内解析本地截图");
  }

  const projectWorkspaceDir = path.join(projectsDir, slug);
  const docKind: WorkspaceDocKind = subDir === "cases" ? "cases" : "reports";
  const resolvedDocPath = path.join(projectWorkspaceDir, subDir, ...parts.slice(2));
  return { resolvedDocPath, projectWorkspaceDir, docKind };
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stripImageQueryAndHash(rawRef: string): string {
  const hashIdx = rawRef.indexOf("#");
  const withoutHash = hashIdx === -1 ? rawRef : rawRef.slice(0, hashIdx);
  const queryIdx = withoutHash.indexOf("?");
  return queryIdx === -1 ? withoutHash : withoutHash.slice(0, queryIdx);
}

function safeDecodeUriPath(rawRef: string): string {
  try {
    return decodeURIComponent(rawRef);
  } catch {
    return rawRef;
  }
}

function isSafeExternalLinkHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  // Reject control characters or whitespace-obfuscated schemes
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (trimmed.startsWith("#")) return true;

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (!schemeMatch) {
    // Relative doc anchor/path without scheme
    return true;
  }
  const scheme = schemeMatch[1].toLowerCase();
  return scheme === "http" || scheme === "https" || scheme === "mailto";
}

function isSafeInlineDataImageUrl(rawSrc: string): boolean {
  return /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(
    rawSrc.trim()
  );
}

/**
 * Safely resolves and reads a workspace image referenced from a report or test-case Markdown file.
 * Enforces strict project isolation (`evidence/`, `reports/`, `cases/`, `attachments/`),
 * blocks path traversal / symlink escape, and physically blocks `storageState.json` / `evidence/auth`.
 */
export function readWorkspaceImageAsDataUrl(
  rawImageRef: string,
  baseMarkdownFilePath: string,
  projectWorkspaceDir: string
): WorkspaceImageReadResult {
  const trimmed = rawImageRef.trim().replace(/^<|>$/g, "").trim();
  if (!trimmed) {
    return { ok: false, reason: "图片路径为空" };
  }

  let cleanRef: string;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      cleanRef = fileURLToPath(stripImageQueryAndHash(trimmed));
    } catch {
      return { ok: false, reason: "非法的 file:// 图片路径" };
    }
  } else {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      const isWinDrive = /^[a-zA-Z]:[\\/]/.test(trimmed);
      if (!isWinDrive) {
        return { ok: false, reason: "仅支持工作区本地相对路径或 file:// 图片" };
      }
    }
    cleanRef = safeDecodeUriPath(stripImageQueryAndHash(trimmed));
  }

  if (!cleanRef || cleanRef.includes("\0")) {
    return { ok: false, reason: "非法的图片路径" };
  }

  if (isBlockedSecretPath(trimmed) || isBlockedSecretPath(cleanRef)) {
    return { ok: false, reason: "敏感路径已拦截" };
  }

  const resolvedWsDir = path.resolve(projectWorkspaceDir);
  const allowedDirs = ALLOWED_WORKSPACE_IMAGE_SUBDIRS.map((sub) =>
    path.join(resolvedWsDir, sub)
  );
  const baseDocDir = path.dirname(path.resolve(baseMarkdownFilePath));

  const isInsideAllowedImageDir = (candidateAbs: string): boolean =>
    allowedDirs.some((allowedDir) => {
      if (!isInsideDirectory(candidateAbs, allowedDir)) return false;
      const canonicalAllowed = resolveCanonicalCandidate(allowedDir, allowedDir);
      return path.resolve(candidateAbs) !== path.resolve(canonicalAllowed);
    });

  let resolvedCandidate: string;
  const posixRef = cleanRef.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");

  if (posixRef === "qa-workspace" || posixRef.startsWith("qa-workspace/")) {
    const tempObj: Record<string, unknown> = { path: cleanRef };
    rewriteWorkspaceAliasInToolArgs(tempObj, resolvedWsDir, resolvedWsDir);
    resolvedCandidate = resolveCanonicalCandidate(String(tempObj.path), resolvedWsDir);
  } else {
    const fromMarkdownDir = resolveCanonicalCandidate(cleanRef, baseDocDir);
    if (
      isInsideAllowedImageDir(fromMarkdownDir) &&
      fs.existsSync(fromMarkdownDir)
    ) {
      resolvedCandidate = fromMarkdownDir;
    } else if (!cleanRef.startsWith(".") && !path.isAbsolute(cleanRef)) {
      const fromWorkspaceRoot = resolveCanonicalCandidate(cleanRef, resolvedWsDir);
      resolvedCandidate = fs.existsSync(fromWorkspaceRoot) ? fromWorkspaceRoot : fromMarkdownDir;
    } else {
      resolvedCandidate = fromMarkdownDir;
    }
  }

  if (!isInsideAllowedImageDir(resolvedCandidate)) {
    return {
      ok: false,
      reason: "路径越界拦截（仅允许引用当前项目工作区内的截图资源）",
    };
  }

  if (
    isBlockedSecretPath(resolvedCandidate) ||
    isBlockedSecretPath(path.basename(resolvedCandidate))
  ) {
    return { ok: false, reason: "敏感路径已拦截" };
  }

  const ext = path.extname(resolvedCandidate).toLowerCase();
  const mimeType = SUPPORTED_IMAGE_MIME_BY_EXT[ext];
  if (!mimeType) {
    return { ok: false, reason: `不支持的图片格式 (${ext || "无扩展名"})` };
  }

  let st: fs.Stats;
  try {
    st = fs.statSync(resolvedCandidate);
  } catch {
    return { ok: false, reason: "截图文件不存在" };
  }

  if (!st.isFile()) {
    return { ok: false, reason: "目标路径不是普通图片文件" };
  }

  if (st.size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, reason: "截图文件超过 20MB 体积上限" };
  }

  try {
    const bytes = fs.readFileSync(resolvedCandidate);
    return {
      ok: true,
      dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
      resolvedName: path.basename(resolvedCandidate),
    };
  } catch {
    return { ok: false, reason: "读取截图文件失败" };
  }
}

// ============================================================================
// Pure-TS GFM Markdown -> Safe HTML Converter (Zero Python / Zero Native Deps)
// ============================================================================

interface InlineRenderContext {
  markdownFilePath: string;
  projectWorkspaceDir: string;
}

function parseLinkOrImageDestination(
  rawInsideParens: string
): { target: string; title?: string } {
  const trimmed = rawInsideParens.trim();
  if (!trimmed) return { target: "" };

  if (trimmed.startsWith("<")) {
    const closeAngle = trimmed.indexOf(">");
    if (closeAngle !== -1) {
      const target = trimmed.slice(1, closeAngle).trim();
      const rest = trimmed.slice(closeAngle + 1).trim();
      const titleMatch = /^(?:"([^"]*)"|'([^']*)')$/.exec(rest);
      return { target, title: titleMatch ? (titleMatch[1] ?? titleMatch[2]) : undefined };
    }
  }

  const titleMatch = /^(\S+)\s+(?:"([^"]*)"|'([^']*)')$/.exec(trimmed);
  if (titleMatch) {
    return {
      target: titleMatch[1],
      title: titleMatch[2] ?? titleMatch[3],
    };
  }
  return { target: trimmed };
}

function findBalancedBracketAndParen(
  src: string,
  openBracketIdx: number
): { label: string; destRaw: string; endIdx: number } | null {
  let depth = 0;
  let closeBracketIdx = -1;
  for (let i = openBracketIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        closeBracketIdx = i;
        break;
      }
    }
  }
  if (closeBracketIdx === -1 || src[closeBracketIdx + 1] !== "(") {
    return null;
  }

  let parenDepth = 0;
  let inQuotes: '"' | "'" | null = null;
  let closeParenIdx = -1;
  for (let j = closeBracketIdx + 1; j < src.length; j++) {
    const ch = src[j];
    if (ch === "\\") {
      j++;
      continue;
    }
    if (inQuotes) {
      if (ch === inQuotes) inQuotes = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuotes = ch;
      continue;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")") {
      parenDepth--;
      if (parenDepth === 0) {
        closeParenIdx = j;
        break;
      }
    }
  }
  if (closeParenIdx === -1) return null;

  return {
    label: src.slice(openBracketIdx + 1, closeBracketIdx),
    destRaw: src.slice(closeBracketIdx + 2, closeParenIdx),
    endIdx: closeParenIdx,
  };
}

function renderImageTagHtml(
  altRaw: string,
  destRaw: string,
  ctx: InlineRenderContext
): string {
  const { target, title } = parseLinkOrImageDestination(destRaw);
  const safeAlt = escapeHtml(altRaw);
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";

  if (/^https?:\/\//i.test(target) || isSafeInlineDataImageUrl(target)) {
    return `<figure class="qa-figure"><img src="${escapeHtml(target)}" alt="${safeAlt}"${titleAttr} loading="lazy" />${
      altRaw.trim() ? `<figcaption>${safeAlt}</figcaption>` : ""
    }</figure>`;
  }

  const localRes = readWorkspaceImageAsDataUrl(
    target,
    ctx.markdownFilePath,
    ctx.projectWorkspaceDir
  );
  if (localRes.ok && localRes.dataUrl) {
    return `<figure class="qa-figure"><img src="${localRes.dataUrl}" alt="${safeAlt}"${titleAttr} />${
      altRaw.trim() ? `<figcaption>${safeAlt}</figcaption>` : ""
    }</figure>`;
  }

  const fallbackLabel = altRaw.trim() || path.posix.basename(target.replace(/\\/g, "/")) || "图片";
  const safeReason = escapeHtml(localRes.reason ?? "无法加载本地图片");
  return `<span class="qa-img-fallback" role="note">[截图未内嵌：${escapeHtml(fallbackLabel)}（${safeReason}）]</span>`;
}

function renderInlineMarkdown(raw: string, ctx: InlineRenderContext): string {
  const tokens: string[] = [];
  const putToken = (html: string): string => {
    const id = `\u0000TOK_${tokens.length}_\u0000`;
    tokens.push(html);
    return id;
  };

  // 1. Protect inline code spans (`...` or ``...``) first so inner symbols & HTML stay literal
  let text = raw.replace(/(`+)([\s\S]*?)\1/g, (_m, ticks: string, inner: string) => {
    const cleaned =
      inner.length >= 2 &&
      inner.startsWith(" ") &&
      inner.endsWith(" ") &&
      ticks.length > 1
        ? inner.slice(1, -1)
        : inner;
    return putToken(`<code>${escapeHtml(cleaned)}</code>`);
  });

  // 2. Parse images `![alt](src)` and links `[label](href)` with balanced brackets/parens
  let rebuilt = "";
  let cursor = 0;
  while (cursor < text.length) {
    if (text[cursor] === "\\" && cursor + 1 < text.length) {
      const escapedChar = text[cursor + 1];
      rebuilt += putToken(escapeHtml(escapedChar));
      cursor += 2;
      continue;
    }

    if (text[cursor] === "!" && text[cursor + 1] === "[") {
      const parsed = findBalancedBracketAndParen(text, cursor + 1);
      if (parsed) {
        rebuilt += putToken(renderImageTagHtml(parsed.label, parsed.destRaw, ctx));
        cursor = parsed.endIdx + 1;
        continue;
      }
    }

    if (text[cursor] === "[") {
      const parsed = findBalancedBracketAndParen(text, cursor);
      if (parsed) {
        const { target, title } = parseLinkOrImageDestination(parsed.destRaw);
        const innerHtml = renderInlineMarkdown(parsed.label, ctx);
        if (isSafeExternalLinkHref(target)) {
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
          const extAttrs = /^https?:\/\//i.test(target)
            ? ` target="_blank" rel="noopener noreferrer"`
            : "";
          rebuilt += putToken(
            `<a href="${escapeHtml(target.trim())}"${titleAttr}${extAttrs}>${innerHtml}</a>`
          );
        } else {
          rebuilt += putToken(`<span>${innerHtml}</span>`);
        }
        cursor = parsed.endIdx + 1;
        continue;
      }
    }

    rebuilt += text[cursor];
    cursor++;
  }

  // 3. Escape all remaining raw text so `<script>`, `<img onerror>`, `<URL>` etc. cannot execute XSS
  let safe = escapeHtml(rebuilt);

  // 4. Emphasis & strikethrough on already HTML-escaped text
  safe = safe.replace(/\*\*\*([^\n*]+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  safe = safe.replace(/\*\*([^\n*]+?)\*\*/g, "<strong>$1</strong>");
  safe = safe.replace(/__([^\n_]+?)__/g, "<strong>$1</strong>");
  safe = safe.replace(/~~([^\n~]+?)~~/g, "<del>$1</del>");
  safe = safe.replace(/(^|[^*])\*([^\s*](?:[^\n*]*?[^\s*])?)\*(?!\*)/g, "$1<em>$2</em>");
  safe = safe.replace(
    /(^|[\s(])_([^\s_](?:[^\n_]*?[^\s_])?)_(?=[\s).,!?:;]|$)/g,
    "$1<em>$2</em>"
  );

  // 5. Line breaks inside paragraphs
  safe = safe.replace(/\n/g, "<br />\n");

  // 6. Restore protected HTML tokens (may be nested inside link labels, so loop until none remain)
  let guard = 0;
  while (safe.includes("\u0000TOK_") && guard < 8) {
    safe = safe.replace(/\u0000TOK_(\d+)_\u0000/g, (_m, idxStr: string) => {
      return tokens[Number(idxStr)] ?? "";
    });
    guard++;
  }

  return safe;
}

function splitGfmTableCells(rawRow: string): string[] {
  let trimmed = rawRow.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = "";
  let inCodeTicks = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < trimmed.length) {
      if (trimmed[i + 1] === "|") {
        current += "|";
        i++;
        continue;
      }
      current += ch + trimmed[i + 1];
      i++;
      continue;
    }

    if (ch === "`") {
      let tickRun = 1;
      while (i + tickRun < trimmed.length && trimmed[i + tickRun] === "`") {
        tickRun++;
      }
      if (inCodeTicks === 0) {
        inCodeTicks = tickRun;
      } else if (inCodeTicks === tickRun) {
        inCodeTicks = 0;
      }
      current += "`".repeat(tickRun);
      i += tickRun - 1;
      continue;
    }

    if (ch === "|" && inCodeTicks === 0) {
      cells.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

type TableCellAlign = "left" | "center" | "right" | null;

function parseTableDelimiterRow(line: string): TableCellAlign[] | null {
  if (!line.includes("|") && !line.trim().startsWith(":")) return null;
  const cells = splitGfmTableCells(line);
  if (cells.length === 0) return null;

  const aligns: TableCellAlign[] = [];
  for (const cell of cells) {
    const c = cell.trim();
    if (!/^:?-{3,}:?$/.test(c)) {
      return null;
    }
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    if (left && right) aligns.push("center");
    else if (right) aligns.push("right");
    else if (left) aligns.push("left");
    else aligns.push(null);
  }
  return aligns;
}

function isHorizontalRuleLine(line: string): boolean {
  const t = line.trim();
  return /^(?:-\s*){3,}$/.test(t) || /^(?:\*\s*){3,}$/.test(t) || /^(?:_\s*){3,}$/.test(t);
}

function matchFenceOpen(
  line: string
): { markerChar: "`" | "~"; markerLen: number; info: string } | null {
  const m = /^\s*(`{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!m) return null;
  const fence = m[1];
  const markerChar = fence[0] as "`" | "~";
  const info = m[2].trim();
  if (markerChar === "`" && info.includes("`")) return null;
  return { markerChar, markerLen: fence.length, info };
}

function matchListMarker(
  line: string
): { indent: number; ordered: boolean; startNum: number; content: string } | null {
  const ul = /^(\s*)([-*+])\s+(.*)$/.exec(line);
  if (ul && !isHorizontalRuleLine(line)) {
    return {
      indent: ul[1].replace(/\t/g, "  ").length,
      ordered: false,
      startNum: 1,
      content: ul[3],
    };
  }
  const ol = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
  if (ol) {
    return {
      indent: ol[1].replace(/\t/g, "  ").length,
      ordered: true,
      startNum: Number(ol[2]) || 1,
      content: ol[3],
    };
  }
  return null;
}

function isBlockBoundaryLine(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (matchFenceOpen(line)) return true;
  if (/^\s*#{1,6}\s+/.test(line)) return true;
  if (isHorizontalRuleLine(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (matchListMarker(line)) return true;
  if (
    line.includes("|") &&
    idx + 1 < lines.length &&
    parseTableDelimiterRow(lines[idx + 1]) !== null
  ) {
    return true;
  }
  return false;
}

export function renderMarkdownBodyToHtml(
  markdown: string,
  ctx: InlineRenderContext
): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // 1. Fenced code block (supports 3+ backticks or tildes)
    const fence = matchFenceOpen(line);
    if (fence) {
      const lang = fence.info.split(/\s+/)[0] ?? "";
      const codeLines: string[] = [];
      i++;
      const closeRe = new RegExp(`^\\s*${fence.markerChar}{${fence.markerLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      blocks.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // 2. ATX Heading (`#` .. `######`)
    const headingMatch = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(
        `<h${level}>${renderInlineMarkdown(headingMatch[2], ctx)}</h${level}>`
      );
      i++;
      continue;
    }

    // 3. Horizontal rule
    if (isHorizontalRuleLine(line)) {
      blocks.push("<hr />");
      i++;
      continue;
    }

    // 4. Blockquote (`> ...`)
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && (/^\s*>\s?/.test(lines[i]) || (lines[i].trim() !== "" && quoteLines.length > 0 && !isBlockBoundaryLine(lines, i)))) {
        if (/^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        } else {
          quoteLines.push(lines[i]);
        }
        i++;
      }
      blocks.push(`<blockquote>${renderMarkdownBodyToHtml(quoteLines.join("\n"), ctx)}</blockquote>`);
      continue;
    }

    // 5. GFM Table
    if (line.includes("|") && i + 1 < lines.length) {
      const aligns = parseTableDelimiterRow(lines[i + 1]);
      if (aligns) {
        const headerCells = splitGfmTableCells(line);
        if (headerCells.length === aligns.length || headerCells.length > 0) {
          i += 2;
          const bodyRows: string[][] = [];
          while (
            i < lines.length &&
            lines[i].trim() !== "" &&
            lines[i].includes("|") &&
            !matchFenceOpen(lines[i]) &&
            !/^\s*#{1,6}\s+/.test(lines[i])
          ) {
            bodyRows.push(splitGfmTableCells(lines[i]));
            i++;
          }

          const colCount = Math.max(headerCells.length, aligns.length);
          const thHtml = Array.from({ length: colCount }, (_, colIdx) => {
            const align = aligns[colIdx];
            const styleAttr = align ? ` style="text-align:${align}"` : "";
            const cellRaw = headerCells[colIdx] ?? "";
            return `<th${styleAttr}>${renderInlineMarkdown(cellRaw, ctx)}</th>`;
          }).join("");

          const tbodyRowsHtml = bodyRows
            .map((row) => {
              const tdHtml = Array.from({ length: colCount }, (_, colIdx) => {
                const align = aligns[colIdx];
                const styleAttr = align ? ` style="text-align:${align}"` : "";
                const cellRaw = row[colIdx] ?? "";
                return `<td${styleAttr}>${renderInlineMarkdown(cellRaw, ctx)}</td>`;
              }).join("");
              return `<tr>${tdHtml}</tr>`;
            })
            .join("\n");

          blocks.push(
            `<div class="qa-table-wrap"><table><thead><tr>${thHtml}</tr></thead>${
              tbodyRowsHtml ? `<tbody>\n${tbodyRowsHtml}\n</tbody>` : ""
            }</table></div>`
          );
          continue;
        }
      }
    }

    // 6. Lists (ordered & unordered, supporting task checkboxes and nested blocks)
    const firstMarker = matchListMarker(line);
    if (firstMarker) {
      const baseIndent = firstMarker.indent;
      const isOrdered = firstMarker.ordered;
      const startAttr =
        isOrdered && firstMarker.startNum !== 1 ? ` start="${firstMarker.startNum}"` : "";
      const itemsHtml: string[] = [];

      while (i < lines.length) {
        const m = matchListMarker(lines[i]);
        if (!m || m.indent !== baseIndent || m.ordered !== isOrdered) {
          break;
        }

        const itemFirstLine = m.content;
        const subLines: string[] = [];
        i++;

        while (i < lines.length) {
          const nextLine = lines[i];
          if (!nextLine.trim()) {
            // Look ahead: keep blank line if next non-empty line is still indented past baseIndent
            let look = i + 1;
            while (look < lines.length && !lines[look].trim()) look++;
            if (look < lines.length) {
              const nextIndent = /^(\s*)/.exec(lines[look])?.[1].replace(/\t/g, "  ").length ?? 0;
              if (nextIndent > baseIndent) {
                subLines.push("");
                i++;
                continue;
              }
            }
            i++;
            break;
          }

          const siblingOrParent = matchListMarker(nextLine);
          if (siblingOrParent && siblingOrParent.indent <= baseIndent) {
            break;
          }

          const lineIndent = /^(\s*)/.exec(nextLine)?.[1].replace(/\t/g, "  ").length ?? 0;
          if (lineIndent <= baseIndent && isBlockBoundaryLine(lines, i)) {
            break;
          }

          const stripCount = Math.min(
            nextLine.match(/^\s*/)?.[0].length ?? 0,
            baseIndent + 2
          );
          subLines.push(nextLine.slice(stripCount));
          i++;
        }

        // Task list checkbox (`[x] ` / `[ ] `)
        let headContent = itemFirstLine;
        let checkboxPrefix = "";
        const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(headContent);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          checkboxPrefix = `<input type="checkbox" disabled${checked ? " checked" : ""} /> `;
          headContent = taskMatch[2];
        }

        const headHtml = `${checkboxPrefix}${renderInlineMarkdown(headContent, ctx)}`;
        const nestedHtml =
          subLines.length > 0 ? `\n${renderMarkdownBodyToHtml(subLines.join("\n"), ctx)}` : "";
        itemsHtml.push(`<li>${headHtml}${nestedHtml}</li>`);
      }

      const tag = isOrdered ? "ol" : "ul";
      blocks.push(`<${tag}${startAttr}>\n${itemsHtml.join("\n")}\n</${tag}>`);
      continue;
    }

    // 7. Paragraph
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockBoundaryLine(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(`<p>${renderInlineMarkdown(paraLines.join("\n"), ctx)}</p>`);
  }

  return blocks.join("\n");
}

export const exportMarkdownToStandaloneHtml = renderMarkdownDocumentToStandaloneHtml;

export function renderMarkdownDocumentToStandaloneHtml(
  input: RenderStandaloneHtmlInput
): string {
  const effectiveKind: WorkspaceDocKind =
    input.docKind ??
    (input.markdownFilePath.replace(/\\/g, "/").toLowerCase().includes("/cases/")
      ? "cases"
      : "reports");
  const kindLabel = effectiveKind === "cases" ? "测试用例清单" : "测试报告";
  const bodyHtml = renderMarkdownBodyToHtml(input.markdown, {
    markdownFilePath: input.markdownFilePath,
    projectWorkspaceDir: input.projectWorkspaceDir,
  });

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(input.title)} — ${escapeHtml(BRAND_CONFIG.productName)} ${kindLabel}</title>
  <style>
    :root {
      color-scheme: light;
    }
    * {
      box-sizing: border-box;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif;
      max-width: 1000px;
      margin: 36px auto;
      padding: 0 24px 56px;
      color: #18181b;
      line-height: 1.68;
      background: #f4f4f5;
    }
    .qa-doc-card {
      background: #ffffff;
      border: 1px solid #e4e4e7;
      border-radius: 14px;
      padding: 36px 40px;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.04);
    }
    .qa-doc-meta {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 12.5px;
      color: #71717a;
      padding-bottom: 16px;
      margin-bottom: 24px;
      border-bottom: 1px solid #e4e4e7;
    }
    .qa-doc-badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 9px;
      border-radius: 999px;
      font-weight: 600;
      font-size: 11.5px;
      background: #eef4ff;
      color: #2651c7;
      border: 1px solid #dbe7ff;
    }
    h1, h2, h3, h4, h5, h6 {
      color: #111827;
      line-height: 1.35;
      margin-top: 1.5em;
      margin-bottom: 0.6em;
    }
    h1:first-child {
      margin-top: 0;
    }
    h1 { font-size: 24px; border-bottom: 1px solid #e4e4e7; padding-bottom: 10px; }
    h2 { font-size: 19px; border-bottom: 1px solid #f4f4f5; padding-bottom: 6px; }
    h3 { font-size: 16px; }
    h4 { font-size: 14.5px; }
    p {
      margin: 0.65em 0;
    }
    ul, ol {
      margin: 0.55em 0;
      padding-left: 1.5em;
    }
    li {
      margin: 0.3em 0;
    }
    code {
      font-family: "JetBrains Mono", "SFMono-Regular", Consolas, Menlo, monospace;
      font-size: 0.88em;
      background: #f4f4f5;
      color: #1f2937;
      padding: 2px 6px;
      border-radius: 5px;
      border: 1px solid #e4e4e7;
    }
    pre {
      background: #181818;
      color: #f4f4f5;
      padding: 14px 16px;
      border-radius: 9px;
      overflow-x: auto;
      font-size: 12.8px;
      line-height: 1.55;
      margin: 12px 0;
    }
    pre code {
      background: transparent;
      color: inherit;
      padding: 0;
      border: none;
      font-size: inherit;
    }
    blockquote {
      margin: 12px 0;
      padding: 8px 16px;
      border-left: 3.5px solid #3668eb;
      background: #f8fafc;
      color: #3f3f46;
      border-radius: 0 8px 8px 0;
    }
    hr {
      border: none;
      border-top: 1px solid #e4e4e7;
      margin: 24px 0;
    }
    .qa-table-wrap {
      width: 100%;
      overflow-x: auto;
      margin: 14px 0;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13.5px;
    }
    th, td {
      border: 1px solid #e4e4e7;
      padding: 8px 12px;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #f8fafc;
      font-weight: 600;
      color: #18181b;
    }
    tbody tr:nth-child(even) {
      background: #fafafa;
    }
    a {
      color: #2651c7;
      text-decoration: underline;
    }
    .qa-figure {
      margin: 14px 0;
      display: inline-block;
      max-width: 100%;
    }
    .qa-figure img {
      display: block;
      max-width: 100%;
      height: auto;
      border-radius: 10px;
      border: 1px solid #e4e4e7;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.06);
    }
    .qa-figure figcaption {
      margin-top: 6px;
      font-size: 12px;
      color: #71717a;
    }
    .qa-img-fallback {
      display: inline-block;
      padding: 4px 10px;
      margin: 6px 0;
      border-radius: 6px;
      font-size: 12px;
      background: #fef2f2;
      color: #991b1b;
      border: 1px solid #fecaca;
    }
  </style>
</head>
<body>
  <article class="qa-doc-card">
    <div class="qa-doc-meta">
      <span class="qa-doc-badge">${kindLabel}</span>
      <span>由 ${escapeHtml(BRAND_CONFIG.productName)} 导出 · ${escapeHtml(new Date().toLocaleString())}</span>
    </div>
    ${bodyHtml}
  </article>
</body>
</html>`;
}
