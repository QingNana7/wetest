import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BRAND_CONFIG } from "../shared/brand-config.js";
import type {
  DrawerAutoOpenEvent,
  ProjectProfile,
  ToastNotice,
  WorkspaceDocKind,
} from "../shared/ipc-types.js";
import { evaluateSuiteWriteOrEditAstGate } from "./guards/ast-assertion-gate.js";
import {
  evaluateToolCallGuard,
  isInsideDirectory,
  resolveCanonicalCandidate,
  scrubSecretPathsFromToolOutput,
  type GuardBoundaryContext,
} from "./guards/path-secret-guard.js";
import {
  buildWorkspaceAssetSnapshot,
  CONNECTION_REFUSED_TEXT_RE,
  evaluateQaWorkflowGate,
  injectSnapshotIntoContextMessages,
} from "./guards/qa-workflow-gate.js";
import type { BrowserCdpHub } from "./services/browser-cdp-hub.js";
import { rewriteWorkspaceAliasInToolArgs } from "./services/composer-attachments.js";
import { createHttpProbeToolDefinition } from "./tools/http-probe.js";
import { createRunTestsToolDefinition } from "./tools/run-tests.js";

export type { WorkspaceDocKind };

export const INTERACTIVE_MCP_BROWSER_TOOLS = new Set([
  "mcp__playwright__browser_click",
  "mcp__playwright__browser_type",
  "mcp__playwright__browser_fill_form",
  "mcp__playwright__browser_select_option",
  "mcp__playwright__browser_check",
  "mcp__playwright__browser_uncheck",
  "mcp__playwright__browser_press_key",
  "mcp__playwright__browser_hover",
  "mcp__playwright__browser_drag",
]);

export function buildQaAppendPrompt(
  project: ProjectProfile | null,
  projectWorkspaceDir: string
): string {
  if (!project) {
    return `你是 ${BRAND_CONFIG.productName} 独立测试助手。当前尚未绑定被测项目目录；请引导用户在左侧栏点击「绑定项目」选择被测项目根目录后再执行文档审查或测试规划。`;
  }

  const casesDir = path.join(projectWorkspaceDir, "cases");
  const suitesDir = path.join(projectWorkspaceDir, "suites");
  const reportsDir = path.join(projectWorkspaceDir, "reports");
  const evidenceDir = path.join(projectWorkspaceDir, "evidence");
  const attachmentsDir = path.join(projectWorkspaceDir, "attachments");

  return [
    `## ${BRAND_CONFIG.productName} 工作区与边界契约`,
    `- 被测项目名称：${project.name}`,
    `- 被测项目根目录（100% 只读，严禁修改任何源码，已物理拉黑 .env / 私钥文件）：${project.rootDir}`,
    `- 前端页面 URL：${project.frontendUrl || "（未配置）"}`,
    `- 后端 API URL：${project.apiBaseUrl || "（未配置）"}`,
    `- 测试用例可写目录（write/edit 放行，存放中文 Markdown 用例清单）：${casesDir}`,
    `- 测试套件可写目录（write/edit 放行，存放标准 Playwright / Vitest 脚本）：${suitesDir}`,
    `- 测试报告可写目录（write/edit 放行，存放中文 Markdown 测试报告）：${reportsDir}`,
    `- 宿主真实证据只读目录（禁止模型写入，且已屏蔽 auth 登录态明文）：${evidenceDir}`,
    `- 用户导入附件只读目录（qa-workspace/attachments/... 可直接传给 read 或文件上传工具）：${attachmentsDir}`,
    "",
    "### 全局核心测试纪律",
    "1. **语言规范**：面向用户的过程说明、提问、《测试用例清单》与《测试报告》统一使用简体中文；`TC-xxx` 编号、URL、API 字段、文件路径、代码符号与归因枚举保留精确原样。",
    "2. **先查存量、问清缺项（严禁瞎编）**：开测前先查看 `cases/` 与 `suites/` 是否已有可复用资产；若缺少访问地址、测试账号/鉴权方式、测试样本或关键业务判定标准，一次性向用户问清，严禁编造账号、文件或隐藏规则。",
    "3. **文档定预期，源码只读查结构**：以项目需求/契约文档为对错标尺（Oracle）；只读使用 `find`/`grep`/`read`/`ls` 查看源码路由、字段、DOM 选择器与缺陷行号，严禁照抄错代码当预期。",
    "4. **四步闭环与环境阻塞立停**：① 用例经用户确认后带 `TC-UI-xxx` / `TC-API-xxx` 编号落盘 `cases/`（禁把构建/启动等环境检查写成业务用例）➔ ② 有匹配脚本且 `run_tests` 已启用时优先按编号复用；无脚本时必须先通过右栏受控浏览器 `mcp__playwright__*`（或 `http_probe`）真实跑通核实，再同步生成保留同编号的标准脚本存入 `suites/` ➔ ③ 遇到 `ERR_CONNECTION_REFUSED` 等服务未启动错误立即暂停刷屏，给出建议启动命令并引导用户在右栏「`>_ 终端`」启动服务；遇登录/验证码引导用户在右栏浏览器完成后点击「保存登录态」➔ ④ 失败按 `测试断言 <-> 文档契约 <-> 源码实现` 三方比对做四类归因（产品真缺陷 `FAIL_PRODUCT` 严禁改松断言抹绿）。",
    "5. **按需加载专项技能**：规划用例、执行 UI/API 测试或输出报告前，按 `<available_skills>` 提示使用 `read` 读取对应 `SKILL.md` 规范。",
  ].join("\n");
}

