import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateSuiteAstGate,
  evaluateSuiteWriteOrEditAstGate,
  isSuiteTestFilePath,
} from "../src/main/guards/ast-assertion-gate.js";

function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-ast-gate-"));
  const sutRoot = path.join(tmpRoot, "sut");
  const wsDir = path.join(tmpRoot, "qa-workspace", "projects", "demo");
  const suitesDir = path.join(wsDir, "suites");
  const casesDir = path.join(wsDir, "cases");
  fs.mkdirSync(sutRoot, { recursive: true });
  fs.mkdirSync(path.join(suitesDir, "pages"), { recursive: true });
  fs.mkdirSync(path.join(suitesDir, "helpers"), { recursive: true });
  fs.mkdirSync(casesDir, { recursive: true });

  try {
    // 1. Filename pattern matching
    assert.equal(isSuiteTestFilePath("suites/login.spec.ts"), true);
    assert.equal(isSuiteTestFilePath("suites/orders.test.ts"), true);
    assert.equal(isSuiteTestFilePath("suites/orders.spec.mts"), true);
    assert.equal(isSuiteTestFilePath("suites/widget.test.tsx"), true);
    assert.equal(isSuiteTestFilePath("suites/pages/LoginPage.ts"), false);
    assert.equal(isSuiteTestFilePath("suites/helpers/api.ts"), false);

    // 2. Syntax error blocking
    const syntaxBroken = evaluateSuiteAstGate(
      [
        'import { test, expect } from "@playwright/test";',
        'test("TC-UI-001", async ({ page }) => {',
        "  const status = ;",
        "});",
      ].join("\n"),
      path.join(suitesDir, "broken.spec.ts")
    );
    assert.equal(syntaxBroken.allowed, false);
    assert.match(syntaxBroken.reason ?? "", /安全护栏拦截（AST 语法门禁）/);
    assert.equal(syntaxBroken.line, 3);

    // 3. Literal tautology / constant boolean fake assertions blocked
    const fakeSnippets = [
      'expect(true).toBe(true);',
      'expect(1).toBe(1);',
      'expect("abc").toEqual("abc");',
      'expect([]).toEqual([]);',
      'expect({}).toStrictEqual({});',
      'expect(!false).toBeTruthy();',
      'expect(0).toBeFalsy();',
      'expect("x").toBeDefined();',
      'expect(false).not.toBe(true);',
      'assert(true);',
      'assert.ok(true);',
      'assert.equal(1, 1);',
      'assert.strictEqual("a", "a");',
    ];

    for (const stmt of fakeSnippets) {
      const code = [
        'import { it, expect } from "vitest";',
        'import assert from "node:assert";',
        'it("TC-API-001", () => {',
        `  ${stmt}`,
        "});",
      ].join("\n");
      const res = evaluateSuiteAstGate(code, path.join(suitesDir, "fake.test.ts"));
      assert.equal(res.allowed, false, `Expected fake assertion to be blocked: ${stmt}`);
      assert.match(res.reason ?? "", /安全护栏拦截（AST 防假断言门禁）/);
      assert.equal(res.line, 4);
    }

    // 4. Allowed engineering patterns (Page Object, helpers, test.skip, loops, real assertions)
    const cleanE2e = [
      'import { test, expect, type Page } from "@playwright/test";',
      "",
      "class DashboardPage {",
      "  constructor(private readonly page: Page) {}",
      "  async open() { await this.page.goto('/dashboard'); }",
      "}",
      "",
      'test.skip("TC-UI-099 pending backend feature", async () => {});',
      'test.fixme("TC-UI-098 known env issue", async () => {});',
      "",
      'test("TC-UI-001 renders rows", async ({ page }) => {',
      "  const dp = new DashboardPage(page);",
      "  await dp.open();",
      "  const rows = [await page.locator('h1').textContent()];",
      "  for (const r of rows) {",
      "    expect(r).toBeDefined();",
      "  }",
      "  rows.forEach((item) => expect(item).not.toBeNull());",
      "});",
    ].join("\n");
    const cleanRes = evaluateSuiteAstGate(cleanE2e, path.join(suitesDir, "dashboard.spec.ts"));
    assert.equal(cleanRes.allowed, true);

    const cleanApi = [
      'import { describe, it, expect } from "vitest";',
      'describe("Orders API", () => {',
      '  it("TC-API-001 returns empty map initially", async () => {',
      '    const res = { status: 200, body: {} as Record<string, unknown> };',
      "    expect(res.status).toBe(200);",
      "    expect(res.body).toEqual({});",
      "  });",
      "});",
    ].join("\n");
    assert.equal(
      evaluateSuiteAstGate(cleanApi, path.join(suitesDir, "orders.test.ts")).allowed,
      true
    );

    // Non-test helper / Page Object files in `suites/` bypass AST test gate
    const helperRes = evaluateSuiteWriteOrEditAstGate(
      "write",
      {
        path: path.join(suitesDir, "pages", "LoginPage.ts"),
        content: "export class LoginPage { open() { return true; } }\n",
      },
      sutRoot,
      wsDir
    );
    assert.equal(helperRes.allowed, true);

    // 5. `edit` in-memory simulation (`edits[]` + CRLF normalization)
    const targetTestPath = path.join(suitesDir, "orders.test.ts");
    fs.writeFileSync(
      targetTestPath,
      [
        'import { it, expect } from "vitest";',
        'it("TC-API-001 check status", () => {',
        "  const status = 500;",
        "  expect(status).toBe(200);",
        "});",
      ].join("\r\n"),
      "utf8"
    );

    // Blocking whitewashing edit (`expect(status).toBe(200)` -> `expect(true).toBe(true)`)
    const blockedEdit = evaluateSuiteWriteOrEditAstGate(
      "edit",
      {
        path: targetTestPath,
        edits: [
          {
            oldText: "  expect(status).toBe(200);",
            newText: "  expect(true).toBe(true);",
          },
        ],
      },
      sutRoot,
      wsDir
    );
    assert.equal(blockedEdit.allowed, false);
    assert.match(blockedEdit.reason ?? "", /AST 防假断言门禁/);

    // Blocking syntax-breaking edit
    const syntaxEdit = evaluateSuiteWriteOrEditAstGate(
      "edit",
      {
        path: targetTestPath,
        edits: [
          {
            oldText: "  const status = 500;",
            newText: "  const status = ;",
          },
        ],
      },
      sutRoot,
      wsDir
    );
    assert.equal(syntaxEdit.allowed, false);
    assert.match(syntaxEdit.reason ?? "", /AST 语法门禁/);

    // Allowing legitimate assertion update (`FAIL_AUTOMATION` updating expected code to real variable comparison)
    const allowedEdit = evaluateSuiteWriteOrEditAstGate(
      "edit",
      {
        path: targetTestPath,
        edits: [
          {
            oldText: "  expect(status).toBe(200);",
            newText: "  expect(status).toBe(201);",
          },
        ],
      },
      sutRoot,
      wsDir
    );
    assert.equal(allowedEdit.allowed, true);

    console.log("PASS: verify-ast-gate checks succeeded.");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run();
