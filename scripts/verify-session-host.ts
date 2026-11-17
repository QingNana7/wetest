import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ConfigStore } from "../src/main/config-store.js";
import { PiSessionHost } from "../src/main/pi-session-host.js";
import { SessionMetaCache } from "../src/main/session-meta-cache.js";
import {
  computeUserRevisionMap,
  findLatestLeafForEntry,
} from "../src/main/session-tree-ops.js";
import { buildNodeSubprocessEnv, buildTerminalSubprocessEnv } from "../src/main/subprocess-env.js";
import { projectSessionTranscript } from "../src/main/transcript-projector.js";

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

  // 4. SessionManager tree revisions (< 1 / 2 >) + aborted turn projection + turn deletion
  const treeSm = SessionManager.inMemory(tmpWs);
  const u1Id = treeSm.appendMessage({
    role: "user",
    content: [{ type: "text", text: "第一版提问" }],
    timestamp: Date.now(),
  } as never);
  treeSm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "第一版回答" }],
    api: "openai-completions",
    provider: "openai",
    model: "gpt-4o",
    usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  } as never);

  // Simulate editing u1 -> resetLeaf (since u1.parentId === null) -> append u1_v2 + aborted assistant
  treeSm.resetLeaf();
  treeSm.appendThinkingLevelChange("medium");
  const u1V2Id = treeSm.appendMessage({
    role: "user",
    content: [{ type: "text", text: "第二版编辑后的提问" }],
    timestamp: Date.now(),
  } as never);
  const abortedAId = treeSm.appendMessage({
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "openai",
    model: "gpt-4o",
    usage: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "aborted",
    errorMessage: "Request aborted",
    timestamp: Date.now(),
  } as never);

  const projectedV2 = projectSessionTranscript(treeSm, [], tmpWs, path.join(tmpWs, "reports"));
  assert.equal(projectedV2.length, 2);
  assert.equal(projectedV2[0].text, "第二版编辑后的提问");
  assert.equal(projectedV2[0].activeRevision, 2);
  assert.equal(projectedV2[0].revisionCount, 2);
  assert.equal(projectedV2[1].isAborted, true);
  assert.equal(projectedV2[1].ownerUserEntryId, u1V2Id);

  // Switch back to branch 1 (< 1 / 2 >)
  const branch1Leaf = findLatestLeafForEntry(treeSm, u1Id);
  treeSm.branch(branch1Leaf);
  const projectedV1 = projectSessionTranscript(treeSm, [], tmpWs, path.join(tmpWs, "reports"));
  assert.equal(projectedV1[0].text, "第一版提问");
  assert.equal(projectedV1[0].activeRevision, 1);
  assert.equal(projectedV1[0].revisionCount, 2);

  // Switch to branch 2 and delete/retract the aborted turn -> revisionCount drops back to 1 on branch 1
  const branch2Leaf = findLatestLeafForEntry(treeSm, u1V2Id);
  treeSm.branch(branch2Leaf);
  treeSm.appendContextEdit(u1V2Id, null);
  treeSm.appendContextEdit(abortedAId, null);
  const afterRetract = projectSessionTranscript(treeSm, [], tmpWs, path.join(tmpWs, "reports"));
  assert.equal(afterRetract.length, 0);
  const revMapAfterDelete = computeUserRevisionMap(treeSm);
  assert.equal(revMapAfterDelete.get(u1Id)?.revisionCount, 1);

  console.log(
    `✅ verify-session-host: MetaCache + Delete + TreeRevisions(<1/2>) + AbortedRetract + Skills=[${skillNames.join(", ")}] + Models=${catalog.models.length} PASSED.`
  );

  await host.disposeAll();
} finally {
  fs.rmSync(tmpWs, { recursive: true, force: true });
}
