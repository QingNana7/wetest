import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { chromium } from "playwright";
import { ConfigStore } from "../src/main/config-store.js";
import {
  evaluateToolCallGuard,
  type GuardBoundaryContext,
} from "../src/main/guards/path-secret-guard.js";
import { PiSessionHost } from "../src/main/pi-session-host.js";
import {
  BrowserCdpHub,
  normalizeUrl,
} from "../src/main/services/browser-cdp-hub.js";
import { buildPlaywrightMcpServerConfig } from "../src/main/services/playwright-mcp-bridge.js";
import {
  detectAvailableShells,
  TerminalShellHub,
} from "../src/main/services/terminal-shell-hub.js";
import {
  hydrateGuiProcessPath,
  mergeEnvPathEntries,
  resolvePlaywrightMcpCliPath,
  resolveRepoRoot,
} from "../src/main/subprocess-env.js";
import {
  compactDisplayPath,
  projectSessionTranscript,
} from "../src/main/transcript-projector.js";
import { parseAnsiToSpans } from "../src/renderer/components/TerminalView.js";
import { detectDirectNavigableUrl } from "../src/renderer/components/WorkPanelLauncherView.js";
import type { BrowserAgentActionEvent, TerminalSessionState } from "../src/shared/ipc-types.js";
import {
  inferApiFromBaseUrl,
  normalizeProviderBaseUrl,
  pickRecommendedModels,
  PROVIDER_PRESETS,
} from "../src/shared/provider-presets.js";

