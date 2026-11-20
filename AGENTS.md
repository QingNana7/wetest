# AGENTS.md — Pi QA Harness 硬性开发与架构准则

> 本文件为仓库最高优先级开发契约。任何 AI 编程助手或开发者在修改本仓库代码前，必须首先阅读并严格遵守以下核心铁律、安全边界与 Git 版本管理规范。详细架构与模块规格以 [`docs/BLUEPRINT.md`](./docs/BLUEPRINT.md) 为唯一权威母本。

---

## 一、 五条防跑偏核心铁律

1. **反“黑箱迷雾”与严禁抢跑**
   - 用户确认设计图、蓝图、文件清单或关闭预览窗口 **不等于** 批准跨阶段写代码；未经用户明确指令，严禁擅自推进下一里程碑。
   - 每个里程碑交付时，必须提供用户能在 **1 分钟内于 Electron 桌面窗口亲眼看到、亲手点击验证的验收步骤**，严禁仅凭命令行自检 `PASS` 交差。

2. **100% 零原生编译枷锁 & 严防连锁副作用**
   - **全仓严禁引入 Rust 或任何需要 `node-gyp` / `electron-rebuild` 编译的 C++ `.node` 原生模块**（如 `node-pty`、`better-sqlite3` 等）。
   - 跨平台终端统一使用纯 Node `child_process` 流桥接并默认注入 `FORCE_COLOR=1`；数据状态验证统一走受控 HTTP 接口读写回查，不设冗余本地查库工具。
   - 严禁启用会拦截 `Vitest` `worker_threads` 或导致 `Playwright` 子进程异常的 `node --permission` 实验性开关。

3. **Pi 原生与活跃社区优先，100% 纯本地免云账号**
   - 必须启用 `@earendil-works/pi-coding-agent` 的 `DefaultResourceLoader` 原生按需发现机制（`noSkills: false`、`noPromptTemplates: false`），完整支持内置 Skill、本地目录与社区 `pi-package` 的按需 `SKILL.md` 发现及提示词模板，并在每次 `reload()` 后将已发现技能/模板的真实目录动态并入 `guardCtx.skillDirs`，防止模型 `read` 社区包 `SKILL.md` 时被路径护栏误拦。
   - 浏览器 UI 自动化直接复用官方 `@playwright/mcp`（通过 `--cdp-endpoint` 共享右侧受控浏览器），严禁重复手搓残血浏览器控制工具。
   - 所有核心能力必须支持 100% 本地离线/自有 API Key 运行，零第三方商业平台账号强制绑定。

4. **零靶场内置耦合、异构后端零侵入支持、默认兼容 Windows**
   - 本仓库源码、提示词与内置 Skill 中 **严禁出现任何特定示例靶场或测试网店业务硬编码**。
   - 纯前端（Web UI）、纯后端（HTTP API）与全栈项目均为一等公民；测试运行器必须直接复用 `pi-qa-harness` 内置的 `vitest` 与 `@playwright/test` 依赖，**严禁要求 Go / Python / Java / Rust 等外部被测项目自行安装 Node 测试包**。
   - 会话缓存必须以规范化 `path.resolve(sessionFile)` 为主键（严禁用 Windows 下恒为 `0` 的 `ino` 做主键）；窗口标题栏、子进程拉起与打包配置默认按 **Windows + macOS 双平台开箱即用** 标准实现。

5. **真多轮对话主控 + 测试闭环四步纪律 + 重要变更即时同步文档**
   - 应用核心交互永远是人与单一持久化 Pi `AgentSession` 的自由多轮对话（完整支持 `< 1 / 2 >` 会话树分支、原位编辑重发与全场景中止撤回恢复），严禁退化为死板的单向批处理脚本。
   - 严格坚守写实对话驱动的四步测试纪律：
     1. **① 先弄清楚**：缺待测地址、测试账号或文档未定义判定标准时先一次性问清，严禁瞎猜编造；
     2. **② 用例确认落盘**：按完整业务闭环与同动作多样本合并原则，输出带统一编号 `TC-UI-xxx` / `TC-API-xxx` 的中文《测试用例清单》，用户确认后保存至 `qa-workspace/projects/<slug>/cases/`，范围未变时跨会话直接复用；
     3. **③ 首次真实摸索、同步生成脚本**：无匹配脚本时严禁盲猜页面直接写脚本充数，须先通过右栏受控浏览器 MCP / `http_probe` 真实摸索跑通，再同步生成保留同编号的标准脚本存入 `suites/`；
     4. **④ 按编号复用与四类归因更新**：后续在对话中通过 `run_tests` 复用脚本并支持按 `caseIds` 精准挑跑；遇失败严格区分四类归因——`FAIL_PRODUCT`（真缺陷，严禁私自改松断言抹绿，须附源码行号写报告）、`FAIL_AUTOMATION`（页面/需求正常改版导致选择器或预期过时，允许 `edit` 更新脚本）、`ENV_BLOCKED`（引导右栏终端起服务或手动登录存态）、`REQUIREMENT_GAP`（文档空白或歧义，询问用户定夺）。
   - 架构调整、关键决策与跨里程碑契约必须同步更新至 [`docs/BLUEPRINT.md`](./docs/BLUEPRINT.md)。

