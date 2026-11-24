/**
 * Pure Markdown list key action & continuation helper for Composer `<textarea>`.
 * Zero DOM dependencies so main/shared unit tests and renderer share exact behavior.
 */

export interface MarkdownListKeyEventInput {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export interface MarkdownListContinuationResult {
  handled: boolean;
  nextValue: string;
  nextCaret: number;
}

const BARE_LIST_MARKER_RE = /^(?:\d+[.)]|[-*+])$/;
const EMPTY_LIST_PREFIX_LINE_RE = /^([ \t]*)(?:[-*+][ \t]+\[[ xX]\]|\d+[.)]|[-*+])[ \t]$/;
const TASK_LIST_LINE_RE = /^([ \t]*)([-*+])([ \t]+)\[[ xX]\](?:([ \t]+)(.*))?$/;
const ORDERED_LIST_LINE_RE = /^([ \t]*)(\d+)([.)])([ \t]+)(.*)$/;
const UNORDERED_LIST_LINE_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;

function getIndentWidth(indent: string): number {
  let width = 0;
  for (const ch of indent) {
    width += ch === "\t" ? 2 : 1;
  }
  return width;
}

function stripOneIndentLevel(line: string): { nextLine: string; removedChars: number } {
  if (line.startsWith("\t")) {
    return { nextLine: line.slice(1), removedChars: 1 };
  }
  if (line.startsWith("  ")) {
    return { nextLine: line.slice(2), removedChars: 2 };
  }
  if (line.startsWith(" ")) {
    return { nextLine: line.slice(1), removedChars: 1 };
  }
  return { nextLine: line, removedChars: 0 };
}

function isMarkdownListLine(line: string): boolean {
  return (
    TASK_LIST_LINE_RE.test(line) ||
    ORDERED_LIST_LINE_RE.test(line) ||
    UNORDERED_LIST_LINE_RE.test(line)
  );
}

function exitOrOutdentEmptyListLine(
  value: string,
  lineStart: number,
  lineEnd: number,
  currentLine: string,
  indent: string
): MarkdownListContinuationResult {
  if (getIndentWidth(indent) >= 4) {
    const { nextLine } = stripOneIndentLevel(currentLine);
    const nextValue = value.slice(0, lineStart) + nextLine + value.slice(lineEnd);
    return {
      handled: true,
      nextValue,
      nextCaret: lineStart + nextLine.length,
    };
  }

  const nextValue = value.slice(0, lineStart) + value.slice(lineEnd);
  return {
    handled: true,
    nextValue,
    nextCaret: lineStart,
  };
}