export interface QaGuardrailExtensionOptions {
  sessionCwd: string;
  effectiveProjectId: string;
  projectWorkspaceDir: string;
  guardCtx: GuardBoundaryContext;
  browserHub?: BrowserCdpHub;
  getProjectProfile?: () => ProjectProfile | null;
  getSessionFile: () => string;
  getActiveProjectId: () => string;
  hasPendingSteering: () => boolean;
  onDrawerAutoOpen: (ev: DrawerAutoOpenEvent) => void;
  onWorkspaceDocWritten: (docPath: string, kind: WorkspaceDocKind) => void;
  onToast?: (notice: ToastNotice) => void;
}

export function anchorCanonicalFileInDir(
  resolvedCanonical: string,
  dirPath: string
): string | undefined {
  if (!isInsideDirectory(resolvedCanonical, dirPath)) {
    return undefined;
  }
  const canonicalDir = resolveCanonicalCandidate(dirPath, dirPath);
  const rel = path.relative(canonicalDir, resolvedCanonical);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return undefined;
  }
  return path.join(path.resolve(dirPath), rel);
}

export function createQaGuardrailExtension(
  options: QaGuardrailExtensionOptions
): (pi: ExtensionAPI) => void {
  const {
    sessionCwd,
    effectiveProjectId,
    projectWorkspaceDir,
    guardCtx,
    browserHub,
    getSessionFile,
    getActiveProjectId,
    hasPendingSteering,
    onDrawerAutoOpen,
    onWorkspaceDocWritten,
  } = options;

  let frozenTurnSnapshot = "";
  let recentConnectionRefused = false;

  return (pi: ExtensionAPI) => {
    pi.registerTool(
      createHttpProbeToolDefinition({
        sessionCwd,
        projectWorkspaceDir,
        guardCtx,
        getProjectProfile: () => options.getProjectProfile?.() ?? null,
      })
    );

    pi.registerTool(
      createRunTestsToolDefinition({
        sessionCwd,
        effectiveProjectId,
        projectWorkspaceDir,
        browserHub,
        getProjectProfile: () => options.getProjectProfile?.() ?? null,
        getSessionFile,
        getActiveProjectId,
        onDrawerAutoOpen,
        onToast: options.onToast,
      })
    );

    pi.on("before_agent_start", () => {
      recentConnectionRefused = false;
      if (options.getProjectProfile?.()) {
        frozenTurnSnapshot = buildWorkspaceAssetSnapshot(projectWorkspaceDir);
      } else {
        frozenTurnSnapshot = "";
      }
    });

    pi.on("context_with_system", (event) => {
      if (!options.getProjectProfile?.()) {
        return undefined;
      }
      const snap =
        frozenTurnSnapshot || buildWorkspaceAssetSnapshot(projectWorkspaceDir);
      const injected = injectSnapshotIntoContextMessages(event.messages, snap);
      if (injected) {
        return { messages: injected };
      }
      return undefined;
    });

    pi.on("tool_call", async (event) => {
      if (hasPendingSteering()) {
        return {
          block: true,
          reason: "Skipped because new user input is waiting.",
        };
      }
      const inputObj = (event.input ?? {}) as Record<string, unknown>;
      rewriteWorkspaceAliasInToolArgs(inputObj, sessionCwd, projectWorkspaceDir);
      const decision = evaluateToolCallGuard(event.toolName, inputObj, guardCtx);
      if (!decision.allowed) {
        return {
          block: true,
          reason: decision.reason ?? `安全护栏已阻止工具 "${event.toolName}"。`,
        };
      }
      const astDecision = evaluateSuiteWriteOrEditAstGate(
        event.toolName,
        inputObj,
        sessionCwd,
        projectWorkspaceDir
      );
      if (!astDecision.allowed) {
        return {
          block: true,
          reason: astDecision.reason ?? "安全护栏已拦截不合规的测试脚本写入。",
        };
      }
      const wfDecision = evaluateQaWorkflowGate({
        toolName: event.toolName,
        input: inputObj,
        sessionCwd,
        projectWorkspaceDir,
        recentConnectionRefused,
      });
      if (!wfDecision.allowed) {
        return {
          block: true,
          reason: wfDecision.reason ?? "测试纪律护栏已拦截当前写入操作。",
        };
      }
      if (event.toolName.startsWith("mcp__playwright__")) {
        const sFile = getSessionFile();
        if (sFile) {
          await browserHub?.beginAgentBrowserTool(effectiveProjectId, sFile);
        }
        const currentActivePid = getActiveProjectId();
        if (currentActivePid === effectiveProjectId) {
          onDrawerAutoOpen({
            tab: "browser",
            reason: `正在执行浏览器操作 (${event.toolName})`,
          });
        }
        if (
          browserHub?.getVisualPacing() &&
          INTERACTIVE_MCP_BROWSER_TOOLS.has(event.toolName)
        ) {
          await new Promise((r) => setTimeout(r, 90));
        }
      }
      return undefined;
    });

    pi.on("tool_result", async (event) => {
      if (
        event.toolName === "http_probe" ||
        event.toolName.startsWith("mcp__playwright__")
      ) {
        const resultText = event.content
          .filter((item): item is { type: "text"; text: string } => item.type === "text")
          .map((item) => item.text)
          .join("\n");
        if (CONNECTION_REFUSED_TEXT_RE.test(resultText)) {
          recentConnectionRefused = true;
        } else if (!event.isError) {
          recentConnectionRefused = false;
        }
      } else if (event.toolName === "run_tests" && !event.isError) {
        recentConnectionRefused = false;
      }

      if (event.toolName.startsWith("mcp__playwright__")) {
        if (
          browserHub?.getVisualPacing() &&
          INTERACTIVE_MCP_BROWSER_TOOLS.has(event.toolName)
        ) {
          await browserHub.captureActiveFrame(effectiveProjectId);
          await new Promise((r) => setTimeout(r, 420));
          await browserHub.captureActiveFrame(effectiveProjectId);
        } else {
          void browserHub?.captureActiveFrame(effectiveProjectId);
        }
        const sFile = getSessionFile();
        if (sFile) {
          browserHub?.endAgentBrowserTool(effectiveProjectId, sFile);
        }
      }

      if (
        (event.toolName === "write" || event.toolName === "edit") &&
        !event.isError &&
        typeof event.input?.path === "string"
      ) {
        const tempObj: Record<string, unknown> = { path: event.input.path };
        rewriteWorkspaceAliasInToolArgs(tempObj, sessionCwd, projectWorkspaceDir);
        const normalizedPath = String(tempObj.path);
        const resolved = resolveCanonicalCandidate(normalizedPath, sessionCwd);
        if (resolved.toLowerCase().endsWith(".md")) {
          const reportsDir = path.join(projectWorkspaceDir, "reports");
          const casesDir = path.join(projectWorkspaceDir, "cases");
          const anchoredReport = anchorCanonicalFileInDir(resolved, reportsDir);
          if (anchoredReport) {
            onWorkspaceDocWritten(anchoredReport, "reports");
          } else {
            const anchoredCases = anchorCanonicalFileInDir(resolved, casesDir);
            if (anchoredCases) {
              onWorkspaceDocWritten(anchoredCases, "cases");
            }
          }
        }
      }

      if (event.toolName === "grep" || event.toolName === "find" || event.toolName === "ls") {
        let modified = false;
        const nextContent = event.content.map((item) => {
          if (item.type === "text") {
            const scrubbed = scrubSecretPathsFromToolOutput(event.toolName, item.text);
            if (scrubbed !== item.text) {
              modified = true;
              return { ...item, text: scrubbed };
            }
          }
          return item;
        });
        if (modified) return { content: nextContent };
      }

      return undefined;
    });
  };
}
