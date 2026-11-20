import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { isInsideDirectory, resolveCanonicalCandidate } from "./path-secret-guard.js";

export interface AstGateDecision {
  allowed: boolean;
  reason?: string;
  line?: number;
  snippet?: string;
}

const SUITE_TEST_FILE_RE = /\.(spec|test)\.[cm]?tsx?$/i;

const ZERO_ARG_CONSTANT_MATCHERS = new Set([
  "toBeTruthy",
  "toBeFalsy",
  "toBeDefined",
  "toBeUndefined",
  "toBeNull",
  "toBeNaN",
]);

const VALUE_COMPARISON_MATCHERS = new Set([
  "toBe",
  "toEqual",
  "toStrictEqual",
  "toContain",
  "toContainEqual",
  "toMatch",
  "toBeCloseTo",
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeLessThan",
  "toBeLessThanOrEqual",
]);

const EXPECT_CHAIN_MODIFIERS = new Set(["not", "resolves", "rejects"]);

const UNARY_ASSERT_METHODS = new Set([
  "ok",
  "isTrue",
  "isFalse",
  "isOk",
  "isNotOk",
  "isNull",
  "isNotNull",
  "isUndefined",
  "isDefined",
  "exists",
  "notExists",
]);

const BINARY_ASSERT_METHODS = new Set([
  "equal",
  "strictEqual",
  "deepEqual",
  "deepStrictEqual",
  "notEqual",
  "notStrictEqual",
  "notDeepEqual",
  "notDeepStrictEqual",
]);

export function isSuiteTestFilePath(filePath: string): boolean {
  return SUITE_TEST_FILE_RE.test(path.basename(filePath));
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (true) {
    if (ts.isParenthesizedExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isAsExpression(cur) || ts.isTypeAssertionExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isNonNullExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isSatisfiesExpression(cur)) {
      cur = cur.expression;
    } else {
      return cur;
    }
  }
}

