# AGENTS.md — Pi QA Harness 硬性开发与架构准则

> 本文件为仓库最高优先级开发契约。任何 AI 编程助手或开发者在修改本仓库代码前，必须首先阅读并严格遵守以下 5 条铁律与安全边界。

---

## 一、 五条防跑偏核心铁律

1. **反“黑箱迷雾”与严禁抢跑**
   - 用户确认设计图、蓝图或文件清单 **不等于** 批准跨阶段写代码；未经用户明确指令，严禁擅自推进下一里程碑。
   - 每个里程碑交付时，必须提供用户能在 **1 分钟内于 Electron 桌面窗口亲眼看到、亲手点击验证的验收步骤**，严禁仅凭命令行自检 `PASS` 交差。

2. **100% 零原生编译枷锁 & 严防连锁副作用**
   - **全仓严禁引入 Rust 或任何需要 `node-gyp` / `electron-rebuild` 编译的 C++ `.node` 原生模块**（如 `node-pty`、`better-sqlite3` 等）。
   - 可选只读 SQLite 统一使用 Node.js / Electron 内置 `node:sqlite`；跨平台终端统一使用纯 Node `child_process` 流桥接并默认注入 `FORCE_COLOR=1`。
   - 严禁启用会拦截 `Vitest` `worker_threads` 或导致 `Playwright` 子进程异常的 `node --permission` 实验性开关。

3. **Pi 原生与活跃社区优先，100% 纯本地免云账号**
   - 必须启用 `@earendil-works/pi-coding-agent` 的 `DefaultResourceLoader` 原生 Skill 按需发现机制（`noSkills: false`，平时仅注入 Skill 名称与简介，由模型按需 `read` 展开或由用户通过 `/` 斜杠菜单唤醒），严禁将全量 Skill 文本硬塞进每次请求的系统提示词。
   - 浏览器 UI 自动化直接复用官方 `@playwright/mcp`（通过 `--cdp-endpoint` 共享右侧受控浏览器），严禁重复手搓残血浏览器控制工具。
   - 所有核心能力必须支持 100% 本地离线/自有 API Key 运行，零第三方商业平台账号强制绑定。

4. **零靶场内置耦合、前后端平等、默认兼容 Windows**
   - 本仓库源码、提示词与内置 Skill 中 **严禁出现任何特定示例靶场或测试网店业务硬编码**。
   - 纯前端（Web UI）、纯后端（HTTP API）与全栈项目均为一等公民，均可独立绑定与测试。
   - 所有路径解析（统一 `path.resolve` / 盘符大小写兼容）、子进程拉起与打包配置默认按 **Windows + macOS 双平台开箱即用** 标准实现。

5. **真多轮对话主控 + 重要变更即时同步文档**
   - 应用核心交互永远是人与单一持久化 Pi `AgentSession` 的自由多轮对话，严禁退化为死板的单向批处理脚本。
   - 严格坚守两道测试纪律：**① 开测前先结合项目文档输出《待测用例清单》由用户确认；② 既有测试脚本跑红且疑似业务缺陷时，严禁私自改松断言抹绿**。
   - 架构调整、关键决策与排障结论必须同步更新至 `docs/`。

---

## 二、 物理安全、防伪与 Electron 打包硬边界

1. **只读项目边界与敏感密钥黑名单（`src/main/guards/path-secret-guard.ts`）**
   - 彻底禁用 Agent 侧的 `bash` 与 `powershell` 工具。
   - 原生只读工具（`read` / `grep` / `find` / `ls`）严格限制在 **当前绑定被测项目目录**、**当前项目 `qa-workspace/<slug>/`** 与 **已注册只读 Skill 目录** 内，拦截一切 `..` 越界与符号链接逃逸。
   - 物理拉黑 `.env`（含 `.env.*`）、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`*secret*`、`*credential*` 等敏感密钥文件，仅白名单放行 `.env.example` / `.env.sample` / `.env.template`；目录检索输出中的敏感文件名行必须自动脱敏过滤。

2. **写权限隔离与证据链防伪边界**
   - 模型的 `write` / `edit` 工具 **仅允许写入 `qa-workspace/<slug>/suites/` 与 `qa-workspace/<slug>/reports/`**。
   - 被测项目源码目录对模型 **100% 只读**；宿主自动采集的 `qa-workspace/<slug>/evidence/`（真实截图、Console/Network 报错、HTTP 脱敏收据、运行结果 JSON）对模型 **保持只读**，物理防止模型伪造测试证据。

3. **换肤解耦与 Electron 桌面端工程规范**
   - **换色与换 Logo 解耦**：所有颜色、圆角、阴影变量必须定义在 `src/renderer/styles/tokens.css`，品牌标识必须封装在 `src/renderer/components/BrandLogo.tsx`，业务组件内禁止写死硬编码品牌色。
   - **子进程防弹窗**：通过 `process.execPath` 拉起任何 Node 脚本子进程（如 `@playwright/mcp`、测试运行器）时，必须注入 `ELECTRON_RUN_AS_NODE=1`。
   - **浏览器复用与资源解包**：受控浏览器优先支持复用系统 Edge / Chrome（`channel: "msedge" | "chrome"`）；`electron-builder` 必须将 `skills/` 列入 `extraResources` 并解包相关子进程依赖。
