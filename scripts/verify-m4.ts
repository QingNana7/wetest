import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { resolveCanonicalCandidate } from "../src/main/guards/path-secret-guard.js";
import { BrowserCdpHub } from "../src/main/services/browser-cdp-hub.js";
import { killSubprocessTree, resolveRepoRoot } from "../src/main/subprocess-env.js";

interface PackagedTargetPaths {
  platform: NodeJS.Platform;
  appBundlePath?: string;
  executablePath: string;
  resourcesDir: string;
}

function readPackageBuildIdentity(repoRoot: string): {
  packageName: string;
  productName: string;
} {
  const pkgJsonPath = path.join(repoRoot, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
    name?: string;
    build?: { productName?: string };
  };
  const packageName = pkg.name?.trim() || "pi-qa-harness";
  const productName = pkg.build?.productName?.trim() || packageName;
  return { packageName, productName };
}

function locatePackagedTarget(repoRoot: string): PackagedTargetPaths {
  const releaseDir = path.join(repoRoot, "release");
  assert.ok(
    fs.existsSync(releaseDir),
    `release/ directory does not exist at ${releaseDir}. Did 'npm run pack:dir' run?`
  );
  const { packageName, productName } = readPackageBuildIdentity(repoRoot);

  if (process.platform === "darwin") {
    const appDirName = `${productName}.app`;
    const macCandidates = [
      path.join(releaseDir, "mac-arm64", appDirName),
      path.join(releaseDir, "mac", appDirName),
      path.join(releaseDir, "mac-x64", appDirName),
      path.join(releaseDir, "mac-universal", appDirName),
    ];
    const appBundlePath = macCandidates.find((cand) => fs.existsSync(cand));
    assert.ok(
      appBundlePath,
      `Could not find packaged macOS .app bundle under ${releaseDir} (checked: ${macCandidates.join(", ")})`
    );
    return {
      platform: "darwin",
      appBundlePath,
      executablePath: path.join(appBundlePath, "Contents", "MacOS", productName),
      resourcesDir: path.join(appBundlePath, "Contents", "Resources"),
    };
  }

  if (process.platform === "win32") {
    const exeName = `${productName}.exe`;
    const winCandidates = [
      path.join(releaseDir, "win-unpacked", exeName),
      path.join(releaseDir, "win-x64-unpacked", exeName),
      path.join(releaseDir, "win-arm64-unpacked", exeName),
    ];
    const executablePath = winCandidates.find((cand) => fs.existsSync(cand));
    assert.ok(
      executablePath,
      `Could not find packaged Windows .exe under ${releaseDir} (checked: ${winCandidates.join(", ")})`
    );
    return {
      platform: "win32",
      executablePath,
      resourcesDir: path.join(path.dirname(executablePath), "resources"),
    };
  }

  // Linux fallback
  const linuxDirs = ["linux-unpacked", "linux-arm64-unpacked", "linux-x64-unpacked"].map((d) =>
    path.join(releaseDir, d)
  );
  const unpackedDir = linuxDirs.find((d) => fs.existsSync(d));
  assert.ok(unpackedDir, `Could not find packaged Linux directory under ${releaseDir}`);
  const linuxExeCandidates = Array.from(
    new Set([
      path.join(unpackedDir, packageName),
      path.join(unpackedDir, productName),
      path.join(unpackedDir, productName.toLowerCase()),
    ])
  );
  const executablePath = linuxExeCandidates.find((cand) => fs.existsSync(cand));
  assert.ok(executablePath, `Could not find Linux executable inside ${unpackedDir}`);
  return {
    platform: process.platform,
    executablePath,
    resourcesDir: path.join(unpackedDir, "resources"),
  };
}

