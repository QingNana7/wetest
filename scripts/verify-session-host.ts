import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { BRAND_CONFIG } from "../src/shared/brand-config.js";
import {
  computeMarkdownListContinuation,
  computeMarkdownListKeyAction,
} from "../src/shared/markdown-list-continuation.js";
import { ConfigStore } from "../src/main/config-store.js";
import { evaluateToolCallGuard } from "../src/main/guards/path-secret-guard.js";
import { PiSessionHost } from "../src/main/pi-session-host.js";
import { buildQaAppendPrompt } from "../src/main/qa-agent-extension.js";
import { SessionMetaCache } from "../src/main/session-meta-cache.js";
import {
  computeUserRevisionMap,
  findLatestLeafForEntry,
} from "../src/main/session-tree-ops.js";
import { resolvePromptAttachments } from "../src/main/services/composer-attachments.js";
import {
  readWorkspaceImageAsDataUrl,
  renderMarkdownDocumentToStandaloneHtml,
  resolveWorkspaceDocOwner,
} from "../src/main/services/markdown-html-exporter.js";
import { buildNodeSubprocessEnv, buildTerminalSubprocessEnv } from "../src/main/subprocess-env.js";
import { projectSessionTranscript } from "../src/main/transcript-projector.js";

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-host-verify-"));
const tmpExtPkg = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-community-pkg-"));

