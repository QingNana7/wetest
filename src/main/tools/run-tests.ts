import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type {
  DrawerAutoOpenEvent,
  ProjectProfile,
  ToastNotice,
} from "../../shared/ipc-types.js";
import type { BrowserCdpHub } from "../services/browser-cdp-hub.js";
import {
  executeDualTrackTests,
  type RunTestsDetails,
} from "../services/test-runner.js";

export const RunTestsParamsSchema = Type.Object({
  track: Type.Optional(
    Type.Union(
      [
        Type.Literal("auto"),
        Type.Literal("all"),
        Type.Literal("api"),
        Type.Literal("e2e"),
      ],
      {
        description:
          "测试执行轨：auto（默认，指定 file 时按后缀自动选轨，未指定时执行 suites/ 下所有已存在轨）、all、api（Vitest *.test.ts）、e2e（Playwright *.spec.ts）",
      }
    )
  ),
  file: Type.Optional(
    Type.String({
      description:
        "可选：仅运行 suites/ 下的单个测试脚本文件（如 'orders.test.ts' 或 'qa-workspace/suites/dashboard.spec.ts'）",
    })
  ),
  caseIds: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "可选：按测试用例编号精准挑跑（如 ['TC-API-001', 'TC-UI-002']），自动转换为 Vitest -t 与 Playwright -g 筛选",
    })
  ),
  grep: Type.Optional(
    Type.String({
      description: "可选：按用例标题正则筛选（可与 caseIds 组合或单独使用）",
    })
  ),
  timeoutMs: Type.Optional(
    Type.Number({
      description: "可选：单条用例超时毫秒数（默认 30000，自动夹紧范围 3000..120000）",
    })
  ),
});

export interface RunTestsToolOptions {
  sessionCwd: string;
  effectiveProjectId: string;
  projectWorkspaceDir: string;
  browserHub?: BrowserCdpHub;
  getProjectProfile: () => ProjectProfile | null;
  getSessionFile: () => string;
  getActiveProjectId: () => string;
  onDrawerAutoOpen: (ev: DrawerAutoOpenEvent) => void;
  onToast?: (notice: ToastNotice) => void;
}

export function createRunTestsToolDefinition(options: RunTestsToolOptions) {
  return defineTool<typeof RunTestsParamsSchema, RunTestsDetails>({
    name: "run_tests",
    label: "执行测试套件",
    description:
      "在异步子进程中直接复用宿主内置 Vitest（API 轨 *.test.ts）与 Playwright Test（E2E 轨 *.spec.ts）执行 suites/ 下的标准测试脚本（被测项目零 Node 依赖），自动通过 connectOverCDP 桥接右栏受控浏览器实时同屏直播、自动注入 storageState.json 登录态、支持按 caseIds 精准挑跑、执行前后对比被测目录文件快照防篡改，并将结构化运行结果与失败截图归档至只读 evidence/runs/*.json。",
    promptSnippet:
      "执行 suites/ 下的标准 Vitest / Playwright 测试套件（支持 caseIds 按 TC-xxx 编号精准挑跑、右栏浏览器实时直播、登录态自动复用与被测目录快照校验）",
    promptGuidelines: [
      "当 suites/ 下已有对应 *.test.ts 或 *.spec.ts 脚本时，回归复测优先调用 run_tests，并通过 caseIds 传入目标 TC-xxx 编号精准挑跑。",
      "若 suites/ 下尚无对应脚本，严禁盲写脚本跑 run_tests 充数；必须先通过右栏浏览器 mcp__playwright__* 或 http_probe 真实跑通核实后再落盘标准脚本。",
      "当 run_tests 返回 FAIL 徽章时，按四类归因处理：若确认属于产品真缺陷（FAIL_PRODUCT），严禁改松脚本断言抹绿，须附源码行号与 evidence/runs/ 证据写入《测试报告》。",
    ],
    parameters: RunTestsParamsSchema,
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) {
        throw new Error("Operation aborted");
      }

      const project = options.getProjectProfile();
      const result = await executeDualTrackTests({
        sessionCwd: options.sessionCwd,
        projectWorkspaceDir: options.projectWorkspaceDir,
        effectiveProjectId: options.effectiveProjectId,
        targetRootDir: project?.rootDir,
        frontendUrl: project?.frontendUrl,
        apiBaseUrl: project?.apiBaseUrl,
        browserHub: options.browserHub,
        getSessionFile: options.getSessionFile,
        getActiveProjectId: options.getActiveProjectId,
        onDrawerAutoOpen: options.onDrawerAutoOpen,
        onToast: options.onToast,
        track: params.track,
        file: params.file,
        caseIds: params.caseIds,
        grep: params.grep,
        timeoutMs: params.timeoutMs,
        signal,
      });

      return {
        isError: result.isError,
        content: [{ type: "text", text: result.text }],
        details: result.details,
      };
    },
  });
}
