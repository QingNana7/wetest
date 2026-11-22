import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ConfigStore } from "../src/main/config-store.js";
import {
  evaluateToolCallGuard,
  isBlockedSecretPath,
  scrubSecretPathsFromToolOutput,
  type GuardBoundaryContext,
} from "../src/main/guards/path-secret-guard.js";
import {
  buildWorkspaceAssetSnapshot,
  evaluateQaWorkflowGate,
  injectSnapshotIntoContextMessages,
  inspectWorkspaceExecutionEvidence,
  reportClaimsPassingResult,
} from "../src/main/guards/qa-workflow-gate.js";
import { createQaGuardrailExtension } from "../src/main/qa-agent-extension.js";
import { rewriteWorkspaceAliasInToolArgs } from "../src/main/services/composer-attachments.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-guard-verify-"));
const sutDir = path.join(tmpRoot, "target-app");
const outsideDir = path.join(tmpRoot, "outside-private");
const skillDir = path.join(tmpRoot, "skills");
const store = new ConfigStore(path.join(tmpRoot, "userData-qa-workspace"));
const dirs = store.ensureProjectWorkspaceDirs("target-app");
const wsDir = dirs.projectWorkspaceDir;

fs.mkdirSync(path.join(sutDir, "docs"), { recursive: true });
fs.mkdirSync(path.join(sutDir, "src", "auth"), { recursive: true });
// Legacy/stale `qa-workspace` folders inside external target repo to test non-collision
fs.mkdirSync(path.join(sutDir, "qa-workspace", "cases"), { recursive: true });
fs.mkdirSync(path.join(sutDir, "qa-workspace", "target-app", "cases"), { recursive: true });
fs.mkdirSync(outsideDir, { recursive: true });
fs.mkdirSync(path.join(wsDir, "evidence", "auth"), { recursive: true });
fs.mkdirSync(path.join(wsDir, "evidence", "http"), { recursive: true });
fs.mkdirSync(path.join(skillDir, "contract-review"), { recursive: true });

fs.writeFileSync(path.join(sutDir, "docs", "spec.md"), "# API Spec\n");
fs.writeFileSync(path.join(sutDir, "src", "auth", "login.ts"), "export function login() {}\n");
fs.writeFileSync(path.join(sutDir, ".env"), "DB_PASSWORD=topsecret\n");
fs.writeFileSync(path.join(sutDir, ".env.example"), "DB_PASSWORD=changeme\n");
fs.writeFileSync(
  path.join(wsDir, "evidence", "auth", "storageState.json"),
  JSON.stringify({ cookies: [{ name: "sid", value: "PLAIN_COOKIE_SECRET" }] })
);
fs.writeFileSync(
  path.join(wsDir, "evidence", "http", "2026-POST-api-auth-login.json"),
  JSON.stringify({ status: 200 })
);
fs.writeFileSync(path.join(outsideDir, "private.txt"), "outside\n");
fs.writeFileSync(path.join(skillDir, "contract-review", "SKILL.md"), "# Skill\n");

// Symlink inside target-app pointing outside
const symlinkEscape = path.join(sutDir, "escape-link");
fs.symlinkSync(outsideDir, symlinkEscape);

// Symlink inside cases/ pointing to storageState.json
const symlinkAuthSecret = path.join(dirs.casesDir, "linked-auth-doc.md");
fs.symlinkSync(path.join(wsDir, "evidence", "auth", "storageState.json"), symlinkAuthSecret);

const ctx: GuardBoundaryContext = {
  sessionCwd: sutDir,
  targetRootDir: sutDir,
  projectWorkspaceDir: wsDir,
  skillDirs: [skillDir],
};