try {
  // 1. Subprocess environment safeguards
  assert.equal(buildNodeSubprocessEnv().ELECTRON_RUN_AS_NODE, "1");
  assert.equal(buildTerminalSubprocessEnv().FORCE_COLOR, "1");

  // 1b. Markdown list key action & continuation pure helper boundary assertions
  {
    // Ordered list: `1. -> 2.`
    const ord1 = computeMarkdownListContinuation("1. 核查登录接口", 9, 9);
    assert.deepEqual(ord1, {
      handled: true,
      nextValue: "1. 核查登录接口\n2. ",
      nextCaret: 13,
    });

    // Ordered list with `)` delimiter & multi-digit roll-over: `9) -> 10)`
    const ord9 = computeMarkdownListContinuation("9) 第九项检查", 8, 8);
    assert.deepEqual(ord9, {
      handled: true,
      nextValue: "9) 第九项检查\n10) ",
      nextCaret: 13,
    });

    // Indented unordered list: `  - ->   -`
    const indentedDash = computeMarkdownListContinuation("  - 子级用例验证", 10, 10);
    assert.deepEqual(indentedDash, {
      handled: true,
      nextValue: "  - 子级用例验证\n  - ",
      nextCaret: 15,
    });

    // Star unordered list: `* -> *`
    const starBullet = computeMarkdownListContinuation("* 边界异常断言", 8, 8);
    assert.deepEqual(starBullet, {
      handled: true,
      nextValue: "* 边界异常断言\n* ",
      nextCaret: 11,
    });

    // Task list: `- [x] -> - [ ]`
    const checkedTask = computeMarkdownListContinuation("- [x] 已完成探路", 11, 11);
    assert.deepEqual(checkedTask, {
      handled: true,
      nextValue: "- [x] 已完成探路\n- [ ] ",
      nextCaret: 18,
    });

    // Empty list item pressed again -> strips list prefix & `<= 2` leading spaces cleanly to `lineStart`
    const emptyOrderedAfterCont = computeMarkdownListContinuation(
      ord1.nextValue,
      ord1.nextCaret,
      ord1.nextCaret
    );
    assert.deepEqual(emptyOrderedAfterCont, {
      handled: true,
      nextValue: "1. 核查登录接口\n",
      nextCaret: 10,
    });

    const emptyIndentedDash = computeMarkdownListContinuation("  - ", 4, 4);
    assert.deepEqual(emptyIndentedDash, {
      handled: true,
      nextValue: "",
      nextCaret: 0,
    });

    const emptyDeepNestedDash = computeMarkdownListContinuation("    - ", 6, 6);
    assert.deepEqual(emptyDeepNestedDash, {
      handled: true,
      nextValue: "  - ",
      nextCaret: 4,
    });

    const emptyTaskItem = computeMarkdownListContinuation("- [ ] ", 6, 6);
    assert.deepEqual(emptyTaskItem, {
      handled: true,
      nextValue: "",
      nextCaret: 0,
    });

    // `"  1. item"` pressed Shift+Enter twice -> continues to `"  2. "` then exits cleanly to `lineStart` with zero orphan spaces
    const indentedOrdStep1 = computeMarkdownListKeyAction("  1. item", 9, 9, {
      key: "Enter",
      shiftKey: true,
    });
    assert.deepEqual(indentedOrdStep1, {
      handled: true,
      nextValue: "  1. item\n  2. ",
      nextCaret: 15,
    });
    const indentedOrdStep2 = computeMarkdownListKeyAction(
      indentedOrdStep1.nextValue,
      indentedOrdStep1.nextCaret,
      indentedOrdStep1.nextCaret,
      { key: "Enter", shiftKey: true }
    );
    assert.deepEqual(indentedOrdStep2, {
      handled: true,
      nextValue: "  1. item\n",
      nextCaret: 10,
    });

    // Bare marker + `Space` -> instant 2-space visual indent (`"  1. "`, `"  - "`, `"  1) "`, `"  * "`, `"  + "`)
    assert.deepEqual(
      computeMarkdownListKeyAction("1.", 2, 2, { key: " " }),
      { handled: true, nextValue: "  1. ", nextCaret: 5 }
    );
    assert.deepEqual(
      computeMarkdownListKeyAction("12)", 3, 3, { key: " " }),
      { handled: true, nextValue: "  12) ", nextCaret: 6 }
    );
    assert.deepEqual(
      computeMarkdownListKeyAction("-", 1, 1, { key: " " }),
      { handled: true, nextValue: "  - ", nextCaret: 4 }
    );
    assert.deepEqual(
      computeMarkdownListKeyAction("*", 1, 1, { key: " " }),
      { handled: true, nextValue: "  * ", nextCaret: 4 }
    );
    assert.deepEqual(
      computeMarkdownListKeyAction("+", 1, 1, { key: " " }),
      { handled: true, nextValue: "  + ", nextCaret: 4 }
    );
    // Already indented or mid-line marker does not re-trigger bare Space indent
    assert.deepEqual(
      computeMarkdownListKeyAction("  1.", 4, 4, { key: " " }),
      { handled: false, nextValue: "  1.", nextCaret: 4 }
    );

    // Empty `"  1. "` / `"1. "` / `"  - [ ] "` + `Backspace` -> one-key clear back to `lineStart`
    assert.deepEqual(
      computeMarkdownListKeyAction("  1. ", 5, 5, { key: "Backspace" }),
      { handled: true, nextValue: "", nextCaret: 0 }
    );
    assert.deepEqual(
      computeMarkdownListKeyAction("前导段落\n  1. ", 10, 10, { key: "Backspace" }),
      { handled: true, nextValue: "前导段落\n", nextCaret: 5 }
    );
    assert.deepEqual(
      computeMarkdownListKeyAction("1. ", 3, 3, { key: "Backspace" }),
      { handled: true, nextValue: "", nextCaret: 0 }
    );
    assert.deepEqual(
      computeMarkdownListKeyAction("  - [ ] ", 8, 8, { key: "Backspace" }),
      { handled: true, nextValue: "", nextCaret: 0 }
    );

    // Multi-level list `Backspace` step-by-step outdent (`>= 4` removes 2 spaces, `<= 2` clears full prefix)
    const bsStep1 = computeMarkdownListKeyAction("      - ", 8, 8, {
      key: "Backspace",
    });
    assert.deepEqual(bsStep1, {
      handled: true,
      nextValue: "    - ",
      nextCaret: 6,
    });
    const bsStep2 = computeMarkdownListKeyAction(
      bsStep1.nextValue,
      bsStep1.nextCaret,
      bsStep1.nextCaret,
      { key: "Backspace" }
    );
    assert.deepEqual(bsStep2, {
      handled: true,
      nextValue: "  - ",
      nextCaret: 4,
    });
    const bsStep3 = computeMarkdownListKeyAction(
      bsStep2.nextValue,
      bsStep2.nextCaret,
      bsStep2.nextCaret,
      { key: "Backspace" }
    );
    assert.deepEqual(bsStep3, {
      handled: true,
      nextValue: "",
      nextCaret: 0,
    });

    // `Tab` / `Shift+Tab` indent & outdent on list lines (including `lineStart` clamp)
    const tabIndent = computeMarkdownListKeyAction("  1. 校验订单状态", 11, 11, {
      key: "Tab",
    });
    assert.deepEqual(tabIndent, {
      handled: true,
      nextValue: "    1. 校验订单状态",
      nextCaret: 13,
    });
    const shiftTabOutdent1 = computeMarkdownListKeyAction(
      tabIndent.nextValue,
      tabIndent.nextCaret,
      tabIndent.nextCaret,
      { key: "Tab", shiftKey: true }
    );
    assert.deepEqual(shiftTabOutdent1, {
      handled: true,
      nextValue: "  1. 校验订单状态",
      nextCaret: 11,
    });
    // Caret inside leading spaces does not cross `lineStart` on `Shift+Tab`
    const shiftTabClamp = computeMarkdownListKeyAction("标题\n  - 子项", 4, 4, {
      key: "Tab",
      shiftKey: true,
    });
    assert.deepEqual(shiftTabClamp, {
      handled: true,
      nextValue: "标题\n- 子项",
      nextCaret: 3,
    });
    // Tab outdent on `\t` list line
    assert.deepEqual(
      computeMarkdownListKeyAction("\t- [x] 已核验", 10, 10, {
        key: "Tab",
        shiftKey: true,
      }),
      { handled: true, nextValue: "- [x] 已核验", nextCaret: 9 }
    );

    // Mid-line cursor split inside ordered list item
    const midSplit = computeMarkdownListContinuation("1. 前半段后半段", 6, 6);
    assert.deepEqual(midSplit, {
      handled: true,
      nextValue: "1. 前半段\n2. 后半段",
      nextCaret: 10,
    });

    // Plain text line -> `handled === false`
    const plainLine = computeMarkdownListContinuation("普通对话文本行", 7, 7);
    assert.deepEqual(plainLine, {
      handled: false,
      nextValue: "普通对话文本行",
      nextCaret: 7,
    });
    assert.deepEqual(
      computeMarkdownListKeyAction("普通对话文本行", 7, 7, { key: "Tab" }),
      { handled: false, nextValue: "普通对话文本行", nextCaret: 7 }
    );

    // Non-collapsed selection -> `handled === false`
    const nonCollapsed = computeMarkdownListContinuation("1. 选中部分文本", 3, 7);
    assert.deepEqual(nonCollapsed, {
      handled: false,
      nextValue: "1. 选中部分文本",
      nextCaret: 3,
    });
  }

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
  assert.equal(store.loadSettings().theme, BRAND_CONFIG.defaultTheme);
  assert.equal(store.saveTheme("light"), "light");
  assert.equal(new ConfigStore(tmpWs).loadSettings().theme, "light");
  assert.equal(store.saveTheme("dark"), "dark");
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
  assert.equal(
    host.hasActiveStreamingSession(),
    false,
    "Idle PiSessionHost must report hasActiveStreamingSession() === false"
  );
  assert.equal(host.getActiveStreamingSessionCount(), 0);

  const skills = await host.listDiscoveredSkills();
  const skillNames = skills.map((s) => s.name).sort();
  assert.deepEqual(skillNames, [
    "api-testing",
    "contract-review",
    "e2e-testing",
    "test-report",
  ]);
  const skillByName = new Map(skills.map((s) => [s.name, s]));
  assert.ok(skillByName.get("contract-review")?.description.includes("中文《测试用例清单》"));
  assert.ok(skillByName.get("contract-review")?.description.includes("cases/"));
  assert.ok(skillByName.get("e2e-testing")?.description.includes("TC-UI-xxx"));
  assert.ok(skillByName.get("api-testing")?.description.includes("TC-API-xxx"));
  assert.ok(skillByName.get("test-report")?.description.includes("中文《测试报告》"));
  for (const builtinSkill of skills) {
    assert.equal(builtinSkill.sourceKind, "builtin");
    assert.equal(builtinSkill.sourceLabel, "内置 QA");
    assert.equal(builtinSkill.sourceHint, `内置 skills/${builtinSkill.name}`);
  }

  // Delete session & verify fallback active session remains valid
  const afterDel = await host.deleteSession("_unbound", view2.sessionFile);
  assert.equal(fs.existsSync(view2.sessionFile), false);
  assert.ok(afterDel.activeView.sessionId);

  // Verify community pi-package + external local dir discovery AND strict isolation against
  // host `~/.agents/skills`, colliding host skill names, stray `agent-home/skills`, and SUT `.agents` / `.pi` skills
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

  const tmpFakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-fake-win-home-"));
  const tmpLocalSkillDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-explicit-local-skills-"));
  const tmpLeakSutDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-sut-with-dev-skills-"));
  const origHome = process.env.HOME;
  const origUserProfile = process.env.USERPROFILE;

  try {
    // 1) Simulate Windows `C:\Users\<user>\.agents\skills` global dev skills + a name-colliding `api-testing`
    const leakedGrillDir = path.join(tmpFakeHome, ".agents", "skills", "grill-me");
    const leakedDomainDir = path.join(tmpFakeHome, ".agents", "skills", "domain-modeling");
    const collidingHostApiDir = path.join(tmpFakeHome, ".agents", "skills", "api-testing");
    fs.mkdirSync(leakedGrillDir, { recursive: true });
    fs.mkdirSync(leakedDomainDir, { recursive: true });
    fs.mkdirSync(collidingHostApiDir, { recursive: true });
    const leakedGrillFile = path.join(leakedGrillDir, "SKILL.md");
    fs.writeFileSync(
      leakedGrillFile,
      "---\nname: grill-me\ndescription: Host global non-QA skill\n---\n# Grill\n"
    );
    fs.writeFileSync(
      path.join(leakedDomainDir, "SKILL.md"),
      "---\nname: domain-modeling\ndescription: Host global domain skill\n---\n# Domain\n"
    );
    fs.writeFileSync(
      path.join(collidingHostApiDir, "SKILL.md"),
      "---\nname: api-testing\ndescription: HOST_SHADOW_POLLUTION\n---\n# Host Shadow\n"
    );

    // 2) Simulate unconfigured stray skill dropped directly under `agent-home/skills`
    const strayAgentSkillDir = path.join(store.agentHomeDir, "skills", "stray-agent-skill");
    fs.mkdirSync(strayAgentSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(strayAgentSkillDir, "SKILL.md"),
      "---\nname: stray-agent-skill\ndescription: Unconfigured stray skill\n---\n"
    );

    // 3) Simulate bound target SUT repository containing dev-only `.agents/skills` and `.pi/skills` + `.pi/prompts`
    fs.mkdirSync(path.join(tmpLeakSutDir, ".agents", "skills", "sut-dev-helper"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(tmpLeakSutDir, ".pi", "skills", "sut-pi-helper"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(tmpLeakSutDir, ".pi", "prompts"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpLeakSutDir, ".agents", "skills", "sut-dev-helper", "SKILL.md"),
      "---\nname: sut-dev-helper\ndescription: SUT repo dev skill\n---\n"
    );
    fs.writeFileSync(
      path.join(tmpLeakSutDir, ".pi", "skills", "sut-pi-helper", "SKILL.md"),
      "---\nname: sut-pi-helper\ndescription: SUT repo .pi skill\n---\n"
    );
    fs.writeFileSync(
      path.join(tmpLeakSutDir, ".pi", "prompts", "sut-dev-prompt.md"),
      "---\ndescription: SUT repo .pi prompt\n---\nDev prompt\n"
    );

    // 4) Explicitly configured external local QA skill directory (`communitySkillPaths`)
    const explicitLocalSubDir = path.join(tmpLocalSkillDir, "custom-accessibility-qa");
    fs.mkdirSync(explicitLocalSubDir, { recursive: true });
    const explicitLocalSkillFile = path.join(explicitLocalSubDir, "SKILL.md");
    fs.writeFileSync(
      explicitLocalSkillFile,
      "---\nname: custom-accessibility-qa\ndescription: Explicit Local QA Skill\n---\n# A11y QA\n"
    );

    process.env.HOME = tmpFakeHome;
    process.env.USERPROFILE = tmpFakeHome;

    const { project: leakTestProj } = store.upsertProject({
      name: "Leak Isolation SUT",
      rootDir: tmpLeakSutDir,
      frontendUrl: "http://127.0.0.1:4173",
      apiBaseUrl: "http://127.0.0.1:4174",
    });

    const st = store.loadSettings();
    st.communitySkillPaths = [tmpLocalSkillDir];
    st.communityPackages = [tmpExtPkg];
    store.saveSettings(st);

    const reloadedItems = await host.reloadSkillEcosystem();
    const reloadedMap = new Map(reloadedItems.map((s) => [s.name, s]));
    const reloadedNames = reloadedItems.map((s) => s.name);

    // Explicitly authorized sources MUST be discovered with accurate sourceKind & sourceLabel
    assert.ok(
      reloadedNames.includes("community-qa"),
      "Should discover community pi-package SKILL.md"
    );
    assert.equal(reloadedMap.get("community-qa")?.sourceKind, "package");
    assert.equal(reloadedMap.get("community-qa")?.sourceLabel, "pi-package");

    assert.ok(
      reloadedNames.includes("audit-checklist"),
      "Should discover community pi-package prompt template"
    );
    assert.equal(reloadedMap.get("audit-checklist")?.sourceKind, "package");
    assert.equal(reloadedMap.get("audit-checklist")?.sourceLabel, "pi-package · 模板");
    assert.equal(reloadedMap.get("audit-checklist")?.isPromptTemplate, true);

    assert.ok(
      reloadedNames.includes("custom-accessibility-qa"),
      "Should discover explicitly configured external local directory SKILL.md"
    );
    assert.equal(reloadedMap.get("custom-accessibility-qa")?.sourceKind, "local-dir");
    assert.equal(reloadedMap.get("custom-accessibility-qa")?.sourceLabel, "本地目录");

    // Bundled `api-testing` MUST win and NEVER be shadowed or evicted by `~/.agents/skills/api-testing`
    const resolvedApiTesting = reloadedMap.get("api-testing");
    assert.ok(resolvedApiTesting, "Bundled api-testing must remain present");
    assert.equal(resolvedApiTesting.sourceKind, "builtin");
    assert.equal(resolvedApiTesting.sourceLabel, "内置 QA");
    assert.ok(
      !resolvedApiTesting.description.includes("HOST_SHADOW_POLLUTION"),
      "Host ~/.agents/skills/api-testing must never shadow bundled api-testing"
    );

    // Implicit host/project/stray skills MUST be 100% blocked
    for (const forbiddenName of [
      "grill-me",
      "domain-modeling",
      "stray-agent-skill",
      "sut-dev-helper",
      "sut-pi-helper",
      "sut-dev-prompt",
    ]) {
      assert.equal(
        reloadedNames.includes(forbiddenName),
        false,
        `Unconfigured skill/prompt "${forbiddenName}" must be strictly isolated and excluded`
      );
    }

    // Verify `guardCtx.skillDirs` read boundary does NOT grant access to `~/.agents/skills`
    const activeIsolatedRec = await (host as any).getActiveRecord();
    const syncedSkillDirs: string[] = [
      ...new Set<string>([
        ...activeIsolatedRec.resourceLoader
          .getSkills()
          .skills.map((s: { filePath: string }) => path.dirname(s.filePath)),
        ...activeIsolatedRec.resourceLoader
          .getPrompts()
          .prompts.map((pt: { filePath: string }) => path.dirname(pt.filePath)),
      ]),
    ];
    const guardProbeCtx = {
      sessionCwd: tmpLeakSutDir,
      targetRootDir: tmpLeakSutDir,
      projectWorkspaceDir: store.ensureProjectWorkspaceDirs(leakTestProj.slug).projectWorkspaceDir,
      skillDirs: syncedSkillDirs,
    };
    const blockedHostRead = evaluateToolCallGuard(
      "read",
      { path: leakedGrillFile },
      guardProbeCtx
    );
    assert.equal(
      blockedHostRead.allowed,
      false,
      "Path guard must reject reading host ~/.agents/skills when not explicitly configured"
    );
    const allowedExplicitLocalRead = evaluateToolCallGuard(
      "read",
      { path: explicitLocalSkillFile },
      guardProbeCtx
    );
    assert.equal(
      allowedExplicitLocalRead.allowed,
      true,
      "Path guard must allow reading explicitly configured communitySkillPaths SKILL.md"
    );
    const allowedPkgRead = evaluateToolCallGuard("read", { path: extSkillFile }, guardProbeCtx);
    assert.equal(
      allowedPkgRead.allowed,
      true,
      "Path guard must allow reading explicitly configured communityPackages SKILL.md"
    );

    // Clean up temporary leak-test project & local skill dir while keeping `communityPackages = [tmpExtPkg]`
    await host.disposeProjectSessions(leakTestProj.id);
    store.deleteProject(leakTestProj.id);
    const cleanedSettings = store.loadSettings();
    cleanedSettings.communitySkillPaths = [];
    store.saveSettings(cleanedSettings);
    await host.reloadSkillEcosystem();
  } finally {
    if (origHome === undefined) delete process.env.HOME;
    else process.env.HOME = origHome;
    if (origUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = origUserProfile;
    fs.rmSync(tmpFakeHome, { recursive: true, force: true });
    fs.rmSync(tmpLocalSkillDir, { recursive: true, force: true });
    fs.rmSync(tmpLeakSutDir, { recursive: true, force: true });
  }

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

  // Verify persisted thinking blocks ALWAYS settle to `isStreaming === false` (even while session is streaming)
  const settledThinkCheckSm = SessionManager.inMemory(tmpWs);
  settledThinkCheckSm.appendMessage({
    role: "user",
    content: [{ type: "text", text: "检查多步思考稳定性" }],
    timestamp: Date.now(),
  } as never);
  settledThinkCheckSm.appendMessage({
    role: "assistant",
    content: [{ type: "thinking", thinking: "第一阶段已完成推理" }],
    api: "openai-completions",
    provider: "openai",
    model: "gpt-4o",
    usage: zeroUsage,
    stopReason: "toolUse",
    timestamp: Date.now(),
  } as never);
  const streamingProjectedMsgs = projectSessionTranscript(
    settledThinkCheckSm,
    [],
    tmpWs,
    path.join(tmpWs, "reports"),
    true
  );
  const persistedThinkSteps = (streamingProjectedMsgs[1]?.workSteps ?? []).filter(
    (s) => s.kind === "thinking"
  );
  assert.equal(persistedThinkSteps.length, 1);
  if (persistedThinkSteps[0]?.kind === "thinking") {
    assert.equal(
      persistedThinkSteps[0].isStreaming,
      false,
      "Persisted thinking blocks must always settle to isStreaming === false"
    );
  }

  // Verify live sub-phase flags (`liveThinkingStreaming` & `liveHasToolCall`) across `message_update` transitions
  const liveCheckRec = (host as any).records.values().next().value;
  assert.ok(liveCheckRec, "Active session record must exist for live flag transition check");
  (host as any).handleSessionEvent(liveCheckRec, {
    type: "message_start",
    message: { role: "assistant", content: [] },
  });
  (host as any).handleSessionEvent(liveCheckRec, {
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", delta: "正在分析路由…" },
  });
  let snapView = host.serializeSessionView(liveCheckRec);
  assert.equal(snapView.liveThinkingStreaming, true);
  assert.equal(snapView.liveHasToolCall, false);

  (host as any).handleSessionEvent(liveCheckRec, {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "接下来读取接口定义：" },
  });
  snapView = host.serializeSessionView(liveCheckRec);
  assert.equal(snapView.liveThinkingStreaming, false);
  assert.equal(snapView.liveHasToolCall, false);

  (host as any).handleSessionEvent(liveCheckRec, {
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_start", contentIndex: 2 },
  });
  snapView = host.serializeSessionView(liveCheckRec);
  assert.equal(snapView.liveThinkingStreaming, false);
  assert.equal(snapView.liveHasToolCall, true);

  (host as any).handleSessionEvent(liveCheckRec, {
    type: "turn_end",
    message: { role: "assistant" },
  });
  snapView = host.serializeSessionView(liveCheckRec);
  assert.equal(snapView.liveThinkingStreaming, false);
  assert.equal(snapView.liveHasToolCall, false);

  // 6. Composer isolated attachment import (blocking .env / private keys) + transcript bubble restoration
  const tmpAttachSrc = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-attach-src-"));
  try {
    const tinyPngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    const pngSrcPath = path.join(tmpAttachSrc, "login-bug.png");
    const mdSrcPath = path.join(tmpAttachSrc, "api-contract.md");
    const envSrcPath = path.join(tmpAttachSrc, ".env");
    const rsaSrcPath = path.join(tmpAttachSrc, "id_rsa");
    const pemSrcPath = path.join(tmpAttachSrc, "cert.pem");

    fs.writeFileSync(pngSrcPath, tinyPngBytes);
    fs.writeFileSync(mdSrcPath, "# API Spec\nPOST /api/orders -> 201\n", "utf-8");
    fs.writeFileSync(envSrcPath, "DB_PASSWORD=top-secret\n", "utf-8");
    fs.writeFileSync(rsaSrcPath, "-----BEGIN OPENSSH PRIVATE KEY-----\n", "utf-8");
    fs.writeFileSync(pemSrcPath, "-----BEGIN CERTIFICATE-----\n", "utf-8");

    const importRes = host.importComposerFilesFromPaths(
      [pngSrcPath, mdSrcPath, envSrcPath, rsaSrcPath, pemSrcPath],
      "_unbound"
    );
    assert.equal(importRes.attachments.length, 2, "Only safe png + md should be imported");
    assert.equal(importRes.rejected.length, 3, ".env, id_rsa, and cert.pem must be blocked");
    assert.ok(
      importRes.rejected.every((r) => r.reason.includes("敏感密钥保护拦截")),
      "All secret files must be blocked by isBlockedSecretPath"
    );

    const unboundWsDir = path.join(tmpWs, "projects", "_unbound");
    const unboundAttachmentsDir = path.join(unboundWsDir, "attachments");
    const storedFiles = fs.readdirSync(unboundAttachmentsDir);
    assert.equal(storedFiles.length, 2);
    assert.ok(storedFiles.every((f) => !f.includes(".env") && !f.includes("id_rsa")));

    const [imgAtt, mdAtt] = importRes.attachments;
    assert.equal(imgAtt.kind, "image");
    assert.equal(imgAtt.name, "login-bug.png");
    assert.ok(imgAtt.previewDataUrl?.startsWith("data:image/png;base64,"));
    assert.ok(imgAtt.workspaceRelPath.startsWith("qa-workspace/attachments/"));
    assert.equal(mdAtt.kind, "file");
    assert.equal(mdAtt.name, "api-contract.md");

    // Verify clipboard paste import (anonymous screenshot + .env.local rejection)
    const pasteRes = host.importComposerFilesFromBytes(
      [
        { mimeType: "image/png", dataBase64: tinyPngBytes.toString("base64") },
        {
          name: ".env.local",
          mimeType: "text/plain",
          dataBase64: Buffer.from("API_KEY=leak").toString("base64"),
        },
      ],
      "_unbound"
    );
    assert.equal(pasteRes.attachments.length, 1);
    assert.equal(pasteRes.attachments[0].kind, "image");
    assert.equal(pasteRes.rejected.length, 1);
    assert.ok(pasteRes.rejected[0].reason.includes("敏感密钥保护拦截"));

    // Verify traversal outside `attachments/` is blocked on prompt resolution
    assert.throws(
      () =>
        resolvePromptAttachments(
          [
            {
              ...mdAtt,
              workspaceRelPath: "qa-workspace/../projects.json",
            },
          ],
          unboundWsDir,
          true
        ),
      /安全拦截/
    );

    // Vision vs text-only modality resolution
    const visionResolved = resolvePromptAttachments([imgAtt, mdAtt], unboundWsDir, true);
    assert.equal(visionResolved.images.length, 1);
    assert.equal(visionResolved.trailerLines.length, 2);
    const textOnlyResolved = resolvePromptAttachments([imgAtt, mdAtt], unboundWsDir, false);
    assert.equal(textOnlyResolved.images.length, 0);
    assert.equal(textOnlyResolved.trailerLines.length, 2);

    // Transcript projection: restore image thumbnail + file pill and strip trailing markers cleanly
    const attachSm = SessionManager.inMemory(unboundWsDir);
    attachSm.appendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: [
            `<skill name="e2e-testing" location="/mock/SKILL.md">\n# E2E\n</skill>`,
            "",
            "请排查登录按钮点击无响应问题",
            "",
            ...visionResolved.trailerLines,
            "[Image: original 2560x1440 resized to 1280x720]",
          ].join("\n"),
        },
        ...visionResolved.images,
      ],
      timestamp: Date.now(),
    } as never);
    // Second turn: text-only model fallback (no inline ImageContent block, restored from attachments/ disk)
    attachSm.appendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: `请结合所附文件/截图进行分析与测试。\n\n${textOnlyResolved.trailerLines.join("\n")}`,
        },
      ],
      timestamp: Date.now() + 10,
    } as never);

    const projectedAttachMsgs = projectSessionTranscript(
      attachSm,
      [],
      unboundWsDir,
      path.join(unboundWsDir, "reports"),
      false,
      unboundWsDir
    );
    assert.equal(projectedAttachMsgs.length, 2);
    assert.equal(projectedAttachMsgs[0].text, "/e2e-testing 请排查登录按钮点击无响应问题");
    assert.equal(projectedAttachMsgs[0].attachments?.length, 2);
    assert.equal(projectedAttachMsgs[0].attachments?.[0].kind, "image");
    assert.equal(projectedAttachMsgs[0].attachments?.[0].name, "login-bug.png");
    assert.ok(
      projectedAttachMsgs[0].attachments?.[0].previewDataUrl?.startsWith("data:image/png;base64,")
    );
    assert.equal(projectedAttachMsgs[0].attachments?.[1].kind, "file");
    assert.equal(projectedAttachMsgs[0].attachments?.[1].name, "api-contract.md");

    // Verify disk fallback also restores previewDataUrl for non-vision model user turns
    assert.equal(projectedAttachMsgs[1].text, "请结合所附文件/截图进行分析与测试。");
    assert.equal(projectedAttachMsgs[1].attachments?.length, 2);
    assert.ok(
      projectedAttachMsgs[1].attachments?.[0].previewDataUrl?.startsWith("data:image/png;base64,")
    );

    // 7. QueuedPrompts state machine: enqueue (promoted prefix invariant), reorder, edit-retract, and remove
    const qPromoted = await host.enqueueQueuedPrompt({
      text: "优先插话项",
      rawInputText: "优先插话项",
      promoted: true,
    });
    const q1 = await host.enqueueQueuedPrompt({
      text: "/api-testing 检查订单幂等性",
      rawInputText: "检查订单幂等性",
      selectedSkill: "api-testing",
      attachments: [mdAtt],
    });
    const q2 = await host.enqueueQueuedPrompt({
      text: "补充验证空参数 400 响应",
      rawInputText: "补充验证空参数 400 响应",
    });
    const q3 = await host.enqueueQueuedPrompt({
      text: "/test-report 汇总结果",
    });

    const viewWithQueue = await host.ensureActiveSessionView(null);
    assert.deepEqual(
      viewWithQueue.queuedPrompts.map((q) => q.id),
      [qPromoted.id, q1.id, q2.id, q3.id],
      "Normal items must be queued strictly after promoted items"
    );
    // Implicit skill parsing check on q3
    assert.equal(q3.selectedSkill, "test-report");
    assert.equal(q3.rawInputText, "汇总结果");

    // Reorder: q2 move up -> [qPromoted, q2, q1, q3]
    const upRes = await host.reorderQueuedPrompt(q2.id, "up");
    assert.equal(upRes.ok, true);
    assert.deepEqual(
      upRes.view?.queuedPrompts.map((q) => q.id),
      [qPromoted.id, q2.id, q1.id, q3.id]
    );

    // Boundary check: q2 cannot move above promoted item `qPromoted`
    const blockedAbovePromoted = await host.reorderQueuedPrompt(q2.id, "up");
    assert.equal(blockedAbovePromoted.ok, true);
    assert.deepEqual(
      blockedAbovePromoted.view?.queuedPrompts.map((q) => q.id),
      [qPromoted.id, q2.id, q1.id, q3.id]
    );

    // Promoted item itself cannot be reordered
    const promotedReorderRes = await host.reorderQueuedPrompt(qPromoted.id, "down");
    assert.equal(promotedReorderRes.ok, false);

    // Move q2 down -> [qPromoted, q1, q2, q3]
    const downRes = await host.reorderQueuedPrompt(q2.id, "down");
    assert.equal(downRes.ok, true);
    assert.deepEqual(
      downRes.view?.queuedPrompts.map((q) => q.id),
      [qPromoted.id, q1.id, q2.id, q3.id]
    );

    // Atomic edit-retract on q1 -> removes from queue and returns full draft + attachments
    const editRes = await host.editQueuedPrompt(q1.id);
    assert.equal(editRes.ok, true);
    assert.equal(editRes.draft?.rawInputText, "检查订单幂等性");
    assert.equal(editRes.draft?.selectedSkill, "api-testing");
    assert.equal(editRes.draft?.attachments?.length, 1);
    assert.equal(editRes.draft?.attachments?.[0].name, "api-contract.md");
    assert.deepEqual(
      editRes.view?.queuedPrompts.map((q) => q.id),
      [qPromoted.id, q2.id, q3.id]
    );

    // Remove q2 and clean up remaining test queue items
    const rmRes = await host.removeQueuedPrompt(q2.id);
    assert.equal(rmRes.ok, true);
    assert.deepEqual(
      rmRes.view?.queuedPrompts.map((q) => q.id),
      [qPromoted.id, q3.id]
    );
    await host.removeQueuedPrompt(qPromoted.id);
    await host.removeQueuedPrompt(q3.id);

    // 8. Extracted `buildQaAppendPrompt` + `projectSessionTranscript` cases/ & reports/ alias projection
    const unboundPrompt = buildQaAppendPrompt(null, unboundWsDir);
    assert.ok(unboundPrompt.includes(BRAND_CONFIG.productName));
    assert.ok(unboundPrompt.includes("尚未绑定被测项目目录"));

    const extSutDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-ext-sut-"));
    try {
      // Create a stale `qa-workspace` folder inside the external SUT to ensure alias projection never hits it
      fs.mkdirSync(path.join(extSutDir, "qa-workspace", "cases"), { recursive: true });
      fs.mkdirSync(path.join(extSutDir, "qa-workspace", "demo-shop", "reports"), { recursive: true });

      const demoDirs = store.ensureProjectWorkspaceDirs("demo-shop");
      const boundPrompt = buildQaAppendPrompt(
        {
          id: "proj-demo",
          name: "Demo Shop",
          slug: "demo-shop",
          rootDir: extSutDir,
          frontendUrl: "http://127.0.0.1:5173",
          apiBaseUrl: "http://127.0.0.1:3000",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        demoDirs.projectWorkspaceDir
      );
      assert.ok(boundPrompt.includes(demoDirs.casesDir), "Prompt must expose writable casesDir");
      assert.ok(boundPrompt.includes("TC-UI-xxx"));
      assert.ok(boundPrompt.includes("FAIL_PRODUCT"));
      assert.ok(boundPrompt.includes("ERR_CONNECTION_REFUSED"));

      const docSm = SessionManager.inMemory(extSutDir);
      docSm.appendMessage({
        role: "user",
        content: "请落盘测试用例清单与测试报告",
        timestamp: Date.now(),
      } as never);
      docSm.appendMessage({
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "tc-doc-cases",
            name: "write",
            arguments: { path: "qa-workspace/cases/test-cases.md", content: "# Cases" },
          },
          {
            type: "toolCall",
            id: "tc-doc-report",
            name: "edit",
            arguments: {
              path: "qa-workspace/demo-shop/reports/latest-report.md",
              edits: [],
            },
          },
        ],
        api: "openai-completions",
        provider: "openai",
        model: "gpt-4o",
        usage: zeroUsage,
        stopReason: "toolUse",
        timestamp: Date.now() + 5,
      } as never);
      docSm.appendMessage({
        role: "toolResult",
        toolCallId: "tc-doc-cases",
        toolName: "write",
        content: [{ type: "text", text: "Wrote test-cases.md" }],
        isError: false,
        durationMs: 8,
        timestamp: Date.now() + 10,
      } as never);
      docSm.appendMessage({
        role: "toolResult",
        toolCallId: "tc-doc-report",
        toolName: "edit",
        content: [{ type: "text", text: "Edited latest-report.md" }],
        isError: false,
        durationMs: 9,
        timestamp: Date.now() + 15,
      } as never);

      const projectedDocMsgs = projectSessionTranscript(
        docSm,
        [],
        extSutDir,
        demoDirs.reportsDir,
        false,
        demoDirs.projectWorkspaceDir
      );
      assert.equal(projectedDocMsgs.length, 2);
      const docToolCards = projectedDocMsgs[1].toolCards ?? [];
      assert.equal(docToolCards.length, 2);
      assert.equal(
        docToolCards[0].reportFilePath,
        path.join(demoDirs.casesDir, "test-cases.md"),
        "qa-workspace/cases/test-cases.md must project canonical casesDir reportFilePath"
      );
      assert.equal(docToolCards[0].summary, "qa-workspace/cases/test-cases.md");
      assert.equal(
        docToolCards[1].reportFilePath,
        path.join(demoDirs.reportsDir, "latest-report.md"),
        "qa-workspace/<slug>/reports/latest-report.md must project canonical reportsDir reportFilePath"
      );
      assert.equal(docToolCards[1].summary, "qa-workspace/reports/latest-report.md");

      // 9. Verify dual-category listing (`reports` vs `cases`), controlled local screenshot read, and standalone Base64 HTML export
      const savedDemoProj = store.upsertProject({
        name: "Demo Shop",
        rootDir: extSutDir,
        frontendUrl: "http://127.0.0.1:5173",
        apiBaseUrl: "http://127.0.0.1:3000",
      }).project;
      const realDemoDirs = store.ensureProjectWorkspaceDirs(savedDemoProj.slug);

      const artifactsDir = path.join(realDemoDirs.evidenceDir, "mcp-artifacts");
      const authDir = path.join(realDemoDirs.evidenceDir, "auth");
      fs.mkdirSync(artifactsDir, { recursive: true });
      fs.mkdirSync(authDir, { recursive: true });

      const shotPath = path.join(artifactsDir, "shot.png");
      fs.writeFileSync(shotPath, tinyPngBytes);
      fs.writeFileSync(
        path.join(authDir, "storageState.json"),
        JSON.stringify({ cookies: [{ name: "sid", value: "SUPER_COOKIE_SECRET_999" }] }),
        "utf-8"
      );

      const reportFile = path.join(realDemoDirs.reportsDir, "latest-report.md");
      const casesFile = path.join(realDemoDirs.casesDir, "test-cases.md");

      const richReportMd = [
        "# Demo Shop 测试报告 <script>alert('xss')</script>",
        "",
        "| 用例编号 | 场景 | 状态与归因 |",
        "| :--- | :---: | ---: |",
        "| `TC-UI-001` | 超库存提交报错 | `FAIL_PRODUCT` |",
        "",
        "```ts",
        "const row = 1 < 2 && 3 > 1;",
        "```",
        "",
        "### 缺陷现场与边界拦截校验",
        "- 合法截图：![现场截图](../evidence/mcp-artifacts/shot.png)",
        "- 越界图片：![越界](../../../../etc/passwd)",
        "- 敏感路径：![敏感](../evidence/auth/storageState.json)",
        "- 危险链接：[点我执行](javascript:alert(1))",
      ].join("\n");

      const richCasesMd = [
        "# Demo Shop 测试用例清单",
        "",
        "| 模块 | 关联用例编号 |",
        "| :--- | :--- |",
        "| 结算模块 | `TC-UI-001` |",
        "",
        "参考截图：![登录流截图](../evidence/mcp-artifacts/shot.png)",
      ].join("\n");

      fs.writeFileSync(reportFile, richReportMd, "utf-8");
      fs.writeFileSync(casesFile, richCasesMd, "utf-8");

      const listedReports = host.listProjectReports(savedDemoProj.id, "reports");
      const listedCases = host.listProjectReports(savedDemoProj.id, "cases");
      assert.equal(listedReports.length, 1);
      assert.equal(listedReports[0].name, "latest-report.md");
      assert.equal(listedCases.length, 1);
      assert.equal(listedCases[0].name, "test-cases.md");

      const loadedCases = host.readReportContent(listedCases[0].filePath);
      assert.ok(loadedCases.content.includes("TC-UI-001"));
      assert.throws(
        () => host.readReportContent(path.join(authDir, "storageState.json")),
        /敏感密钥保护拦截/
      );

      const reportOwner = resolveWorkspaceDocOwner(reportFile, store.qaWorkspaceRoot);
      assert.equal(reportOwner.docKind, "reports");
      const casesOwner = resolveWorkspaceDocOwner(casesFile, store.qaWorkspaceRoot);
      assert.equal(casesOwner.docKind, "cases");

      const validImg = readWorkspaceImageAsDataUrl(
        "../evidence/mcp-artifacts/shot.png",
        reportOwner.resolvedDocPath,
        reportOwner.projectWorkspaceDir
      );
      assert.equal(validImg.ok, true);
      assert.equal(validImg.dataUrl, `data:image/png;base64,${tinyPngBytes.toString("base64")}`);

      const validFileUrlImg = readWorkspaceImageAsDataUrl(
        pathToFileURL(shotPath).href,
        reportOwner.resolvedDocPath,
        reportOwner.projectWorkspaceDir
      );
      assert.equal(
        validFileUrlImg.ok,
        true,
        "Workspace file:// image URL inside evidence/ must be allowed"
      );
      assert.equal(
        validFileUrlImg.dataUrl,
        `data:image/png;base64,${tinyPngBytes.toString("base64")}`
      );

      const blockedOutsideFileUrlImg = readWorkspaceImageAsDataUrl(
        "file:///etc/passwd",
        reportOwner.resolvedDocPath,
        reportOwner.projectWorkspaceDir
      );
      assert.equal(
        blockedOutsideFileUrlImg.ok,
        false,
        "Outside file:///etc/passwd URL must still be blocked"
      );

      const blockedTraversalImg = readWorkspaceImageAsDataUrl(
        "../../../../etc/passwd",
        reportOwner.resolvedDocPath,
        reportOwner.projectWorkspaceDir
      );
      assert.equal(blockedTraversalImg.ok, false);

      const blockedSecretImg = readWorkspaceImageAsDataUrl(
        "../evidence/auth/storageState.json",
        reportOwner.resolvedDocPath,
        reportOwner.projectWorkspaceDir
      );
      assert.equal(blockedSecretImg.ok, false);

      const blockedCrossProjImg = readWorkspaceImageAsDataUrl(
        `../../_unbound/attachments/${imgAtt.workspaceRelPath.replace("qa-workspace/attachments/", "")}`,
        reportOwner.resolvedDocPath,
        reportOwner.projectWorkspaceDir
      );
      assert.equal(blockedCrossProjImg.ok, false, "Must block reading another project's image");

      const exportedReportHtml = renderMarkdownDocumentToStandaloneHtml({
        title: "latest-report",
        markdown: richReportMd,
        markdownFilePath: reportOwner.resolvedDocPath,
        projectWorkspaceDir: reportOwner.projectWorkspaceDir,
        docKind: reportOwner.docKind,
      });
      assert.ok(exportedReportHtml.includes(`${BRAND_CONFIG.productName} 测试报告`));
      assert.ok(exportedReportHtml.includes(`由 ${BRAND_CONFIG.productName} 导出`));
      assert.ok(exportedReportHtml.includes("<table>"));
      assert.ok(exportedReportHtml.includes("<code>TC-UI-001</code>"));
      assert.ok(
        exportedReportHtml.includes(
          `src="data:image/png;base64,${tinyPngBytes.toString("base64")}"`
        ),
        "Standalone HTML must embed valid evidence PNG as Base64 Data URI"
      );
      assert.ok(
        exportedReportHtml.includes("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;"),
        "Raw HTML script tags in Markdown must be escaped"
      );
      assert.ok(
        !exportedReportHtml.includes('href="javascript:'),
        "javascript: links must be stripped"
      );
      assert.ok(
        !exportedReportHtml.includes("SUPER_COOKIE_SECRET_999"),
        "storageState.json secret must never leak into exported HTML"
      );
      assert.ok(exportedReportHtml.includes("路径越界拦截"));
      assert.ok(exportedReportHtml.includes("敏感路径已拦截"));

      const exportedCasesHtml = renderMarkdownDocumentToStandaloneHtml({
        title: "test-cases",
        markdown: richCasesMd,
        markdownFilePath: casesOwner.resolvedDocPath,
        projectWorkspaceDir: casesOwner.projectWorkspaceDir,
      });
      assert.ok(exportedCasesHtml.includes(`${BRAND_CONFIG.productName} 测试用例清单`));
      assert.ok(
        exportedCasesHtml.includes(
          `src="data:image/png;base64,${tinyPngBytes.toString("base64")}"`
        )
      );

      // 11. Verify multi-step tail `entryId` projection (`id === "step-1"`, `entryId === "step-2"`)
      //     AND side-effect-free `forkSessionFromEntry` exact truncation without polluting source session
      const baseTs = Date.now();
      const sourceForkFile = path.join(
        realDemoDirs.sessionsDir,
        "2026-11-22T12-00-00-000Z_sess-fork-origin.jsonl"
      );
      const forkFixtureLines = [
        JSON.stringify({
          type: "session",
          version: 3,
          id: "sess-fork-origin",
          timestamp: new Date(baseTs).toISOString(),
          cwd: extSutDir,
        }),
        JSON.stringify({
          type: "message",
          id: "user-1",
          parentId: null,
          timestamp: new Date(baseTs + 10).toISOString(),
          message: {
            role: "user",
            content: [{ type: "text", text: "第一轮：请核查订单创建接口契约" }],
            timestamp: baseTs + 10,
          },
        }),
        JSON.stringify({
          type: "message",
          id: "step-1",
          parentId: "user-1",
          timestamp: new Date(baseTs + 20).toISOString(),
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "准备读取 api.md" },
              { type: "text", text: "正在读取接口契约文档：" },
              {
                type: "toolCall",
                id: "tc-fork-read",
                name: "read",
                arguments: { path: "docs/api.md" },
              },
            ],
            api: "openai-completions",
            provider: "openai",
            model: "gpt-4o",
            usage: zeroUsage,
            stopReason: "toolUse",
            timestamp: baseTs + 20,
          },
        }),
        JSON.stringify({
          type: "message",
          id: "tool-res-1",
          parentId: "step-1",
          timestamp: new Date(baseTs + 30).toISOString(),
          message: {
            role: "toolResult",
            toolCallId: "tc-fork-read",
            toolName: "read",
            content: [{ type: "text", text: "POST /api/orders -> 201 Created" }],
            isError: false,
            durationMs: 12,
            timestamp: baseTs + 30,
          },
        }),
        JSON.stringify({
          type: "message",
          id: "step-2",
          parentId: "tool-res-1",
          timestamp: new Date(baseTs + 40).toISOString(),
          message: {
            role: "assistant",
            content: [
              { type: "text", text: "第一轮最终结论：订单创建成功应返回 201 Created。" },
            ],
            api: "openai-completions",
            provider: "openai",
            model: "gpt-4o",
            usage: zeroUsage,
            stopReason: "stop",
            timestamp: baseTs + 40,
          },
        }),
        JSON.stringify({
          type: "message",
          id: "user-2",
          parentId: "step-2",
          timestamp: new Date(baseTs + 50).toISOString(),
          message: {
            role: "user",
            content: [{ type: "text", text: "第二轮：继续检查取消订单幂等性" }],
            timestamp: baseTs + 50,
          },
        }),
        JSON.stringify({
          type: "message",
          id: "step-3",
          parentId: "user-2",
          timestamp: new Date(baseTs + 60).toISOString(),
          message: {
            role: "assistant",
            content: [
              { type: "text", text: "第二轮回答：重复取消同一订单应保持幂等不报错。" },
            ],
            api: "openai-completions",
            provider: "openai",
            model: "gpt-4o",
            usage: zeroUsage,
            stopReason: "stop",
            timestamp: baseTs + 60,
          },
        }),
      ];
      fs.writeFileSync(sourceForkFile, `${forkFixtureLines.join("\n")}\n`, "utf-8");
      store.setCustomSessionTitle(sourceForkFile, "订单契约核验");

      const originView = await host.switchToSession(savedDemoProj.id, sourceForkFile);
      const sourceRawBeforeFork = fs.readFileSync(sourceForkFile, "utf-8");
      assert.equal(originView.messages.length, 4, "Origin session must project 2 full Q&A turns");
      assert.equal(
        originView.messages[1].id,
        "step-1",
        "Aggregated multi-step assistant turn must preserve first sub-step id ('step-1') for stable React key"
      );
      assert.equal(
        originView.messages[1].entryId,
        "step-2",
        "Aggregated multi-step assistant turn must advance entryId to tail sub-step ('step-2')"
      );
      assert.equal(originView.messages[1].toolCards?.length, 1);
      assert.ok(originView.messages[1].text.includes("第一轮最终结论"));

      const forkRes = await host.forkSessionFromEntry(
        savedDemoProj.id,
        sourceForkFile,
        originView.messages[1].entryId!
      );
      assert.notEqual(
        path.resolve(forkRes.activeView.sessionFile),
        path.resolve(sourceForkFile),
        "Forked session must write to a distinct .jsonl file"
      );
      assert.equal(
        forkRes.activeView.title,
        "⑂ 订单契约核验",
        "Forked session title must carry '⑂ ' prefix"
      );
      assert.equal(
        forkRes.activeView.messages.length,
        2,
        "Forked session at Turn 1 tail must contain ONLY Turn 1 user + Turn 1 assistant"
      );
      assert.equal(forkRes.activeView.messages[0].text, "第一轮：请核查订单创建接口契约");
      assert.equal(forkRes.activeView.messages[1].toolCards?.length, 1);
      assert.ok(forkRes.activeView.messages[1].text.includes("第一轮最终结论"));
      assert.equal(
        forkRes.activeView.messages.some((m) => m.text.includes("第二轮")),
        false,
        "Forked session must NOT include Turn 2 messages"
      );

      // Switch back to source session and verify 100% zero pollution in both live cache & disk .jsonl
      const originAfterFork = await host.switchToSession(savedDemoProj.id, sourceForkFile);
      assert.equal(
        path.resolve(originAfterFork.sessionFile),
        path.resolve(sourceForkFile)
      );
      assert.equal(
        originAfterFork.messages.length,
        4,
        "Source session must still retain both Turn 1 and Turn 2 completely untouched"
      );
      assert.ok(originAfterFork.messages[3].text.includes("第二轮回答"));
      assert.equal(
        fs.readFileSync(sourceForkFile, "utf-8"),
        sourceRawBeforeFork,
        "Source session .jsonl bytes on disk must remain 100% identical after fork"
      );

      // 10. Verify safe project unbind (`disposeProjectSessions` + `deleteProject`) never touches disk SUT files
      const unbindSutDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-safe-unbind-sut-"));
      try {
        const sutSrcDir = path.join(unbindSutDir, "src");
        fs.mkdirSync(sutSrcDir, { recursive: true });
        const sutCodeFile = path.join(sutSrcDir, "server.ts");
        const sutReadmeFile = path.join(unbindSutDir, "README.md");
        const originalCodeContent = 'export const health = () => ({ status: "ok" });\n';
        const originalReadmeContent = "# Unbind Safety Target\n100% read-only on disk.\n";
        fs.writeFileSync(sutCodeFile, originalCodeContent, "utf-8");
        fs.writeFileSync(sutReadmeFile, originalReadmeContent, "utf-8");

        const boundToUnbind = store.upsertProject({
          name: "Safe Unbind Service",
          rootDir: unbindSutDir,
          frontendUrl: "http://127.0.0.1:4173",
          apiBaseUrl: "http://127.0.0.1:4000",
        }).project;

        const sessBeforeUnbind = await host.createNewSession(boundToUnbind.id);
        assert.equal(sessBeforeUnbind.projectId, boundToUnbind.id);

        await host.disposeProjectSessions(boundToUnbind.id);
        const regAfterUnbind = store.deleteProject(boundToUnbind.id);

        assert.equal(
          regAfterUnbind.projects.some((p) => p.id === boundToUnbind.id),
          false,
          "deleteProject must remove unbound project from returned registry"
        );
        assert.equal(
          store.loadProjectsRegistry().projects.some((p) => p.id === boundToUnbind.id),
          false,
          "deleteProject must persist removal in projects.json"
        );
        assert.equal(
          fs.existsSync(unbindSutDir),
          true,
          "Unbinding a project must NEVER delete the SUT root directory"
        );
        assert.equal(
          fs.readFileSync(sutCodeFile, "utf-8"),
          originalCodeContent,
          "Unbinding a project must leave SUT source files 100% intact"
        );
        assert.equal(
          fs.readFileSync(sutReadmeFile, "utf-8"),
          originalReadmeContent,
          "Unbinding a project must leave SUT docs 100% intact"
        );
      } finally {
        fs.rmSync(unbindSutDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(extSutDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpAttachSrc, { recursive: true, force: true });
  }

  // 12. Verify sibling workspace model credential seeding (`seedModelCredentialsFromSiblingIfEmpty`)
  //     forces `BRAND_CONFIG.defaultTheme`, syncs `harness-settings.json` API keys into `auth.json`,
  //     and keeps `projects.json` 100% isolated.
  {
    const tmpSeedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-sibling-seed-"));
    try {
      const srcWsDir = path.join(tmpSeedRoot, "src-piscope-ws");
      const dstWsDir = path.join(tmpSeedRoot, "dst-wetest-ws");
      const mockSutDir = path.join(tmpSeedRoot, "mock-sut");
      fs.mkdirSync(mockSutDir, { recursive: true });

      const srcStore = new ConfigStore(srcWsDir);
      srcStore.upsertCustomProvider({
        providerId: "seed-custom-gw",
        displayName: "Seeded Custom Gateway",
        baseUrl: "https://api.seed-example.local/v1",
        apiKey: "sk-seed-only-in-settings-999",
        modelId: "seed-pro-model",
        api: "openai-completions",
        models: [
          {
            id: "seed-pro-model",
            name: "Seed Pro Model",
            contextWindow: 128000,
            maxTokens: 16384,
            reasoning: true,
          },
        ],
      });
      srcStore.saveTheme("dark");
      srcStore.upsertProject({
        name: "Source Only Bound Project",
        rootDir: mockSutDir,
        frontendUrl: "http://127.0.0.1:5173",
        apiBaseUrl: "http://127.0.0.1:8080",
      });

      // Remove `seed-custom-gw` from source `auth.json` while keeping its `apiKey` inside
      // `harness-settings.json` so we also verify `persistProviderApiKey` back-fill into dst `auth.json`.
      const srcAuthFile = srcStore.getAuthFilePath();
      fs.writeFileSync(
        srcAuthFile,
        JSON.stringify({ "legacy-auth-vendor": { type: "api_key", key: "sk-from-src-auth-111" } }, null, 2),
        "utf-8"
      );

      const dstStore = new ConfigStore(dstWsDir);
      dstStore.seedModelCredentialsFromSiblingIfEmpty(srcWsDir);

      const seededSettings = dstStore.loadSettings();
      assert.equal(
        seededSettings.theme,
        BRAND_CONFIG.defaultTheme,
        "Seeded workspace must enforce BRAND_CONFIG.defaultTheme rather than inheriting dark theme"
      );
      assert.equal(seededSettings.selectedProvider, "seed-custom-gw");
      assert.equal(seededSettings.selectedModelId, "seed-pro-model");
      const seededProvider = seededSettings.customProviders.find(
        (cp) => cp.providerId === "seed-custom-gw"
      );
      assert.ok(seededProvider, "Custom provider must be inherited into empty target workspace");
      assert.equal(seededProvider.apiKey, "sk-seed-only-in-settings-999");

      const dstAuthParsed = JSON.parse(
        fs.readFileSync(dstStore.getAuthFilePath(), "utf-8")
      ) as Record<string, { key?: string } | undefined>;
      assert.equal(
        dstAuthParsed["seed-custom-gw"]?.key,
        "sk-seed-only-in-settings-999",
        "persistProviderApiKey must sync customProviders apiKey into target agent-home/auth.json"
      );
      assert.equal(
        dstAuthParsed["legacy-auth-vendor"]?.key,
        "sk-from-src-auth-111",
        "Non-empty entries from source agent-home/auth.json must also merge into target auth.json"
      );

      assert.equal(
        dstStore.loadProjectsRegistry().projects.length,
        0,
        "Projects registry must NEVER be copied across sibling workspaces"
      );
    } finally {
      fs.rmSync(tmpSeedRoot, { recursive: true, force: true });
    }
  }

  console.log(
    `✅ verify-session-host: MetaCache + Delete + TreeRevisions(<1/2>) + ToolAbortRecovery + CrossStepMerge + AttachmentsIsolation + QueuedPromptsOps + QaExtension&DocProjection + DualCasesReports&Base64HtmlExport + Skills=[${skillNames.join(", ")}] + Models=${catalog.models.length} PASSED.`
  );

  await host.disposeAll();
} finally {
  fs.rmSync(tmpWs, { recursive: true, force: true });
  fs.rmSync(tmpExtPkg, { recursive: true, force: true });
}
