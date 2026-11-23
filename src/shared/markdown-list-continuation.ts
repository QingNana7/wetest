/**
 * Pure Markdown list continuation helper for Shift+Enter in Composer.
 * Zero DOM dependencies so main/shared tests and renderer share exact behavior.
 */

export interface MarkdownListContinuationResult {
  handled: boolean;
  nextValue: string;
  nextCaret: number;
}

const TASK_LIST_LINE_RE = /^([ \t]*)([-*+])([ \t]+)\[[ xX]\](?:([ \t]+)(.*))?$/;
const ORDERED_LIST_LINE_RE = /^([ \t]*)(\d+)([.)])([ \t]+)(.*)$/;
const UNORDERED_LIST_LINE_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;

export function computeMarkdownListContinuation(
  value: string,
  selectionStart: number,
  selectionEnd: number
): MarkdownListContinuationResult {
  if (
    selectionStart !== selectionEnd ||
    selectionStart < 0 ||
    selectionStart > value.length
  ) {
    return {
      handled: false,
      nextValue: value,
      nextCaret: selectionStart,
    };
  }

  const lineStart =
    selectionStart === 0 ? 0 : value.lastIndexOf("\n", selectionStart - 1) + 1;
  const nextNewlineIdx = value.indexOf("\n", selectionStart);
  const lineEndRaw = nextNewlineIdx === -1 ? value.length : nextNewlineIdx;
  const hasTrailingCr = lineEndRaw > lineStart && value[lineEndRaw - 1] === "\r";
  const lineEnd = hasTrailingCr ? lineEndRaw - 1 : lineEndRaw;
  const caretPos = Math.min(selectionStart, lineEnd);

  const currentLine = value.slice(lineStart, lineEnd);
  const caretOffsetInLine = caretPos - lineStart;

  // 1. GFM Task list: `- [ ] item`, `- [x] item`, `* [X] item`
  const taskMatch = TASK_LIST_LINE_RE.exec(currentLine);
  if (taskMatch) {
    const indent = taskMatch[1] ?? "";
    const bullet = taskMatch[2] ?? "-";
    const midWs = taskMatch[3] ?? " ";
    const postWs = taskMatch[4] ?? "";
    const body = taskMatch[5] ?? "";
    const prefixLength = indent.length + bullet.length + midWs.length + 3 + postWs.length;

    const beforeBody =
      caretOffsetInLine > prefixLength
        ? currentLine.slice(prefixLength, caretOffsetInLine)
        : "";
    const afterBody =
      caretOffsetInLine > prefixLength
        ? currentLine.slice(caretOffsetInLine)
        : body;

    if (beforeBody.trim().length === 0 && afterBody.trim().length === 0) {
      const nextValue = value.slice(0, lineStart) + indent + value.slice(lineEnd);
      return {
        handled: true,
        nextValue,
        nextCaret: lineStart + indent.length,
      };
    }

    if (caretOffsetInLine < prefixLength) {
      return {
        handled: false,
        nextValue: value,
        nextCaret: selectionStart,
      };
    }

    const insertion = `\n${indent}${bullet} [ ] `;
    const nextValue = value.slice(0, caretPos) + insertion + value.slice(caretPos);
    return {
      handled: true,
      nextValue,
      nextCaret: caretPos + insertion.length,
    };
  }

  // 2. Ordered list: `1. item`, `9) item`
  const orderedMatch = ORDERED_LIST_LINE_RE.exec(currentLine);
  if (orderedMatch) {
    const indent = orderedMatch[1] ?? "";
    const numStr = orderedMatch[2] ?? "1";
    const delim = orderedMatch[3] ?? ".";
    const postWs = orderedMatch[4] ?? " ";
    const body = orderedMatch[5] ?? "";
    const prefixLength = indent.length + numStr.length + delim.length + postWs.length;

    const beforeBody =
      caretOffsetInLine > prefixLength
        ? currentLine.slice(prefixLength, caretOffsetInLine)
        : "";
    const afterBody =
      caretOffsetInLine > prefixLength
        ? currentLine.slice(caretOffsetInLine)
        : body;

    if (beforeBody.trim().length === 0 && afterBody.trim().length === 0) {
      const nextValue = value.slice(0, lineStart) + indent + value.slice(lineEnd);
      return {
        handled: true,
        nextValue,
        nextCaret: lineStart + indent.length,
      };
    }

    if (caretOffsetInLine < prefixLength) {
      return {
        handled: false,
        nextValue: value,
        nextCaret: selectionStart,
      };
    }

    const nextNum = Number(numStr) + 1;
    const insertion = `\n${indent}${nextNum}${delim} `;
    const nextValue = value.slice(0, caretPos) + insertion + value.slice(caretPos);
    return {
      handled: true,
      nextValue,
      nextCaret: caretPos + insertion.length,
    };
  }

  // 3. Unordered list: `- item`, `* item`, `+ item`
  const unorderedMatch = UNORDERED_LIST_LINE_RE.exec(currentLine);
  if (unorderedMatch) {
    const indent = unorderedMatch[1] ?? "";
    const bullet = unorderedMatch[2] ?? "-";
    const postWs = unorderedMatch[3] ?? " ";
    const body = unorderedMatch[4] ?? "";
    const prefixLength = indent.length + bullet.length + postWs.length;

    const beforeBody =
      caretOffsetInLine > prefixLength
        ? currentLine.slice(prefixLength, caretOffsetInLine)
        : "";
    const afterBody =
      caretOffsetInLine > prefixLength
        ? currentLine.slice(caretOffsetInLine)
        : body;

    if (beforeBody.trim().length === 0 && afterBody.trim().length === 0) {
      const nextValue = value.slice(0, lineStart) + indent + value.slice(lineEnd);
      return {
        handled: true,
        nextValue,
        nextCaret: lineStart + indent.length,
      };
    }

    if (caretOffsetInLine < prefixLength) {
      return {
        handled: false,
        nextValue: value,
        nextCaret: selectionStart,
      };
    }

    const insertion = `\n${indent}${bullet} `;
    const nextValue = value.slice(0, caretPos) + insertion + value.slice(caretPos);
    return {
      handled: true,
      nextValue,
      nextCaret: caretPos + insertion.length,
    };
  }

  return {
    handled: false,
    nextValue: value,
    nextCaret: selectionStart,
  };
}
