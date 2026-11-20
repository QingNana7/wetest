import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ConfigStore } from "../src/main/config-store.js";
import type { GuardBoundaryContext } from "../src/main/guards/path-secret-guard.js";
import { PiSessionHost } from "../src/main/pi-session-host.js";
import {
  createHttpProbeToolDefinition,
  redactHttpProbeArgsForPreview,
  resolveProbeTargetUrl,
  type HttpProbeDetails,
} from "../src/main/tools/http-probe.js";
import { projectSessionTranscript } from "../src/main/transcript-projector.js";
import type { ProjectProfile } from "../src/shared/ipc-types.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-http-probe-verify-"));
const sutDir = path.join(tmpRoot, "sample-api-sut");
const wsRoot = path.join(tmpRoot, "qa-workspace");

fs.mkdirSync(sutDir, { recursive: true });
fs.writeFileSync(path.join(sutDir, ".env"), "JWT_SECRET=DANGER_ENV_SECRET_000\n", "utf-8");

const store = new ConfigStore(wsRoot);
const { project: savedProject } = store.upsertProject({
  name: "Sample API SUT",
  rootDir: sutDir,
  frontendUrl: "",
  apiBaseUrl: "",
});
const dirs = store.ensureProjectWorkspaceDirs(savedProject.slug);

fs.mkdirSync(path.join(dirs.evidenceDir, "auth"), { recursive: true });
fs.writeFileSync(
  path.join(dirs.attachmentsDir, "sample.txt"),
  "ATTACHMENT_SAMPLE_PAYLOAD_OK",
  "utf-8"
);

// Recorded server observations
let serverReceivedCookieHeaders: string[] = [];
let couponRemainingStock = 1;
let currentRaceInFlight = 0;
let maxRaceInFlight = 0;
let multipartRequestCount = 0;

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const rawBody = Buffer.concat(chunks).toString("utf-8");

    if (reqUrl.pathname === "/api/v1/items" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ items: [{ id: 1, name: "Keyboard" }], hitPath: reqUrl.pathname }));
      return;
    }

    if (reqUrl.pathname === "/api/v1/login" && req.method === "POST") {
      const bodyJson = JSON.parse(rawBody || "{}") as { username?: string; password?: string };
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": "resp_sid=RESP_COOKIE_SECRET_888; Path=/; HttpOnly",
      });
      res.end(
        JSON.stringify({
          ok: Boolean(bodyJson.username && bodyJson.password),
          token: "DYNAMIC_JWT_TOKEN_555",
          userId: "u-101",
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/v1/profile" && req.method === "GET") {
      const auth = req.headers.authorization ?? "";
      if (auth !== "Bearer DYNAMIC_JWT_TOKEN_555") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ userId: "u-101", role: "tester" }));
      return;
    }

    if (reqUrl.pathname === "/api/v1/session-check" && req.method === "GET") {
      const cookieHdr = req.headers.cookie ?? "";
      serverReceivedCookieHeaders.push(cookieHdr);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          authenticated: cookieHdr.includes("qa_auth_sid=SAVED_COOKIE_TOPSECRET_333"),
          hasForeignCookie: cookieHdr.includes("EXT_FOREIGN_COOKIE_444"),
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/v1/claim-coupon" && req.method === "POST") {
      currentRaceInFlight += 1;
      if (currentRaceInFlight > maxRaceInFlight) {
        maxRaceInFlight = currentRaceInFlight;
      }
      setTimeout(() => {
        currentRaceInFlight -= 1;
        if (couponRemainingStock > 0) {
          couponRemainingStock -= 1;
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ claimed: true, remaining: couponRemainingStock }));
        } else {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ claimed: false, error: "SOLD_OUT" }));
        }
      }, 45);
      return;
    }

    if (reqUrl.pathname === "/api/v1/upload" && req.method === "POST") {
      multipartRequestCount += 1;
      const contentType = req.headers["content-type"] ?? "";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          isMultipart: contentType.startsWith("multipart/form-data; boundary="),
          hasFieldTag: rawBody.includes('name="category"') && rawBody.includes("invoice"),
          hasFilePayload:
            rawBody.includes('filename="sample.txt"') &&
            rawBody.includes("ATTACHMENT_SAMPLE_PAYLOAD_OK"),
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/v1/slow" && req.method === "GET") {
      const timer = setTimeout(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ slow: true }));
      }, 5000);
      req.on("close", () => clearTimeout(timer));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found", path: reqUrl.pathname }));
  });
});

