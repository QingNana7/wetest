# Pi QA Harness

基于 **纯 TypeScript + Electron + React 19** 构建、底层直连 `@earendil-works/pi-coding-agent` SDK 的**独立对话式全栈 QA 桌面客户端**。

全仓 **100% 零 Rust、零 `node-gyp` C++ `.node` 原生编译模块**，开箱支持本地 API Key 或本地免密模型离线使用，专为依据项目需求/契约文档执行 **Web UI 可视化测试 + 后端 HTTP 接口集成测试**、沉淀可复用中文《测试用例》与零私有胶水标准测试套件、并输出带源码行号归因与只读证据链的《测试报告》而设计。

---

## 一、 核心特性

- **三栏桌面测试工作台**
  - **左栏（项目与会话导航）**：只读绑定本地被测项目根目录（配置前后端访问地址），按项目分组管理持久化会话、运行态指示与主题/模型设置。
  - **中栏（真多轮对话主控）**：完整支持 `< 1 / 2 >` 会话树兄弟分支切换、原位编辑分叉重发、全场景中断撤回恢复、剪贴板截图与文件附件导入、运行中待发送队列调序与 `Option/Alt + Enter` 即刻转向（`steer`）、`/ Skills` 专项技能开关，以及零位移 `TurnProcess` 执行过程时间轴。
  - **右栏（项目物理隔离抽屉）**：
    - `🌐 浏览器`：按项目独立分池的受控浏览器画布，支持双向键鼠与中文输入法交互、`👁️ 演示`（`420ms` 视觉驻留 + 零 DOM 污染 AI 操作指针动画）与 `⚡ 极速` 切换、`自适应 / 1280×800` 视口切换及一键保存登录态；
    - `⌨️ 终端`：纯 Node `child_process` 按项目隔离彩色交互终端（默认注入登录 Shell 与 `FORCE_COLOR=1`），仅供用户人工启停被测服务，对测试模型物理隐藏；
    - `📄 报告与用例`：预览项目隔离的中文《测试报告》（`reports/`）与《测试用例》（`cases/`），高清渲染本地证据截图并支持一键导出 `.md` 或离线单文件 Base64 图文 `.html`。
- **前后端一等公民与异构项目零侵入**
  - 纯前端（Web UI）、纯后端（Go / Python / Java / Rust / Node 等任意 HTTP API 服务）与全栈项目均原生支持。
  - 内置锁齐版本的 `@playwright/test` 与 `vitest` 运行器，**绝不要求外部被测项目存在 `package.json` 或安装任何 Node 测试包**。
- **Pi 原生技能生态与免账号本地运行**
  - 原生启用 `DefaultResourceLoader`（内置 `contract-review`、`e2e-testing`、`api-testing`、`test-report` 四大 QA 技能，同时支持加载外部目录与社区 `pi-package` 技能/提示词模板）。
  - 内置 30 项国内外主流 API Key 服务与本地免密端点（Ollama / LM Studio / vLLM 等）配置预设，支持 `/models` 自动发现与连接测速，零第三方平台账号强制绑定。

---

## 二、 写实四步对话测试闭环

Pi QA Harness 拒绝“脱离对话的死板批处理脚本”和“未见真实服务就盲猜选择器充数”，严格围绕人与单一持久化 `AgentSession` 的多轮对话执行四步测试闭环：

1. **① 先弄清楚（核查存量与缺失前提）**
   - 自动注入单行 `[工作区实时快照]` 感知当前项目的存量用例、套件、报告、有效运行证据与登录态；
   - 只读查阅项目需求文档与源码结构；若缺少访问地址、测试账号或文档未定义的判定标准，先一次性向用户问清，严禁编造规则或测试数据。
2. **② 用例确认落盘（`cases/` 跨会话复用）**
   - 按完整业务闭环与同动作多样本合并原则，输出带统一编号 `TC-UI-xxx` / `TC-API-xxx` 的中文《测试用例清单》；
   - 经用户确认后落盘至 `cases/`，需求范围未变时跨会话直接复用。