try {
  // 0. ConfigStore custom userData workspace root & casesDir creation
  assert.equal(dirs.casesDir, path.join(wsDir, "cases"));
  assert.equal(fs.existsSync(dirs.casesDir), true);

  // 1. Forbidden shell tools
  assert.equal(evaluateToolCallGuard("bash", { command: "ls" }, ctx).allowed, false);
  assert.equal(evaluateToolCallGuard("powershell", { command: "dir" }, ctx).allowed, false);

  // 2. Read inside target project (including src/auth/) & HTTP receipts & skill dir allowed
  assert.equal(evaluateToolCallGuard("read", { path: "docs/spec.md" }, ctx).allowed, true);
  assert.equal(evaluateToolCallGuard("read", { path: "src/auth/login.ts" }, ctx).allowed, true);
  assert.equal(
    evaluateToolCallGuard(
      "read",
      { path: path.join(wsDir, "evidence", "http", "2026-POST-api-auth-login.json") },
      ctx
    ).allowed,
    true
  );
  assert.equal(
    evaluateToolCallGuard("read", { path: path.join(skillDir, "contract-review", "SKILL.md") }, ctx).allowed,
    true
  );

  // 3. Traversal & symlink escape blocked
  assert.equal(evaluateToolCallGuard("read", { path: "../outside-private/private.txt" }, ctx).allowed, false);
  assert.equal(evaluateToolCallGuard("read", { path: "escape-link/private.txt" }, ctx).allowed, false);

  // 4. Secret files + storageState.json (case-insensitive) + evidence/auth blocked; .env.example allowed
  assert.equal(isBlockedSecretPath(".env"), true);
  assert.equal(isBlockedSecretPath(".env.production"), true);
  assert.equal(isBlockedSecretPath("certs/server.pem"), true);
  assert.equal(isBlockedSecretPath("config/client_secret.json"), true);
  assert.equal(isBlockedSecretPath("storageState.json"), true);
  assert.equal(isBlockedSecretPath("STORAGESTATE.JSON"), true);
  assert.equal(isBlockedSecretPath("evidence/auth"), true);
  assert.equal(isBlockedSecretPath("EVIDENCE\\AUTH\\admin.json"), true);
  assert.equal(isBlockedSecretPath("src/auth/login.ts"), false);
  assert.equal(isBlockedSecretPath("evidence/http/2026-POST-api-auth-login.json"), false);
  assert.equal(isBlockedSecretPath(".env.example"), false);
  assert.equal(isBlockedSecretPath(".env.template"), false);

  assert.equal(evaluateToolCallGuard("read", { path: ".env" }, ctx).allowed, false);
  assert.equal(evaluateToolCallGuard("read", { path: ".env.example" }, ctx).allowed, true);
  assert.equal(
    evaluateToolCallGuard(
      "read",
      { path: path.join(wsDir, "evidence", "auth", "storageState.json") },
      ctx
    ).allowed,
    false
  );
  assert.equal(
    evaluateToolCallGuard("grep", { path: path.join(wsDir, "evidence", "auth"), pattern: "sid" }, ctx).allowed,
    false
  );
  assert.equal(
    evaluateToolCallGuard("find", { path: wsDir, pattern: "*storageState*" }, ctx).allowed,
    false
  );
  assert.equal(
    evaluateToolCallGuard("read", { path: symlinkAuthSecret }, ctx).allowed,
    false,
    "Symlink pointing to storageState.json must also be blocked"
  );
  assert.equal(
    evaluateToolCallGuard(
      "mcp__playwright__browser_file_upload",
      { paths: [path.join(wsDir, "evidence", "auth", "storageState.json")] },
      ctx
    ).allowed,
    false
  );

  // 5. Write/edit & MCP explicit filename boundary: cases/, suites/, reports/ allowed; SUT, evidence/, attachments/ blocked
  assert.equal(
    evaluateToolCallGuard("write", { path: path.join(sutDir, "src", "hack.ts"), content: "x" }, ctx).allowed,
    false
  );
  assert.equal(
    evaluateToolCallGuard("write", { path: path.join(wsDir, "evidence", "fake.json"), content: "{}" }, ctx).allowed,
    false
  );
  assert.equal(
    evaluateToolCallGuard("write", { path: path.join(wsDir, "attachments", "fake.png"), content: "x" }, ctx).allowed,
    false
  );
  assert.equal(
    evaluateToolCallGuard("write", { path: path.join(wsDir, "cases", "TC-UI-login.md"), content: "# Cases" }, ctx)
      .allowed,
    true
  );
  assert.equal(
    evaluateToolCallGuard("edit", { path: path.join(wsDir, "cases", "TC-UI-login.md"), edits: [] }, ctx).allowed,
    true
  );
  assert.equal(
    evaluateToolCallGuard("write", { path: path.join(wsDir, "suites", "order.test.ts"), content: "test()" }, ctx)
      .allowed,
    true
  );
  assert.equal(
    evaluateToolCallGuard("edit", { path: path.join(wsDir, "reports", "latest-report.md"), edits: [] }, ctx).allowed,
    true
  );
  assert.equal(
    evaluateToolCallGuard(
      "mcp__playwright__browser_take_screenshot",
      { filename: "cases/login-step1.png" },
      ctx
    ).allowed,
    true
  );
  assert.equal(
    evaluateToolCallGuard(
      "mcp__playwright__browser_take_screenshot",
      { filename: "evidence/forged.png" },
      ctx
    ).allowed,
    false
  );

  // 6. Workspace alias rewriting (`qa-workspace/cases/...` & `qa-workspace/<slug>/cases/...` without hitting stale SUT folder)
  const writeAliasShort: Record<string, unknown> = { path: "qa-workspace/cases/TC-01.md" };
  rewriteWorkspaceAliasInToolArgs(writeAliasShort, sutDir, wsDir);
  assert.equal(writeAliasShort.path, path.join(wsDir, "cases", "TC-01.md"));
  assert.equal(evaluateToolCallGuard("write", writeAliasShort, ctx).allowed, true);

  const writeAliasSlug: Record<string, unknown> = { path: "qa-workspace/target-app/cases/TC-02.md" };
  rewriteWorkspaceAliasInToolArgs(writeAliasSlug, sutDir, wsDir);
  assert.equal(writeAliasSlug.path, path.join(wsDir, "cases", "TC-02.md"));
  assert.equal(evaluateToolCallGuard("write", writeAliasSlug, ctx).allowed, true);

  const writeAliasProjectsSlug: Record<string, unknown> = {
    path: "qa-workspace/projects/target-app/cases/TC-03.md",
  };
  rewriteWorkspaceAliasInToolArgs(writeAliasProjectsSlug, sutDir, wsDir);
  assert.equal(writeAliasProjectsSlug.path, path.join(wsDir, "cases", "TC-03.md"));
  assert.equal(evaluateToolCallGuard("write", writeAliasProjectsSlug, ctx).allowed, true);

  const readAliasAuthSecret: Record<string, unknown> = {
    path: "qa-workspace/evidence/auth/storageState.json",
  };
  rewriteWorkspaceAliasInToolArgs(readAliasAuthSecret, sutDir, wsDir);
  assert.equal(readAliasAuthSecret.path, path.join(wsDir, "evidence", "auth", "storageState.json"));
  assert.equal(evaluateToolCallGuard("read", readAliasAuthSecret, ctx).allowed, false);

  // 7. Grep / Find / Ls output scrubbing (including storageState.json, grep context lines, and evidence/auth)
  const rawGrep = [
    ".env:1:DB_PASSWORD=topsecret",
    "evidence/auth/storageState.json:1:{\"cookies\":[{\"value\":\"PLAIN_COOKIE_SECRET\"}]}",
    "evidence/auth/storageState.json-2-  \"httpOnly\": true",
    "C:\\qa-workspace\\projects\\target-app\\evidence\\auth\\StorageState.JSON:3:WIN_COOKIE_SECRET",
    ".env.example:1:DB_PASSWORD=changeme",
    "docs/spec.md:1:# API Spec",
  ].join("\n");
  const scrubbed = scrubSecretPathsFromToolOutput("grep", rawGrep);
  assert.ok(!scrubbed.includes("topsecret"), "Secret value in .env must be scrubbed");
  assert.ok(!scrubbed.includes("PLAIN_COOKIE_SECRET"), "storageState.json match line must be scrubbed");
  assert.ok(!scrubbed.includes("httpOnly"), "storageState.json context line must be scrubbed");
  assert.ok(!scrubbed.includes("WIN_COOKIE_SECRET"), "Windows storageState.json line must be scrubbed");
  assert.ok(scrubbed.includes(".env.example:1:DB_PASSWORD=changeme"), ".env.example must remain visible");

  const rawFind = [
    "cases/TC-UI-login.md",
    "evidence/auth/storageState.json",
    "evidence/auth/",
    "evidence/http/2026-POST-api-auth-login.json",
  ].join("\n");
  const scrubbedFind = scrubSecretPathsFromToolOutput("find", rawFind);
  assert.ok(scrubbedFind.includes("cases/TC-UI-login.md"));
  assert.ok(scrubbedFind.includes("evidence/http/2026-POST-api-auth-login.json"));
  assert.ok(!scrubbedFind.includes("evidence/auth/storageState.json"));
  assert.ok(!scrubbedFind.includes("evidence/auth/"));

  // 8. Milestone 4 `qa-workflow-gate.ts` & `qa-agent-extension.ts` comprehensive checks
  const wfDirs = store.ensureProjectWorkspaceDirs("wf-gate-app");
  const wfWs = wfDirs.projectWorkspaceDir;

  fs.mkdirSync(path.join(wfWs, "evidence", "auth"), { recursive: true });
  fs.mkdirSync(path.join(wfWs, "evidence", "http"), { recursive: true });
  fs.mkdirSync(path.join(wfWs, "evidence", "runs", "screenshots"), { recursive: true });
  fs.mkdirSync(path.join(wfWs, "evidence", "mcp-artifacts"), { recursive: true });
  fs.mkdirSync(path.join(wfWs, "evidence", "browser"), { recursive: true });
  fs.mkdirSync(path.join(wfWs, "suites", "pages"), { recursive: true });

  // Noise / non-reachable artifacts: .DS_Store, 0-byte screenshot, storageState.json, CONN_ERR receipts & logs
  fs.writeFileSync(path.join(wfWs, "evidence", ".DS_Store"), "noise");
  fs.writeFileSync(path.join(wfWs, "evidence", "mcp-artifacts", ".DS_Store"), "noise");
  fs.writeFileSync(path.join(wfWs, "evidence", "mcp-artifacts", "empty.png"), "");
  fs.writeFileSync(
    path.join(wfWs, "evidence", "mcp-artifacts", "console-dead.log"),
    "Failed to load resource: net::ERR_CONNECTION_REFUSED\nnet::ERR_NAME_NOT_RESOLVED\n"
  );
  fs.writeFileSync(
    path.join(wfWs, "evidence", "browser", "browser-diagnostics.jsonl"),
    `${JSON.stringify({ kind: "network", level: "error", text: "net::ERR_CONNECTION_REFUSED" })}\n`
  );
  fs.writeFileSync(
    path.join(wfWs, "evidence", "runs", "empty-run.json"),
    JSON.stringify({ counts: { total: 0, passed: 0, failed: 0, skipped: 0 } })
  );
  fs.writeFileSync(
    path.join(wfWs, "evidence", "auth", "storageState.json"),
    JSON.stringify({ cookies: [{ name: "token", value: "sec" }], origins: [] })
  );
  fs.writeFileSync(
    path.join(wfWs, "evidence", "http", "conn-err-results.json"),
    JSON.stringify({
      results: [{ slot: 1, errorKind: "CONN_ERR", errorCode: "ECONNREFUSED" }],
    })
  );
  fs.writeFileSync(
    path.join(wfWs, "evidence", "http", "conn-err-responses.json"),
    JSON.stringify({
      responses: [{ slot: 1, errorKind: "CONN_ERR", errorCode: "ETIMEDOUT" }],
    })
  );

  const evInitial = inspectWorkspaceExecutionEvidence(wfWs);
  assert.equal(
    evInitial.reachableEvidenceCount,
    0,
    "Noise, storageState.json, empty artifacts, and CONN_ERR receipts must NOT count as reachable evidence"
  );
  assert.equal(evInitial.hasSavedAuthState, true);

  // Positive vs negative PASS claim detection
  assert.equal(reportClaimsPassingResult("统计：`PASS`: 0 | `ENV_BLOCKED`: 10"), false);
  assert.equal(reportClaimsPassingResult("统计：`PASS`: **0** | 严禁混入 PASS"), false);
  assert.equal(reportClaimsPassingResult("- **整体结论**：未通过\n- **整体结论**：不通过\n- **整体结论**：暂未通过"), false);
  assert.equal(reportClaimsPassingResult("```markdown\n| TC-01 | PASS |\nPASS: 5\n整体结论：通过\n```"), false);
  assert.equal(reportClaimsPassingResult("- **统计汇总**：`PASS`: 1 | `FAIL_PRODUCT`: 0"), true);
  assert.equal(reportClaimsPassingResult("| `TC-UI-001` | 登录 | `PASS` |"), true);
  assert.equal(reportClaimsPassingResult("- **整体结论**：通过"), true);

  const reportTarget = path.join(wfWs, "reports", "latest-report.md");

  // Without reachable evidence: writing/editing PASS: 1, | PASS |, or 整体结论：通过 is blocked
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: { path: reportTarget, content: "# 报告\n- **统计**：PASS: 1\n" },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
    }).allowed,
    false
  );
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: { path: reportTarget, content: "| 用例 | 状态 |\n| --- | --- |\n| TC-01 | PASS |\n" },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
    }).allowed,
    false
  );
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: { path: reportTarget, content: "# 报告\n- **整体结论**：通过\n" },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
    }).allowed,
    false
  );

  // Honest ENV_BLOCKED report (PASS: 0) is 100% allowed
  const honestBlockedMd = [
    "# 测试报告",
    "- **整体结论**：环境阻塞待复测",
    "- **统计汇总**：总用例 `5` 条（`PASS`: 0 | `ENV_BLOCKED`: 5）",
    "| 用例编号 | 状态与归因 |",
    "| :--- | :--- |",
    "| `TC-UI-001` | `ENV_BLOCKED` |",
  ].join("\n");
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: { path: reportTarget, content: honestBlockedMd },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
    }).allowed,
    true
  );
  fs.writeFileSync(reportTarget, honestBlockedMd, "utf8");

  // Editing an existing report to sneak in PASS: 1 without evidence is also blocked
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "edit",
      input: {
        path: reportTarget,
        oldText: "`PASS`: 0 | `ENV_BLOCKED`: 5",
        newText: "`PASS`: 1 | `ENV_BLOCKED`: 4",
      },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
    }).allowed,
    false
  );

  // Suite creation gate:
  // - recentConnectionRefused === false -> creating suites/login.spec.ts is 100% allowed
  const existingSuitePath = path.join(wfWs, "suites", "login.spec.ts");
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: { path: existingSuitePath, content: "import { test } from '@playwright/test';" },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
      recentConnectionRefused: false,
    }).allowed,
    true
  );
  fs.writeFileSync(existingSuitePath, "import { test } from '@playwright/test';\n", "utf8");

  // - recentConnectionRefused === true & 0 evidence -> new suites/blind.spec.ts is blocked
  const blindSuitePath = path.join(wfWs, "suites", "blind.spec.ts");
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: { path: blindSuitePath, content: "import { test } from '@playwright/test';" },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
      recentConnectionRefused: true,
    }).allowed,
    false
  );

  // - recentConnectionRefused === true -> `edit` existing suite or `write` helper Page Object is allowed
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "edit",
      input: {
        path: existingSuitePath,
        oldText: "import { test } from '@playwright/test';",
        newText: "import { test, expect } from '@playwright/test';",
      },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
      recentConnectionRefused: true,
    }).allowed,
    true
  );
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: {
        path: path.join(wfWs, "suites", "pages", "HomePage.ts"),
        content: "export class HomePage {}",
      },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
      recentConnectionRefused: true,
    }).allowed,
    true
  );

  // Persist genuine HTTP 200 receipt and non-empty PNG screenshot -> reachableEvidenceCount >= 1
  fs.writeFileSync(
    path.join(wfWs, "evidence", "http", "2026-GET-health.json"),
    JSON.stringify({ responses: [{ slot: 1, status: 200, statusText: "OK" }] })
  );
  fs.writeFileSync(
    path.join(wfWs, "evidence", "mcp-artifacts", "home-shot.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47])
  );
  const evAfterReachable = inspectWorkspaceExecutionEvidence(wfWs);
  assert.equal(evAfterReachable.reachableEvidenceCount, 2);

  // With reachable evidence >= 1, writing PASS report and creating new suite are both allowed
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: { path: reportTarget, content: "# 报告\n- **整体结论**：通过\n- **统计**：`PASS`: 2\n" },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
      recentConnectionRefused: true,
    }).allowed,
    true
  );
  assert.equal(
    evaluateQaWorkflowGate({
      toolName: "write",
      input: { path: blindSuitePath, content: "import { test } from '@playwright/test';" },
      sessionCwd: sutDir,
      projectWorkspaceDir: wfWs,
      recentConnectionRefused: true,
    }).allowed,
    true
  );

  // Snapshot formatting (including >8 items truncation & `/` separator) + immutable/idempotent context injection
  for (let i = 1; i <= 10; i++) {
    const idx = String(i).padStart(2, "0");
    fs.writeFileSync(path.join(wfWs, "cases", `TC-${idx}.md`), `# Case ${idx}\n`);
  }
  const snapLine1 = buildWorkspaceAssetSnapshot(wfWs);
  assert.ok(snapLine1.startsWith("[工作区实时快照] cases: TC-01.md, "));
  assert.ok(snapLine1.includes("TC-08.md, ..., +2 | suites: login.spec.ts | reports: latest-report.md"));
  assert.ok(snapLine1.endsWith("| 有效运行证据: 2 份 | 已保存登录态: 是"));

  const sysMsg: AgentMessage = {
    role: "system",
    content: "BASE SYSTEM PROMPT",
    timestamp: 1,
  };
  const firstUserMsg: AgentMessage = {
    role: "user",
    content: "第一轮历史消息",
    timestamp: 2,
  };
  const lastUserPartText = { type: "text" as const, text: "请继续执行回归测试" };
  const lastUserMsg: AgentMessage = {
    role: "user",
    content: [lastUserPartText],
    timestamp: 3,
  };
  const origMessages: AgentMessage[] = [sysMsg, firstUserMsg, lastUserMsg];

  const injectedOnce = injectSnapshotIntoContextMessages(origMessages, snapLine1);
  assert.ok(injectedOnce);
  assert.notEqual(injectedOnce, origMessages, "Outer array must be shallow-cloned");
  assert.equal(injectedOnce[0], sysMsg, "Index 0 system message must keep exact reference");
  assert.equal(injectedOnce[1], firstUserMsg, "Earlier user message must keep exact reference");
  assert.equal(origMessages[2], lastUserMsg, "Original messages array must not be mutated");
  assert.equal(
    lastUserPartText.text,
    "请继续执行回归测试",
    "Original user content text part must not be mutated"
  );

  const snapLine2 = snapLine1.replace("有效运行证据: 2 份", "有效运行证据: 5 份");
  const injectedTwice = injectSnapshotIntoContextMessages(injectedOnce, snapLine2);
  assert.ok(injectedTwice);
  assert.equal(injectedTwice[0], sysMsg);
  const finalUserParts = (injectedTwice[2] as Extract<AgentMessage, { role: "user" }>).content;
  assert.ok(Array.isArray(finalUserParts));
  const finalUserText = (finalUserParts[0] as { type: "text"; text: string }).text;
  assert.equal(
    finalUserText,
    `请继续执行回归测试\n\n${snapLine2}`,
    "Repeated injection must idempotently replace trailing snapshot without stacking"
  );

  // Verify `qa-agent-extension.ts` lifecycle hook wiring end-to-end
  const extWs = store.ensureProjectWorkspaceDirs("ext-hook-app").projectWorkspaceDir;
  const handlers = new Map<string, Array<(ev: any) => any>>();
  const mockPi = {
    registerTool: () => {},
    on: (event: string, fn: (ev: any) => any) => {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
  } as unknown as ExtensionAPI;

  const extInit = createQaGuardrailExtension({
    sessionCwd: sutDir,
    effectiveProjectId: "ext-hook-app",
    projectWorkspaceDir: extWs,
    guardCtx: {
      sessionCwd: sutDir,
      targetRootDir: sutDir,
      projectWorkspaceDir: extWs,
      skillDirs: [skillDir],
    },
    getProjectProfile: () => ({
      id: "ext-hook-app",
      slug: "ext-hook-app",
      name: "Ext Hook App",
      rootDir: sutDir,
      frontendUrl: "http://127.0.0.1:3000",
      apiBaseUrl: "http://127.0.0.1:3000",
      createdAt: "2026-11-22T00:00:00.000Z",
      updatedAt: "2026-11-22T00:00:00.000Z",
    }),
    getSessionFile: () => "",
    getActiveProjectId: () => "ext-hook-app",
    hasPendingSteering: () => false,
    onDrawerAutoOpen: () => {},
    onWorkspaceDocWritten: () => {},
  });
  extInit(mockPi);

  await handlers.get("before_agent_start")![0]({});
  const ctxRes = await handlers.get("context_with_system")![0]({
    type: "context_with_system",
    messages: [sysMsg, { role: "user", content: "开测", timestamp: 10 }],
  });
  assert.ok(ctxRes?.messages);
  assert.equal(ctxRes.messages[0], sysMsg);
  assert.ok(String(ctxRes.messages[1].content).includes("[工作区实时快照] cases: 空"));

  // Simulate connection refused in tool_result -> blocks blind new suite write
  await handlers.get("tool_result")![0]({
    toolName: "http_probe",
    isError: true,
    input: { url: "http://127.0.0.1:19999/health" },
    content: [{ type: "text", text: "网络异常 (CONN_ERR, 4ms): connect ECONNREFUSED" }],
  });
  const blockedCall = await handlers.get("tool_call")![0]({
    toolName: "write",
    input: {
      path: path.join(extWs, "suites", "blind.spec.ts"),
      content: "import { test, expect } from '@playwright/test';\ntest('x', async ({ page }) => { await expect(page).toHaveTitle('x'); });\n",
    },
  });
  assert.equal(blockedCall?.block, true);

  // Simulate reachable HTTP response -> resets recentConnectionRefused & unblocks suite write
  await handlers.get("tool_result")![0]({
    toolName: "http_probe",
    isError: false,
    input: { url: "http://127.0.0.1:3000/health" },
    content: [{ type: "text", text: "状态码: 200 OK" }],
  });
  const unblockedCall = await handlers.get("tool_call")![0]({
    toolName: "write",
    input: {
      path: path.join(extWs, "suites", "ready.spec.ts"),
      content: "import { test, expect } from '@playwright/test';\ntest('x', async ({ page }) => { await expect(page).toHaveTitle('x'); });\n",
    },
  });
  assert.equal(unblockedCall, undefined);

  console.log(
    "✅ verify-guards: ALL 8 path, casesDir writable, storageState/evidence-auth protection, workspace alias, scrubbing, and Milestone 4 qa-workflow-gate checks PASSED."
  );
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
