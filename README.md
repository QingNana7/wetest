<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/hero-dark.svg" />
    <img src="./docs/images/readme/hero-light.svg" alt="WeTest：对话式全栈 AI QA 工作台，实机探路、证据驱动、标准脚本沉淀" width="100%" />
  </picture>
</p>

<p align="center">
  <img alt="Version 0.5.1" src="https://img.shields.io/badge/release-v0.5.1-1664FF?style=flat-square&labelColor=0f172a" />
  <img alt="Platform Windows & macOS" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-0EA5E9?style=flat-square&labelColor=0f172a" />
  <img alt="Electron React 19 TypeScript" src="https://img.shields.io/badge/stack-Electron%20%C2%B7%20React%2019%20%C2%B7%20TS-2563EB?style=flat-square&labelColor=0f172a" />
  <img alt="Zero Native Addons" src="https://img.shields.io/badge/native-Zero%20Rust%20%2F%20node--gyp-10B981?style=flat-square&labelColor=0f172a" />
  <img alt="BYOK / Local LLM" src="https://img.shields.io/badge/models-BYOK%20%2F%20Local%20LLM-6366F1?style=flat-square&labelColor=0f172a" />
</p>

<p align="center">
  <a href="#项目介绍">项目介绍</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#功能展示">功能展示</a> ·
  <a href="#架构与闭环">架构与闭环</a> ·
  <a href="#功能概览">功能概览</a> ·
  <a href="#开发与验证">开发与验证</a>
</p>

## 项目介绍

**WeTest** 是一款基于 **纯 TypeScript + Electron + React 19** 构建、直连 `@earendil-works/pi-coding-agent` SDK 的对话式全栈 AI QA 桌面工作台。它通过只读源码理解、共享受控浏览器与免跨域 HTTP 探测，在一个本地窗口完成从需求审查、用例落盘、实机探路到标准自动化脚本与证据链缺陷报告的完整闭环。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/capabilities-dark.svg" />
  <img src="./docs/images/readme/capabilities-light.svg" alt="WeTest 四大核心能力：多轮对话与用例、受控浏览器实测、接口与测试透视、标准脚本与报告" width="100%" />
</picture>

除此之外：

- **异构项目零侵入**：内置锁齐版本的 `@playwright/test` 与 `Vitest`，对纯前端、Go / Python / Java / Rust 等纯后端及全栈仓库均开箱即用，**无需被测项目安装任何 Node 测试包**。
- **纯本地、免账号**：内置 30 项主流模型服务预设（含自定义兼容端点、28 项国内外 API 服务及 Ollama 本地免密，兼容 LM Studio / vLLM 等），支持 `/models` 自动发现与连接测速。
- **物理安全与证据防伪**：彻底禁用 Agent 侧通用 Shell，只读绑定源码并拉黑 `.env` / 私钥 / 登录态明文；无有效运行证据时物理拦截伪造 `PASS` 报告。
- **零原生编译依赖**：全仓 100% 纯 TypeScript，无 Rust 或 `node-gyp` 编译链，自动探测复用本机 Chrome / Edge。

## 快速开始

<table>
  <tr>
    <td width="50%" valign="top">
      <sub>开箱即用</sub><br/>
      <b>下载桌面安装包（推荐）</b><br/>
      前往本仓库 <b>Releases</b> 或 <b>Actions → <code>Cross-Platform Release Build</code></b> 下载构建产物：<br/>
      • <b>Windows (x64)</b>：<code>wetest-windows-x64</code>（NSIS 安装器 / Portable 免安装版）<br/>
      • <b>macOS</b>：<code>wetest-macos</code>（<code>.dmg</code> / <code>.zip</code>）
    </td>
    <td width="50%" valign="top">
      <sub>开发者模式</sub><br/>
      <b>从源码本地启动</b><br/>
      仅需 <b>Node.js 22.x LTS</b> 与本机已安装的 <b>Chrome / Edge</b>（零 Rust / C++ 编译链），执行下方命令即可热重载运行与打包。
    </td>
  </tr>
</table>

```bash
git clone https://github.com/QingNana7/wetest.git
cd wetest
npm install
npm run dev
```

> [!TIP]
> **首次使用 3 步上手**：① 点击左下角 `设置`（或模型选择器）填入 API Key 或连接本地 Ollama；② 点击左栏 `PROJECTS [+]` 只读绑定待测仓库并按需填好前后端地址；③ 直接对话描述测试目标，或输入 `/` 唤醒内置 QA 技能。

