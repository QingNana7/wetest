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
const tmpExtPkg = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-community-pkg-"));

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

  // Verify community pi-package skill + prompt template discovery (`noPromptTemplates: false`)
  fs.mkdirSync(path.join(tmpExtPkg, "skills", "community-qa"), { recursive: true });
  fs.mkdirSync(path.join(tmpExtPkg, "prompts"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpExtPkg, "package.json"),
    JSON.stringify({
      name: "mock-community-qa-pkg",
      version: "1.0.0",
      pi: { skills: ["./skills"], prompts: ["./prompts"] },
    })
  );
  const extSkillFile = path.join(tmpExtPkg, "skills", "community-qa", "SKILL.md");
  fs.writeFileSync(
    extSkillFile,
    "---\nname: community-qa\ndescription: Community QA Skill\n---\n# Community QA\n"
  );
  fs.writeFileSync(
    path.join(tmpExtPkg, "prompts", "audit-checklist.md"),
    "---\ndescription: Community Prompt Template\n---\nCheck API contract\n"
  );
  const st = store.loadSettings();
  st.communityPackages = [tmpExtPkg];
  store.saveSettings(st);

  const reloadedItems = await host.reloadSkillEcosystem();
  const reloadedNames = reloadedItems.map((s) => s.name);
  assert.ok(reloadedNames.includes("community-qa"), "Should discover community pi-package SKILL.md");
  assert.ok(
    reloadedNames.includes("audit-checklist"),
    "Should discover community pi-package prompt template"
  );

  const initialCatalog = await host.getModelCatalogState();
  // Converged catalog invariant: `providers` and `models` strictly equal configured `customProviders`
  assert.equal(initialCatalog.providers.length, initialCatalog.customProviders.length);

  const catalog = await host.saveCustomProvider({
    providerId: "ollama-unit-check",
    displayName: "Ollama Unit",
    presetId: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    api: "openai-completions",
    apiKey: "",
    modelId: "qwen2.5-coder:32b",
    models: [{ id: "qwen2.5-coder:32b", contextWindow: 65536 }],
  });
  assert.ok(catalog.models.length > 0);
  assert.ok(catalog.providers.every((p) => p.configured === true));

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

  // 5. Cross-step read-only probe aggregation + mid-tool-execution abort ("Operation aborted")
  const mergeSm = SessionManager.inMemory(tmpWs);
  const zeroUsage = {
    input: 5,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 10,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  mergeSm.appendMessage({
    role: "user",
    content: [{ type: "text", text: "/contract-review 梳理接口" }],
    timestamp: Date.now(),
  } as never);
  // Step 1: pure tool calls (no prose)
  mergeSm.appendMessage({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "先看根目录" },
      { type: "toolCall", id: "tc-1", name: "ls", arguments: { path: tmpWs } },
      { type: "toolCall", id: "tc-2", name: "find", arguments: { path: tmpWs } },
    ],
    api: "openai-completions",
    provider: "openai",
    model: "gpt-4o",
    usage: zeroUsage,
    stopReason: "toolUse",
    timestamp: Date.now(),
  } as never);
  mergeSm.appendMessage({
    role: "toolResult",
    toolCallId: "tc-1",
    toolName: "ls",
    content: [{ type: "text", text: "docs/" }],
    isError: false,
    durationMs: 12,
    timestamp: Date.now(),
  } as never);
  mergeSm.appendMessage({
    role: "toolResult",
    toolCallId: "tc-2",
    toolName: "find",
    content: [{ type: "text", text: "docs/api.md" }],
    isError: false,
    durationMs: 15,
    timestamp: Date.now(),
  } as never);
  // Step 2: another pure tool call step + aborted mid-tool ("Operation aborted")
  mergeSm.appendMessage({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "再读 api.md" },
      { type: "toolCall", id: "tc-3", name: "read", arguments: { path: path.join(tmpWs, "docs/api.md") } },
    ],
    api: "openai-completions",
    provider: "openai",
    model: "gpt-4o",
    usage: zeroUsage,
    stopReason: "toolUse",
    timestamp: Date.now(),
  } as never);
  mergeSm.appendMessage({
    role: "toolResult",
    toolCallId: "tc-3",
    toolName: "read",
    content: [{ type: "text", text: "Operation aborted" }],
    isError: true,
    durationMs: 4,
    timestamp: Date.now(),
  } as never);

  const mergedAbortedMsgs = projectSessionTranscript(
    mergeSm,
    [],
    tmpWs,
    path.join(tmpWs, "reports"),
    false
  );
  // 1 user message + 1 single aggregated assistant turn containing all 3 tool cards & isAborted = true
  assert.equal(mergedAbortedMsgs.length, 2);
  assert.equal(mergedAbortedMsgs[1].toolCards?.length, 3);
  assert.equal(mergedAbortedMsgs[1].toolCards?.[2].status, "aborted");
  assert.equal(mergedAbortedMsgs[1].isAborted, true);
  assert.ok(mergedAbortedMsgs[1].thinkingText?.includes("先看根目录"));
  assert.ok(mergedAbortedMsgs[1].thinkingText?.includes("再读 api.md"));

  console.log(
    `✅ verify-session-host: MetaCache + Delete + TreeRevisions(<1/2>) + ToolAbortRecovery + CrossStepMerge + Skills=[${skillNames.join(", ")}] + Models=${catalog.models.length} PASSED.`
  );

  await host.disposeAll();
} finally {
  fs.rmSync(tmpWs, { recursive: true, force: true });
  fs.rmSync(tmpExtPkg, { recursive: true, force: true });
}