---

## 二、 物理安全、防伪与跨里程碑硬契约

1. **只读项目边界与敏感密钥黑名单（`src/main/guards/path-secret-guard.ts`）**
   - 彻底禁用 Agent 侧的 `bash` 与 `powershell` 工具。
   - 原生只读工具（`read` / `grep` / `find` / `ls`）严格限制在 **当前绑定被测项目目录**、**当前项目 `qa-workspace/projects/<slug>/`** 与 **动态汇总的已注册只读 Skill / Prompt 目录** 内，拦截一切 `..` 越界与符号链接逃逸。
   - 物理拉黑 `.env`（含 `.env.*`）、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`*secret*`、`*credential*` 等敏感密钥文件以及登录态明文文件 `evidence/auth/storageState.json`（禁止模型通过 `read` / `grep` 读取明文），仅白名单放行 `.env.example` / `.env.sample` / `.env.template`；目录检索输出中的敏感文件名行必须自动脱敏过滤。

2. **写权限隔离、五类项目工作区边界、证据防伪与脚本纯净契约**
   - 每个绑定项目隔离工作区 `qa-workspace/projects/<slug>/` 包含五类职责目录：
     - `sessions/`：会话持久化记录；
     - **`cases/`**：确认后的中文《测试用例》Markdown，对模型 `write` / `edit` 放行，跨会话持久复用；
     - **`suites/`**：标准 Playwright / Vitest 测试脚本，对模型 `write` / `edit` 放行；
     - **`reports/`**：结构化《测试报告》，对模型 `write` / `edit` 放行；
     - **`evidence/` 与 `attachments/`**：宿主自动采集的真实截图、Console/Network 异常、HTTP 脱敏收据、套件运行回执、`storageState.json` 及用户导入附件，与被测项目源码同级对模型 **严格只读**（其中 `evidence/auth/storageState.json` 进一步物理拉黑，禁止模型通过 `read` / `grep` 读取明文）。
   - `browser-cdp-hub.ts` 必须自动跟踪最新活跃的 `Page` Target 切换 `Screencast` 画面源，确保外部跑标准 `*.spec.ts` 开新上下文时同样在右栏实时直播，且生成的 `*.spec.ts` 保持 **100% 零私有胶水的标准 Playwright 代码**；运行测试前后须做被测目录快照对比告警；`storageState.json` 在 Playwright 运行器与同源 `http_probe` 中自动复用。

3. **换肤解耦、单文件体积控制与 Electron 打包规范**
   - **裸色值零容忍**：除 `src/renderer/styles/tokens.css` 外禁止出现任何硬编码 `#hex` / `rgb()` / `hsl()` 色值（每次提交前必过 `npm run lint:tokens`）；品牌标识集中在 `src/renderer/components/BrandLogo.tsx`。
   - **模块化拆分**：按职责拆分为独立精悍模块，严禁继续堆砌超长巨型单文件。
   - **打包态工作区路径红线**：当 `app.isPackaged === true` 时，`ConfigStore` 必须将 `qa-workspace` 落于系统可写目录 `path.join(app.getPath("userData"), "qa-workspace")`，严禁指向只读 `app.asar` 内部。
   - **子进程防弹窗与资源解包**：`process.execPath` 拉起 Node 脚本时强制注入 `ELECTRON_RUN_AS_NODE=1`；受控浏览器优先复用系统 `msedge` / `chrome`；`electron-builder` 必须将 `skills/` 列入 `extraResources` 并解包相关子进程依赖。

---

## 三、 Git 版本管理与里程碑分支规范

1. **保持仓库级 Git 身份与远端配置**
   - 远端仓库固定为 `https://github.com/Nymph-Beta/pi-qa-harness.git`（`origin`），保持当前仓库级本地 Git 配置（`user.name` / `user.email` / 凭据助手）不变，严禁擅自篡改。
2. **里程碑独立分支开发流**
   - 严禁直接在 `main` 分支上裸写未验收的新里程碑代码；每个新里程碑启动前必须从干净的 `main` 切出独立功能分支（命名规范：`feat/milestone-2`、`feat/milestone-3`、`feat/milestone-4`）。
3. **实机验收封板与标签推送**
   - 功能分支开发期间可按干净节点做本地提交；仅当对应里程碑自动化验证脚本全绿 **且经用户在桌面窗口实机点击验收通过并明确指示封板** 后，方可合入 `main`、打里程碑标签（如 `v0.1.0-m1`、`v0.2.0-m2`）并推送远端 `origin`。