## 功能展示

### 三栏工作台与受控浏览器实测

**先实机探路，再生成脚本。** 左栏只读管理多项目会话树，中栏支持会话分支与工具执行过程折叠，右栏受控浏览器实时同屏呈现零 DOM 污染 AI 光标轨迹，并支持人工扫码登录后一键 `✓ 已存态` 跨轨复用。

<a href="./docs/images/readme/spotlight-browser-light.png">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/spotlight-browser-dark.png" />
  <img src="./docs/images/readme/spotlight-browser-light.png" alt="WeTest 三栏工作台与受控浏览器实机探路" width="100%" />
</picture>
</a>

### 接口与测试透视（Waterfall）

**一次看清调用链与并发竞态。** 主进程免跨域 `http_probe` 自动归档脱敏收据并注入同源登录态，右栏透视面板支持串行调用链、1~5 路并发竞态分槽耗时与状态对比，以及套件结果失败置顶与失败截图灯箱预览。

<a href="./docs/images/readme/spotlight-waterfall-light.png">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/spotlight-waterfall-dark.png" />
  <img src="./docs/images/readme/spotlight-waterfall-light.png" alt="WeTest 接口与测试透视面板：5 路并发竞态分槽详情" width="100%" />
</picture>
</a>

### 证据链测试报告与用例沉淀

**每条缺陷都有源码行号与真实截图。** 支持多篇中文《测试报告》（`reports/`）与《测试用例》（`cases/`）并排对照阅读，高清渲染本地 `evidence/` 证据截图，一键导出 `.md` 或可离线打开的单文件 Base64 图文 `.html`。

<a href="./docs/images/readme/spotlight-report-light.png">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/spotlight-report-dark.png" />
  <img src="./docs/images/readme/spotlight-report-light.png" alt="WeTest 图文测试报告预览与单文件导出" width="100%" />
</picture>
</a>

### 动态多标签与多实例隔离终端

**人工启停服务，对模型物理隐藏。** 右栏采用可拖拽排序的动态多标签与 `+` 新标签启动页；单项目可并行开启最多 8 个彩色交互终端，支持双击改名、活跃进程防误杀确认，以及划选终端报错直接 `Quote` 引用追问。

<a href="./docs/images/readme/spotlight-terminal-light.png">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/spotlight-terminal-dark.png" />
  <img src="./docs/images/readme/spotlight-terminal-light.png" alt="WeTest 多实例彩色隔离终端与动态标签栏" width="100%" />
</picture>
</a>

## 架构与闭环

<a href="./docs/images/readme/architecture-light.svg">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/architecture-dark.svg" />
  <img src="./docs/images/readme/architecture-light.svg" alt="WeTest 四步对话测试闭环与物理安全隔离架构" width="100%" />
</picture>
</a>

WeTest 严格围绕单一持久化 `AgentSession` 执行「**先弄清楚 → 用例落盘 → 实机探路沉淀标准脚本 → 按编号挑跑与四类归因**」闭环。所有测试资产按绑定项目隔离存储于工作区（开发态为 `./qa-workspace-wetest/`，打包态为系统用户目录下的 `wetest/qa-workspace`），绝不写入或污染被测项目源码目录。

<details>
<summary><b>展开查看：四类失败归因纪律与隔离工作区权限明细</b></summary>

<br/>

**失败归因纪律（`测试断言 <-> 文档契约 <-> 源码实现` 三方比对）**

| 归因类型 | 含义 | 处理规则 |
| :--- | :--- | :--- |
| `FAIL_PRODUCT` | 产品真实缺陷 | **严禁改松断言抹绿**，须附只读源码行号与 `evidence/` 真实证据写入报告 |
| `FAIL_AUTOMATION` | 页面或需求正常改版导致定位器/预期过时 | 允许通过 `edit` 更新 `suites/` 脚本后复跑 |
| `ENV_BLOCKED` | 服务未启动、缺账号或外部环境受阻 | 引导右栏终端启停或手动登录存态；无有效证据时仅放行 `PASS: 0` 阻塞报告 |
| `REQUIREMENT_GAP` | 需求文档空白或前后矛盾 | 明确列出歧义点交由用户裁决 |

**项目隔离目录边界（`projects/<slug>/`）**