export function computeMarkdownListKeyAction(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  keyEvent: MarkdownListKeyEventInput
): MarkdownListContinuationResult {
  if (
    keyEvent.altKey ||
    keyEvent.ctrlKey ||
    keyEvent.metaKey ||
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

  // 1. Bare marker at line start (`1.`, `1)`, `-`, `*`, `+`) + Space -> `"  " + marker + " "`
  if (keyEvent.key === " ") {
    if (caretPos === lineEnd && BARE_LIST_MARKER_RE.test(currentLine)) {
      const replacement = `  ${currentLine} `;
      const nextValue = value.slice(0, lineStart) + replacement + value.slice(lineEnd);
      return {
        handled: true,
        nextValue,
        nextCaret: lineStart + replacement.length,
      };
    }
    return {
      handled: false,
      nextValue: value,
      nextCaret: selectionStart,
    };
  }

  // 2. Empty list prefix + Backspace -> outdent sub-list (`>= 4`) or clear full prefix (`<= 2`)
  if (keyEvent.key === "Backspace" && !keyEvent.shiftKey) {
    if (caretPos === lineEnd) {
      const emptyMatch = EMPTY_LIST_PREFIX_LINE_RE.exec(currentLine);
      if (emptyMatch) {
        const indent = emptyMatch[1] ?? "";
        return exitOrOutdentEmptyListLine(
          value,
          lineStart,
          lineEnd,
          currentLine,
          indent
        );
      }
    }
    return {
      handled: false,
      nextValue: value,
      nextCaret: selectionStart,
    };
  }

  // 3. List line + Tab / Shift+Tab -> indent +2 spaces or outdent up to 2 spaces / 1 tab
  if (keyEvent.key === "Tab") {
    if (!isMarkdownListLine(currentLine)) {
      return {
        handled: false,
        nextValue: value,
        nextCaret: selectionStart,
      };
    }

    if (!keyEvent.shiftKey) {
      const nextValue = `${value.slice(0, lineStart)}  ${value.slice(lineStart)}`;
      return {
        handled: true,
        nextValue,
        nextCaret: caretPos + 2,
      };
    }

    const { nextLine, removedChars } = stripOneIndentLevel(currentLine);
    const nextValue =
      removedChars > 0
        ? value.slice(0, lineStart) + nextLine + value.slice(lineEnd)
        : value;
    return {
      handled: true,
      nextValue,
      nextCaret: Math.max(lineStart, caretPos - removedChars),
    };
  }

  // 4. Shift + Enter -> list continuation or empty-item outdent/exit
  if (keyEvent.key === "Enter" && keyEvent.shiftKey) {
    // 4a. GFM Task list: `- [ ] item`, `- [x] item`, `* [X] item`
    const taskMatch = TASK_LIST_LINE_RE.exec(currentLine);
    if (taskMatch) {
      const indent = taskMatch[1] ?? "";
      const bullet = taskMatch[2] ?? "-";
      const midWs = taskMatch[3] ?? " ";
      const postWs = taskMatch[4] ?? "";
      const body = taskMatch[5] ?? "";
      const prefixLength =
        indent.length + bullet.length + midWs.length + 3 + postWs.length;

      const beforeBody =
        caretOffsetInLine > prefixLength
          ? currentLine.slice(prefixLength, caretOffsetInLine)
          : "";
      const afterBody =
        caretOffsetInLine > prefixLength
          ? currentLine.slice(caretOffsetInLine)
          : body;

      if (beforeBody.trim().length === 0 && afterBody.trim().length === 0) {
        return exitOrOutdentEmptyListLine(
          value,
          lineStart,
          lineEnd,
          currentLine,
          indent
        );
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

    // 4b. Ordered list: `1. item`, `9) item`
    const orderedMatch = ORDERED_LIST_LINE_RE.exec(currentLine);
    if (orderedMatch) {
      const indent = orderedMatch[1] ?? "";
      const numStr = orderedMatch[2] ?? "1";
      const delim = orderedMatch[3] ?? ".";
      const postWs = orderedMatch[4] ?? " ";
      const body = orderedMatch[5] ?? "";
      const prefixLength =
        indent.length + numStr.length + delim.length + postWs.length;

      const beforeBody =
        caretOffsetInLine > prefixLength
          ? currentLine.slice(prefixLength, caretOffsetInLine)
          : "";
      const afterBody =
        caretOffsetInLine > prefixLength
          ? currentLine.slice(caretOffsetInLine)
          : body;

      if (beforeBody.trim().length === 0 && afterBody.trim().length === 0) {
        return exitOrOutdentEmptyListLine(
          value,
          lineStart,
          lineEnd,
          currentLine,
          indent
        );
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

    // 4c. Unordered list: `- item`, `* item`, `+ item`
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
        return exitOrOutdentEmptyListLine(
          value,
          lineStart,
          lineEnd,
          currentLine,
          indent
        );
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
  }

  return {
    handled: false,
    nextValue: value,
    nextCaret: selectionStart,
  };
}

export function computeMarkdownListContinuation(
  value: string,
  selectionStart: number,
  selectionEnd: number
): MarkdownListContinuationResult {
  return computeMarkdownListKeyAction(value, selectionStart, selectionEnd, {
    key: "Enter",
    shiftKey: true,
  });
}
