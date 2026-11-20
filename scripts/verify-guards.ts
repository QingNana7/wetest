import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigStore } from "../src/main/config-store.js";
import {
  evaluateToolCallGuard,
  isBlockedSecretPath,
  scrubSecretPathsFromToolOutput,
  type GuardBoundaryContext,
} from "../src/main/guards/path-secret-guard.js";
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

  console.log(
    "✅ verify-guards: ALL 7 path, casesDir writable, storageState/evidence-auth protection, workspace alias, and scrubbing checks PASSED."
  );
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