| 目录 / 范围 | 模型读 | 模型写 | 说明 |
| :--- | :---: | :---: | :--- |
| **被测项目代码仓** | 只读（拉黑敏感文件） | 物理禁止 | `run_tests` 前后自动做文件指纹快照比对防外部篡改 |
| `cases/` | 允许 | 允许 | 确认后跨会话复用的中文《测试用例清单》 |
| `suites/` | 允许 | 允许（AST + 防盲写门禁） | 零私有胶水标准 `*.spec.ts` / `*.test.ts` 测试套件 |
| `reports/` | 允许 | 允许（有效证据防伪门禁） | 图文并茂的中文《测试报告》 |
| `evidence/` | 只读（`auth/` 禁读） | 物理禁止 | 宿主自动采集的 HTTP 脱敏收据、套件回执、截图与异常日志 |
| `sessions/` · `attachments/` | 宿主管理 / 只读 | 物理禁止 | 会话树 `.jsonl` 历史与用户粘贴/拖拽的附件样本 |

</details>

## 功能概览

| 模块 | 核心能力 |
| :--- | :--- |
| **多轮对话与会话树** | `< 1 / 2 >` 兄弟分支切换、原位编辑重发、任意节点无副作用 `Fork`、运行中待发队列调序与 `Option/Alt + Enter` 即刻插话转向（`steer`）；支持中栏正文 / 右栏报告 / 激活终端 / 接口透视四区划词 `Quote` 引用 |
| **受控浏览器与 MCP** | 按项目独立分池复用本机 Chrome / Edge，直连 `@playwright/mcp` 同屏探路；`演示` / `极速` 步进切换、`自适应 / 1280×800` 视口切换、人工登录后一键保存 `storageState.json` 跨轨自动复用 |
| **接口探测与双轨运行** | 主进程免跨域 `http_probe`（JSON / Multipart / 1~5 路并发竞态）；内置同版本 `@playwright/test` 与 `Vitest` 支持按 `caseIds` 精准挑跑，E2E 外部 CDP 桥接实时直播、落盘脚本 100% 零私有胶水 |
| **安全护栏与 Skill 隔离** | 禁用 Agent 侧 `bash` / `powershell` / `browser_run_code*`；物理拉黑 `.env` / 私钥 / `storageState.json` 明文；Skill 严格三源白名单（内置 `contract-review`、`e2e-testing`、`api-testing`、`test-report` + 显式本地目录 + 社区 `pi-package`），展示来源徽章 |
| **动态工作台与快捷键** | 右栏自由拖拽标签排序、新标签启动页 URL 回车直达、最多 8 个并行彩色终端、清爽蓝白浅色 / 深空科技蓝双主题；快捷键：`Cmd/Ctrl + B` 切左栏、`Cmd/Ctrl + J` 切右栏、`Alt + ←/→` 标签调序、`Shift + Enter` / `Tab` 列表缩进闭环 |

## 开发与验证

核心技术栈：**Electron 36 · React 19 · TypeScript 5.8 · Vite 6 · `@earendil-works/pi-coding-agent` · `@playwright/mcp` · `@playwright/test` · `Vitest`**。

<details>
<summary><b>展开查看：本地打包构建与自动化质量门禁命令</b></summary>

<br/>

```bash
# 静态类型检查 + 样式令牌扫描 + 5 项核心单元测试（护栏 / 宿主 / HTTP 探测 / AST 门禁 / 接口透视）
npm run typecheck && npm run lint:tokens && npm run test:unit

# 全链路集成验证（护栏 + 浏览器池 + 双轨运行器 + 报告导出）
npm run verify:m3

# 全量真包终验门禁（独立打包 WeTest 应用 + 真包二进制与三大子进程闭环实测）
npm run verify:m4
```

```bash
# 生成未压缩应用目录（release/win-unpacked 或 release/mac-*）
npm run pack:dir

# 构建 Windows x64 安装包（NSIS .exe + 免安装 Portable .exe）
npm run dist:win

# 构建 macOS 安装包（release/WeTest-*.dmg 与 release/WeTest-*-mac.zip）
npm run dist:mac
```

跨平台发布工作流位于 [`.github/workflows/release.yml`](.github/workflows/release.yml)，支持 Actions 手动触发与推送 `v*` 标签自动发布双平台安装包。

</details>

深入架构设计与模块实现契约请参阅 [`docs/BLUEPRINT.md`](docs/BLUEPRINT.md) 与 [`AGENTS.md`](AGENTS.md)。