function verifyBuildIconsAndEntitlements(repoRoot: string): void {
  const buildDir = path.join(repoRoot, "build");
  const pngPath = path.join(buildDir, "icon.png");
  const icoPath = path.join(buildDir, "icon.ico");
  const icnsPath = path.join(buildDir, "icon.icns");
  const plistPath = path.join(buildDir, "entitlements.mac.plist");

  // 1. Validate 1024x1024 PNG signature + IHDR dimensions
  assert.ok(fs.existsSync(pngPath), `Missing ${pngPath}`);
  const pngBuf = fs.readFileSync(pngPath);
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(
    pngBuf.length > 32 && pngBuf.subarray(0, 8).equals(pngMagic),
    "build/icon.png must have a valid PNG signature"
  );
  assert.equal(pngBuf.subarray(12, 16).toString("ascii"), "IHDR", "PNG first chunk must be IHDR");
  const pngWidth = pngBuf.readUInt32BE(16);
  const pngHeight = pngBuf.readUInt32BE(20);
  assert.equal(pngWidth, 1024, `build/icon.png width must be 1024, got ${pngWidth}`);
  assert.equal(pngHeight, 1024, `build/icon.png height must be 1024, got ${pngHeight}`);

  // 2. Validate Windows ICO header (00 00 01 00), >= 6 frames, and 256x256 (0, 0) slot
  assert.ok(fs.existsSync(icoPath), `Missing ${icoPath}`);
  const icoBuf = fs.readFileSync(icoPath);
  assert.ok(icoBuf.length > 102, "build/icon.ico is unexpectedly small");
  assert.equal(icoBuf.readUInt16LE(0), 0, "ICO reserved header must be 0");
  assert.equal(icoBuf.readUInt16LE(2), 1, "ICO type header must be 1");
  const icoCount = icoBuf.readUInt16LE(4);
  assert.ok(icoCount >= 6, `build/icon.ico must embed >= 6 sizes, got ${icoCount}`);
  let has256Slot = false;
  for (let i = 0; i < icoCount; i++) {
    const entryOffset = 6 + i * 16;
    const w = icoBuf.readUInt8(entryOffset);
    const h = icoBuf.readUInt8(entryOffset + 1);
    if (w === 0 && h === 0) {
      has256Slot = true;
    }
  }
  assert.ok(has256Slot, "build/icon.ico must include a 256x256 directory entry (width=0, height=0)");

  // 3. Validate macOS ICNS magic + size
  if (process.platform === "darwin" || fs.existsSync(icnsPath)) {
    assert.ok(fs.existsSync(icnsPath), `Missing ${icnsPath}`);
    const icnsBuf = fs.readFileSync(icnsPath);
    assert.equal(
      icnsBuf.subarray(0, 4).toString("ascii"),
      "icns",
      "build/icon.icns must begin with 'icns' magic header"
    );
    assert.ok(
      icnsBuf.length > 10 * 1024,
      `build/icon.icns must be > 10KB, got ${icnsBuf.length} bytes`
    );
  }

  // 4. Validate macOS entitlements plist
  assert.ok(fs.existsSync(plistPath), `Missing ${plistPath}`);
  const plistText = fs.readFileSync(plistPath, "utf8");
  assert.ok(plistText.includes("com.apple.security.cs.allow-jit"));
  assert.ok(plistText.includes("com.apple.security.cs.allow-unsigned-executable-memory"));
  assert.ok(plistText.includes("com.apple.security.cs.allow-dyld-environment-variables"));
  assert.ok(plistText.includes("com.apple.security.cs.disable-library-validation"));
}

function runCommandAsync(opts: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      void killSubprocessTree(child);
    }, opts.timeoutMs);

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });
  });
}

