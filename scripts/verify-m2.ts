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
import { resolvePlaywrightMcpCliPath } from "../src/main/subprocess-env.js";
import {
  compactDisplayPath,
  projectSessionTranscript,
} from "../src/main/transcript-projector.js";
import { parseAnsiToSpans } from "../src/renderer/components/TerminalView.js";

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

    // Verify qa-workspace/projects/<slug>/... short path compaction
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
      false,
      "Must block unsafe RCE MCP tool"
    );

    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_navigate",
        { url: "file:///etc/passwd" },
        guardCtx
      ).allowed,
      false,
      "Must block file:// URL in browser_navigate"
    );

    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_file_upload",
        { paths: [path.join(sutDir, ".env")] },
        guardCtx
      ).allowed,
      false,
      "Must block uploading .env secret file"
    );

    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_file_upload",
        { paths: [path.join(outsideDir, "outside.txt")] },
        guardCtx
      ).allowed,
      false,
      "Must block uploading files outside bound project"
    );

    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_file_upload",
        { paths: ["fixtures/upload.txt"] },
        guardCtx
      ).allowed,
      true,
      "Must allow uploading non-secret fixture inside bound project"
    );

    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_take_screenshot",
        { filename: path.join(sutDir, "shot.png") },
        guardCtx
      ).allowed,
      false,
      "Must block saving screenshot into read-only target project"
    );

    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_take_screenshot",
        { filename: path.join(dirs.evidenceDir, "tamper.png") },
        guardCtx
      ).allowed,
      false,
      "Must block explicit filename overwriting evidence/"
    );

    assert.equal(
      evaluateToolCallGuard(
        "mcp__playwright__browser_take_screenshot",
        { filename: "reports/ui-proof.png" },
        guardCtx
      ).allowed,
      true,
      "Must allow saving screenshot into reports/"
    );

    // -------------------------------------------------------------------------
    // 3. Verify Per-Project Terminal Pool, Ring-Buffer Replay, FORCE_COLOR=1 & ANSI
    // -------------------------------------------------------------------------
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

    const termChunksByProj: Record<string, string[]> = {};
    terminalHub = new TerminalShellHub(sutDir, {
      onStateChanged: () => {},
      onOutput: (chunk) => {
        termChunksByProj[chunk.projectId] ??= [];
        termChunksByProj[chunk.projectId].push(chunk.data);
      },
    });
    terminalHub.configureProjectCwd(project.id, sutDir);
    terminalHub.configureProjectCwd(projectB.id, sutDirB);

    const termStateA = await terminalHub.start({ projectId: project.id, cwd: sutDir });
    const termStateB = await terminalHub.start({ projectId: projectB.id, cwd: sutDirB });
    assert.equal(termStateA.running, true);
    assert.equal(termStateB.running, true);
    assert.notEqual(termStateA.pid, termStateB.pid, "Each project must own an isolated shell PID");
    assert.equal(path.resolve(termStateA.cwd), path.resolve(sutDir));
    assert.equal(path.resolve(termStateB.cwd), path.resolve(sutDirB));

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

    const stateAReplay = terminalHub.getState(project.id);
    const stateBReplay = terminalHub.getState(projectB.id);
    const replayTextA = stateAReplay.bufferedOutput.map((c) => c.data).join("");
    const replayTextB = stateBReplay.bufferedOutput.map((c) => c.data).join("");

    assert.ok(replayTextA.includes("FORCE_COLOR_IS=1"), "Project A ring buffer must replay output");
    assert.ok(!replayTextA.includes("PROJ_B_MARKER=1"), "Project A buffer must not leak Project B");
    assert.ok(replayTextB.includes("PROJ_B_MARKER=1"), "Project B ring buffer must replay output");
    assert.ok(!replayTextB.includes("PROJ_A_MARKER=1"), "Project B buffer must not leak Project A");

    // Interrupting Project B must leave Project A running untouched
    const interruptedB = await terminalHub.interrupt(projectB.id);
    assert.equal(interruptedB.running, true);
    assert.equal(terminalHub.getState(project.id).pid, termStateA.pid);

    await terminalHub.disposeProject(projectB.id);
    assert.equal(terminalHub.getState(projectB.id).running, false);
    assert.equal(terminalHub.getState(project.id).running, true);
    await terminalHub.stop(project.id);

    // -------------------------------------------------------------------------
    // 4. Verify BrowserCdpHub: loadError, Dynamic Viewport, Cross-Project Isolation & MCP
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
  <input id="search" type="text" autofocus />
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

    let receivedFrames = 0;
    browserHub = new BrowserCdpHub(dirs.projectWorkspaceDir, {
      onStateChanged: () => {},
      onScreencastFrame: (f) => {
        if (f.dataBase64.length > 100) receivedFrames += 1;
      },
    });

    const started = await browserHub.ensureStarted();
    assert.equal(started.running, true);
    assert.ok(started.cdpEndpoint?.startsWith("http://127.0.0.1:"));

    // 4a. Navigate to a closed local port -> verify `loadError` & network error deduplication
    const closedPort = await findClosedLocalPort();
    const refusedRes = await browserHub.navigate(`127.0.0.1:${closedPort}`);
    assert.equal(refusedRes.ok, false);
    assert.ok(refusedRes.state.loadError, "Unreachable port must populate native loadError state");
    assert.match(refusedRes.state.loadError!.code, /ERR_CONNECTION_REFUSED/i);
    assert.equal(
      refusedRes.state.lastScreencastFrame,
      null,
      "Must never cache white Chrome error page screenshot"
    );
    assert.equal(
      refusedRes.state.networkErrorCount,
      1,
      "Duplicate connection-refused events must be deduplicated to 1"
    );
    browserHub.clearDiagnostics();

    // 4b. Navigate to live fixture server -> verify `loadError` clears & `lastScreencastFrame` caches
    const navRes = await browserHub.navigate(`127.0.0.1:${addr.port}`);
    assert.equal(navRes.ok, true);

    const deadlineBrowser = Date.now() + 5000;
    while (
      Date.now() < deadlineBrowser &&
      (receivedFrames === 0 ||
        !browserHub.getState().lastScreencastFrame ||
        browserHub.getState().consoleErrorCount < 1 ||
        browserHub.getState().networkErrorCount < 1)
    ) {
      await new Promise((r) => setTimeout(r, 80));
    }

    const stAfterLoad = browserHub.getState();
    assert.equal(stAfterLoad.loadError, null, "Successful navigation must clear loadError");
    assert.ok(receivedFrames >= 1, "Must receive live CDP screencast JPEG frames");
    assert.ok(stAfterLoad.lastScreencastFrame, "Must cache lastScreencastFrame for instant replay");
    assert.ok(stAfterLoad.consoleErrorCount >= 1, "Must capture Console error");
    assert.ok(stAfterLoad.networkErrorCount >= 1, "Must capture HTTP 404 Network error");

    // 4c. Verify dynamic 1:1 `setViewport` (`fit` <-> `desktop`)
    const stFit = await browserHub.setViewport({ mode: "fit", width: 520, height: 680 });
    assert.equal(stFit.viewportMode, "fit");
    assert.equal(stFit.viewportWidth, 520);
    assert.equal(stFit.viewportHeight, 680);
    assert.equal(stFit.lastScreencastFrame?.deviceWidth, 520);

    const stDesktop = await browserHub.setViewport({ mode: "desktop" });
    assert.equal(stDesktop.viewportMode, "desktop");
    assert.equal(stDesktop.viewportWidth, 1280);
    assert.equal(stDesktop.viewportHeight, 800);

    const diagEvidenceFile = path.join(
      dirs.evidenceDir,
      "browser",
      "browser-diagnostics.jsonl"
    );
    assert.ok(
      fs.existsSync(diagEvidenceFile),
      "Abnormal browser diagnostics must be persisted to read-only evidence/browser/"
    );

    // Verify Chinese / Paste text input via CDP Input.insertText with focus emulation
    await browserHub.dispatchKey({ type: "insertText", text: "中文粘贴OK" });

    // Verify storageState.json export on Project A
    const savedAuth = await browserHub.saveStorageState();
    assert.equal(savedAuth.ok, true);
    assert.ok((savedAuth.cookieCount ?? 0) >= 1, "Saved storageState must include Set-Cookie");
    assert.ok(
      fs.existsSync(path.join(dirs.evidenceDir, "auth", "storageState.json")),
      "storageState.json must be written under evidence/auth/"
    );

    // 4d. Verify Cross-Project Browser Isolation (`configureContext` -> clearCookies & diagnostics)
    const stProjB = await browserHub.configureContext({
      projectWorkspaceDir: dirsB.projectWorkspaceDir,
      frontendUrl: "",
    });
    assert.equal(stProjB.diagnostics.length, 0, "Project switch must clear diagnostics");
    assert.equal(stProjB.consoleErrorCount, 0, "Project switch must reset consoleErrorCount");
    assert.equal(stProjB.networkErrorCount, 0, "Project switch must reset networkErrorCount");
    assert.equal(stProjB.loadError, null, "Project switch must clear loadError");
    assert.equal(stProjB.currentUrl, "about:blank", "Unconfigured frontendUrl resets to about:blank");
    assert.equal(stProjB.lastScreencastFrame, null, "Project switch must clear cached frame");

    const savedAuthProjB = await browserHub.saveStorageState();
    assert.equal(savedAuthProjB.ok, true);
    assert.equal(
      savedAuthProjB.cookieCount,
      0,
      "Project A cookies must NEVER leak into Project B storageState.json"
    );

    // Switch back to Project A and verify Project A's saved cookies reload cleanly
    await browserHub.configureContext({
      projectWorkspaceDir: dirs.projectWorkspaceDir,
      frontendUrl: baseUrl,
    });
    const reloadedAuthProjA = await browserHub.saveStorageState();
    assert.ok(
      (reloadedAuthProjA.cookieCount ?? 0) >= 1,
      "Switching back to Project A must reload Project A's saved storageState.json cookies"
    );

    // Verify Contract ①: External CDP client creating a fresh isolated BrowserContext
    // automatically switches BrowserCdpHub's activeTargetId to the new isolated Page!
    const externalBrowser = await chromium.connectOverCDP(started.cdpEndpoint!);
    const isolatedCtx = await externalBrowser.newContext();
    const isolatedPage = await isolatedCtx.newPage();
    await isolatedPage.goto(`${baseUrl}/?isolated=1`);

    const deadlineIso = Date.now() + 4000;
    while (
      Date.now() < deadlineIso &&
      !browserHub.getState().currentUrl.includes("isolated=1")
    ) {
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.ok(
      browserHub.getState().currentUrl.includes("isolated=1"),
      "BrowserCdpHub must auto-track latest active Page Target across isolated BrowserContexts"
    );
    await isolatedCtx.close();
    await externalBrowser.close();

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

    // Simulate App.tsx concurrent bootstrap (`Promise.all([getActiveSessionView, listSkills, ...])`)
    const [concurrentView1, , concurrentView2] = await Promise.all([
      host.ensureActiveSessionView(project.id),
      host.listDiscoveredSkills(),
      host.ensureActiveSessionView(null),
    ]);
    assert.equal(
      concurrentView1.sessionFile,
      concurrentView2.sessionFile,
      "Concurrent open calls must resolve to the exact same sessionFile"
    );
    assert.equal(
      (host as any).records.size,
      1,
      "inFlightOpens lock must prevent creating duplicate AgentSession instances"
    );

    // Wait for background @playwright/mcp stdio server connection to register direct tools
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

    assert.ok(
      activeToolNames.includes("mcp__playwright__browser_navigate"),
      `Expected mcp__playwright__browser_navigate in active tools, got: ${activeToolNames.join(", ")}`
    );
    assert.ok(
      activeToolNames.includes("mcp__playwright__browser_snapshot"),
      "Expected mcp__playwright__browser_snapshot in active tools"
    );
    assert.ok(
      !activeToolNames.includes("mcp__playwright__browser_run_code_unsafe"),
      "Unsafe RCE MCP tool must remain hidden/excluded"
    );
    assert.ok(!activeToolNames.includes("bash"), "bash must remain physically excluded");
    assert.ok(
      !activeToolNames.some((n) => n.toLowerCase().includes("terminal")),
      "Human right-drawer terminal must remain 100% invisible to AI Agent"
    );

    // Ensure both target SUT directories remained 100% untouched
    assert.deepEqual(fs.readdirSync(sutDir).sort(), [".env", ".env.example", "fixtures"]);
    assert.deepEqual(fs.readdirSync(sutDirB), []);

    console.log(
      `✅ verify-m2: Optimistic/Unpersisted Projection + SingleFlight Lock + Multi-Project Terminal Pool (${termStateA.shellLabel}) + Live CDP Hub (${started.channelLabel}, loadError, 1:1 Viewport, Cross-Project Cookie Isolation) + @playwright/mcp (${activeToolNames.filter((t) => t.startsWith("mcp__playwright__")).length} direct tools) ALL PASSED.`
    );
  } finally {
    await host?.disposeAll().catch(() => undefined);
    await browserHub?.dispose().catch(() => undefined);
    await terminalHub?.dispose().catch(() => undefined);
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
