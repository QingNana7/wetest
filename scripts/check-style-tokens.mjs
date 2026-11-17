#!/usr/bin/env node
/**
 * check-style-tokens.mjs — 裸色值自动化防走样门禁
 *
 * 规则：
 * 1. 扫描 src/renderer/ 下全部 .css / .ts / .tsx 文件（唯一白名单：src/renderer/styles/tokens.css）。
 * 2. 扫描前先使用状态机剔除块注释与行注释（保留字符串字面量，防止误删 URL 中的 http://，同时避免注释内提及 #181818 误报）。
 * 3. 一旦发现任何硬编码 #hex、rgb()、rgba()、hsl()、hsla() 颜色字面量，立即定位行列报错退出。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const rendererRoot = path.join(repoRoot, "src", "renderer");
const allowedTokensFile = path.resolve(rendererRoot, "styles", "tokens.css");

/**
 * Strip `/* ... *\/` and `// ...` comments while preserving line breaks (so line numbers stay exact)
 * and respecting `'...'`, `"..."`, and `` `...` `` string literals.
 */
function stripCommentsPreservingLines(source, isCss) {
  let out = "";
  let i = 0;
  const len = source.length;
  let state = "code"; // "code" | "single" | "double" | "template" | "block_comment" | "line_comment"

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : "";

    if (state === "code") {
      if (ch === "/" && next === "*") {
        state = "block_comment";
        out += "  ";
        i += 2;
        continue;
      }
      if (!isCss && ch === "/" && next === "/") {
        state = "line_comment";
        out += "  ";
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = "single";
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '"') {
        state = "double";
        out += ch;
        i += 1;
        continue;
      }
      if (!isCss && ch === "`") {
        state = "template";
        out += ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
    } else if (state === "block_comment") {
      if (ch === "*" && next === "/") {
        state = "code";
        out += "  ";
        i += 2;
      } else {
        out += ch === "\n" ? "\n" : " ";
        i += 1;
      }
    } else if (state === "line_comment") {
      if (ch === "\n") {
        state = "code";
        out += "\n";
      } else {
        out += " ";
      }
      i += 1;
    } else if (state === "single") {
      if (ch === "\\" && i + 1 < len) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === "'") state = "code";
      out += ch;
      i += 1;
    } else if (state === "double") {
      if (ch === "\\" && i + 1 < len) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === '"') state = "code";
      out += ch;
      i += 1;
    } else if (state === "template") {
      if (ch === "\\" && i + 1 < len) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === "`") state = "code";
      out += ch;
      i += 1;
    }
  }

  return out;
}

function collectTargetFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTargetFiles(full, acc);
    } else if (/\.(css|ts|tsx)$/.test(entry.name)) {
      if (path.resolve(full) !== allowedTokensFile) {
        acc.push(full);
      }
    }
  }
  return acc;
}

const COLOR_PATTERNS = [
  { label: "hex color", regex: /#[0-9a-fA-F]{3,8}\b/g },
  { label: "rgb/rgba()", regex: /\brgba?\s*\(/g },
  { label: "hsl/hsla()", regex: /\bhsla?\s*\(/g },
];

const files = collectTargetFiles(rendererRoot);
const violations = [];

for (const file of files) {
  const isCss = file.endsWith(".css");
  const raw = fs.readFileSync(file, "utf-8");
  const stripped = stripCommentsPreservingLines(raw, isCss);
  const lines = stripped.split(/\r?\n/);

  lines.forEach((line, idx) => {
    for (const { label, regex } of COLOR_PATTERNS) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(line)) !== null) {
        violations.push({
          file: path.relative(repoRoot, file),
          line: idx + 1,
          token: match[0],
          label,
        });
      }
    }
  });
}

if (violations.length > 0) {
  console.error("❌ check-style-tokens FAILED: bare color literals found outside tokens.css:");
  for (const v of violations) {
    console.error(`  - ${v.file}:${v.line} -> "${v.token}" (${v.label})`);
  }
  process.exit(1);
}

console.log(
  `✅ check-style-tokens: Scanned ${files.length} renderer files (comments stripped) — 0 bare color literals outside tokens.css.`
);
