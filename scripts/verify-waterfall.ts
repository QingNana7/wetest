import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigStore } from "../src/main/config-store.js";
import {
  listProjectWaterfallIndex,
  readProjectEvidenceReceipt,
  readProjectEvidenceScreenshot,
} from "../src/main/services/evidence-waterfall-reader.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// Minimal 1x1 transparent PNG
const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-waterfall-verify-"));
const sutADir = path.join(tmpRoot, "sut-alpha");
const sutBDir = path.join(tmpRoot, "sut-beta");
const wsRoot = path.join(tmpRoot, "qa-workspace");

fs.mkdirSync(sutADir, { recursive: true });
fs.mkdirSync(sutBDir, { recursive: true });
fs.writeFileSync(path.join(sutADir, ".env"), "DB_SECRET=TOP_SECRET_ALPHA\n", "utf-8");

async function main(): Promise<void> {
  const store = new ConfigStore(wsRoot);

  // ---------------------------------------------------------------------------
  // 1. Non-existent workspace dir returns empty index and creates 0 directories
  // ---------------------------------------------------------------------------
  const unboundDir = path.join(wsRoot, "projects", "_unbound");
  assert.equal(fs.existsSync(unboundDir), false);
  const emptyUnbound = listProjectWaterfallIndex(store, "_unbound");
  assert.equal(emptyUnbound.projectId, "_unbound");
  assert.deepEqual(emptyUnbound.httpRequests, []);
  assert.deepEqual(emptyUnbound.suiteRuns, []);
  assert.equal(
    fs.existsSync(unboundDir),
    false,
    "listProjectWaterfallIndex must not eagerly mkdir missing workspace dirs"
  );

  // Register Project A and Project B (upsertProject sets latest as active, then re-activate A)
  const { project: projB } = store.upsertProject({
    name: "Beta Service",
    rootDir: sutBDir,
    frontendUrl: "http://127.0.0.1:4173",
    apiBaseUrl: "http://127.0.0.1:9090",
  });
  const { project: projA } = store.upsertProject({
    name: "Alpha Commerce",
    rootDir: sutADir,
    frontendUrl: "http://127.0.0.1:5173",
    apiBaseUrl: "http://127.0.0.1:8080",
  });

  const dirsA = store.ensureProjectWorkspaceDirs(projA.slug);
  const dirsB = store.ensureProjectWorkspaceDirs(projB.slug);

  const httpDirA = path.join(dirsA.evidenceDir, "http");
  const runsDirA = path.join(dirsA.evidenceDir, "runs");
  const shotsDirA = path.join(runsDirA, "screenshots");
  const authDirA = path.join(dirsA.evidenceDir, "auth");

  const httpDirB = path.join(dirsB.evidenceDir, "http");
  const runsDirB = path.join(dirsB.evidenceDir, "runs");

  for (const d of [httpDirA, runsDirA, shotsDirA, authDirA, httpDirB, runsDirB]) {
    fs.mkdirSync(d, { recursive: true });
  }

  // Write sensitive auth state in Project A
  const authStatePathA = path.join(authDirA, "storageState.json");
  fs.writeFileSync(
    authStatePathA,
    JSON.stringify({ cookies: [{ name: "sid", value: "SUPER_SECRET_COOKIE" }] }),
    "utf-8"
  );

  // Write a foreign HTTP receipt & Run receipt in Project B
  const foreignHttpPathB = path.join(httpDirB, "2026-11-23T20-00-00-GET-foreign.json");
  fs.writeFileSync(
    foreignHttpPathB,
    JSON.stringify({
      capturedAt: "2026-11-23T20:00:00.000Z",
      request: {
        method: "GET",
        url: "http://127.0.0.1:9090/api/foreign",
        concurrency: 1,
      },
      totalDurationMs: 12,
      responses: [{ slot: 1, durationMs: 12, status: 200, bodyByteLength: 14, body: { ok: true } }],
    }),
    "utf-8"
  );

  const foreignRunPathB = path.join(runsDirB, "run-foreign-b-run.json");
  fs.writeFileSync(
    foreignRunPathB,
    JSON.stringify({
      runId: "run-foreign-b",
      timestamp: "2026-11-23T20:01:00.000Z",
      durationMs: 90,
      track: "api",
      counts: { total: 1, passed: 1, failed: 0, skipped: 0 },
      cases: [
        {
          track: "api",
          file: "suites/foreign.test.ts",
          title: "TC-API-999 foreign",
          fullTitle: "TC-API-999 foreign",
          status: "passed",
          durationMs: 90,
        },
      ],
    }),
    "utf-8"
  );

  // ---------------------------------------------------------------------------
  // 2. Serial HTTP call chain (ascending order), concurrency=5 race aggregation,
  //    4xx/5xx/ERR tone classification, query parsing & limitPerTrack
  // ---------------------------------------------------------------------------
  const writeHttpReceiptA = (filename: string, payload: Record<string, unknown>): string => {
    const abs = path.join(httpDirA, filename);
    fs.writeFileSync(abs, JSON.stringify(payload, null, 2), "utf-8");
    return abs;
  };

  // Intentionally write out of order on disk to verify strict `capturedAt` ascending sort
  writeHttpReceiptA("04-checkout-500.json", {
    capturedAt: "2026-11-23T20:10:14.000Z",
    request: {
      method: "POST",
      url: "http://127.0.0.1:8080/api/v1/orders/checkout",
      concurrency: 1,
      autoInjectedCookieCount: 2,
      headers: { "content-type": "application/json", cookie: "[REDACTED]" },
      body: { productId: "prod_42", quantity: 2 },
    },
    totalDurationMs: 182,
    responses: [
      {
        slot: 1,
        durationMs: 182,
        status: 500,
        statusText: "Internal Server Error",
        headers: { "content-type": "application/json" },
        bodyByteLength: 96,
        body: { error: "INSUFFICIENT_STOCK_UNHANDLED", source: "order/checkout.go:94" },
      },
    ],
  });

  writeHttpReceiptA("01-login-200.json", {
    capturedAt: "2026-11-23T20:10:02.000Z",
    request: {
      method: "POST",
      url: "http://127.0.0.1:8080/api/v1/auth/login",
      concurrency: 1,
      autoInjectedCookieCount: 0,
      headers: { "content-type": "application/json" },
      body: { email: "qa@example.com", password: "[REDACTED]" },
    },
    totalDurationMs: 46,
    responses: [
      {
        slot: 1,
        durationMs: 46,
        status: 200,
        headers: { "set-cookie": "[REDACTED]" },
        bodyByteLength: 64,
        body: { code: 0, access_token: "[REDACTED]" },
      },
    ],
  });

  writeHttpReceiptA("02-product-query-200.json", {
    capturedAt: "2026-11-23T20:10:09.000Z",
    request: {
      method: "GET",
      url: "http://127.0.0.1:8080/api/v1/products/prod_42?includeSku=true&currency=CNY",
      concurrency: 1,
      autoInjectedCookieCount: 2,
      headers: { accept: "application/json", cookie: "[REDACTED]" },
    },
    totalDurationMs: 18,
    responses: [
      {
        slot: 1,
        durationMs: 18,
        status: 200,
        bodyByteLength: 128,
        body: { productId: "prod_42", stock: 1 },
      },
    ],
  });

  writeHttpReceiptA("03-unauth-401.json", {
    capturedAt: "2026-11-23T20:10:11.000Z",
    request: {
      method: "GET",
      url: "http://127.0.0.1:8080/api/v1/admin/audit",
      concurrency: 1,
      autoInjectedCookieCount: 0,
    },
    totalDurationMs: 11,
    responses: [
      {
        slot: 1,
        durationMs: 11,
        status: 401,
        bodyByteLength: 32,
        body: { error: "UNAUTHORIZED" },
      },
    ],
  });

  const raceReceiptPath = writeHttpReceiptA("05-coupon-race-5x.json", {
    capturedAt: "2026-11-23T20:10:21.000Z",
    request: {
      method: "POST",
      url: "http://127.0.0.1:8080/api/v1/coupons/claim",
      concurrency: 5,
      autoInjectedCookieCount: 2,
      headers: { "content-type": "application/json", cookie: "[REDACTED]" },
      body: { couponCode: "NEW_USER_50" },
    },
    totalDurationMs: 128,
    responses: [
      { slot: 1, durationMs: 74, status: 200, bodyByteLength: 48, body: { ok: true, claimId: "C1" } },
      { slot: 2, durationMs: 81, status: 200, bodyByteLength: 52, body: { ok: true, claimId: "C2" } },
      { slot: 3, durationMs: 96, status: 409, bodyByteLength: 40, body: { ok: false, error: "DUP" } },
      { slot: 4, durationMs: 112, status: 409, bodyByteLength: 40, body: { ok: false, error: "DUP" } },
      { slot: 5, durationMs: 128, status: 409, bodyByteLength: 40, body: { ok: false, error: "DUP" } },
    ],
  });

  writeHttpReceiptA("06-network-err.json", {
    capturedAt: "2026-11-23T20:10:25.000Z",
    request: {
      method: "GET",
      url: "http://127.0.0.1:19999/api/v1/health",
      concurrency: 1,
      autoInjectedCookieCount: 0,
    },
    totalDurationMs: 9,
    responses: [
      {
        slot: 1,
        durationMs: 9,
        errorKind: "CONN_ERR",
        errorCode: "ECONNREFUSED",
        errorMessage: "ECONNREFUSED: connect ECONNREFUSED 127.0.0.1:19999",
      },
    ],
  });

  writeHttpReceiptA("07-concurrent-pass-5x.json", {
    capturedAt: "2026-11-23T20:10:30.000Z",
    request: {
      method: "GET",
      url: "http://127.0.0.1:8080/api/v1/catalog",
      concurrency: 5,
      autoInjectedCookieCount: 0,
    },
    totalDurationMs: 42,
    responses: [
      { slot: 1, durationMs: 25, status: 200, bodyByteLength: 20, body: { items: [] } },
      { slot: 2, durationMs: 28, status: 200, bodyByteLength: 20, body: { items: [] } },
      { slot: 3, durationMs: 31, status: 200, bodyByteLength: 20, body: { items: [] } },
      { slot: 4, durationMs: 37, status: 200, bodyByteLength: 20, body: { items: [] } },
      { slot: 5, durationMs: 42, status: 200, bodyByteLength: 20, body: { items: [] } },
    ],
  });

  // Also plant blocked secret files inside `evidence/http/` to ensure scanner ignores them
  fs.writeFileSync(path.join(httpDirA, "storageState.json"), '{"secret":1}', "utf-8");
  fs.writeFileSync(path.join(httpDirA, "db-secret.json"), '{"secret":2}', "utf-8");

  // ---------------------------------------------------------------------------
  // 3. Suite Runs (descending order) + E2E failure screenshot DataURL reading
  // ---------------------------------------------------------------------------
  const shotFileName = "run-latest-tc-ui-002-1.png";
  fs.writeFileSync(path.join(shotsDirA, shotFileName), TINY_PNG_BYTES);

  const olderRunPath = path.join(runsDirA, "2026-11-23T20-05-00-aaa111-run.json");
  fs.writeFileSync(
    olderRunPath,
    JSON.stringify(
      {
        runId: "2026-11-23T20-05-00-aaa111",
        timestamp: "2026-11-23T20:05:00.000Z",
        durationMs: 310,
        track: "api",
        counts: { total: 2, passed: 2, failed: 0, skipped: 0 },
        usedLiveCdpBrowser: false,
        usedSavedAuthState: false,
        targetSnapshotDiff: {
          mutated: false,
          added: [],
          modified: [],
          deleted: [],
          scannedFiles: 12,
          truncated: false,
        },
        cases: [
          {
            track: "api",
            file: "suites/auth.test.ts",
            title: "TC-API-001 登录正常",
            fullTitle: "auth › TC-API-001 登录正常",
            status: "passed",
            durationMs: 150,
          },
          {
            track: "api",
            file: "suites/products.test.ts",
            title: "TC-API-002 商品查询正常",
            fullTitle: "products › TC-API-002 商品查询正常",
            status: "passed",
            durationMs: 160,
          },
        ],
      },
      null,
      2
    ),
    "utf-8"
  );

  const latestRunPath = path.join(runsDirA, "2026-11-23T20-11-05-bbb222-run.json");
  fs.writeFileSync(
    latestRunPath,
    JSON.stringify(
      {
        runId: "2026-11-23T20-11-05-bbb222",
        timestamp: "2026-11-23T20:11:05.000Z",
        durationMs: 640,
        track: "all",
        counts: { total: 3, passed: 1, failed: 1, skipped: 1 },
        usedLiveCdpBrowser: true,
        usedSavedAuthState: true,
        targetSnapshotDiff: {
          mutated: true,
          added: ["uploads/tmp.bin"],
          modified: [],
          deleted: [],
          scannedFiles: 13,
          truncated: false,
        },
        cases: [
          {
            track: "api",
            file: "suites/auth.test.ts",
            title: "TC-API-001 管理员正常登录",
            fullTitle: "auth › TC-API-001 管理员正常登录",
            status: "passed",
            durationMs: 52,
          },
          {
            track: "e2e",
            file: "suites/checkout.spec.ts",
            title: "TC-UI-002 库存不足下单应弹业务提示",
            fullTitle: "checkout › TC-UI-002 库存不足下单应弹业务提示",
            status: "failed",
            durationMs: 588,
            error: "AssertionError: expected status 500 to equal 400\n  at suites/checkout.spec.ts:28:24",
            screenshots: [`qa-workspace/evidence/runs/screenshots/${shotFileName}`],
          },
          {
            track: "e2e",
            file: "suites/checkout.spec.ts",
            title: "TC-UI-003 导出发票待开放",
            fullTitle: "checkout › TC-UI-003 导出发票待开放",
            status: "skipped",
            durationMs: 0,
          },
        ],
      },
      null,
      2
    ),
    "utf-8"
  );

  // Verify index with `null` fallback to active Project A
  const indexA = listProjectWaterfallIndex(store, null);
  assert.equal(indexA.projectId, projA.id);
  assert.equal(indexA.httpRequests.length, 7, "Must return 7 valid HTTP receipts and ignore secret files");

  // Strictly ascending `capturedAt` order
  assert.deepEqual(
    indexA.httpRequests.map((r) => r.id),
    [
      "01-login-200",
      "02-product-query-200",
      "03-unauth-401",
      "04-checkout-500",
      "05-coupon-race-5x",
      "06-network-err",
      "07-concurrent-pass-5x",
    ]
  );

  // Route/query parsing, statusLabel & tone classification
  const q2 = indexA.httpRequests[1];
  assert.equal(q2.routePath, "/api/v1/products/prod_42");
  assert.equal(q2.queryString, "includeSku=true&currency=CNY");
  assert.equal(q2.autoInjectedCookieCount, 2);
  assert.equal(q2.statusLabel, "200");
  assert.equal(q2.tone, "pass");

  const q3 = indexA.httpRequests[2];
  assert.equal(q3.statusLabel, "401");
  assert.equal(q3.tone, "warn");

  const q4 = indexA.httpRequests[3];
  assert.equal(q4.statusLabel, "500");
  assert.equal(q4.tone, "fail");

  const q5 = indexA.httpRequests[4];
  assert.equal(q5.concurrency, 5);
  assert.equal(q5.statusLabel, "200×2/409×3");
  assert.equal(q5.tone, "warn");
  assert.equal(q5.responseSizeBytes, 220);

  const q6 = indexA.httpRequests[5];
  assert.equal(q6.status, undefined);
  assert.equal(q6.statusLabel, "ERR");
  assert.equal(q6.tone, "fail");

  const q7 = indexA.httpRequests[6];
  assert.equal(q7.concurrency, 5);
  assert.equal(q7.statusLabel, "200×5");
  assert.equal(q7.tone, "pass");

  // Verify `limitPerTrack` keeps latest N items in ascending chronological order
  const slicedIndex = listProjectWaterfallIndex(store, projA.id, 3);
  assert.deepEqual(
    slicedIndex.httpRequests.map((r) => r.id),
    ["05-coupon-race-5x", "06-network-err", "07-concurrent-pass-5x"]
  );

  // Verify Suite Runs descending order (latest batch first)
  assert.equal(indexA.suiteRuns.length, 2);
  assert.equal(indexA.suiteRuns[0].runId, "2026-11-23T20-11-05-bbb222");
  assert.equal(indexA.suiteRuns[0].snapshotMutated, true);
  assert.equal(indexA.suiteRuns[0].usedLiveCdpBrowser, true);
  assert.equal(indexA.suiteRuns[0].usedSavedAuthState, true);
  assert.deepEqual(indexA.suiteRuns[0].counts, {
    total: 3,
    passed: 1,
    failed: 1,
    skipped: 1,
  });
  assert.equal(indexA.suiteRuns[1].runId, "2026-11-23T20-05-00-aaa111");
  assert.equal(indexA.suiteRuns[1].snapshotMutated, false);

  // Read HTTP detail & Run detail
  const loadedRace = readProjectEvidenceReceipt(store, projA.id, raceReceiptPath);
  assert.equal(loadedRace.kind, "http");
  assert.equal(loadedRace.receipt.responses.length, 5);
  assert.equal(loadedRace.receipt.responses[2].status, 409);

  const loadedRun = readProjectEvidenceReceipt(store, projA.id, latestRunPath);
  assert.equal(loadedRun.kind, "run");
  assert.equal(loadedRun.receipt.cases.length, 3);
  assert.deepEqual(loadedRun.receipt.targetSnapshotDiff?.added, ["uploads/tmp.bin"]);

  // Read E2E failure screenshot via both `qa-workspace/...` alias and relative `screenshots/...`
  const shotFromAlias = readProjectEvidenceScreenshot(
    store,
    projA.id,
    latestRunPath,
    `qa-workspace/evidence/runs/screenshots/${shotFileName}`
  );
  assert.equal(shotFromAlias.ok, true);
  assert.equal(shotFromAlias.name, shotFileName);
  assert.ok(shotFromAlias.dataUrl?.startsWith("data:image/png;base64,"));

  const shotFromRel = readProjectEvidenceScreenshot(
    store,
    projA.id,
    latestRunPath,
    `screenshots/${shotFileName}`
  );
  assert.equal(shotFromRel.ok, true);
  assert.equal(shotFromRel.dataUrl, shotFromAlias.dataUrl);

  // ---------------------------------------------------------------------------
  // 4. Physical Security Boundaries & Path Traversal / Symlink / Cross-Project Blocks
  // ---------------------------------------------------------------------------
  // Block `evidence/auth/storageState.json`
  assert.throws(
    () => readProjectEvidenceReceipt(store, projA.id, authStatePathA),
    /安全拦截/
  );
  assert.throws(
    () =>
      readProjectEvidenceReceipt(
        store,
        projA.id,
        "qa-workspace/evidence/auth/storageState.json"
      ),
    /安全拦截/
  );

  // Block `.env` & secret filenames
  assert.throws(
    () => readProjectEvidenceReceipt(store, projA.id, path.join(sutADir, ".env")),
    /安全拦截/
  );
  assert.throws(
    () =>
      readProjectEvidenceReceipt(
        store,
        projA.id,
        path.join(httpDirA, "storageState.json")
      ),
    /安全拦截/
  );
  assert.throws(
    () =>
      readProjectEvidenceReceipt(
        store,
        projA.id,
        path.join(httpDirA, "db-secret.json")
      ),
    /安全拦截/
  );

  // Block `..` path traversal
  assert.throws(
    () =>
      readProjectEvidenceReceipt(
        store,
        projA.id,
        path.join(httpDirA, "..", "auth", "storageState.json")
      ),
    /安全拦截/
  );
  assert.throws(
    () =>
      readProjectEvidenceReceipt(
        store,
        projA.id,
        `evidence/http/../../${projB.slug}/evidence/http/2026-11-23T20-00-00-GET-foreign.json`
      ),
    /安全拦截/
  );

  // Block cross-project receipt & screenshot access
  assert.throws(
    () => readProjectEvidenceReceipt(store, projA.id, foreignHttpPathB),
    /安全拦截/
  );
  assert.throws(
    () => readProjectEvidenceReceipt(store, "non-existent-project-id", raceReceiptPath),
    /安全拦截/
  );

  const crossProjectShot = readProjectEvidenceScreenshot(
    store,
    projA.id,
    foreignRunPathB,
    `qa-workspace/evidence/runs/screenshots/${shotFileName}`
  );
  assert.equal(crossProjectShot.ok, false);

  const nonRunReceiptShot = readProjectEvidenceScreenshot(
    store,
    projA.id,
    raceReceiptPath,
    `qa-workspace/evidence/runs/screenshots/${shotFileName}`
  );
  assert.equal(nonRunReceiptShot.ok, false);

  const secretAsShot = readProjectEvidenceScreenshot(
    store,
    projA.id,
    latestRunPath,
    "../auth/storageState.json"
  );
  assert.equal(secretAsShot.ok, false);

  // Block symlink escape inside `evidence/http/`
  const symlinkPath = path.join(httpDirA, "99-symlink-escape.json");
  let symlinkCreated = false;
  try {
    fs.symlinkSync(foreignHttpPathB, symlinkPath);
    symlinkCreated = true;
  } catch {
    // Windows without symlink privilege may skip symlink creation
  }
  if (symlinkCreated) {
    const afterSymlinkIndex = listProjectWaterfallIndex(store, projA.id);
    assert.equal(
      afterSymlinkIndex.httpRequests.some((r) => r.id.includes("symlink-escape")),
      false,
      "Symlink escaping outside project evidence/http must be omitted from index"
    );
    assert.throws(
      () => readProjectEvidenceReceipt(store, projA.id, symlinkPath),
      /安全拦截/
    );
  }

  // ---------------------------------------------------------------------------
  // 5. Architectural Red-Line Assertions (No <pre>, No native <select>, Portal Lightbox)
  // ---------------------------------------------------------------------------
  const viewSource = fs.readFileSync(
    path.join(repoRoot, "src/renderer/components/WorkPanelApiWaterfallView.tsx"),
    "utf-8"
  );
  assert.equal(
    /<pre[\s>]/i.test(viewSource),
    false,
    "WorkPanelApiWaterfallView must not render <pre> tags so SelectionQuotePopover works seamlessly"
  );
  assert.equal(
    /<select[\s>]/i.test(viewSource),
    false,
    "WorkPanelApiWaterfallView must use ThemedSelectDropdown instead of native <select>"
  );
  assert.equal(
    viewSource.includes('data-quote-zone="waterfall"'),
    true,
    "WorkPanelApiWaterfallView must mount data-quote-zone=\"waterfall\""
  );
  assert.equal(
    viewSource.includes("createPortal("),
    true,
    "Screenshot Lightbox must mount via createPortal(..., document.body)"
  );

  console.log(
    "✅ verify-waterfall: ALL chronological HTTP stream, concurrency=5 race aggregation, suite failure-first index/detail, screenshot DataURL, path/secret/symlink/cross-project guards, and UI red-line checks PASSED."
  );
}

main()
  .catch((err) => {
    console.error("❌ verify-waterfall failed:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