3. **③ 首次真实摸索、同步沉淀标准脚本（`suites/`）**
   - 无匹配脚本时，先通过右栏共享受控浏览器的官方 `@playwright/mcp` 工具或主进程免跨域 `http_probe`（支持 JSON、Multipart 上传与 `1..5` 路并发竞态探测）真实跑通核实；
   - 遇到服务未启动（`ECONNREFUSED` / `ERR_CONNECTION_REFUSED`）时立即停止刷屏并拦截盲写脚本，引导用户在右栏 `⌨️ 终端` 启动服务；
   - 跑通核实后同步生成保留同 `TC-xxx` 编号的 **100% 标准 `@playwright/test`（`*.spec.ts`）或 `Vitest`（`*.test.ts`）脚本**存入 `suites/`（经 AST 门禁拦截语法错误与静态字面量恒真假断言）。
4. **④ 按编号挑跑与四类失败归因（`reports/`）**
   - 后续回归通过 `run_tests` 直接复用脚本（支持传入 `caseIds` 按编号精准挑跑，E2E 轨通过外部 `connectOverCDP` 自动连入右栏浏览器实时直播）；
   - 失败时严格按 `测试断言 <-> 文档契约 <-> 源码实现` 三方比对做四类归因：
     - `FAIL_PRODUCT`：产品真缺陷（严禁私自改松断言抹绿，须附只读源码文件路径、精确行号区间与 `evidence/` 真实证据写入报告）；
     - `FAIL_AUTOMATION`：页面或需求正常改版导致定位器/预期过时，允许通过 `edit` 更新脚本复跑；
     - `ENV_BLOCKED`：服务未启动、缺账号或环境受阻（`qa-workflow-gate` 在无有效运行证据时物理拦截伪造正向 `PASS` 报告，仅放行 `PASS: 0` 的如实阻塞报告）；
     - `REQUIREMENT_GAP`：需求文档空白或前后矛盾，交由用户裁决。

---

## 三、 项目隔离工作区与物理安全边界

工作区根目录位置：
- **开发态（`npm run dev`）**：仓库根目录下 `./qa-workspace/`
- **打包安装态（`.app` / `.exe`）**：系统用户数据目录下 `<userData>/qa-workspace/`（macOS 为 `~/Library/Application Support/Pi QA Harness/qa-workspace`，Windows 为 `%APPDATA%\Pi QA Harness\qa-workspace`）

每个绑定项目在 `qa-workspace/projects/<slug>/` 下拥有独立五类隔离目录：

| 目录 / 范围 | 模型读取权限 | 模型写入权限（`write` / `edit`） | 职责说明 |
| :--- | :---: | :---: | :--- |
| **被测项目根目录** | 只读（已拉黑敏感文件） | **物理禁止** | 业务源码与需求文档；每次 `run_tests` 前后自动做文件指纹快照比对防外部副作用篡改 |
| `sessions/` | 宿主管理 | **物理禁止** | 会话树 `.jsonl` 历史记录（缓存严格以 `path.resolve(sessionFile)` 为主键） |
| `cases/` | 允许 | **允许** | 确认后的中文 Markdown《测试用例清单》 |
| `suites/` | 允许 | **允许（受 AST 与防盲写门禁保护）** | 零私有胶水标准 `*.spec.ts` / `*.test.ts` 测试套件与辅助 Page Object |
| `reports/` | 允许 | **允许（受有效证据防伪门禁保护）** | 图文并茂的中文 Markdown《测试报告》 |
| `evidence/` | 只读（`auth/` 物理禁读） | **物理禁止** | 宿主底层自动采集的 HTTP 脱敏收据、套件运行回执、MCP 现场截图与浏览器异常日志 |
| `attachments/` | 只读 | **物理禁止** | 用户在输入框粘贴或上传的参考截图与测试样本文件 |

**多重防泄密与登录态自动复用机制**：
1. **禁用通用 Shell 工具**：Agent 侧彻底禁用 `bash`、`powershell` 与 `browser_run_code*` 任意代码执行工具。
2. **敏感文件物理拉黑与检索脱敏**：`path-secret-guard.ts` 拦截一切 `..` 路径越界与符号链接逃逸，物理禁止读取 `.env`（含 `.env.*`，仅白名单放行 `.env.example` / `.env.sample` / `.env.template`）、`*.pem`、`*.key`、`*.p12`、`*secret*`、`*credential*` 以及 `evidence/auth/storageState.json`，并自动脱敏 `grep` / `find` / `ls` 输出中的敏感路径行。
3. **登录态零泄密跨轨复用**：用户在右栏浏览器完成扫码/验证码登录后点击「保存登录态」，凭证加密存储于对模型不可读的 `evidence/auth/storageState.json`；后续重启受控浏览器、执行 Playwright `*.spec.ts` 以及同源 `http_probe` 请求时由宿主底层自动注入 Cookie（工具回显与落盘收据全程隐去明文凭证）。

