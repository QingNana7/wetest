import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { ConfigStore } from "../src/main/config-store.js";
import {
  evaluateSuiteAstGate,
  evaluateSuiteWriteOrEditAstGate,
} from "../src/main/guards/ast-assertion-gate.js";
import {
  evaluateToolCallGuard,
  scrubSecretPathsFromToolOutput,
  type GuardBoundaryContext,
} from "../src/main/guards/path-secret-guard.js";
import { PiSessionHost } from "../src/main/pi-session-host.js";
import { BrowserCdpHub } from "../src/main/services/browser-cdp-hub.js";
import { exportMarkdownToStandaloneHtml } from "../src/main/services/markdown-html-exporter.js";
import { createHttpProbeToolDefinition } from "../src/main/tools/http-probe.js";
import { createRunTestsToolDefinition } from "../src/main/tools/run-tests.js";
import { formatToolArgsSummary } from "../src/main/transcript-projector.js";
import type { DrawerAutoOpenEvent, ToastNotice } from "../src/shared/ipc-types.js";

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-m3-verify-"));
  const sutDir = path.join(tmpRoot, "external-polyglot-sut");
  const wsRoot = path.join(tmpRoot, "qa-workspace");

  // Simulate an external Go/Python/Rust polyglot SUT with ZERO package.json and ZERO node_modules
  fs.mkdirSync(path.join(sutDir, "cmd", "server"), { recursive: true });
  fs.writeFileSync(
    path.join(sutDir, "cmd", "server", "main.go"),
    'package main\nfunc main() {}\n',
    "utf8"
  );
  fs.writeFileSync(path.join(sutDir, ".env"), "DB_PASSWORD=super-secret-prod\n", "utf8");

  let sutServer: http.Server | null = null;
  let browserHub: BrowserCdpHub | null = null;
  let host: PiSessionHost | null = null;

  try {
    assert.equal(
      fs.existsSync(path.join(sutDir, "package.json")),
      false,
      "External SUT must NOT have package.json"
    );
    assert.equal(
      fs.existsSync(path.join(sutDir, "node_modules")),
      false,
      "External SUT must NOT have node_modules"
    );

    const store = new ConfigStore(wsRoot);

    // Start local HTTP SUT server (serves auth-gated HTML `/dashboard`, `/api/orders`, race `/api/orders/claim`, and `/api/mutate-sut`)
    let couponClaimed = false;
    const SECRET_COOKIE_VALUE = "m3_live_auth_cookie_998877";
    const SECRET_BODY_TOKEN = "tok_sensitive_resp_secret_5544";

    sutServer = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
      const cookieHeader = String(req.headers.cookie ?? "");
      const isAuthed = cookieHeader.includes(`qa_sid=${SECRET_COOKIE_VALUE}`);

      if (urlObj.pathname === "/api/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, service: "polyglot-sut" }));
        return;
      }

      if (urlObj.pathname === "/api/pricing") {
        // Intentional product defect: returns discount=50 instead of documented 20
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ plan: "pro", discountPercent: 50 }));
        return;
      }

      if (urlObj.pathname === "/api/orders/claim" && req.method === "POST") {
        if (!isAuthed) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        if (!couponClaimed) {
          couponClaimed = true;
          res.writeHead(201, {
            "Content-Type": "application/json",
            "Set-Cookie": "refresh_hint=rotated_secret; HttpOnly",
          });
          res.end(
            JSON.stringify({
              claimed: true,
              accessToken: SECRET_BODY_TOKEN,
            })
          );
        } else {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ claimed: false, reason: "already_claimed" }));
        }
        return;
      }

      if (urlObj.pathname === "/api/mutate-sut" && req.method === "POST") {
        fs.writeFileSync(
          path.join(sutDir, "rogue-side-effect.tmp"),
          "unexpected mutation inside SUT root\n",
          "utf8"
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ mutated: true }));
        return;
      }

      if (urlObj.pathname === "/dashboard") {
        res.writeHead(isAuthed ? 200 : 401, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          isAuthed
            ? "<!DOCTYPE html><html><body><h1>Authenticated Dashboard</h1><p id='role'>QA Operator</p></body></html>"
            : "<!DOCTYPE html><html><body><h1>Unauthorized Guest</h1></body></html>"
        );
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });

    await new Promise<void>((resolve) => sutServer!.listen(0, "127.0.0.1", () => resolve()));
    const sutPort = (sutServer.address() as net.AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${sutPort}`;

    const { project } = store.upsertProject({
      name: "External Polyglot SUT",
      rootDir: sutDir,
      frontendUrl: "",
      apiBaseUrl: baseUrl,
    });
    store.setActiveProject(project.id);
    const dirs = store.ensureProjectWorkspaceDirs(project.slug);

    // Write saved login state (`evidence/auth/storageState.json`)
    const authDir = path.join(dirs.evidenceDir, "auth");
    fs.mkdirSync(authDir, { recursive: true });
    const authStatePath = path.join(authDir, "storageState.json");
    fs.writeFileSync(
      authStatePath,
      JSON.stringify(
        {
          cookies: [
            {
              name: "qa_sid",
              value: SECRET_COOKIE_VALUE,
              domain: "127.0.0.1",
              path: "/",
              expires: -1,
              httpOnly: true,
              secure: false,
              sameSite: "Lax",
            },
          ],
          origins: [],
        },
        null,
        2
      ),
      "utf8"
    );

    // =========================================================================
    // 1. Five-Category Workspace Guardrails & `storageState.json` Secret Protection
    // =========================================================================
    assert.ok(fs.existsSync(dirs.casesDir), "cases/ directory must be created");
    assert.ok(fs.existsSync(dirs.suitesDir), "suites/ directory must be created");
    assert.ok(fs.existsSync(dirs.reportsDir), "reports/ directory must be created");
    assert.ok(fs.existsSync(dirs.evidenceDir), "evidence/ directory must be created");
    assert.ok(fs.existsSync(dirs.attachmentsDir), "attachments/ directory must be created");

    const guardCtx: GuardBoundaryContext = {
      sessionCwd: sutDir,
      targetRootDir: sutDir,
      projectWorkspaceDir: dirs.projectWorkspaceDir,
      skillDirs: [],
    };

    assert.equal(
      evaluateToolCallGuard(
        "write",
        { path: path.join(dirs.casesDir, "test-cases.md"), content: "# 用例清单" },
        guardCtx
      ).allowed,
      true,
      "cases/ must allow write"
    );
    assert.equal(
      evaluateToolCallGuard(
        "write",
        { path: path.join(dirs.evidenceDir, "fake.json"), content: "{}" },
        guardCtx
      ).allowed,
      false,
      "evidence/ must be strictly read-only"
    );
    assert.equal(
      evaluateToolCallGuard("read", { path: authStatePath }, guardCtx).allowed,
      false,
      "storageState.json must be physically blocked from model read"
    );
    assert.equal(
      evaluateToolCallGuard("grep", { path: dirs.evidenceDir, glob: "*storageState*" }, guardCtx)
        .allowed,
      false,
      "storageState.json glob must be blocked from grep"
    );
    const scrubbedGrep = scrubSecretPathsFromToolOutput(
      "grep",
      `evidence/runs/ok.json:1:pass\nevidence/auth/storageState.json:8:${SECRET_COOKIE_VALUE}\n`
    );
    assert.ok(
      scrubbedGrep.includes("[REDACTED_SECRET_FILE: storageState.json]") &&
        !scrubbedGrep.includes(SECRET_COOKIE_VALUE),
      "storageState.json grep line must be redacted"
    );

    // =========================================================================
    // 2. `ast-assertion-gate` Syntax & Anti-Tautology Gate (`write` + `edits[]`)
    // =========================================================================
    assert.equal(
      evaluateSuiteAstGate(
        'import { test } from "@playwright/test";\ntest("bad", () => { const x = ; });',
        path.join(dirs.suitesDir, "bad.spec.ts")
      ).allowed,
      false,
      "AST gate must block TypeScript syntax errors"
    );
    assert.equal(
      evaluateSuiteAstGate(
        'import { it, expect } from "vitest";\nit("fake", () => { expect(true).toBe(true); });',
        path.join(dirs.suitesDir, "fake.test.ts")
      ).allowed,
      false,
      "AST gate must block expect(true).toBe(true)"
    );
    assert.equal(
      evaluateSuiteAstGate(
        'import assert from "node:assert";\nassert.ok(true);',
        path.join(dirs.suitesDir, "fake-assert.test.ts")
      ).allowed,
      false,
      "AST gate must block assert.ok(true)"
    );

    // Allow Page Object class, helper module, test.skip, and loop business assertions
    assert.equal(
      evaluateSuiteWriteOrEditAstGate(
        "write",
        {
          path: path.join(dirs.suitesDir, "pages", "DashboardPage.ts"),
          content: "export class DashboardPage { constructor(public page: unknown) {} }\n",
        },
        sutDir,
        dirs.projectWorkspaceDir
      ).allowed,
      true,
      "Page Object helper files in suites/pages/ must be allowed"
    );

    const editableSuitePath = path.join(dirs.suitesDir, "editable-check.test.ts");
    fs.writeFileSync(
      editableSuitePath,
      [
        'import { it, expect } from "vitest";',
        'it("TC-API-099 loop check", () => {',
        "  const codes = [200, 201];",
        "  for (const c of codes) {",
        "    expect(c).toBeGreaterThanOrEqual(200);",
        "  }",
        "});",
      ].join("\n"),
      "utf8"
    );
    assert.equal(
      evaluateSuiteWriteOrEditAstGate(
        "edit",
        {
          path: editableSuitePath,
          edits: [
            {
              oldText: "    expect(c).toBeGreaterThanOrEqual(200);",
              newText: "    expect(true).toBe(true);",
            },
          ],
        },
        sutDir,
        dirs.projectWorkspaceDir
      ).allowed,
      false,
      "AST gate must block in-memory edit (`edits[]`) introducing fake assertion"
    );
    fs.unlinkSync(editableSuitePath);

    // =========================================================================
    // 3. `http_probe` Concurrency Badges, Cookie Auto-Reuse & Redacted Receipts
    // =========================================================================
    const httpProbeTool = createHttpProbeToolDefinition({
      sessionCwd: sutDir,
      projectWorkspaceDir: dirs.projectWorkspaceDir,
      guardCtx,
      getProjectProfile: () => store.getActiveProject(),
    });

    const probeRes = await httpProbeTool.execute(
      "call-probe-race",
      {
        method: "POST",
        url: "/api/orders/claim",
        body: { couponCode: "M3-ONCE", password: "raw_user_pwd_123" },
        concurrency: 4,
      },
      undefined,
      undefined,
      {} as never
    );

    assert.equal(probeRes.isError, false);
    assert.equal(probeRes.details.autoInjectedCookieCount, 1);
    const probeBadgeLabels = probeRes.details.badges.map((b) => b.label);
    assert.ok(probeBadgeLabels.includes("201 ×1"), `Expected 201 ×1 badge, got ${probeBadgeLabels}`);
    assert.ok(probeBadgeLabels.includes("409 ×3"), `Expected 409 ×3 badge, got ${probeBadgeLabels}`);

    const probeText = probeRes.content
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("\n");
    assert.ok(
      !probeText.includes(SECRET_COOKIE_VALUE),
      "Tool output must NEVER echo plaintext Cookie from storageState.json"
    );

    const httpEvidenceFiles = fs.readdirSync(path.join(dirs.evidenceDir, "http"));
    assert.equal(httpEvidenceFiles.length, 1);
    const receiptRaw = fs.readFileSync(
      path.join(dirs.evidenceDir, "http", httpEvidenceFiles[0]),
      "utf8"
    );
    assert.ok(!receiptRaw.includes(SECRET_COOKIE_VALUE), "HTTP receipt must redact Cookie");
    assert.ok(!receiptRaw.includes(SECRET_BODY_TOKEN), "HTTP receipt must redact accessToken");
    assert.ok(!receiptRaw.includes("raw_user_pwd_123"), "HTTP receipt must redact request password");

    // =========================================================================
    // 4. Dual-Track Zero-Dependency `run_tests` + Live CDP Browser + Snapshot Diff
    // =========================================================================
    const drawerAutoOpenEvents: DrawerAutoOpenEvent[] = [];
    const toastNotices: ToastNotice[] = [];

    let liveScreencastFrames = 0;
    browserHub = new BrowserCdpHub(dirs.projectWorkspaceDir, {
      onStateChanged: () => {},
      onScreencastFrame: () => {
        liveScreencastFrames += 1;
      },
      onAgentAction: () => {},
    });
    await browserHub.configureProject({
      projectId: project.id,
      projectWorkspaceDir: dirs.projectWorkspaceDir,
      frontendUrl: "",
      preferredBrowserChannel: "auto",
    });
    const initialBrowserState = await browserHub.ensureStarted(project.id);
    assert.equal(initialBrowserState.running, true);
    assert.ok(initialBrowserState.cdpEndpoint);
    assert.ok(
      !initialBrowserState.currentUrl || initialBrowserState.currentUrl === "about:blank",
      "Initial controlled browser without frontendUrl starts on empty/about:blank"
    );
    assert.equal(initialBrowserState.lastScreencastFrame, null);

    const ordersTestPath = path.join(dirs.suitesDir, "orders.test.ts");
    const ordersTestSource = [
      'import { describe, it, expect } from "vitest";',
      "",
      'describe("Polyglot SUT API Suite", () => {',
      '  it("TC-API-001 health endpoint returns 200", async () => {',
      '    const res = await fetch(`${process.env.SUT_API_BASE_URL}/api/health`);',
      "    expect(res.status).toBe(200);",
      "    const data = (await res.json()) as { ok: boolean };",
      "    expect(data.ok).toBe(true);",
      "  });",
      "",
      '  it("TC-API-002 pricing discount matches contract 20%", async () => {',
      '    const res = await fetch(`${process.env.SUT_API_BASE_URL}/api/pricing`);',
      "    const data = (await res.json()) as { discountPercent: number };",
      "    expect(data.discountPercent).toBe(20);",
      "  });",
      "});",
      "",
    ].join("\n");
    fs.writeFileSync(ordersTestPath, ordersTestSource, "utf8");

    const dashboardSpecPath = path.join(dirs.suitesDir, "dashboard.spec.ts");
    const dashboardSpecSource = [
      'import { test, expect } from "@playwright/test";',
      "",
      'test("TC-UI-001 opens authenticated dashboard via injected storageState", async ({ page }) => {',
      '  await page.goto("/dashboard");',
      '  await expect(page.locator("h1")).toHaveText("Authenticated Dashboard");',
      '  await expect(page.locator("#role")).toHaveText("QA Operator");',
      "});",
      "",
      'test("TC-UI-002 captures screenshot when heading mismatches", async ({ page }) => {',
      '  await page.goto("/dashboard");',
      '  await expect(page.locator("h1")).toHaveText("Expected Missing Banner", { timeout: 700 });',
      "});",
      "",
    ].join("\n");
    fs.writeFileSync(dashboardSpecPath, dashboardSpecSource, "utf8");

    const mockSessionFile = path.join(dirs.sessionsDir, "m3-verify-session.jsonl");
    const runTestsTool = createRunTestsToolDefinition({
      sessionCwd: sutDir,
      effectiveProjectId: project.id,
      projectWorkspaceDir: dirs.projectWorkspaceDir,
      browserHub,
      getProjectProfile: () => store.getActiveProject(),
      getSessionFile: () => mockSessionFile,
      getActiveProjectId: () => project.id,
      onDrawerAutoOpen: (ev) => drawerAutoOpenEvents.push(ev),
      onToast: (n) => toastNotices.push(n),
    });

    // 4a. Run targeted passing cases across BOTH tracks: `["TC-API-001", "TC-UI-001"]`
    const passRun = await runTestsTool.execute(
      "call-run-pass",
      {
        caseIds: ["TC-API-001", "TC-UI-001"],
      },
      undefined,
      undefined,
      {} as never
    );

    assert.equal(passRun.isError, false, `Expected isError=false, got text:\n${(passRun.content[0] as { text?: string })?.text}`);
    assert.deepEqual(passRun.details.counts, {
      total: 2,
      passed: 2,
      failed: 0,
      skipped: 0,
    });
    assert.deepEqual(passRun.details.badges, [{ label: "PASS 2", tone: "pass" }]);
    assert.equal(passRun.details.usedLiveCdpBrowser, true);
    assert.equal(passRun.details.usedSavedAuthState, true);
    assert.equal(passRun.details.targetSnapshotDiff?.mutated, false);
    assert.ok(
      drawerAutoOpenEvents.some((e) => e.tab === "browser"),
      "Running E2E suite on active project must auto-open right-drawer browser tab"
    );
    assert.ok(
      liveScreencastFrames > 0,
      "Right-drawer BrowserCdpHub must receive live screencast frames from Playwright spec execution"
    );

    // Verify right-drawer BrowserCdpHub controlled browser is STILL ALIVE AND parked on tested page (never left on about:blank)!
    const postRunBrowserState = browserHub.getState(project.id);
    assert.equal(postRunBrowserState.running, true, "Host BrowserCdpHub must remain alive");
    assert.equal(
      postRunBrowserState.currentUrl,
      `${baseUrl}/dashboard`,
      "After E2E run_tests on project starting at about:blank, persistent tab must auto-park onto tested page URL"
    );
    assert.ok(
      postRunBrowserState.lastScreencastFrame &&
        postRunBrowserState.lastScreencastFrame.dataBase64.length > 100,
      "Parked persistent tab must have non-null lastScreencastFrame so right drawer renders page instead of blank placeholder"
    );
    const verifyAliveConn = await chromium.connectOverCDP(postRunBrowserState.cdpEndpoint!);
    const verifyAliveCtx = await verifyAliveConn.newContext();
    const verifyAlivePage = await verifyAliveCtx.newPage();
    await verifyAlivePage.goto(`${baseUrl}/api/health`);
    const healthBody = await verifyAlivePage.textContent("body");
    assert.ok(healthBody?.includes("polyglot-sut"), "Host browser must still open new pages");
    await verifyAliveCtx.close();
    await verifyAliveConn.close();

    // Verify `suites/*.spec.ts` and `sutDir` remain 100% pure & untouched
    assert.equal(
      fs.readFileSync(dashboardSpecPath, "utf8"),
      dashboardSpecSource,
      "dashboard.spec.ts must remain 100% standard Playwright code with zero injected glue"
    );
    assert.equal(
      fs.existsSync(path.join(sutDir, "package.json")),
      false,
      "SUT directory must still have zero package.json"
    );
    assert.equal(
      fs.existsSync(path.join(sutDir, "node_modules")),
      false,
      "SUT directory must still have zero node_modules"
    );
    assert.deepEqual(
      fs.readdirSync(dirs.suitesDir).sort(),
      ["dashboard.spec.ts", "orders.test.ts"],
      "suites/ must contain zero temporary config or runtime artifacts"
    );

    // Verify `evidence/runs/*.json` receipt landed on disk
    const runReceiptsAfterPass = fs
      .readdirSync(path.join(dirs.evidenceDir, "runs"))
      .filter((f) => f.endsWith("-run.json"));
    assert.equal(runReceiptsAfterPass.length, 1);

    // 4b. Run failing product defect case `["TC-API-002"]` -> `isError: false` + `FAIL 1` badge
    const failApiRun = await runTestsTool.execute(
      "call-run-fail-api",
      {
        caseIds: ["TC-API-002"],
      },
      undefined,
      undefined,
      {} as never
    );
    assert.equal(
      failApiRun.isError,
      false,
      "Normal test assertion failure must return isError=false so model can attribute defect"
    );
    assert.deepEqual(failApiRun.details.counts, {
      total: 1,
      passed: 0,
      failed: 1,
      skipped: 0,
    });
    assert.deepEqual(failApiRun.details.badges, [{ label: "FAIL 1", tone: "fail" }]);
    const failApiText = (failApiRun.content[0] as { text: string }).text;
    assert.match(failApiText, /expected 50 to be 20/i);
    assert.match(failApiText, /FAIL_PRODUCT/);

    // Also run E2E failing case `["TC-UI-002"]` while host browser explicitly holds a resident `about:blank` tab,
    // verifying `screenshots.length === 1` (strictly 1 real page screenshot, zero `about:blank` ghost screenshot)
    const blankSetupConn = await chromium.connectOverCDP(postRunBrowserState.cdpEndpoint!);
    const residentPages = blankSetupConn.contexts().flatMap((c) => c.pages());
    assert.ok(residentPages.length >= 1, "Host browser must hold at least 1 resident page");
    await residentPages[0].goto("about:blank");
    assert.equal(residentPages[0].url(), "about:blank");
    await blankSetupConn.close();

    const failUiRun = await runTestsTool.execute(
      "call-run-fail-ui",
      {
        caseIds: ["TC-UI-002"],
      },
      undefined,
      undefined,
      {} as never
    );
    assert.equal(failUiRun.isError, false);
    assert.deepEqual(failUiRun.details.badges, [{ label: "FAIL 1", tone: "fail" }]);

    const failUiReceiptPath = path.join(
      dirs.evidenceDir,
      "runs",
      `${failUiRun.details.runId}-run.json`
    );
    const failUiReceipt = JSON.parse(fs.readFileSync(failUiReceiptPath, "utf8")) as {
      cases: Array<{ status: string; screenshots?: string[] }>;
    };
    assert.equal(failUiReceipt.cases.length, 1);
    assert.equal(failUiReceipt.cases[0].status, "failed");
    assert.equal(
      failUiReceipt.cases[0].screenshots?.length,
      1,
      "Failed E2E case over connectOverCDP must archive strictly 1 real test-page screenshot (never host about:blank)"
    );

    const screenshotsDir = path.join(dirs.evidenceDir, "runs", "screenshots");
    const archivedPngs = fs.existsSync(screenshotsDir)
      ? fs.readdirSync(screenshotsDir).filter((f) => f.endsWith(".png"))
      : [];
    assert.equal(
      archivedPngs.length,
      1,
      "Screenshots archive must contain strictly 1 PNG without blank host-tab duplicate"
    );
    const archivedPngStat = fs.statSync(path.join(screenshotsDir, archivedPngs[0]));
    assert.ok(
      archivedPngStat.size > 5_000,
      `Expected real rendered page screenshot (>5KB), got ${archivedPngStat.size} bytes`
    );
    assert.equal(
      browserHub.getState(project.id).running,
      true,
      "Detaching host context from client tracking sets must never close host BrowserCdpHub"
    );

    // 4c. Verify `targetSnapshotDiff.mutated === true` alert when SUT root is mutated during test run
    const mutatingTestPath = path.join(dirs.suitesDir, "mutation-probe.test.ts");
    fs.writeFileSync(
      mutatingTestPath,
      [
        'import { it, expect } from "vitest";',
        'it("TC-API-090 triggers rogue SUT write", async () => {',
        '  const res = await fetch(`${process.env.SUT_API_BASE_URL}/api/mutate-sut`, { method: "POST" });',
        "  expect(res.status).toBe(200);",
        "});",
      ].join("\n"),
      "utf8"
    );

    const mutationRun = await runTestsTool.execute(
      "call-run-mutation",
      {
        file: "mutation-probe.test.ts",
      },
      undefined,
      undefined,
      {} as never
    );
    assert.equal(mutationRun.details.targetSnapshotDiff?.mutated, true);
    assert.deepEqual(mutationRun.details.targetSnapshotDiff?.added, ["rogue-side-effect.tmp"]);
    assert.ok(
      toastNotices.some((t) => t.level === "warning" && t.message.includes("文件发生变动")),
      "SUT mutation must trigger warning toast"
    );
    fs.unlinkSync(path.join(sutDir, "rogue-side-effect.tmp"));
    fs.unlinkSync(mutatingTestPath);

    // Out-of-bounds `file` guard check
    const blockedOutsideRun = await runTestsTool.execute(
      "call-run-outside",
      {
        file: "../cmd/server/main.go",
      },
      undefined,
      undefined,
      {} as never
    );
    assert.equal(blockedOutsideRun.isError, true);
    assert.match((blockedOutsideRun.content[0] as { text: string }).text, /安全护栏拦截/);

    // AbortSignal subprocess tree termination check
    const slowAbortTestPath = path.join(dirs.suitesDir, "slow-abort.test.ts");
    fs.writeFileSync(
      slowAbortTestPath,
      [
        'import { it, expect } from "vitest";',
        'it("TC-API-095 hangs until aborted", async () => {',
        "  await new Promise((r) => setTimeout(r, 25000));",
        "  expect(1 + 1).toBe(2);",
        "});",
      ].join("\n"),
      "utf8"
    );
    const abortCtrl = new AbortController();
    const abortTimer = setTimeout(() => abortCtrl.abort(), 350);
    const abortStartMs = Date.now();
    await assert.rejects(
      async () => {
        await runTestsTool.execute(
          "call-run-abort",
          { file: "slow-abort.test.ts" },
          abortCtrl.signal,
          undefined,
          {} as never
        );
      },
      /Operation aborted/i
    );
    clearTimeout(abortTimer);
    assert.ok(
      Date.now() - abortStartMs < 5000,
      "AbortSignal must promptly kill subprocess tree without waiting 25s"
    );
    fs.unlinkSync(slowAbortTestPath);

    // Projector summary check for `run_tests`
    assert.equal(
      formatToolArgsSummary("run_tests", { caseIds: ["TC-API-001", "TC-UI-001"] }),
      "TC-API-001, TC-UI-001"
    );
    assert.equal(
      formatToolArgsSummary(
        "run_tests",
        { file: ordersTestPath },
        sutDir,
        dirs.projectWorkspaceDir
      ),
      "qa-workspace/suites/orders.test.ts"
    );
    assert.equal(formatToolArgsSummary("run_tests", {}), "all suites");

    // =========================================================================
    // 5. Standalone Base64 `.html` Export & `PiSessionHost` Active Tools Check
    // =========================================================================
    const reportPath = path.join(dirs.reportsDir, "m3-qa-report.md");
    const samplePngRel = `../evidence/runs/screenshots/${archivedPngs[0]}`;
    const reportMd = [
      "# Milestone 3 测试报告",
      "",
      "| 用例编号 | 结果 | 归因 |",
      "| :--- | :--- | :--- |",
      "| TC-API-001 | PASS | - |",
      "| TC-API-002 | FAIL | FAIL_PRODUCT |",
      "",
      `![失败现场截图](${samplePngRel})`,
    ].join("\n");
    fs.writeFileSync(reportPath, reportMd, "utf8");

    const standaloneHtml = exportMarkdownToStandaloneHtml({
      title: "m3-qa-report",
      markdown: reportMd,
      markdownFilePath: reportPath,
      projectWorkspaceDir: dirs.projectWorkspaceDir,
      docKind: "reports",
    });
    assert.ok(
      standaloneHtml.includes("data:image/png;base64,"),
      "Standalone HTML export must embed local evidence screenshot as Base64 data URI"
    );
    assert.ok(standaloneHtml.includes("<table>"), "Standalone HTML export must render GFM table");

    host = new PiSessionHost(
      store,
      {
        onSessionViewUpdated: () => {},
        onSessionsListChanged: () => {},
        onExtensionDialog: () => {},
        onToast: () => {},
        onDrawerAutoOpen: () => {},
      },
      false,
      browserHub
    );
    await host.initialize();
    await host.ensureActiveSessionView(project.id);

    const internalRec = (host as unknown as { records: Map<string, { session: { getActiveToolNames(): string[] } }> })
      .records.values()
      .next().value;
    assert.ok(internalRec, "Managed session record must exist");

    let activeTools: string[] = [];
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      activeTools = internalRec.session.getActiveToolNames();
      if (
        activeTools.includes("http_probe") &&
        activeTools.includes("run_tests") &&
        activeTools.includes("mcp__playwright__browser_navigate")
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.ok(activeTools.includes("http_probe"), "Session must expose http_probe");
    assert.ok(activeTools.includes("run_tests"), "Session must expose run_tests");
    assert.ok(
      activeTools.includes("mcp__playwright__browser_navigate"),
      "Session must expose @playwright/mcp tools"
    );
    assert.ok(!activeTools.includes("bash"), "Session must NEVER expose bash");
    assert.ok(!activeTools.includes("powershell"), "Session must NEVER expose powershell");

    console.log(
      `✅ verify-m3: 5-Dir Workspace & storageState Secret Guard + AST Gate (syntax + tautology + edits[]) + http_probe Concurrency/Redaction + Zero-Package.json Dual-Track run_tests (PASS 2 / FAIL 1 + Live CDP Browser Preserved + SUT Snapshot Diff) + Standalone Base64 HTML Export ALL PASSED.`
    );
  } finally {
    await host?.disposeAll().catch(() => undefined);
    await browserHub?.dispose().catch(() => undefined);
    if (sutServer) {
      sutServer.closeAllConnections?.();
      await new Promise<void>((resolve) => sutServer!.close(() => resolve()));
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error("❌ verify-m3 failed:", err);
  process.exit(1);
});