async function findClosedLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-m2-verify-"));
  const sutDir = path.join(tmpRoot, "sample-web-sut");
  const sutDirB = path.join(tmpRoot, "second-service-sut");
  const outsideDir = path.join(tmpRoot, "outside-private");
  const wsRoot = path.join(tmpRoot, "qa-workspace");

  fs.mkdirSync(path.join(sutDir, "fixtures"), { recursive: true });
  fs.mkdirSync(sutDirB, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(sutDir, ".env"), "API_SECRET=never-upload\n");
  fs.writeFileSync(path.join(sutDir, ".env.example"), "API_SECRET=placeholder\n");
  fs.writeFileSync(path.join(sutDir, "fixtures", "upload.txt"), "hello-upload\n");
  fs.writeFileSync(path.join(outsideDir, "outside.txt"), "outside\n");

  let server: http.Server | null = null;
  let mockModelsServer: http.Server | null = null;
  let browserHub: BrowserCdpHub | null = null;
  let terminalHub: TerminalShellHub | null = null;
  let host: PiSessionHost | null = null;

  try {
    // -------------------------------------------------------------------------
    // 1. Verify normalizeUrl() protocol completion & non-http(s) blocking
    // -------------------------------------------------------------------------
    const u1 = normalizeUrl("localhost:3000");
    assert.equal(u1.ok, true);
    if (u1.ok) assert.equal(u1.url, "http://localhost:3000/");

    const u2 = normalizeUrl("127.0.0.1:5173/login?tab=1");
    assert.equal(u2.ok, true);
    if (u2.ok) assert.equal(u2.url, "http://127.0.0.1:5173/login?tab=1");

    const u3 = normalizeUrl("example.com/docs");
    assert.equal(u3.ok, true);
    if (u3.ok) assert.equal(u3.url, "https://example.com/docs");

    assert.equal(normalizeUrl("file:///etc/passwd").ok, false);
    assert.equal(normalizeUrl("javascript:alert(1)").ok, false);
    assert.equal(normalizeUrl("data:text/html,<h1>x</h1>").ok, false);
    assert.equal(normalizeUrl("chrome://settings").ok, false);

    // -------------------------------------------------------------------------
    // 2. Verify MCP Path & Secret Guard + qa-workspace Path Compaction
    // -------------------------------------------------------------------------
    const store = new ConfigStore(wsRoot);
    const { project } = store.upsertProject({
      name: "Sample Web SUT",
      rootDir: sutDir,
      frontendUrl: "",
      apiBaseUrl: "",
    });
    const dirs = store.ensureProjectWorkspaceDirs(project.slug);

    const { project: projectB } = store.upsertProject({
      name: "Second Service SUT",
      rootDir: sutDirB,
      frontendUrl: "",
      apiBaseUrl: "",
    });
    const dirsB = store.ensureProjectWorkspaceDirs(projectB.slug);
    store.setActiveProject(project.id);

    assert.equal(
      compactDisplayPath(
        path.join(dirs.suitesDir, "checkout.spec.ts"),
        sutDir,
        dirs.projectWorkspaceDir
      ),
      "qa-workspace/suites/checkout.spec.ts"
    );
    assert.equal(
      compactDisplayPath(
        path.join(dirs.evidenceDir, "mcp-artifacts"),
        sutDir,
        dirs.projectWorkspaceDir
      ),
      "qa-workspace/evidence/mcp-artifacts"
    );

    // Verify non-empty session unpersisted tail message projection (`liveMessages`)
    const followUpSm = SessionManager.inMemory(sutDir);
    followUpSm.appendMessage({
      role: "user",
      content: [{ type: "text", text: "第一轮提问" }],
      timestamp: Date.now() - 2000,
    } as never);
    followUpSm.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "第一轮回答" }],
      api: "openai-completions",
      provider: "openai",
      model: "gpt-4o",
      usage: {
        input: 5,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 10,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now() - 1000,
    } as never);

    const persistedContextMsgs = followUpSm.buildSessionProjection().messages;
    const unpersistedFollowUp = {
      role: "user" as const,
      content: [{ type: "text" as const, text: "/skill:e2e-testing 第二轮追问立即上屏" }],
      timestamp: Date.now(),
    };
    const projectedFollowUp = projectSessionTranscript(
      followUpSm,
      [...persistedContextMsgs, unpersistedFollowUp as never],
      sutDir,
      dirs.reportsDir,
      true,
      dirs.projectWorkspaceDir
    );
    assert.equal(
      projectedFollowUp.length,
      3,
      "Non-empty session must immediately project unpersisted tail user message from liveMessages"
    );
    assert.equal(projectedFollowUp[2].role, "user");
    assert.equal(projectedFollowUp[2].text, "/e2e-testing 第二轮追问立即上屏");

    const guardCtx: GuardBoundaryContext = {
      sessionCwd: sutDir,
      targetRootDir: sutDir,
      projectWorkspaceDir: dirs.projectWorkspaceDir,
      skillDirs: [],
    };

    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_run_code_unsafe",
        { code: "() => {}" },
        guardCtx
      ).allowed,
      false
    );
    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_navigate",
        { url: "file:///etc/passwd" },
        guardCtx
      ).allowed,
      false
    );
    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_file_upload",
        { paths: [path.join(sutDir, ".env")] },
        guardCtx
      ).allowed,
      false
    );
    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_file_upload",
        { paths: [path.join(outsideDir, "outside.txt")] },
        guardCtx
      ).allowed,
      false
    );
    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_file_upload",
        { paths: ["fixtures/upload.txt"] },
        guardCtx
      ).allowed,
      true
    );
    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_take_screenshot",
        { filename: path.join(sutDir, "shot.png") },
        guardCtx
      ).allowed,
      false
    );
    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_take_screenshot",
        { filename: path.join(dirs.evidenceDir, "tamper.png") },
        guardCtx
      ).allowed,
      false
    );
    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_take_screenshot",
        { filename: "reports/ui-proof.png" },
        guardCtx
      ).allowed,
      true
    );

    // -------------------------------------------------------------------------
    // 3. Verify Per-Project Terminal Pool, Ring-Buffer Replay, FORCE_COLOR=1,
    //    GUI Login PATH Hydration, Unix `-l` Login Flag & `asarUnpack`
    // -------------------------------------------------------------------------
    assert.equal(
      mergeEnvPathEntries(
        ["/opt/homebrew/bin:/usr/local/bin", " /opt/homebrew/bin ", "/Opt/Custom", "bad\ndir"],
        ["/usr/bin:/bin", "/usr/local/bin", "/opt/custom", ""],
        "darwin"
      ),
      "/opt/homebrew/bin:/usr/local/bin:/Opt/Custom:/usr/bin:/bin:/opt/custom",
      "POSIX mergeEnvPathEntries must preserve primary priority, strip blank/newline items, and dedupe case-sensitively"
    );
    assert.equal(
      mergeEnvPathEntries(
        ["C:\\Program Files\\nodejs;C:\\Git\\cmd"],
        ["c:\\program files\\nodejs", "C:\\Windows\\System32", "bad\r\nentry"],
        "win32"
      ),
      "C:\\Program Files\\nodejs;C:\\Git\\cmd;C:\\Windows\\System32",
      "win32 mergeEnvPathEntries must preserve primary priority and dedupe case-insensitively"
    );

    if (process.platform !== "win32") {
      const originalPathEnv = process.env.PATH;
      try {
        process.env.PATH = "/usr/bin:/bin";
        const hydratedPath = hydrateGuiProcessPath({ forceRefresh: true });
        assert.equal(process.env.PATH, hydratedPath);
        const hydratedSegments = hydratedPath.split(":").filter(Boolean);
        assert.ok(
          hydratedSegments.length > 2,
          `hydrateGuiProcessPath must expand Finder minimal PATH beyond 2 entries, got: ${hydratedPath}`
        );
        if (fs.existsSync("/opt/homebrew/bin")) {
          assert.ok(hydratedSegments.includes("/opt/homebrew/bin"));
        }
        if (fs.existsSync("/usr/local/bin")) {
          assert.ok(hydratedSegments.includes("/usr/local/bin"));
        }
        // Cached fast-path check without forceRefresh
        assert.equal(hydrateGuiProcessPath(), hydratedPath);
      } finally {
        if (originalPathEnv !== undefined) {
          process.env.PATH = mergeEnvPathEntries(
            [originalPathEnv],
            process.env.PATH ? [process.env.PATH] : [],
            process.platform
          );
        }
      }
    }

    const darwinShells = detectAvailableShells("darwin");
    for (const shOpt of darwinShells) {
      const exeBase = path.basename(shOpt.executable).toLowerCase();
      if (exeBase === "zsh" || exeBase === "bash") {
        assert.deepEqual(
          shOpt.args,
          ["-l"],
          `Unix ${exeBase} shell (${shOpt.id}) must pass ["-l"] login flag`
        );
      } else if (exeBase === "sh") {
        assert.deepEqual(shOpt.args, [], "POSIX sh fallback must keep empty args []");
      }
    }

    const pkgJsonRaw = JSON.parse(
      fs.readFileSync(path.join(resolveRepoRoot(), "package.json"), "utf8")
    ) as { build?: { asarUnpack?: string[] } };
    assert.ok(
      Array.isArray(pkgJsonRaw.build?.asarUnpack) &&
        pkgJsonRaw.build!.asarUnpack!.includes("node_modules/**"),
      'package.json build.asarUnpack must include "node_modules/**" for full transitive runtime safety'
    );

    const shells = detectAvailableShells();
    assert.ok(shells.length >= 1, "Must detect at least one available system shell");

    const ansiSpans = parseAnsiToSpans("\x1b[1m\x1b[32mPASS\x1b[0m \x1b[31mFAIL\x1b[0m");
    assert.equal(ansiSpans[0]?.fgVar, "var(--ds-ansi-green)");
    assert.equal(ansiSpans[0]?.bold, true);
    assert.equal(ansiSpans[2]?.fgVar, "var(--ds-ansi-red)");

    const mcpCliPath = resolvePlaywrightMcpCliPath();
    assert.ok(fs.existsSync(mcpCliPath), `@playwright/mcp cli.js must exist: ${mcpCliPath}`);
    const mcpCfg = buildPlaywrightMcpServerConfig({
      cdpEndpoint: "http://127.0.0.1:9222",
      projectWorkspaceDir: dirs.projectWorkspaceDir,
    });
    assert.deepEqual(mcpCfg.env, { ELECTRON_RUN_AS_NODE: "1" });
    assert.equal(mcpCfg.exposure, "direct");
    assert.equal(mcpCfg.toolExposure.browser_run_code_unsafe, "hidden");

    assert.equal(detectDirectNavigableUrl("http://localhost:5173"), "http://localhost:5173");
    assert.equal(detectDirectNavigableUrl("localhost:3000/login"), "localhost:3000/login");
    assert.equal(detectDirectNavigableUrl("127.0.0.1:8080/api"), "127.0.0.1:8080/api");
    assert.equal(detectDirectNavigableUrl("dev.internal:9000"), "dev.internal:9000");
    assert.equal(detectDirectNavigableUrl("订单结算测试报告.md"), null);
    assert.equal(detectDirectNavigableUrl("TC-UI-001"), null);

    const termChunksByProj: Record<string, string[]> = {};
    const termChunksByCompKey: Record<string, string[]> = {};
    const emittedStates: TerminalSessionState[] = [];
    terminalHub = new TerminalShellHub(sutDir, {
      onStateChanged: (st) => {
        emittedStates.push(st);
      },
      onOutput: (chunk) => {
        termChunksByProj[chunk.projectId] ??= [];
        termChunksByProj[chunk.projectId].push(chunk.data);
        const compKey = `${chunk.projectId}::${chunk.terminalId}`;
        termChunksByCompKey[compKey] ??= [];
        termChunksByCompKey[compKey].push(chunk.data);
      },
    });
    terminalHub.configureProjectCwd(project.id, sutDir);
    terminalHub.configureProjectCwd(projectB.id, sutDirB);

    // Initially, `list()` returns `[]` without blindly pre-spawning idle processes
    assert.deepEqual(
      terminalHub.list(project.id),
      [],
      "list(projectId) must return [] before any terminal instance is created"
    );

    const termStateA = await terminalHub.start({ projectId: project.id, cwd: sutDir });
    const termStateB = await terminalHub.start({ projectId: projectB.id, cwd: sutDirB });
    assert.equal(termStateA.running, true);
    assert.equal(termStateB.running, true);
    assert.notEqual(termStateA.pid, termStateB.pid, "Each project must own an isolated shell PID");
    assert.equal(path.resolve(termStateA.cwd), path.resolve(sutDir));
    assert.equal(path.resolve(termStateB.cwd), path.resolve(sutDirB));

    // Newly started idle shells must report `hasActiveSubprocess() === false` once shell login profile settles
    const deadlineIdleInit = Date.now() + 2000;
    while (Date.now() < deadlineIdleInit && terminalHub.hasActiveSubprocess()) {
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(
      terminalHub.hasActiveSubprocess(),
      false,
      "Newly started idle shells must report hasActiveSubprocess() === false"
    );
    assert.equal(terminalHub.getActiveSubprocessCount(), 0);

    await terminalHub.write({
      projectId: project.id,
      data: 'echo "PROJ_A_MARKER=1 FORCE_COLOR_IS=$FORCE_COLOR"\n',
    });
    await terminalHub.write({
      projectId: projectB.id,
      data: 'echo "PROJ_B_MARKER=1"\n',
    });

    const deadlineTerm = Date.now() + 4500;
    while (
      Date.now() < deadlineTerm &&
      (!(termChunksByProj[project.id]?.join("") ?? "").includes("FORCE_COLOR_IS=1") ||
        !(termChunksByProj[projectB.id]?.join("") ?? "").includes("PROJ_B_MARKER=1"))
    ) {
      await new Promise((r) => setTimeout(r, 60));
    }

    const replayTextA = terminalHub
      .getState(project.id)
      .bufferedOutput.map((c) => c.data)
      .join("");
    const replayTextB = terminalHub
      .getState(projectB.id)
      .bufferedOutput.map((c) => c.data)
      .join("");

    assert.ok(replayTextA.includes("FORCE_COLOR_IS=1"));
    assert.ok(!replayTextA.includes("PROJ_B_MARKER=1"));
    assert.ok(replayTextB.includes("PROJ_B_MARKER=1"));
    assert.ok(!replayTextB.includes("PROJ_A_MARKER=1"));

    // Verify real child subprocess detection (`node -e "setTimeout(()=>{}, 15000)"`) + interrupt / stop recovery
    await terminalHub.write({
      projectId: project.id,
      data: 'node -e "setTimeout(()=>{}, 15000)"\n',
    });
    const deadlineSubprocUp = Date.now() + 4500;
    while (Date.now() < deadlineSubprocUp && !terminalHub.hasActiveSubprocess()) {
      await new Promise((r) => setTimeout(r, 70));
    }
    assert.equal(
      terminalHub.hasActiveSubprocess(),
      true,
      "Running node subprocess must flip terminalHub.hasActiveSubprocess() to true"
    );
    assert.ok(terminalHub.getActiveSubprocessCount() >= 1);

    await terminalHub.interrupt(project.id);
    const deadlineAfterInterrupt = Date.now() + 2000;
    while (Date.now() < deadlineAfterInterrupt && terminalHub.hasActiveSubprocess()) {
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(
      terminalHub.hasActiveSubprocess(),
      false,
      "After interrupt(), terminalHub.hasActiveSubprocess() must return to false"
    );

    await terminalHub.write({
      projectId: project.id,
      data: 'node -e "setTimeout(()=>{}, 15000)"\n',
    });
    const deadlineSubprocUp2 = Date.now() + 4500;
    while (Date.now() < deadlineSubprocUp2 && !terminalHub.hasActiveSubprocess()) {
      await new Promise((r) => setTimeout(r, 70));
    }
    assert.equal(terminalHub.hasActiveSubprocess(), true);

    await terminalHub.disposeProject(projectB.id);
    assert.equal(terminalHub.getState(projectB.id).running, false);
    assert.equal(terminalHub.getState(project.id).running, true);
    await terminalHub.stop(project.id);
    assert.equal(
      terminalHub.hasActiveSubprocess(),
      false,
      "After stop(), terminalHub.hasActiveSubprocess() must return to false"
    );

    // 3b. Multi-instance terminal pool (`feat/multi-terminal-tabs`):
    //     create 2nd independent PID instance in same project, isolated output streams,
    //     rename, busy-close guard (`force: false` -> `{ closed: false, busy: true }`),
    //     forced close (`force: true` -> kills process tree & removes instance),
    //     and `disposeProject` cleaning up ALL instances under the project.
    const restartedTerm1 = await terminalHub.start({ projectId: project.id, cwd: sutDir });
    assert.equal(restartedTerm1.terminalId, "term-1");
    assert.equal(restartedTerm1.title, "终端 1");
    assert.equal(restartedTerm1.running, true);

    const createdTerm2 = await terminalHub.create({ projectId: project.id, cwd: sutDir });
    assert.equal(createdTerm2.terminalId, "term-2");
    assert.equal(createdTerm2.title, "终端 2");
    assert.equal(createdTerm2.running, true);
    assert.ok(createdTerm2.pid && restartedTerm1.pid);
    assert.notEqual(
      createdTerm2.pid,
      restartedTerm1.pid,
      "Same-project 2nd terminal must spawn an independent OS PID"
    );

    await terminalHub.write({
      projectId: project.id,
      terminalId: "term-1",
      data: 'echo "MULTI_TERM_ONE_ONLY=111"\n',
    });
    await terminalHub.write({
      projectId: project.id,
      terminalId: "term-2",
      data: 'echo "MULTI_TERM_TWO_ONLY=222"\n',
    });

    const compKeyA1 = `${project.id}::term-1`;
    const compKeyA2 = `${project.id}::term-2`;
    const deadlineMultiOut = Date.now() + 4500;
    while (
      Date.now() < deadlineMultiOut &&
      (!(termChunksByCompKey[compKeyA1]?.join("") ?? "").includes("MULTI_TERM_ONE_ONLY=111") ||
        !(termChunksByCompKey[compKeyA2]?.join("") ?? "").includes("MULTI_TERM_TWO_ONLY=222"))
    ) {
      await new Promise((r) => setTimeout(r, 60));
    }

    const bufTerm1 = terminalHub
      .getState(project.id, "term-1")
      .bufferedOutput.map((c) => c.data)
      .join("");
    const bufTerm2 = terminalHub
      .getState(project.id, "term-2")
      .bufferedOutput.map((c) => c.data)
      .join("");
    assert.ok(bufTerm1.includes("MULTI_TERM_ONE_ONLY=111"));
    assert.ok(
      !bufTerm1.includes("MULTI_TERM_TWO_ONLY=222"),
      "term-1 output must never cross-stream from term-2"
    );
    assert.ok(bufTerm2.includes("MULTI_TERM_TWO_ONLY=222"));
    assert.ok(
      !bufTerm2.includes("MULTI_TERM_ONE_ONLY=111"),
      "term-2 output must never cross-stream from term-1"
    );
    assert.equal(
      terminalHub.getState(project.id, "term-2").lastCommand,
      'echo "MULTI_TERM_TWO_ONLY=222"'
    );

    // Rename `term-2` and verify broadcast + persisted state
    emittedStates.length = 0;
    const renamedTerm2 = terminalHub.rename({
      projectId: project.id,
      terminalId: "term-2",
      title: "后端服务 :8080",
    });
    assert.equal(renamedTerm2.title, "后端服务 :8080");
    assert.ok(
      emittedStates.some(
        (s) =>
          s.projectId === project.id &&
          s.terminalId === "term-2" &&
          s.title === "后端服务 :8080"
      ),
      "rename() must broadcast updated terminal state"
    );

    // Spawn long-running child subprocess ONLY in `term-2`, verify batch `list()` per-instance accuracy
    await terminalHub.write({
      projectId: project.id,
      terminalId: "term-2",
      data: 'node -e "setTimeout(()=>{}, 20000)"\n',
    });
    let listedTerms = terminalHub.list(project.id);
    const deadlineTerm2Busy = Date.now() + 4500;
    while (
      Date.now() < deadlineTerm2Busy &&
      !listedTerms.find((t) => t.terminalId === "term-2")?.hasActiveSubprocess
    ) {
      await new Promise((r) => setTimeout(r, 70));
      listedTerms = terminalHub.list(project.id);
    }
    assert.equal(listedTerms.length, 2);
    assert.equal(
      listedTerms.find((t) => t.terminalId === "term-1")?.hasActiveSubprocess,
      false,
      "Idle term-1 must have hasActiveSubprocess === false"
    );
    assert.equal(
      listedTerms.find((t) => t.terminalId === "term-2")?.hasActiveSubprocess,
      true,
      "Busy term-2 must have hasActiveSubprocess === true"
    );

    // Close guard (`force: false`) must block closing busy `term-2`
    const blockedClose = await terminalHub.close({
      projectId: project.id,
      terminalId: "term-2",
      force: false,
    });
    assert.equal(blockedClose.closed, false);
    assert.equal(blockedClose.busy, true);
    assert.equal(blockedClose.state?.title, "后端服务 :8080");
    assert.equal(terminalHub.list(project.id).length, 2, "Blocked close must keep term-2 alive");

    // Forced close (`force: true`) must kill process tree and remove `term-2` from pool
    const forcedClose = await terminalHub.close({
      projectId: project.id,
      terminalId: "term-2",
      force: true,
    });
    assert.deepEqual(forcedClose, { closed: true });
    const afterForceList = terminalHub.list(project.id);
    assert.equal(afterForceList.length, 1);
    assert.equal(afterForceList[0]?.terminalId, "term-1");
    assert.equal(
      terminalHub.hasActiveSubprocess(),
      false,
      "close({ force: true }) must cleanly terminate the child process tree"
    );

    // Verify `disposeProject` cleans up ALL multi-terminal instances under the same project
    const createdTerm3 = await terminalHub.create({ projectId: project.id, cwd: sutDir });
    assert.equal(createdTerm3.terminalId, "term-3", "Next allocated terminalId must increment monotonically to term-3");
    await terminalHub.write({
      projectId: project.id,
      terminalId: "term-3",
      data: 'node -e "setTimeout(()=>{}, 20000)"\n',
    });
    const deadlineTerm3Busy = Date.now() + 4500;
    while (Date.now() < deadlineTerm3Busy && !terminalHub.hasActiveSubprocess()) {
      await new Promise((r) => setTimeout(r, 70));
    }
    assert.equal(terminalHub.list(project.id).length, 2);
    assert.equal(terminalHub.hasActiveSubprocess(), true);

    await terminalHub.disposeProject(project.id);
    assert.deepEqual(
      terminalHub.list(project.id),
      [],
      "disposeProject must terminate and remove ALL terminal instances for that project"
    );
    assert.equal(
      terminalHub.hasActiveSubprocess(),
      false,
      "disposeProject must leave 0 orphaned subprocesses across all project terminals"
    );

    // -------------------------------------------------------------------------
    // 4. Verify Per-Project Browser Pool + Zero-DOM-Pollution AI Action Probe
    //    + Same-Project `about:blank` Non-Preemption + @playwright/mcp
    // -------------------------------------------------------------------------
    server = http.createServer((req, res) => {
      if (req.url === "/api/missing") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "qa_session=verified_cookie_token; Path=/; HttpOnly",
      });
      res.end(`<!DOCTYPE html>
<html>
<head><title>M2 Stage Fixture</title></head>
<body>
  <h1 id="heading">Hello Controlled Stage</h1>
  <input id="search" type="text" placeholder="Order Quantity" />
  <button id="submit-order" type="button">Submit Order</button>
  <script>
    localStorage.setItem("qa_theme", "graphite");
    console.error("Simulated UI console error");
    fetch("/api/missing").catch(() => {});
  </script>
</body>
</html>`);
    });

    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    let receivedFramesA = 0;
    const capturedAgentActions: BrowserAgentActionEvent[] = [];

    browserHub = new BrowserCdpHub(dirs.projectWorkspaceDir, {
      onStateChanged: () => {},
      onScreencastFrame: (f) => {
        if (f.projectId === project.id && f.dataBase64.length > 100) {
          receivedFramesA += 1;
        }
      },
      onAgentAction: (act) => {
        capturedAgentActions.push(act);
      },
    });

    await browserHub.configureProject({
      projectId: project.id,
      projectWorkspaceDir: dirs.projectWorkspaceDir,
      frontendUrl: "",
    });
    await browserHub.configureProject({
      projectId: projectB.id,
      projectWorkspaceDir: dirsB.projectWorkspaceDir,
      frontendUrl: "",
    });

    // Lazy pool invariant: 0 browser processes spawned until actually requested!
    assert.equal(
      browserHub.getRunningProjectIds().length,
      0,
      "Configuring projects must spawn 0 browser processes lazily"
    );

    const startedA = await browserHub.ensureStarted(project.id);
    assert.equal(startedA.running, true);
    assert.equal(startedA.visualPacing, true, "Default visualPacing must be true (Demo mode)");
    assert.ok(startedA.cdpEndpoint?.startsWith("http://127.0.0.1:"));

    // 4a. Navigate Project A to closed port -> verify native `loadError` & deduplication
    const closedPort = await findClosedLocalPort();
    const refusedRes = await browserHub.navigate(project.id, `127.0.0.1:${closedPort}`);
    assert.equal(refusedRes.ok, false);
    assert.ok(refusedRes.state.loadError);
    assert.match(refusedRes.state.loadError!.code, /ERR_CONNECTION_REFUSED/i);
    assert.equal(refusedRes.state.lastScreencastFrame, null);
    assert.equal(refusedRes.state.networkErrorCount, 1);
    browserHub.clearDiagnostics(project.id);

    // 4b. Navigate Project A to live fixture server
    const navResA = await browserHub.navigate(project.id, `127.0.0.1:${addr.port}`);
    assert.equal(navResA.ok, true);

    const deadlineBrowser = Date.now() + 5000;
    while (
      Date.now() < deadlineBrowser &&
      (receivedFramesA === 0 ||
        !browserHub.getState(project.id).lastScreencastFrame ||
        browserHub.getState(project.id).consoleErrorCount < 1 ||
        browserHub.getState(project.id).networkErrorCount < 1)
    ) {
      await new Promise((r) => setTimeout(r, 80));
    }

    const stAfterLoadA = browserHub.getState(project.id);
    assert.equal(stAfterLoadA.loadError, null);
    assert.ok(stAfterLoadA.lastScreencastFrame, "Project A must cache lastScreencastFrame");
    const mainTargetIdA = stAfterLoadA.activeTargetId;
    assert.ok(mainTargetIdA);

    // 4c. Dynamic 1:1 `setViewport` + `setVisualPacing`
    const stFit = await browserHub.setViewport({
      projectId: project.id,
      mode: "fit",
      width: 520,
      height: 680,
    });
    assert.equal(stFit.viewportWidth, 520);
    assert.equal(stFit.viewportHeight, 680);
    assert.equal(stFit.lastScreencastFrame?.deviceWidth, 520);

    const stFast = browserHub.setVisualPacing(false, project.id);
    assert.equal(stFast.visualPacing, false);
    browserHub.setVisualPacing(true, project.id);

    // 4d. Connect over CDP to Project A to test:
    //     (i) Zero-DOM-pollution `onAgentAction` probe (click + input + human input filter)
    //     (ii) Form state preservation across Project B browser pool usage
    //     (iii) Same-project `about:blank` non-preemption!
    const extBrowserA = await chromium.connectOverCDP(startedA.cdpEndpoint!);
    const defaultCtxA = extBrowserA.contexts()[0];
    const mainPageA = defaultCtxA.pages().find((p) => p.url().startsWith(baseUrl))!;
    assert.ok(mainPageA, "Must find Project A's live fixture page");

    const domCountBefore = await mainPageA.evaluate(
      () => document.querySelectorAll("*").length
    );

    capturedAgentActions.length = 0;
    await mainPageA.fill("#search", "-2");
    await mainPageA.click("#submit-order");

    const deadlineAction = Date.now() + 3000;
    while (
      Date.now() < deadlineAction &&
      (!capturedAgentActions.some((a) => a.kind === "input") ||
        !capturedAgentActions.some((a) => a.kind === "click"))
    ) {
      await new Promise((r) => setTimeout(r, 50));
    }

    const inputAct = capturedAgentActions.find((a) => a.kind === "input");
    const clickAct = capturedAgentActions.find((a) => a.kind === "click");
    assert.ok(inputAct, "Must emit onAgentAction for input");
    assert.equal(inputAct!.projectId, project.id);
    assert.ok(inputAct!.label.includes("-2"), `Expected input label to mention "-2", got: ${inputAct!.label}`);
    assert.ok(clickAct, "Must emit onAgentAction for click");
    assert.ok(
      clickAct!.label.includes("Submit Order"),
      `Expected click label to mention "Submit Order", got: ${clickAct!.label}`
    );
    assert.ok(clickAct!.rect.width > 0 && clickAct!.rect.height > 0, "Must report element rect");

    const domCountAfter = await mainPageA.evaluate(
      () => document.querySelectorAll("*").length
    );
    assert.equal(
      domCountAfter,
      domCountBefore,
      "AI action probe must add 0 DOM nodes to the target webpage (100% zero DOM pollution)"
    );

    // Verify human input window (250ms) automatically suppresses human canvas clicks from AI cursor!
    const actionsCountBeforeHuman = capturedAgentActions.length;
    await browserHub.dispatchMouse({
      projectId: project.id,
      type: "mousePressed",
      x: clickAct!.x,
      y: clickAct!.y,
      button: "left",
      clickCount: 1,
    });
    await browserHub.dispatchMouse({
      projectId: project.id,
      type: "mouseReleased",
      x: clickAct!.x,
      y: clickAct!.y,
      button: "left",
      clickCount: 1,
    });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(
      capturedAgentActions.length,
      actionsCountBeforeHuman,
      "Human <canvas> input within 250ms window must NOT trigger AI cursor overlay events"
    );

    // Save Project A auth cookies
    const savedAuthA = await browserHub.saveStorageState(project.id);
    assert.equal(savedAuthA.ok, true);
    assert.ok((savedAuthA.cookieCount ?? 0) >= 1);

    // 4e. Start Project B's independent browser instance -> verify physical isolation & Project A preservation!
    const startedB = await browserHub.ensureStarted(projectB.id);
    assert.equal(startedB.running, true);
    assert.notEqual(
      startedB.cdpEndpoint,
      startedA.cdpEndpoint,
      "Project A and Project B must run on separate isolated CDP endpoints"
    );

    const savedAuthB = await browserHub.saveStorageState(projectB.id);
    assert.equal(savedAuthB.ok, true);
    assert.equal(
      savedAuthB.cookieCount,
      0,
      "Project B isolated browser must have strictly 0 cookies from Project A"
    );

    // Verify Project A's URL, cached frame, diagnostics, and live DOM form input are 100% intact!
    const stAPreserved = browserHub.getState(project.id);
    assert.equal(stAPreserved.running, true);
    assert.equal(
      stAPreserved.currentUrl,
      `${baseUrl}/`,
      "Switching/operating Project B must NEVER wipe Project A's URL to about:blank"
    );
    assert.ok(
      stAPreserved.lastScreencastFrame,
      "Project A's cached screencast frame must remain intact for 0ms restore"
    );
    const preservedInputVal = await mainPageA.inputValue("#search");
    assert.equal(
      preservedInputVal,
      "-2",
      "Project A's live DOM form input value must remain untouched while Project B operates"
    );

    // 4f. Verify Same-Project `about:blank` Non-Preemption + Isolated Context Navigation Tracking
    const isolatedCtx = await extBrowserA.newContext();
    const blankPage = await isolatedCtx.newPage(); // Initially `about:blank`!
    await new Promise((r) => setTimeout(r, 250));

    const stAfterBlankTab = browserHub.getState(project.id);
    assert.equal(
      stAfterBlankTab.activeTargetId,
      mainTargetIdA,
      "Opening an about:blank tab must NEVER hijack activeTargetId from an existing valid page"
    );
    assert.equal(stAfterBlankTab.currentUrl, `${baseUrl}/`);

    // Once the isolated tab navigates to an actual http(s) URL, activeTargetId switches to it!
    await blankPage.goto(`${baseUrl}/?isolated=1`);
    const deadlineIso = Date.now() + 4000;
    while (
      Date.now() < deadlineIso &&
      !browserHub.getState(project.id).currentUrl.includes("isolated=1")
    ) {
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.ok(
      browserHub.getState(project.id).currentUrl.includes("isolated=1"),
      "Navigating isolated tab to real http(s) URL must switch activeTargetId seamlessly"
    );

    await isolatedCtx.close();
    await extBrowserA.close();
    await browserHub.disposeProject(projectB.id);
    assert.equal(browserHub.getState(projectB.id).running, false);
    assert.equal(browserHub.getState(project.id).running, true);

    // -------------------------------------------------------------------------
    // 5. Verify PiSessionHost Single-Flight Open Lock (`inFlightOpens`) + @playwright/mcp
    // -------------------------------------------------------------------------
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

    const [concurrentView1, , concurrentView2] = await Promise.all([
      host.ensureActiveSessionView(project.id),
      host.listDiscoveredSkills(),
      host.ensureActiveSessionView(null),
    ]);
    assert.equal(concurrentView1.sessionFile, concurrentView2.sessionFile);
    assert.equal((host as any).records.size, 1);

    const internalRec = (host as any).records.values().next().value;
    const deadlineMcp = Date.now() + 12_000;
    let activeToolNames: string[] = [];
    while (Date.now() < deadlineMcp) {
      activeToolNames = internalRec.session.getActiveToolNames();
      if (activeToolNames.includes("mcp__playwright__browser_navigate")) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.ok(activeToolNames.includes("mcp__playwright__browser_navigate"));
    assert.ok(activeToolNames.includes("mcp__playwright__browser_snapshot"));
    assert.ok(!activeToolNames.includes("mcp__playwright__browser_run_code_unsafe"));
    assert.ok(!activeToolNames.includes("bash"));
    assert.ok(!activeToolNames.some((n) => n.toLowerCase().includes("terminal")));

    // -------------------------------------------------------------------------
    // 6. Verify TurnProcess Whole-Turn Aggregation (`workSteps` vs final `msg.text`)
    // -------------------------------------------------------------------------
    const turnSm = SessionManager.inMemory(sutDir);
    const zeroTurnUsage = {
      input: 10,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const baseTs = Date.now() - 12_000;
    const mockReportPath = path.join(dirs.reportsDir, "qa-summary.md");

    turnSm.appendMessage({
      role: "user",
      content: [{ type: "text", text: "/contract-review 审查契约并生成报告" }],
      timestamp: baseTs,
    } as never);

    // Sub-step 1: thinking + intermediate transition text + readonly `read` tool
    turnSm.appendMessage({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "先查找项目接口文档" },
        { type: "text", text: "我先读取项目的接口文档核对字段契约…" },
        {
          type: "toolCall",
          id: "tp-1",
          name: "read",
          arguments: { path: path.join(sutDir, ".env.example") },
        },
      ],
      api: "openai-completions",
      provider: "openai",
      model: "gpt-4o",
      usage: zeroTurnUsage,
      stopReason: "toolUse",
      timestamp: baseTs + 1000,
    } as never);
    turnSm.appendMessage({
      role: "toolResult",
      toolCallId: "tp-1",
      toolName: "read",
      content: [{ type: "text", text: "API_SECRET=placeholder" }],
      isError: false,
      durationMs: 40,
      timestamp: baseTs + 1040,
    } as never);

    // Sub-step 2: intermediate transition text + `write` report tool
    turnSm.appendMessage({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "整理审查结论写入测试报告" },
        { type: "text", text: "已确认契约细节，正在落盘生成结构化测试报告…" },
        {
          type: "toolCall",
          id: "tp-2",
          name: "write",
          arguments: { path: mockReportPath, content: "# QA Report\n" },
        },
      ],
      api: "openai-completions",
      provider: "openai",
      model: "gpt-4o",
      usage: zeroTurnUsage,
      stopReason: "toolUse",
      timestamp: baseTs + 4000,
    } as never);
    turnSm.appendMessage({
      role: "toolResult",
      toolCallId: "tp-2",
      toolName: "write",
      content: [{ type: "text", text: "Wrote report" }],
      isError: false,
      durationMs: 25,
      timestamp: baseTs + 4025,
    } as never);

    // Sub-step 3: final user-facing conclusion (`toolCards.length === 0`)
    turnSm.appendMessage({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "汇总最终结论返回给用户" },
        { type: "text", text: "契约审查已完成，共发现 2 项边界风险，详见右栏测试报告。" },
      ],
      api: "openai-completions",
      provider: "openai",
      model: "gpt-4o",
      usage: zeroTurnUsage,
      stopReason: "stop",
      timestamp: baseTs + 9000,
    } as never);

    const turnProjected = projectSessionTranscript(
      turnSm,
      [],
      sutDir,
      dirs.reportsDir,
      false,
      dirs.projectWorkspaceDir
    );
    assert.equal(
      turnProjected.length,
      2,
      "All assistant sub-steps (including intermediate commentary) must unify into 1 assistant message"
    );
    const unifiedAssistant = turnProjected[1];
    assert.equal(
      unifiedAssistant.text,
      "契约审查已完成，共发现 2 项边界风险，详见右栏测试报告。",
      "msg.text must ONLY contain the final conclusion, excluding intermediate commentary"
    );
    assert.ok(unifiedAssistant.workSteps && unifiedAssistant.workSteps.length === 7);
    assert.deepEqual(
      unifiedAssistant.workSteps!.map((s) => s.kind),
      ["thinking", "commentary", "tool", "thinking", "commentary", "tool", "thinking"]
    );
    const reportStep = unifiedAssistant.workSteps![5];
    assert.equal(reportStep.kind, "tool");
    if (reportStep.kind === "tool") {
      assert.equal(reportStep.card.reportFilePath, mockReportPath);
    }
    assert.ok((unifiedAssistant.workDurationMs ?? 0) >= 8000);

    // -------------------------------------------------------------------------
    // 7. Verify Provider Presets, `normalizeProviderBaseUrl`, `/v1/models` Auto-Discovery,
    //    Multi-Model + Multi-Protocol (`anthropic-messages` & Keyless Local) Registration & Delete
    // -------------------------------------------------------------------------
    assert.equal(PROVIDER_PRESETS.length, 30, "Must provide 30 unified API-key/local presets");
    assert.equal(PROVIDER_PRESETS[0].id, "custom");
    assert.equal(PROVIDER_PRESETS[0].monogram, "+");

    const recPicked = pickRecommendedModels([
      { id: "text-embedding-3-large", name: "Embedding" },
      { id: "whisper-large-v3", name: "Whisper" },
      { id: "deepseek-chat", name: "DeepSeek Chat" },
      { id: "deepseek-reasoner", name: "DeepSeek Reasoner" },
      { id: "other-misc-model", name: "Other" },
    ]);
    assert.deepEqual(
      recPicked.map((m) => m.id),
      ["deepseek-chat", "deepseek-reasoner"]
    );
    assert.equal(
      normalizeProviderBaseUrl("  https://api.openai.com/v1/chat/completions/  ", "openai-completions"),
      "https://api.openai.com/v1"
    );
    assert.equal(
      normalizeProviderBaseUrl("https://api.deepseek.com/chat/completions", "openai-completions"),
      "https://api.deepseek.com"
    );
    assert.equal(
      normalizeProviderBaseUrl("https://api.minimaxi.com/anthropic/v1/messages/", "anthropic-messages"),
      "https://api.minimaxi.com/anthropic/v1"
    );
    assert.equal(
      inferApiFromBaseUrl("https://api.minimaxi.com/anthropic/v1/messages"),
      "anthropic-messages"
    );
    assert.equal(
      inferApiFromBaseUrl("https://generativelanguage.googleapis.com/v1beta"),
      "google-generative-ai"
    );

    let lastModelsAuthHeader = "";
    mockModelsServer = http.createServer((req, res) => {
      if (req.url === "/v1/models") {
        lastModelsAuthHeader = String(req.headers.authorization ?? req.headers["x-api-key"] ?? "");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              { id: "mock-coder-pro", name: "Mock Coder Pro", context_window: 200000 },
              { id: "mock-reasoner-r1", name: "Mock Reasoner R1", context_length: 131072 },
            ],
          })
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
    await new Promise<void>((resolve) =>
      mockModelsServer!.listen(0, "127.0.0.1", () => resolve())
    );
    const mockPort = (mockModelsServer.address() as net.AddressInfo).port;
    const mockGatewayBase = `http://127.0.0.1:${mockPort}`;

    // 7a. Discover models with base URL fallback (`${base}/models` -> 404 -> `${base}/v1/models` -> 200)
    const discovered = await host.discoverProviderModels({
      baseUrl: `${mockGatewayBase}/chat/completions`,
      apiKey: "sk-mock-discover-123",
      api: "openai-completions",
    });
    assert.equal(discovered.ok, true);
    assert.equal(discovered.source, "live");
    assert.equal(discovered.models.length, 2);
    assert.equal(discovered.models[0].id, "mock-coder-pro");
    assert.equal(discovered.models[0].contextWindow, 200000);
    assert.equal(lastModelsAuthHeader, "Bearer sk-mock-discover-123");

    // Verify 404 `/models` static catalog fallback (`source === "catalog"`)
    const catalogFallback = await host.discoverProviderModels({
      presetId: "anthropic",
      baseUrl: `${mockGatewayBase}/no-models-route/v1`,
      apiKey: "sk-ant-test",
      api: "anthropic-messages",
    });
    assert.equal(catalogFallback.ok, true);
    assert.equal(catalogFallback.source, "catalog");
    assert.ok(catalogFallback.models.length > 0, "Static built-in catalog fallback must return models");

    const connTest = await host.testProviderConnection({
      baseUrl: mockGatewayBase,
      apiKey: "sk-mock-discover-123",
      api: "openai-completions",
    });
    assert.equal(connTest.ok, true);
    assert.ok(connTest.latencyMs >= 1);

    // 7b. Register multi-model Anthropic-compatible provider + keyless local Ollama provider
    const catAfterAnthropic = await host.saveCustomProvider({
      providerId: "kimi-for-coding",
      displayName: "Kimi For Coding",
      presetId: "kimi-for-coding",
      baseUrl: `${mockGatewayBase}/v1/messages`,
      api: "anthropic-messages",
      apiKey: "sk-kimi-secret",
      modelId: "kimi-k2-coding",
      models: [
        { id: "kimi-k2-coding", name: "Kimi K2 Coding", contextWindow: 256000 },
        { id: "kimi-k2-fast", name: "Kimi K2 Fast", contextWindow: 128000 },
      ],
    });
    const kimiModels = catAfterAnthropic.models.filter((m) => m.provider === "kimi-for-coding");
    assert.equal(kimiModels.length, 2, "Must register all selected models for custom provider");
    assert.ok(kimiModels.every((m) => m.configured), "Registered custom models must be configured");
    assert.equal(catAfterAnthropic.selectedProvider, "kimi-for-coding");
    assert.equal(catAfterAnthropic.selectedModelId, "kimi-k2-coding");

    const catAfterKeyless = await host.saveCustomProvider({
      providerId: "ollama-local",
      displayName: "Ollama Local",
      presetId: "ollama",
      baseUrl: `${mockGatewayBase}/v1`,
      api: "openai-completions",
      apiKey: "",
      modelId: "qwen2.5-coder:32b",
      models: [{ id: "qwen2.5-coder:32b", contextWindow: 65536 }],
    });
    const ollamaEntry = catAfterKeyless.models.find(
      (m) => m.provider === "ollama-local" && m.modelId === "qwen2.5-coder:32b"
    );
    assert.ok(ollamaEntry?.configured, "Keyless local Ollama endpoint must be marked configured");

    // 7c. Delete custom provider & verify clean removal + strict catalog convergence
    const catAfterDelete = await host.deleteCustomProvider("kimi-for-coding");
    assert.equal(
      catAfterDelete.customProviders.some((c) => c.providerId === "kimi-for-coding"),
      false
    );
    assert.equal(
      catAfterDelete.models.some((m) => m.provider === "kimi-for-coding"),
      false,
      "Deleted custom provider models must be unregistered from ModelRuntime"
    );
    assert.equal(
      catAfterDelete.providers.length,
      catAfterDelete.customProviders.length,
      "Converged catalog must NEVER output unconfigured built-in static vendors"
    );

    // Ensure both target SUT directories remained 100% untouched
    assert.deepEqual(fs.readdirSync(sutDir).sort(), [".env", ".env.example", "fixtures"]);
    assert.deepEqual(fs.readdirSync(sutDirB), []);

    console.log(
      `✅ verify-m2: Per-Project Browser Pool (2 isolated CDP ports, 0-cookie leak, DOM/frame preserved) + about:blank Non-Preemption + Zero-DOM-Pollution AI Action Probe (${capturedAgentActions.length} events, +0 DOM nodes, human input filtered) + Multi-Project Terminal Pool (${termStateA.shellLabel}) + @playwright/mcp (${activeToolNames.filter((t) => t.startsWith("mcp__playwright__")).length} direct tools) + TurnProcess Whole-Turn Timeline + Multi-Protocol /models Discovery (${discovered.models.length} models) ALL PASSED.`
    );
  } finally {
    await host?.disposeAll().catch(() => undefined);
    await browserHub?.dispose().catch(() => undefined);
    await terminalHub?.dispose().catch(() => undefined);
    if (mockModelsServer) {
      mockModelsServer.closeAllConnections?.();
      await new Promise<void>((resolve) => mockModelsServer!.close(() => resolve()));
    }
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error("❌ verify-m2 failed:", err);
  process.exit(1);
});