---

## 四、 快速上手与跨平台构建

### 1. 环境要求
- **Node.js**：建议 `22.x` LTS（无需安装 Rust、Python 或 C++ 编译工具链）
- **浏览器**：本机已安装 Google Chrome 或 Microsoft Edge 即可直接自动探测复用（无需额外下载浏览器内核）

### 2. 本地开发启动
```bash
npm install
npm run dev
```
启动后点击左下角设置图标（或输入框左下角模型选择器 ->「管理供应商」），选择任意预设模型服务填入 API Key（或连接本地 Ollama），再于左侧栏点击「绑定项目」选择待测代码仓即可开始对话测试。

### 3. 自动化质量门禁
```bash
# 静态类型检查 + 渲染层零裸色值扫描 + 核心护栏/宿主/HTTP/AST 单元测试
npm run typecheck && npm run lint:tokens && npm run test:unit

# Milestone 1 ~ 3 全链路集成验证
npm run verify:m3

# Milestone 4 完整门禁（含独立应用打包 + 真包二进制及三大子进程闭环实测）
npm run verify:m4
```

### 4. 跨平台桌面安装包构建
```bash
# 仅生成未压缩独立应用目录（release/mac-* 或 release/win-unpacked）
npm run pack:dir

# 构建 macOS 安装包（产出 release/*.dmg 与 release/*-mac.zip，含 Apple Silicon Ad-Hoc 签名）
npm run dist:mac

# 构建 Windows x64 安装包（产出 NSIS 安装程序 .exe 与免安装 Portable .exe）
npm run dist:win
```

仓库已内置 GitHub Actions 跨平台发布工作流 [`.github/workflows/release.yml`](.github/workflows/release.yml)：
- **手动按需云端构建**：在 GitHub 仓库 Actions 页面选择 `Cross-Platform Release Build` 点击 `Run workflow`，即可在任意分支并行跑通门禁并下载 Windows `.exe` 与 macOS `.dmg/.zip` 构件；
- **标签自动发布**：推送 `v*` 标签（如 `v0.4.0-m4`）时自动完成双平台构建并将安装包挂载至 GitHub Releases。

---

## 五、 一键主题与品牌换肤指南

本仓库严格执行**视觉令牌单点收敛**规范，除 [`src/renderer/styles/tokens.css`](src/renderer/styles/tokens.css) 外，全仓渲染层 `.css/.ts/.tsx` 零硬编码色值（由 `npm run lint:tokens` 强门禁保障）。如需在独立分支定制专属主题或品牌形象，仅需 3 步：

1. **调整配色体系**：修改 [`src/renderer/styles/tokens.css`](src/renderer/styles/tokens.css) 中的深浅色底层色阶（`--gray-*`、`--accent-*`）与语义令牌（`--ds-*`），运行 `npm run lint:tokens` 校验合规；
2. **替换界面品牌标识**：替换 [`src/renderer/assets/logo-dark.svg`](src/renderer/assets/logo-dark.svg) 与 [`src/renderer/assets/logo-light.svg`](src/renderer/assets/logo-light.svg)（由 [`BrandLogo.tsx`](src/renderer/components/BrandLogo.tsx) 随深浅色主题自动切换）；
3. **重生成全平台桌面应用图标**：按需调整 [`scripts/generate-app-icons.ts`](scripts/generate-app-icons.ts) 中的矢量图形后执行：
   ```bash
   npm run generate:icons
   ```
   即可一键同步更新 `build/icon.png`（1024×1024）、`build/icon.ico`（Windows 6 尺寸）与 `build/icon.icns`（macOS 10 尺寸 Retina）。

详细架构设计与各模块契约请参阅 [`docs/BLUEPRINT.md`](docs/BLUEPRINT.md) 与 [`AGENTS.md`](AGENTS.md)。