async function main(): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const port = addr.port;
  const baseApiUrl = `http://127.0.0.1:${port}/api/v1`;

  let liveProfile: ProjectProfile | null = {
    ...savedProject,
    apiBaseUrl: baseApiUrl,
    frontendUrl: "",
  };

  const guardCtx: GuardBoundaryContext = {
    sessionCwd: sutDir,
    targetRootDir: sutDir,
    projectWorkspaceDir: dirs.projectWorkspaceDir,
    skillDirs: [],
  };

  const toolDef = createHttpProbeToolDefinition({
    sessionCwd: sutDir,
    projectWorkspaceDir: dirs.projectWorkspaceDir,
    guardCtx,
    getProjectProfile: () => liveProfile,
  });

  const runProbe = async (
    params: Parameters<typeof toolDef.execute>[1],
    signal?: AbortSignal
  ) => {
    return toolDef.execute("tc-verify", params, signal, undefined, {} as never);
  };

  // ---------------------------------------------------------------------------
  // 1. Relative URL joining, `/api/v1` prefix dedup, unbound full URL, and SSRF / non-HTTP block
  // ---------------------------------------------------------------------------
  const rShort = await runProbe({ url: "/items" });
  assert.equal(rShort.isError, false);
  const rShortDetails = rShort.details as HttpProbeDetails;
  assert.deepEqual(rShortDetails.badges, [{ label: "200 OK", tone: "pass" }]);

  const rDupPrefix = await runProbe({ url: "/api/v1/items" });
  assert.equal(rDupPrefix.isError, false);
  const dupText = rDupPrefix.content[0]?.type === "text" ? rDupPrefix.content[0].text : "";
  assert.ok(dupText.includes(`http://127.0.0.1:${port}/api/v1/items`));
  assert.ok(!dupText.includes("/api/v1/api/v1"));

  // Temporarily clear `apiBaseUrl` -> full URL works, relative URL gives Chinese prompt
  liveProfile = { ...savedProject, apiBaseUrl: "", frontendUrl: "" };
  const rFullNoBase = await runProbe({ url: `http://127.0.0.1:${port}/api/v1/items` });
  assert.equal(rFullNoBase.isError, false);
  const rMissingBase = await runProbe({ url: "/items" });
  assert.equal(rMissingBase.isError, true);
  assert.ok(
    (rMissingBase.content[0]?.type === "text" ? rMissingBase.content[0].text : "").includes(
      "缺少基准 URL"
    )
  );
  liveProfile = { ...savedProject, apiBaseUrl: baseApiUrl, frontendUrl: "" };

  assert.equal(resolveProbeTargetUrl("file:///etc/passwd", liveProfile).ok, false);
  assert.equal(
    resolveProbeTargetUrl("http://169.254.169.254/latest/meta-data/", liveProfile).ok,
    false
  );
  const rBlockedScheme = await runProbe({ url: "file:///etc/passwd" });
  assert.equal(rBlockedScheme.isError, true);
  const rBlockedSsrf = await runProbe({ url: "http://169.254.169.254/latest/meta-data/" });
  assert.equal(rBlockedSsrf.isError, true);

  // ---------------------------------------------------------------------------
  // 2. POST login -> dynamic token chaining in GET + full secret redaction in receipt & preview
  // ---------------------------------------------------------------------------
  const loginArgs = {
    method: "POST" as const,
    url: "/login",
    body: {
      username: "qa_tester",
      password: "PLAIN_LOGIN_PASSWORD_777",
    },
  };
  const loginRes = await runProbe(loginArgs);
  assert.equal(loginRes.isError, false);
  const loginText = loginRes.content[0]?.type === "text" ? loginRes.content[0].text : "";
  // Current-turn LLM output preserves response business token so model can chain subsequent API calls
  assert.ok(loginText.includes("DYNAMIC_JWT_TOKEN_555"));
  // Set-Cookie header in model output must be redacted
  assert.ok(!loginText.includes("RESP_COOKIE_SECRET_888"));

  const loginDetails = loginRes.details as HttpProbeDetails;
  assert.ok(loginDetails.evidenceRelPath?.startsWith("qa-workspace/evidence/http/"));
  const loginReceiptAbs = path.join(
    dirs.projectWorkspaceDir,
    loginDetails.evidenceRelPath!.replace(/^qa-workspace\//, "")
  );
  const loginReceiptRaw = fs.readFileSync(loginReceiptAbs, "utf-8");
  assert.ok(!loginReceiptRaw.includes("PLAIN_LOGIN_PASSWORD_777"), "Password must be redacted in receipt");
  assert.ok(!loginReceiptRaw.includes("RESP_COOKIE_SECRET_888"), "Set-Cookie must be redacted in receipt");
  assert.ok(!loginReceiptRaw.includes("DYNAMIC_JWT_TOKEN_555"), "Response token must be redacted in receipt");

  const profileArgs = {
    method: "GET" as const,
    url: "/profile",
    headers: {
      Authorization: "Bearer DYNAMIC_JWT_TOKEN_555",
    },
  };
  const previewRedacted = JSON.stringify(redactHttpProbeArgsForPreview(profileArgs));
  assert.ok(!previewRedacted.includes("DYNAMIC_JWT_TOKEN_555"));
  assert.ok(previewRedacted.includes("[REDACTED]"));

  const profileRes = await runProbe(profileArgs);
  assert.equal(profileRes.isError, false);
  const profileReceiptAbs = path.join(
    dirs.projectWorkspaceDir,
    (profileRes.details as HttpProbeDetails).evidenceRelPath!.replace(/^qa-workspace\//, "")
  );
  assert.ok(
    !fs.readFileSync(profileReceiptAbs, "utf-8").includes("DYNAMIC_JWT_TOKEN_555"),
    "Authorization header must be redacted in receipt"
  );

  // ---------------------------------------------------------------------------
  // 3. `storageState.json` same-origin Cookie injection, cross-origin isolation & 0-plaintext leak
  // ---------------------------------------------------------------------------
  fs.writeFileSync(
    path.join(dirs.evidenceDir, "auth", "storageState.json"),
    JSON.stringify({
      cookies: [
        {
          name: "qa_auth_sid",
          value: "SAVED_COOKIE_TOPSECRET_333",
          domain: "127.0.0.1",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: false,
        },
        {
          name: "foreign_sid",
          value: "EXT_FOREIGN_COOKIE_444",
          domain: ".foreign-untrusted.example",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: false,
        },
      ],
      origins: [{ origin: `http://127.0.0.1:${port}` }],
    }),
    "utf-8"
  );

  serverReceivedCookieHeaders = [];
  const authCheckRes = await runProbe({ url: "/session-check" });
  assert.equal(authCheckRes.isError, false);
  assert.equal(serverReceivedCookieHeaders.length, 1);
  assert.ok(
    serverReceivedCookieHeaders[0].includes("qa_auth_sid=SAVED_COOKIE_TOPSECRET_333"),
    "Same-origin server must receive saved storageState cookie"
  );
  assert.ok(
    !serverReceivedCookieHeaders[0].includes("EXT_FOREIGN_COOKIE_444"),
    "Foreign cookie must not be attached"
  );

  const authCheckText = authCheckRes.content[0]?.type === "text" ? authCheckRes.content[0].text : "";
  const authDetailsJson = JSON.stringify(authCheckRes.details);
  const authReceiptAbs = path.join(
    dirs.projectWorkspaceDir,
    (authCheckRes.details as HttpProbeDetails).evidenceRelPath!.replace(/^qa-workspace\//, "")
  );
  const authReceiptRaw = fs.readFileSync(authReceiptAbs, "utf-8");

  assert.equal(authCheckText.includes("SAVED_COOKIE_TOPSECRET_333"), false);
  assert.equal(authDetailsJson.includes("SAVED_COOKIE_TOPSECRET_333"), false);
  assert.equal(authReceiptRaw.includes("SAVED_COOKIE_TOPSECRET_333"), false);

  // Non-bound cross-origin domain request must inject 0 cookies even if cookie domain matched `.foreign-untrusted.example`
  const crossOriginRes = await runProbe({
    url: "http://api.foreign-untrusted.example:9/ping",
    timeoutMs: 600,
  });
  assert.equal((crossOriginRes.details as HttpProbeDetails).autoInjectedCookieCount, 0);
  const crossReceiptAbs = path.join(
    dirs.projectWorkspaceDir,
    (crossOriginRes.details as HttpProbeDetails).evidenceRelPath!.replace(/^qa-workspace\//, "")
  );
  assert.equal(fs.readFileSync(crossReceiptAbs, "utf-8").includes("EXT_FOREIGN_COOKIE_444"), false);
  assert.equal(fs.readFileSync(crossReceiptAbs, "utf-8").includes("SAVED_COOKIE_TOPSECRET_333"), false);

  // Also verify RFC 6265 host-only isolation between `localhost` and `127.0.0.1`
  serverReceivedCookieHeaders = [];
  await runProbe({ url: `http://localhost:${port}/api/v1/session-check` });
  assert.equal(serverReceivedCookieHeaders.length, 1);
  assert.equal(
    serverReceivedCookieHeaders[0].includes("SAVED_COOKIE_TOPSECRET_333"),
    false,
    "Host-only 127.0.0.1 cookie must not leak to localhost"
  );

  // ---------------------------------------------------------------------------
  // 4. `concurrency: 5` race detection (`201 ×1` + `409 ×4`) & `concurrency: 6` rejection
  // ---------------------------------------------------------------------------
  couponRemainingStock = 1;
  maxRaceInFlight = 0;
  const raceRes = await runProbe({
    method: "POST",
    url: "/claim-coupon",
    body: { couponCode: "LIMITED_1" },
    concurrency: 5,
  });
  assert.equal(raceRes.isError, false);
  assert.ok(maxRaceInFlight >= 2, `Expected concurrent in-flight requests >= 2, got ${maxRaceInFlight}`);
  const raceDetails = raceRes.details as HttpProbeDetails;
  assert.deepEqual(raceDetails.badges, [
    { label: "201 ×1", tone: "pass" },
    { label: "409 ×4", tone: "warn" },
  ]);

  const overConcurrencyRes = await runProbe({
    method: "POST",
    url: "/claim-coupon",
    concurrency: 6 as never,
  });
  assert.equal(overConcurrencyRes.isError, true);
  assert.ok(
    (overConcurrencyRes.content[0]?.type === "text" ? overConcurrencyRes.content[0].text : "").includes(
      "1..5"
    )
  );

  // ---------------------------------------------------------------------------
  // 5. Multipart file upload (`qa-workspace/attachments/...` allowed; `.env` & `storageState.json` blocked)
  // ---------------------------------------------------------------------------
  multipartRequestCount = 0;
  const mpOk = await runProbe({
    method: "POST",
    url: "/upload",
    multipart: {
      fields: { category: "invoice" },
      files: [{ field: "doc", path: "qa-workspace/attachments/sample.txt" }],
    },
  });
  assert.equal(mpOk.isError, false);
  assert.equal(multipartRequestCount, 1);
  const mpOkText = mpOk.content[0]?.type === "text" ? mpOk.content[0].text : "";
  assert.ok(mpOkText.includes('"isMultipart":true'));
  assert.ok(mpOkText.includes('"hasFieldTag":true'));
  assert.ok(mpOkText.includes('"hasFilePayload":true'));

  const mpBlockedEnv = await runProbe({
    method: "POST",
    url: "/upload",
    multipart: {
      files: [{ field: "secret", path: ".env" }],
    },
  });
  assert.equal(mpBlockedEnv.isError, true);
  assert.equal(multipartRequestCount, 1, "Blocked .env upload must never reach server");
  assert.ok(
    (mpBlockedEnv.content[0]?.type === "text" ? mpBlockedEnv.content[0].text : "").includes("拦截")
  );

  const mpBlockedAuth = await runProbe({
    method: "POST",
    url: "/upload",
    multipart: {
      files: [{ field: "auth", path: "qa-workspace/evidence/auth/storageState.json" }],
    },
  });
  assert.equal(mpBlockedAuth.isError, true);
  assert.equal(multipartRequestCount, 1, "Blocked storageState.json upload must never reach server");
  assert.ok(
    (mpBlockedAuth.content[0]?.type === "text" ? mpBlockedAuth.content[0].text : "").includes("拦截")
  );

  // ---------------------------------------------------------------------------
  // 6. `AbortSignal` immediate cancellation on slow endpoint
  // ---------------------------------------------------------------------------
  const ac = new AbortController();
  const abortTimer = setTimeout(() => ac.abort(), 70);
  const abortStart = performance.now();
  await assert.rejects(
    () => runProbe({ method: "GET", url: "/slow", timeoutMs: 15000 }, ac.signal),
    /aborted/i
  );
  clearTimeout(abortTimer);
  const abortElapsed = performance.now() - abortStart;
  assert.ok(abortElapsed < 1500, `Expected immediate abort (<1500ms), took ${Math.round(abortElapsed)}ms`);

  // ---------------------------------------------------------------------------
  // 7. `PiSessionHost` registration + `projectSessionTranscript` badge & redaction restoration
  // ---------------------------------------------------------------------------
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
  await host.ensureActiveSessionView(savedProject.id);

  const sm = SessionManager.inMemory(sutDir);
  sm.appendMessage({
    role: "user",
    content: "验证优惠券并发防超卖",
    timestamp: Date.now(),
  } as never);
  sm.appendMessage({
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "tc-probe-hist",
        name: "http_probe",
        arguments: {
          method: "POST",
          url: "/claim-coupon",
          concurrency: 5,
          headers: {
            Authorization: "Bearer HIST_SECRET_BEARER_111",
          },
          body: {
            password: "HIST_SECRET_PASSWORD_222",
            couponCode: "LIMITED_1",
          },
        },
      },
    ],
    api: "openai-completions",
    provider: "openai",
    model: "gpt-4o",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: Date.now() + 5,
  } as never);
  sm.appendMessage({
    role: "toolResult",
    toolCallId: "tc-probe-hist",
    toolName: "http_probe",
    content: [{ type: "text", text: "HTTP 探测结果: POST /claim-coupon (并发 ×5)" }],
    details: {
      badges: [
        { label: "201 ×1", tone: "pass" },
        { label: "409 ×4", tone: "warn" },
      ],
      evidenceRelPath: raceDetails.evidenceRelPath,
      statusSummary: "201 ×1, 409 ×4",
    },
    isError: false,
    durationMs: 52,
    timestamp: Date.now() + 57,
  } as never);

  const projected = projectSessionTranscript(
    sm,
    [],
    sutDir,
    dirs.reportsDir,
    false,
    dirs.projectWorkspaceDir
  );
  assert.equal(projected.length, 2);
  const histCard = projected[1].toolCards?.[0];
  assert.ok(histCard);
  assert.equal(histCard.summary, "POST /claim-coupon ×5");
  assert.deepEqual(histCard.badges, [
    { label: "201 ×1", tone: "pass" },
    { label: "409 ×4", tone: "warn" },
  ]);
  assert.equal(histCard.argsPreview.includes("HIST_SECRET_BEARER_111"), false);
  assert.equal(histCard.argsPreview.includes("HIST_SECRET_PASSWORD_222"), false);
  assert.ok(histCard.argsPreview.includes("[REDACTED]"));

  await host.disposeAll();
  console.log(
    "✅ verify-http-probe: ALL 7 URL/SSRF, Login->GET Token Chaining + Receipt Redaction, storageState Cookie Auto-Inject (0-leak), Concurrency=5 Race Badges, Multipart Guard, AbortSignal, and Transcript Restoration checks PASSED."
  );
}

main()
  .catch((err) => {
    console.error("❌ verify-http-probe failed:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
