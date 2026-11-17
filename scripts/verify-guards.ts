import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateToolCallGuard,
  isBlockedSecretPath,
  scrubSecretPathsFromToolOutput,
  type GuardBoundaryContext,
} from "../src/main/guards/path-secret-guard.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-guard-verify-"));
const sutDir = path.join(tmpRoot, "target-app");
const outsideDir = path.join(tmpRoot, "outside-private");
const wsDir = path.join(tmpRoot, "qa-workspace", "target-app");
const skillDir = path.join(tmpRoot, "skills");

fs.mkdirSync(path.join(sutDir, "docs"), { recursive: true });
fs.mkdirSync(outsideDir, { recursive: true });
fs.mkdirSync(path.join(wsDir, "suites"), { recursive: true });
fs.mkdirSync(path.join(wsDir, "reports"), { recursive: true });
fs.mkdirSync(path.join(wsDir, "evidence"), { recursive: true });
fs.mkdirSync(path.join(skillDir, "contract-review"), { recursive: true });

fs.writeFileSync(path.join(sutDir, "docs", "spec.md"), "# API Spec\n");
fs.writeFileSync(path.join(sutDir, ".env"), "DB_PASSWORD=topsecret\n");
fs.writeFileSync(path.join(sutDir, ".env.example"), "DB_PASSWORD=changeme\n");
fs.writeFileSync(path.join(outsideDir, "private.txt"), "outside\n");
fs.writeFileSync(path.join(skillDir, "contract-review", "SKILL.md"), "# Skill\n");

// Symlink inside target-app pointing outside
const symlinkEscape = path.join(sutDir, "escape-link");
fs.symlinkSync(outsideDir, symlinkEscape);

const ctx: GuardBoundaryContext = {
  sessionCwd: sutDir,
  targetRootDir: sutDir,
  projectWorkspaceDir: wsDir,
  skillDirs: [skillDir],
};

try {
  // 1. Forbidden shell tools
  assert.equal(evaluateToolCallGuard("bash", { command: "ls" }, ctx).allowed, false);
  assert.equal(evaluateToolCallGuard("powershell", { command: "dir" }, ctx).allowed, false);

  // 2. Read inside target project & skill dir allowed
  assert.equal(evaluateToolCallGuard("read", { path: "docs/spec.md" }, ctx).allowed, true);
  assert.equal(
    evaluateToolCallGuard("read", { path: path.join(skillDir, "contract-review", "SKILL.md") }, ctx).allowed,
    true
  );

  // 3. Traversal & symlink escape blocked
  assert.equal(evaluateToolCallGuard("read", { path: "../outside-private/private.txt" }, ctx).allowed, false);
  assert.equal(evaluateToolCallGuard("read", { path: "escape-link/private.txt" }, ctx).allowed, false);

  // 4. Secret files blocked, .env.example allowed
  assert.equal(isBlockedSecretPath(".env"), true);
  assert.equal(isBlockedSecretPath(".env.production"), true);
  assert.equal(isBlockedSecretPath("certs/server.pem"), true);
  assert.equal(isBlockedSecretPath("config/client_secret.json"), true);
  assert.equal(isBlockedSecretPath(".env.example"), false);
  assert.equal(isBlockedSecretPath(".env.template"), false);

  assert.equal(evaluateToolCallGuard("read", { path: ".env" }, ctx).allowed, false);
  assert.equal(evaluateToolCallGuard("read", { path: ".env.example" }, ctx).allowed, true);

  // 5. Write/edit boundary: target SUT blocked, evidence/ blocked (anti-forgery), suites/ & reports/ allowed
  assert.equal(
    evaluateToolCallGuard("write", { path: path.join(sutDir, "src", "hack.ts"), content: "x" }, ctx).allowed,
    false
  );
  assert.equal(
    evaluateToolCallGuard("write", { path: path.join(wsDir, "evidence", "fake.json"), content: "{}" }, ctx).allowed,
    false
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

  // 6. Grep output scrubbing
  const rawGrep = [
    ".env:1:DB_PASSWORD=topsecret",
    ".env.example:1:DB_PASSWORD=changeme",
    "docs/spec.md:1:# API Spec",
  ].join("\n");
  const scrubbed = scrubSecretPathsFromToolOutput("grep", rawGrep);
  assert.ok(!scrubbed.includes("topsecret"), "Secret value in .env must be scrubbed");
  assert.ok(scrubbed.includes(".env.example:1:DB_PASSWORD=changeme"), ".env.example must remain visible");

  console.log("✅ verify-guards: ALL 6 path, secret, symlink, and evidence anti-forgery checks PASSED.");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
