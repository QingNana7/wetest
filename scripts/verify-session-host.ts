import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigStore } from "../src/main/config-store.js";
import { PiSessionHost } from "../src/main/pi-session-host.js";
import { SessionMetaCache } from "../src/main/session-meta-cache.js";
import { buildNodeSubprocessEnv, buildTerminalSubprocessEnv } from "../src/main/subprocess-env.js";

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-host-verify-"));

try {
  // 1. Subprocess environment safeguards
  assert.equal(buildNodeSubprocessEnv().ELECTRON_RUN_AS_NODE, "1");
  assert.equal(buildTerminalSubprocessEnv().FORCE_COLOR, "1");

  // 2. SessionMetaCache path-keyed non-collision & invalidation check
  const sessDir = path.join(tmpWs, "mock-sessions");
  fs.mkdirSync(sessDir, { recursive: true });
  const fileA = path.join(sessDir, "a.jsonl");
  const fileB = path.join(sessDir, "b.jsonl");
  fs.writeFileSync(
    fileA,
    [
      JSON.stringify({ type: "session", id: "id-a" }),
      JSON.stringify({ type: "message", message: { role: "user", content: "Session Alpha" } }),
    ].join("\n")
  );
  fs.writeFileSync(
    fileB,
    [
      JSON.stringify({ type: "session", id: "id-b" }),
      JSON.stringify({ type: "message", message: { role: "user", content: "Session Beta" } }),
    ].join("\n")
  );

  const metaCache = new SessionMetaCache();
  const listed = metaCache.listDirectorySessions(sessDir);
  assert.equal(listed.length, 2);
  const titles = listed.map((x) => x.meta.firstUserText).sort();
  assert.deepEqual(titles, ["Session Alpha", "Session Beta"]);

  // Append a message to fileA and verify cache auto-invalidates on size/mtime change
  fs.appendFileSync(
    fileA,
    `\n${JSON.stringify({ type: "message", message: { role: "assistant", content: "Reply", provider: "google", model: "gemini" } })}`
  );
  const updatedA = metaCache.readSessionMeta(fileA);
  assert.equal(updatedA?.messageCount, 2);
  assert.equal(updatedA?.modelLabel, "google/gemini");

  // 3. PiSessionHost + DefaultResourceLoader on-demand Skill discovery + session lifecycle
  const store = new ConfigStore(tmpWs);
  const host = new PiSessionHost(
    store,
    {
      onSessionViewUpdated: () => {},
      onSessionsListChanged: () => {},
      onExtensionDialog: () => {},
      onToast: () => {},
      onDrawerAutoOpen: () => {},
    },
    false
  );

  await host.initialize();
  const view1 = await host.ensureActiveSessionView(null);
  const view2 = await host.createNewSession("_unbound");
  assert.notEqual(view1.sessionFile, view2.sessionFile);

  const skills = await host.listDiscoveredSkills();
  const skillNames = skills.map((s) => s.name).sort();
  assert.deepEqual(skillNames, [
    "api-testing",
    "contract-review",
    "e2e-testing",
    "test-report",
  ]);

  // Delete session & verify fallback active session remains valid
  const afterDel = await host.deleteSession("_unbound", view2.sessionFile);
  assert.equal(fs.existsSync(view2.sessionFile), false);
  assert.ok(afterDel.activeView.sessionId);

  const catalog = await host.getModelCatalogState();
  assert.ok(catalog.models.length > 0);

  console.log(
    `✅ verify-session-host: MetaCache + Delete + Skills=[${skillNames.join(", ")}] + Models=${catalog.models.length} PASSED.`
  );

  await host.disposeAll();
} finally {
  fs.rmSync(tmpWs, { recursive: true, force: true });
}