function isStaticConstantExpression(rawExpr: ts.Expression): boolean {
  const expr = unwrapExpression(rawExpr);

  if (
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword ||
    ts.isNumericLiteral(expr) ||
    ts.isBigIntLiteral(expr) ||
    ts.isStringLiteral(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    ts.isRegularExpressionLiteral(expr)
  ) {
    return true;
  }

  if (ts.isIdentifier(expr) && expr.text === "undefined") {
    return true;
  }

  if (
    ts.isPrefixUnaryExpression(expr) &&
    (expr.operator === ts.SyntaxKind.PlusToken ||
      expr.operator === ts.SyntaxKind.MinusToken ||
      expr.operator === ts.SyntaxKind.ExclamationToken ||
      expr.operator === ts.SyntaxKind.TildeToken)
  ) {
    return isStaticConstantExpression(expr.operand);
  }

  if (ts.isVoidExpression(expr)) {
    return isStaticConstantExpression(expr.expression);
  }

  if (ts.isBinaryExpression(expr)) {
    return (
      isStaticConstantExpression(expr.left) &&
      isStaticConstantExpression(expr.right)
    );
  }

  if (ts.isArrayLiteralExpression(expr)) {
    return expr.elements.every(
      (el) =>
        !ts.isSpreadElement(el) &&
        !ts.isOmittedExpression(el) &&
        isStaticConstantExpression(el)
    );
  }

  if (ts.isObjectLiteralExpression(expr)) {
    return expr.properties.every(
      (prop) =>
        ts.isPropertyAssignment(prop) &&
        (ts.isIdentifier(prop.name) ||
          ts.isStringLiteral(prop.name) ||
          ts.isNumericLiteral(prop.name)) &&
        isStaticConstantExpression(prop.initializer)
    );
  }

  return false;
}

function extractExpectSubject(chainExpr: ts.Expression): ts.Expression | undefined {
  let cur = unwrapExpression(chainExpr);
  while (
    ts.isPropertyAccessExpression(cur) &&
    EXPECT_CHAIN_MODIFIERS.has(cur.name.text)
  ) {
    cur = unwrapExpression(cur.expression);
  }

  if (!ts.isCallExpression(cur) || cur.arguments.length === 0) {
    return undefined;
  }

  const callee = unwrapExpression(cur.expression);
  const isExpectIdent = ts.isIdentifier(callee) && callee.text === "expect";
  const isExpectSoft =
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(unwrapExpression(callee.expression)) &&
    (unwrapExpression(callee.expression) as ts.Identifier).text === "expect" &&
    callee.name.text === "soft";

  if (!isExpectIdent && !isExpectSoft) {
    return undefined;
  }

  const firstArg = cur.arguments[0];
  if (ts.isSpreadElement(firstArg)) {
    return undefined;
  }
  return firstArg;
}

function isLiteralFakeAssertionCall(node: ts.CallExpression): boolean {
  const callee = unwrapExpression(node.expression);

  // 1. `expect(lit).toBe(lit)` / `expect(lit).not.toBeTruthy()` etc.
  if (ts.isPropertyAccessExpression(callee)) {
    const matcherName = callee.name.text;
    const expectSubject = extractExpectSubject(callee.expression);
    if (expectSubject && isStaticConstantExpression(expectSubject)) {
      if (ZERO_ARG_CONSTANT_MATCHERS.has(matcherName) && node.arguments.length === 0) {
        return true;
      }
      if (VALUE_COMPARISON_MATCHERS.has(matcherName) && node.arguments.length >= 1) {
        const expectedArg = node.arguments[0];
        if (!ts.isSpreadElement(expectedArg) && isStaticConstantExpression(expectedArg)) {
          return true;
        }
      }
    }
  }

  // 2. Direct `assert(true)` / `assert(1)`
  if (ts.isIdentifier(callee) && callee.text === "assert" && node.arguments.length >= 1) {
    const arg0 = node.arguments[0];
    if (!ts.isSpreadElement(arg0) && isStaticConstantExpression(arg0)) {
      return true;
    }
  }

  // 3. `assert.ok(true)` / `assert.equal(1, 1)` / `assert.strictEqual("a", "a")`
  if (ts.isPropertyAccessExpression(callee)) {
    const receiver = unwrapExpression(callee.expression);
    if (ts.isIdentifier(receiver) && receiver.text === "assert") {
      const method = callee.name.text;
      if (UNARY_ASSERT_METHODS.has(method) && node.arguments.length >= 1) {
        const arg0 = node.arguments[0];
        if (!ts.isSpreadElement(arg0) && isStaticConstantExpression(arg0)) {
          return true;
        }
      }
      if (BINARY_ASSERT_METHODS.has(method) && node.arguments.length >= 2) {
        const arg0 = node.arguments[0];
        const arg1 = node.arguments[1];
        if (
          !ts.isSpreadElement(arg0) &&
          !ts.isSpreadElement(arg1) &&
          isStaticConstantExpression(arg0) &&
          isStaticConstantExpression(arg1)
        ) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Pure AST check for `suites/*.(spec|test).ts` files.
 * Blocks ONLY:
 *  1) TypeScript syntax parse errors;
 *  2) Pure static literal tautology / constant boolean fake assertions.
 * Explicitly allows Page Objects, helpers, `test.skip` / `test.fixme`, loops, and real variable assertions.
 */
export function evaluateSuiteAstGate(
  sourceText: string,
  filePath: string
): AstGateDecision {
  const scriptKind = /\.tsx$/i.test(filePath) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );

  const parseDiagnostics = (
    sourceFile as ts.SourceFile & { parseDiagnostics?: ts.DiagnosticWithLocation[] }
  ).parseDiagnostics;

  if (Array.isArray(parseDiagnostics) && parseDiagnostics.length > 0) {
    const first = parseDiagnostics[0];
    const pos = sourceFile.getLineAndCharacterOfPosition(first.start ?? 0);
    const line = pos.line + 1;
    const col = pos.character + 1;
    const msg = ts.flattenDiagnosticMessageText(first.messageText, " ");
    return {
      allowed: false,
      line,
      reason: `安全护栏拦截（AST 语法门禁）：测试脚本 "${path.basename(filePath)}" 第 ${line}:${col} 行存在 TypeScript 语法解析错误（${msg}）。请修正语法后再落盘。`,
    };
  }

  let violation: { line: number; snippet: string } | undefined;

  const visit = (node: ts.Node): void => {
    if (violation) return;
    if (ts.isCallExpression(node) && isLiteralFakeAssertionCall(node)) {
      const start = node.getStart(sourceFile);
      const line = sourceFile.getLineAndCharacterOfPosition(start).line + 1;
      const rawSnippet = node.getText(sourceFile).replace(/\s+/g, " ").trim();
      const snippet = rawSnippet.length > 120 ? `${rawSnippet.slice(0, 117)}...` : rawSnippet;
      violation = { line, snippet };
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  if (violation) {
    return {
      allowed: false,
      line: violation.line,
      snippet: violation.snippet,
      reason: `安全护栏拦截（AST 防假断言门禁）：测试脚本 "${path.basename(filePath)}" 第 ${violation.line} 行存在字面量恒真/恒假充数断言 \`${violation.snippet}\`。严禁编写静态字面量假断言充数，若遇产品真缺陷（FAIL_PRODUCT）严禁改松断言抹绿。`,
    };
  }

  return { allowed: true };
}

interface NormalizedEditItem {
  oldText: string;
  newText: string;
}

function extractEditItems(input: Record<string, unknown>): NormalizedEditItem[] | null {
  if (Array.isArray(input.edits) && input.edits.length > 0) {
    const items: NormalizedEditItem[] = [];
    for (const raw of input.edits) {
      if (!raw || typeof raw !== "object") return null;
      const item = raw as { oldText?: unknown; newText?: unknown };
      if (typeof item.oldText !== "string" || typeof item.newText !== "string") {
        return null;
      }
      items.push({
        oldText: item.oldText.replace(/\r\n/g, "\n"),
        newText: item.newText.replace(/\r\n/g, "\n"),
      });
    }
    return items;
  }

  if (typeof input.oldText === "string" && typeof input.newText === "string") {
    return [
      {
        oldText: input.oldText.replace(/\r\n/g, "\n"),
        newText: input.newText.replace(/\r\n/g, "\n"),
      },
    ];
  }

  return null;
}

/**
 * Simulates Pi SDK `edit` (`edits[]` or legacy `{ oldText, newText }`) in memory
 * against `originalContent` (CRLF/LF normalized). Returns `null` if any `oldText`
 * cannot be uniquely matched without overlap so the underlying `edit` tool can
 * report its standard diff error.
 */
export function simulateFileEditsInMemory(
  originalContent: string,
  input: Record<string, unknown>
): string | null {
  const edits = extractEditItems(input);
  if (!edits || edits.length === 0) {
    return null;
  }

  const normOriginal = originalContent.replace(/\r\n/g, "\n");
  const matchedRanges: Array<{ start: number; end: number; newText: string }> = [];

  for (const edit of edits) {
    if (!edit.oldText) {
      return null;
    }
    const firstIdx = normOriginal.indexOf(edit.oldText);
    if (firstIdx === -1) {
      return null;
    }
    const secondIdx = normOriginal.indexOf(edit.oldText, firstIdx + edit.oldText.length);
    if (secondIdx !== -1) {
      return null;
    }
    matchedRanges.push({
      start: firstIdx,
      end: firstIdx + edit.oldText.length,
      newText: edit.newText,
    });
  }

  matchedRanges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < matchedRanges.length; i++) {
    if (matchedRanges[i].start < matchedRanges[i - 1].end) {
      return null;
    }
  }

  let result = normOriginal;
  for (let i = matchedRanges.length - 1; i >= 0; i--) {
    const r = matchedRanges[i];
    result = result.slice(0, r.start) + r.newText + result.slice(r.end);
  }
  return result;
}

export function evaluateSuiteWriteOrEditAstGate(
  toolName: string,
  input: Record<string, unknown>,
  sessionCwd: string,
  projectWorkspaceDir: string
): AstGateDecision {
  if (toolName !== "write" && toolName !== "edit") {
    return { allowed: true };
  }

  const rawPath = typeof input.path === "string" ? input.path.trim() : "";
  if (!rawPath) {
    return { allowed: true };
  }

  const resolved = resolveCanonicalCandidate(rawPath, sessionCwd);
  const suitesDir = path.join(projectWorkspaceDir, "suites");

  if (!isInsideDirectory(resolved, suitesDir) || !isSuiteTestFilePath(resolved)) {
    return { allowed: true };
  }

  if (toolName === "write") {
    if (typeof input.content !== "string") {
      return { allowed: true };
    }
    return evaluateSuiteAstGate(input.content, resolved);
  }

  // `edit`: simulate in-memory replacement if file exists
  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return { allowed: true };
    }
    const original = fs.readFileSync(resolved, "utf8");
    const simulated = simulateFileEditsInMemory(original, input);
    if (simulated === null) {
      return { allowed: true };
    }
    return evaluateSuiteAstGate(simulated, resolved);
  } catch {
    return { allowed: true };
  }
}