function quoteForNodeOptions(filePath: string): string {
  return /[\s"\\]/.test(filePath)
    ? `"${filePath.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
    : filePath;
}

function buildPackagedCdpPreloadScript(): string {
  return [
    "if (!global.__PI_QA_M4_CDP_PRELOAD__) {",
    "  global.__PI_QA_M4_CDP_PRELOAD__ = true;",
    '  const Module = require("node:module");',
    '  const path = require("node:path");',
    "  const hostNm = process.env.PI_QA_HOST_NODE_MODULES;",
    "  if (hostNm) {",
    "    process.env.NODE_PATH = process.env.NODE_PATH",
    "      ? hostNm + path.delimiter + process.env.NODE_PATH",
    "      : hostNm;",
    "    Module._initPaths();",
    "    const origResolve = Module._resolveFilename;",
    "    Module._resolveFilename = function (request, parent, isMain, options) {",
    "      if (",
    '        request === "@playwright/test" ||',
    '        request === "playwright" ||',
    '        request === "playwright-core" ||',
    '        request.startsWith("@playwright/test/") ||',
    '        request.startsWith("playwright/") ||',
    '        request.startsWith("playwright-core/")',
    "      ) {",
    "        return origResolve.call(this, request, parent, isMain, {",
    "          ...(options || {}),",
    "          paths: [hostNm],",
    "        });",
    "      }",
    "      try {",
    "        return origResolve.call(this, request, parent, isMain, options);",
    "      } catch (err) {",
    "        try {",
    "          return origResolve.call(this, request, parent, isMain, {",
    "            ...(options || {}),",
    "            paths: [hostNm],",
    "          });",
    "        } catch {",
    "          throw err;",
    "        }",
    "      }",
    "    };",
    "  }",
    "  const cdpEndpoint = process.env.PI_QA_CDP_ENDPOINT;",
    "  if (cdpEndpoint) {",
    '    const pwCore = require("playwright-core");',
    "    pwCore.chromium.launch = async () => {",
    "      return await pwCore.chromium.connectOverCDP(cdpEndpoint, { noDefaults: true });",
    "    };",
    "  }",
    "}",
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const repoRoot = resolveRepoRoot();

  // ---------------------------------------------------------------------------
  // 1. Icon Suite, Entitlements, Packaged Layout & macOS Ad-Hoc Codesign Gate
  // ---------------------------------------------------------------------------
  verifyBuildIconsAndEntitlements(repoRoot);

  const pkgTarget = locatePackagedTarget(repoRoot);
  assert.ok(
    fs.existsSync(pkgTarget.executablePath),
    `Packaged binary missing: ${pkgTarget.executablePath}`
  );

  const appAsarPath = path.join(pkgTarget.resourcesDir, "app.asar");
  const unpackedNodeModules = path.join(
    pkgTarget.resourcesDir,
    "app.asar.unpacked",
    "node_modules"
  );
  const packagedSkillsDir = path.join(pkgTarget.resourcesDir, "skills");
  const packagedIconPng = path.join(pkgTarget.resourcesDir, "icon.png");

  assert.ok(fs.existsSync(appAsarPath) && fs.statSync(appAsarPath).size > 0, "Missing app.asar");
  assert.ok(fs.existsSync(unpackedNodeModules), "Missing app.asar.unpacked/node_modules");
  assert.ok(fs.existsSync(packagedIconPng) && fs.statSync(packagedIconPng).size > 0, "Missing extraResources icon.png");

  const requiredUnpackedFiles = [
    path.join(unpackedNodeModules, "@playwright", "mcp", "cli.js"),
    path.join(unpackedNodeModules, "@playwright", "test", "cli.js"),
    path.join(unpackedNodeModules, "vitest", "vitest.mjs"),
    path.join(unpackedNodeModules, "vitest", "dist", "index.js"),
    path.join(unpackedNodeModules, "esbuild", "package.json"),
    path.join(unpackedNodeModules, "@earendil-works", "pi-coding-agent", "package.json"),
  ];
  for (const reqFile of requiredUnpackedFiles) {
    assert.ok(fs.existsSync(reqFile), `Missing required unpacked dependency file: ${reqFile}`);
  }
  assert.ok(
    fs.existsSync(path.join(unpackedNodeModules, "@esbuild")),
    "Missing @esbuild platform binary directory inside app.asar.unpacked/node_modules"
  );

  const expectedSkills = ["api-testing", "contract-review", "e2e-testing", "test-report"];
  for (const skillName of expectedSkills) {
    const skillMd = path.join(packagedSkillsDir, skillName, "SKILL.md");
    assert.ok(fs.existsSync(skillMd), `Missing bundled extraResources skill: ${skillMd}`);
  }

  if (pkgTarget.platform === "darwin" && pkgTarget.appBundlePath) {
    const signCheck = spawnSync(
      "codesign",
      ["--verify", "--deep", "--strict", pkgTarget.appBundlePath],
      { encoding: "utf8" }
    );
    assert.equal(
      signCheck.status,
      0,
      `macOS codesign verification failed for ${pkgTarget.appBundlePath}: ${signCheck.stderr || signCheck.stdout}`
    );
  }

  // ---------------------------------------------------------------------------
  // Isolated Temp Sandbox (completely outside repository & repo node_modules)
  // ---------------------------------------------------------------------------
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-m4-packaged-"));
  const tmpUserData = path.join(tmpRoot, "isolated-user-data");
  const tmpSmokeJson = path.join(tmpRoot, "smoke-receipt.json");
  const externalEmptySutDir = path.join(tmpRoot, "external-zero-dep-sut");
  const externalWorkspaceDir = path.join(tmpRoot, "external-qa-workspace");
  const externalSuitesDir = path.join(externalWorkspaceDir, "suites");
  const externalRuntimeDir = path.join(externalWorkspaceDir, ".runner-runtime");

  fs.mkdirSync(externalEmptySutDir, { recursive: true });
  fs.mkdirSync(externalSuitesDir, { recursive: true });
  fs.mkdirSync(externalRuntimeDir, { recursive: true });

  let mockServer: http.Server | null = null;
  let browserHub: BrowserCdpHub | null = null;

  try {
    // -------------------------------------------------------------------------
    // 2. Packaged GUI Binary Real Launch Smoke (`app.isPackaged === true`)
    // -------------------------------------------------------------------------
    const guiSmokeEnv: NodeJS.ProcessEnv = { ...process.env };
    delete guiSmokeEnv.ELECTRON_RUN_AS_NODE;
    delete guiSmokeEnv.ELECTRON_RENDERER_URL;
    if (process.platform !== "win32") {
      guiSmokeEnv.PATH = "/usr/bin:/bin";
    }
    guiSmokeEnv.PI_QA_TEST_USER_DATA = tmpUserData;
    guiSmokeEnv.PI_QA_SMOKE_HEADLESS = "1";
    guiSmokeEnv.PI_QA_PACKAGED_SMOKE_OUT = tmpSmokeJson;

    const smokeRun = await runCommandAsync({
      command: pkgTarget.executablePath,
      args: [],
      cwd: externalEmptySutDir,
      env: guiSmokeEnv,
      timeoutMs: 45_000,
    });
    assert.equal(smokeRun.timedOut, false, "Packaged app smoke launch timed out");
    assert.equal(
      smokeRun.exitCode,
      0,
      `Packaged app smoke launch exited with ${smokeRun.exitCode}: ${smokeRun.stderr || smokeRun.stdout}`
    );
    assert.ok(fs.existsSync(tmpSmokeJson), "Packaged app did not write smoke receipt JSON");

    const smokeReceipt = JSON.parse(fs.readFileSync(tmpSmokeJson, "utf8")) as {
      ok: boolean;
      isPackaged: boolean;
      userDataDir: string;
      qaWorkspaceRoot: string;
      bundledSkillsDir: string;
      discoveredSkillNames: string[];
      hydratedPath: string;
      rendererUrl: string;
    };

    assert.equal(smokeReceipt.ok, true);
    assert.equal(smokeReceipt.isPackaged, true, "Packaged binary must report app.isPackaged === true");
    assert.ok(
      !smokeReceipt.qaWorkspaceRoot.includes("app.asar"),
      `qaWorkspaceRoot must NEVER point inside app.asar: ${smokeReceipt.qaWorkspaceRoot}`
    );
    assert.equal(
      resolveCanonicalCandidate(smokeReceipt.qaWorkspaceRoot, tmpRoot),
      resolveCanonicalCandidate(path.join(tmpUserData, "qa-workspace"), tmpRoot),
      "Packaged qaWorkspaceRoot must resolve to <userData>/qa-workspace"
    );
    for (const sk of expectedSkills) {
      assert.ok(
        smokeReceipt.discoveredSkillNames.includes(sk),
        `Packaged DefaultResourceLoader must discover built-in skill "${sk}", got: ${smokeReceipt.discoveredSkillNames.join(", ")}`
      );
    }
    assert.ok(
      smokeReceipt.rendererUrl.includes("app.asar") &&
        smokeReceipt.rendererUrl.includes("index.html"),
      `Packaged renderer must load from app.asar, got: ${smokeReceipt.rendererUrl}`
    );
    if (process.platform !== "win32") {
      const hydratedSegments = smokeReceipt.hydratedPath.split(":").filter(Boolean);
      assert.ok(
        hydratedSegments.length > 2,
        `Packaged app launched with minimal Finder PATH must hydrate > 2 PATH entries, got: ${smokeReceipt.hydratedPath}`
      );
    }

    // -------------------------------------------------------------------------
    // 3. Packaged `ELECTRON_RUN_AS_NODE=1` Three Subprocess Chains
    // -------------------------------------------------------------------------
    const baseSubprocessEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      CI: "1",
      FORCE_COLOR: "0",
    };
    delete baseSubprocessEnv.NODE_PATH;
    delete baseSubprocessEnv.NODE_OPTIONS;

    // Chain 1: `@playwright/mcp/cli.js --version` via packaged binary + unpacked node_modules
    const mcpCliUnpacked = path.join(unpackedNodeModules, "@playwright", "mcp", "cli.js");
    const mcpCheck = await runCommandAsync({
      command: pkgTarget.executablePath,
      args: [mcpCliUnpacked, "--version"],
      cwd: externalEmptySutDir,
      env: baseSubprocessEnv,
      timeoutMs: 25_000,
    });
    assert.equal(mcpCheck.timedOut, false, "Packaged @playwright/mcp --version timed out");
    assert.equal(
      mcpCheck.exitCode,
      0,
      `Packaged @playwright/mcp failed (exit=${mcpCheck.exitCode}): ${mcpCheck.stderr || mcpCheck.stdout}`
    );
    assert.ok(
      mcpCheck.stdout.trim().length > 0,
      "Packaged @playwright/mcp --version must output version string"
    );

    // Start local HTTP fixture server for Chain 2 (Vitest) & Chain 3 (Playwright + CDP)
    mockServer = http.createServer((req, res) => {
      if (req.url === "/api/ping") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, runtime: "packaged-app-unpacked" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!DOCTYPE html><html><head><title>Packaged M4 Stage</title></head>` +
          `<body><h1 id="stage-banner">Packaged E2E Verified</h1></body></html>`
      );
    });
    await new Promise<void>((resolve) => mockServer!.listen(0, "127.0.0.1", () => resolve()));
    const serverPort = (mockServer.address() as net.AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${serverPort}`;

    // Chain 2: Zero-`package.json` external project Vitest API suite via packaged binary
    const canonicalSuitesDir = resolveCanonicalCandidate(externalSuitesDir, externalSuitesDir);
    const canonicalRuntimeDir = resolveCanonicalCandidate(externalRuntimeDir, externalRuntimeDir);
    const canonicalUnpackedNm = resolveCanonicalCandidate(unpackedNodeModules, unpackedNodeModules);

    const apiSuiteFile = path.join(canonicalSuitesDir, "TC-API-001.test.ts");
    fs.writeFileSync(
      apiSuiteFile,
      [
        'import { describe, expect, it } from "vitest";',
        "",
        'describe("Packaged Vitest Zero-Dep API Suite", () => {',
        '  it("TC-API-001 verifies live HTTP JSON response", async () => {',
        "    const resp = await fetch(`${process.env.SUT_API_BASE_URL}/api/ping`);",
        "    expect(resp.status).toBe(200);",
        "    const data = await resp.json();",
        '    expect(data.runtime).toBe("packaged-app-unpacked");',
        "  });",
        "});",
        "",
      ].join("\n"),
      "utf8"
    );

    const vitestJsonOut = path.join(canonicalRuntimeDir, "vitest-m4-report.json");
    const vitestConfigPath = path.join(canonicalRuntimeDir, "vitest.config.mjs");
    const vitestEntryUnpacked = path.join(canonicalUnpackedNm, "vitest", "dist", "index.js");
    const vitestCliUnpacked = path.join(canonicalUnpackedNm, "vitest", "vitest.mjs");

    fs.writeFileSync(
      vitestConfigPath,
      [
        "export default {",
        `  root: ${JSON.stringify(canonicalSuitesDir)},`,
        `  cacheDir: ${JSON.stringify(path.join(canonicalRuntimeDir, "vite-cache"))},`,
        "  resolve: {",
        `    alias: [{ find: /^vitest$/, replacement: ${JSON.stringify(vitestEntryUnpacked)} }],`,
        "  },",
        "  server: {",
        "    fs: {",
        "      strict: false,",
        `      allow: ${JSON.stringify([
          canonicalSuitesDir,
          canonicalRuntimeDir,
          canonicalUnpackedNm,
        ])},`,
        "    },",
        "  },",
        "  test: {",
        `    root: ${JSON.stringify(canonicalSuitesDir)},`,
        '    include: ["TC-API-001.test.ts"],',
        "    fileParallelism: false,",
        '    reporters: ["default", "json"],',
        `    outputFile: { json: ${JSON.stringify(vitestJsonOut)} },`,
        "    watch: false,",
        "  },",
        "};",
        "",
      ].join("\n"),
      "utf8"
    );

    const vitestRun = await runCommandAsync({
      command: pkgTarget.executablePath,
      args: [vitestCliUnpacked, "run", "--config", vitestConfigPath],
      cwd: externalEmptySutDir,
      env: {
        ...baseSubprocessEnv,
        SUT_API_BASE_URL: baseUrl,
        NODE_PATH: canonicalUnpackedNm,
      },
      timeoutMs: 60_000,
    });
    assert.equal(vitestRun.timedOut, false, "Packaged Vitest execution timed out");
    assert.equal(
      vitestRun.exitCode,
      0,
      `Packaged Vitest failed (exit=${vitestRun.exitCode}): ${vitestRun.stderr || vitestRun.stdout}`
    );
    assert.ok(fs.existsSync(vitestJsonOut), "Packaged Vitest did not emit JSON report");
    const vitestReport = JSON.parse(fs.readFileSync(vitestJsonOut, "utf8")) as {
      numPassedTests?: number;
      success?: boolean;
    };
    assert.equal(vitestReport.success, true);
    assert.equal(vitestReport.numPassedTests, 1);

    // Chain 3: Zero-`package.json` external project `@playwright/test` + live CDP browser
    browserHub = new BrowserCdpHub(externalWorkspaceDir, {
      onStateChanged: () => {},
      onScreencastFrame: () => {},
      onAgentAction: () => {},
    });
    await browserHub.configureProject({
      projectId: "m4-e2e",
      projectWorkspaceDir: externalWorkspaceDir,
      frontendUrl: baseUrl,
    });
    const browserState = await browserHub.ensureStarted("m4-e2e");
    assert.ok(browserState.cdpEndpoint, "Controlled browser must expose cdpEndpoint");

    const e2eSpecFile = path.join(canonicalSuitesDir, "TC-UI-001.spec.ts");
    fs.writeFileSync(
      e2eSpecFile,
      [
        'import { test, expect } from "@playwright/test";',
        "",
        'test("TC-UI-001 renders live page via packaged Playwright Test over CDP", async ({ page }) => {',
        '  await page.goto("/");',
        '  await expect(page).toHaveTitle("Packaged M4 Stage");',
        '  await expect(page.locator("#stage-banner")).toHaveText("Packaged E2E Verified");',
        "});",
        "",
      ].join("\n"),
      "utf8"
    );

    const preloadPath = path.join(canonicalRuntimeDir, "cdp-preload.cjs");
    fs.writeFileSync(preloadPath, buildPackagedCdpPreloadScript(), "utf8");

    const pwJsonOut = path.join(canonicalRuntimeDir, "playwright-m4-report.json");
    const pwConfigPath = path.join(canonicalRuntimeDir, "playwright.config.cjs");
    const pwCliUnpacked = path.join(canonicalUnpackedNm, "@playwright", "test", "cli.js");

    fs.writeFileSync(
      pwConfigPath,
      `module.exports = ${JSON.stringify(
        {
          testDir: canonicalSuitesDir,
          testMatch: ["TC-UI-001.spec.ts"],
          workers: 1,
          retries: 0,
          timeout: 30_000,
          outputDir: path.join(canonicalRuntimeDir, "pw-artifacts"),
          reporter: [["json", { outputFile: pwJsonOut }]],
          use: {
            baseURL: baseUrl,
            screenshot: "only-on-failure",
            trace: "off",
          },
        },
        null,
        2
      )};\n`,
      "utf8"
    );

    const pwRun = await runCommandAsync({
      command: pkgTarget.executablePath,
      args: ["--require", preloadPath, pwCliUnpacked, "test", "--config", pwConfigPath],
      cwd: externalEmptySutDir,
      env: {
        ...baseSubprocessEnv,
        PI_QA_HOST_NODE_MODULES: canonicalUnpackedNm,
        PI_QA_CDP_ENDPOINT: browserState.cdpEndpoint,
        NODE_OPTIONS: `--require ${quoteForNodeOptions(preloadPath)}`,
      },
      timeoutMs: 60_000,
    });
    assert.equal(pwRun.timedOut, false, "Packaged @playwright/test execution timed out");
    assert.equal(
      pwRun.exitCode,
      0,
      `Packaged @playwright/test failed (exit=${pwRun.exitCode}): ${pwRun.stderr || pwRun.stdout}`
    );
    assert.ok(fs.existsSync(pwJsonOut), "Packaged @playwright/test did not emit JSON report");
    const pwReport = JSON.parse(fs.readFileSync(pwJsonOut, "utf8")) as {
      stats?: { expected?: number; unexpected?: number };
    };
    assert.equal(pwReport.stats?.expected, 1);
    assert.equal(pwReport.stats?.unexpected, 0);
    assert.equal(
      browserHub.getState("m4-e2e").running,
      true,
      "Live CDP controlled browser must remain running after packaged E2E suite completes"
    );

    // Ensure external zero-dependency SUT directory remained 100% clean
    assert.deepEqual(
      fs.readdirSync(externalEmptySutDir),
      [],
      "External zero-package.json SUT directory must remain 100% untouched"
    );

    console.log(
      `✅ verify-m4: Icon Suite (1024x1024 PNG + 6-frame ICO + Retina ICNS) + Ad-Hoc Codesign + Packaged Smoke (isPackaged=true, isolated userData/qa-workspace, 4 skills, Finder PATH hydrated) + Unpacked @playwright/mcp (${mcpCheck.stdout.trim()}) + Packaged Vitest (PASS 1) + Packaged @playwright/test over Live CDP (PASS 1) ALL PASSED.`
    );
  } finally {
    await browserHub?.dispose().catch(() => undefined);
    if (mockServer) {
      mockServer.closeAllConnections?.();
      await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
    }
    try {
      fs.rmSync(tmpRoot, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 300,
      });
    } catch {
      // Ignore transient EBUSY handle release race on Windows exit
    }
  }
}

void main().catch((err) => {
  console.error("❌ verify-m4 failed:", err);
  process.exit(1);
});
