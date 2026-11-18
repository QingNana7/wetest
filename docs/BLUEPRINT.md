# Pi QA Harness — 架构设计蓝图与实现规格（v2.6 权威母本）

本文档为仓库内权威架构与实现规格母本。任何模块拆分、会话状态机、样式令牌、安全护栏或跨里程碑契约变更，均须第一时间同步更新本文档，严防上下文失忆与实现跑偏。

---

## 一、 产品定位与 5 条防跑偏核心铁律

**一句话定义**：基于 **纯 TypeScript + Electron + React 19** 构建、底层直连 `@earendil-works/pi-coding-agent` SDK 的**独立对话式全栈 QA 桌面客户端**——零 Rust、零 C++ 原生编译包，支持 `< 0.5s` 开发热更新与直出 Windows `.exe` / macOS `.dmg`，精准吸收 `PI-Desktop` 非 Rust 三栏桌面质感，专注依据被测项目文档执行 **UI 可视化测试 + 后端接口集成测试**、沉淀可复用测试套件并输出带源码行号归因与只读证据链的《测试报告》。

1. **反黑箱迷雾与严禁抢跑**：确认设计或关闭窗口不等于批准跨阶段写代码；未经明确指令严禁超前开发下一里程碑；每站交付必须提供 **1 分钟内在桌面窗口亲眼看到、亲手点到的实机验收步骤**。
2. **100% 零原生编译枷锁**：全仓严禁引入 Rust 或 `node-gyp` C++ `.node` 原生模块（可选只读 SQLite 用内置 `node:sqlite`，跨平台终端用纯 Node `child_process` 流桥接并注入 `FORCE_COLOR=1`）；废除会破坏 `Vitest` `worker_threads` 与 `Playwright` 子进程的 `node --permission` 开关；通过 `process.execPath` 拉起任何 Node 子进程强制注入 `ELECTRON_RUN_AS_NODE=1`。
3. **Pi 原生生态全打通 + `@playwright/mcp` 共享浏览器**：开启 `DefaultResourceLoader`（`noSkills: false`、`noPromptTemplates: false`），完整支持内置 Skill、外部本地目录及社区 `pi-package`（如 `@assertrx/dino`）的按需 `SKILL.md` 发现与纯提示词模板加载，并在每次 `reload()` 后动态将 `getSkills()` / `getPrompts()` 发现的真实目录并入 `guardCtx.skillDirs` 防护栏误拦；Milestone 2 复用官方 `@playwright/mcp`（`--cdp-endpoint` 共享系统 Edge/Chrome 受控实例），严禁重复手搓残血浏览器工具。
4. **零内置靶场耦合、前后端平等、默认兼容 Windows**：仓库源码、提示词与内置 Skill 零特定示例业务硬编码；纯前端、纯后端（含 Go / Python / Java / Rust 等无 Node 依赖项目）、全栈项目均为一等公民；跨平台标题栏（macOS `hiddenInset` vs Windows/Linux `frame: false` + 自定义窗口按钮，防双排关闭按钮）、路径解析与 `electron-builder`（`skills/` 列入 `extraResources`）默认双平台兼容。
5. **文档定预期、源码查结构 + 证据链物理防伪**：`path-secret-guard.ts` 彻底禁用 Agent 侧 `bash/powershell`，锁死只读边界并物理拉黑 `.env`/`*.pem`/`*secret*`（仅放行 `.env.example`/`.env.sample`/`.env.template`）；`write/edit` 仅限 `qa-workspace/projects/<slug>/suites/` 与 `reports/`，宿主自动采集的 `evidence/` 与被测项目源码对模型严格只读。

---

## 二、 《PI-Desktop 非 Rust 精华精准移植与实现规格》（四大可执行规格）

### 规格一：双层视觉令牌体系与 6 份模块化样式规范

1. **`src/renderer/styles/tokens.css`**
   - **第 1 层底层色阶**：中性石墨灰阶 `--gray-0`..`--gray-1000`（深色主底板 `#181818`、侧栏底 `#0d0d0d`、抽屉底 `#121212`、悬浮层 `#212121`；窗口启动 `backgroundColor` 同步设为 `#181818`）与品牌色阶 `--accent-50`..`--accent-900`；
   - **第 2 层语义令牌**：`--ds-bg-primary/sidebar/dock/surface/elevated/composer/code/hover/active`；文字层采用 `color-mix(in oklab, var(--gray-0) X%, transparent)` 透明阶梯（`--ds-text-primary`、`--ds-text-secondary` 70%、`--ds-text-muted` 52%、`--ds-text-faint` 38%）；圆角 `--radius-xs/sm/md/lg/lg-plus/pill`；工作台常量 `--ds-main-pane-min-width: 450px`、`--chat-content-max-width: 760px`；
   - **一键换肤硬约束**：同时支持 `:root[data-theme="dark"]` 与 `:root[data-theme="light"]`；除 `tokens.css` 外全仓渲染层严禁出现任何硬编码裸色值。
2. **`src/renderer/styles/shell-layout.css`**：无边框拖拽区 `.drag`/`.no-drag`、左栏折叠动画与拖拽调宽、中栏 `min-width: 450px` 保底、对话内容 `760px` 居中限宽、`.session-panes` 叠放保活（LRU 上限 5 个会话 DOM，删除后台会话时按存活列表即时过滤清理）。
3. **`src/renderer/styles/messages-prose.css`**：
   - **用户气泡 1:1 对齐 `PI-Desktop` 无边框实心质感**：`.user-turn-bubble` 不设 `border`，采用 `background: color-mix(in oklab, var(--ds-text-primary) 8%, transparent)` + `--radius-lg-plus` 圆角，彻底消除浅色模式下白底套白框现象；底部 `.user-action-btn` 采用 `28×28` 无描边圆形软底悬停（`--radius-pill`），顶部悬浮提示采用胶囊圆角；
   - **助手回合与折叠卡单行对齐**：单行摘要可展开 `Thinking`；`.activity-group-header` 固定单行对齐（图标与标题 `flex-shrink: 0; white-space: nowrap`，路径预览自动转项目相对路径并省略截断）；内置中止/异常恢复操作栏 `.turn-interrupted-bar` 与带恢复按钮的 `.turn-error-banner`。
4. **`src/renderer/styles/composer.css`**：悬浮圆角输入舱 `--ds-bg-composer`、向上弹出的 `/` 斜杠菜单、模型与推理强度胶囊、**向上弹出防底边裁切**的上下文统计浮层 `.context-inspector-popover`（`bottom: calc(100% + 10px)`）。
5. **`src/renderer/styles/work-panel.css`**：右栏独立停靠抽屉 `--ds-bg-dock`（默认宽 `480px`，首次打开后通过 `display: none` DOM 保活）、左边缘拖拽调宽（实时扣除左栏实际占宽 `sidebarCollapsed ? 0 : sidebarWidth` 并保底中栏 `450px`）+ **双击分割线重置回 `480px`** + 一键最大化切换、三 Tab 胶囊条，以及浏览器原生主题错误引导卡。
6. **`src/renderer/styles/dialogs.css`**：统一遮罩、左导轨式（Left Rail）模型厂商/API Key/社区生态配置窗、项目绑定弹窗、FIFO 扩展交互确认框。

### 规格二：前端核心 React 组件职责映射（`src/renderer/components/`）

1. **`BrandLogo.tsx`**：`MutationObserver` 监听 `html[data-theme]` 自动切换 `logo-dark.svg` / `logo-light.svg`（Milestone 4 换品牌仅需替换两张图与 `tokens.css`）。
2. **`AppShell.tsx`**：三栏骨架编排、左栏折叠与拖拽调宽、全局快捷键（`Cmd/Ctrl+B` 切换左栏、`Cmd/Ctrl+J` 切换右栏抽屉）。
3. **`SidebarLeft.tsx`**：当前绑定项目卡片、按项目分组的会话列表、运行中呼吸指示灯、右键重命名/删除会话、深浅主题与模型设置入口。
4. **`ProjectBindDialog.tsx`**：原生目录选择绑定被测项目根目录（100% 只读保护）+ 配置前后端 URL。
5. **`ChatSurface.tsx` + `App.tsx`**：会话顶栏、空会话快捷技能引导、**续聊发送第 0ms 乐观用户气泡上屏（`optimisticUserMessage` 无感衔接落盘消息）与发送强制贴底滚动重置**、5 格 LRU `.session-panes` 保活与删除即时回收、流式尾部平滑吸收合并（`mergeToolCardsById` 按 `toolCallId` 去重优先取实时状态防重影，自动滚底同时监听尾部 `toolCards.length`）、**按 `projectId` 记忆右栏 `{ activeTab, selectedReportPath }` 上下文**、底部报错横幅一键撤回/重试与“回到底部”悬浮钮。
6. **`UserTurnRow.tsx`**：对标 `PI-Desktop` `MessageRow` 用户回合——首词 `/skill` 胶囊高亮、底部时间戳、**`< 1 / 2 >` 分支版本切换器**、复制、**原位编辑并基于父节点创建新分支重发**、整轮删除。
7. **`AssistantTurn.tsx`**：助手无外框流式渲染、单行摘要折叠 `Thinking`、Markdown GFM 表格与代码块，以及覆盖流式中止 / 工具中止的中断恢复栏（一键「撤回至输入框 / 重新生成 / 删除本轮」）。
8. **`ToolActivityGroup.tsx`**：连续只读探查工具（`read/grep/find/ls`）自动折叠为单张总探查卡片（展示总耗时与子项明细），内嵌 QA 证据卡与点击自动滑出右栏查看《测试报告》。
9. **`Composer.tsx` + `SlashMenu.tsx`**：圆角输入舱、`/` 实时检索本地/社区 Skill 与提示词模板、运行中 `abort` 急停及打字触发 `steer`（插话纠偏）/ `followUp`（排队）。
10. **`ContextUsageBadge.tsx`**：SVG 环形进度实时展示上下文占用百分比、累计 Token 与 API 费用估算，支持一键 `/compact` 压缩。
11. **`WorkPanelRight.tsx` + `BrowserStageView.tsx` + `TerminalView.tsx`**：可收起/自动滑出停靠抽屉，承载 `🌐 浏览器`（`BrowserStageView.tsx` 实时 `<canvas>` 双向画布）、`⌨️ 终端`（`TerminalView.tsx` 纯 TS 彩色交互终端）、`📄 报告与脚本`（支持 `.md` / 独立 `.html` 导出）。
12. **`ModelSettingsModal.tsx` + `ExtensionPromptHost.tsx`**：左导轨式厂商/自定义端点/社区生态设置窗 + 按会话维护 FIFO 队列且支持 `Escape` 自动取消防死锁的扩展交互宿主。

### 规格三：Electron 主进程纯 TS 模块化架构（严格控制单文件体积，零 Rust）

#### 1. Milestone 1 已落地主进程 9 个模块（`src/main/`）
- **`index.ts`**：窗口生命周期（`#181818` 底色、跨平台无冲突标题栏）、原生目录/导出对话框与类型化 IPC 路由。
- **`subprocess-env.ts`**：统一封装 `buildNodeSubprocessEnv()`（`ELECTRON_RUN_AS_NODE=1`）、`buildTerminalSubprocessEnv()`（`FORCE_COLOR=1`）、`detectPreferredBrowserChannel()`（系统 `msedge`/`chrome` 自动探测）与打包态 `extraResources/skills` 路径解析。
- **`config-store.ts`**：管理 `qa-workspace/` 下项目注册表、全局设置、会话自定义标题、隔离 `agent-home/` 凭证及每项目 `{sessions,suites,reports,evidence}` 四大隔离目录。
- **`session-meta-cache.ts`**：**严格以规范化 `path.resolve(sessionFile)` 为唯一缓存主键**，仅用 `(size, mtimeMs, ino)` 做变更失效校验（彻底规避 Windows 下 `fs.statSync` `ino=0` 导致的跨文件撞车），免 SQLite 秒级列出会话元数据。
- **`session-tree-ops.ts`**：基于 Pi SDK `SessionManager` 原生有向树实现 `< activeRevision / revisionCount >` 兄弟分支归组、`branchBeforeUserEntry` 编辑分叉、`activateUserSiblingBranch` 分支叶节点跳转及 `deleteUserTurnEntries`（`appendContextEdit(id, null)` 整轮无损移除）。
- **`transcript-projector.ts`**：纯函数消息投影——包含 `parseSkillBlock` 用户命令还原、**被测目录相对路径与 `qa-workspace/projects/<slug>/...` 工作区短路径（`qa-workspace/suites/...` 等）双层缩写**、**非空会话内存未落盘尾部消息（`liveMessages`）实时补齐投影**、**同一用户提问下连续多步无正文纯工具/思考步骤跨步聚合成单张探查卡**，以及 **LLM 流式中途与工具执行中途（`stopReason === "toolUse"` / `"Operation aborted"`）全场景中止识别**。
- **`extension-ui-bridge.ts`**：桥接 Pi `ExtensionUIContext`（`select`/`confirm`/`input`/`notify`/`setStatus`）。
- **`model-catalog-service.ts`**：封装 `ModelRuntime`、API Key 写入与自定义 OpenAI 兼容端点注册。
- **`pi-session-host.ts`**：核心多会话宿主，内置 **`inFlightOpens` 单飞并发打开锁**（无论是否显式传入 `targetSessionFile` 均先解析 `.jsonl` 复用存活实例，杜绝并发创建双 `AgentSession`）、`sendPrompt` 启动第 0ms 视图推送与 `message_end` 落盘微任务刷新；开启 `noSkills: false` 与 `noPromptTemplates: false`，每次 `reload()` 自动把已发现技能与模板的真实目录同步进 `guardCtx.skillDirs`；提示词明确约束遇到 `ERR_CONNECTION_REFUSED` 时立即暂停并引导用户在右栏人工终端启动服务。
- **`guards/path-secret-guard.ts`**：工具调用前物理拦截越界、符号链接逃逸、敏感密钥读取与非允许目录写入，并对目录搜索结果脱敏。

#### 2. Milestone 2 & Milestone 3 核心模块与三条防跑偏硬契约
1. **契约 ①：右栏浏览器实时追踪最新活跃 Page Target + `*.spec.ts` 100% 零私有胶水 + 被测目录快照校验**
   - `src/main/services/browser-cdp-hub.ts` 启动受控浏览器（优先系统 Edge/Chrome）并监听 CDP Target / BrowserContext 生命周期事件，**自动跟踪最新创建或激活的 `Page` Target 动态切换 `Page.startScreencast` 帧流与双向键鼠焦点**；
   - 因此无论 Milestone 2 AI 通过 `@playwright/mcp`（`--cdp-endpoint`）探路新开标签页，还是 Milestone 3 外部运行标准 `*.spec.ts` 为每条用例创建全新干净的 `BrowserContext` / `Page`，右侧 `<canvas>` 均能**自动无缝切过去实时展示点击与页面变化**；
   - 固化落盘至 `suites/` 的 `*.spec.ts` **必须保持 100% 零私有胶水的标准 `@playwright/test` 代码**（仅通过运行器外部命令行/配置注入 `baseURL`、CDP 连接或 `storageState`，脚本拷入任何标准工程均可直接独立运行）；
   - Milestone 3 测试运行器在每次执行测试前后，自动对绑定被测项目目录计算轻量文件树快照对比，若发现任何外部服务副作用改动被测目录立即向用户显著告警。
2. **契约 ②：内置 `Vitest` 与 `@playwright/test` 引擎，零侵入支持 Go / Python / Java 等任意后端项目**
   - Milestone 3 的 `src/main/services/test-runner.ts` 直接复用 `pi-qa-harness` 自身内置打包的 `vitest` 与 `@playwright/test` 依赖（通过 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 指定 `qa-workspace/projects/<slug>/suites/` 执行），**绝不要求被测项目目录存在 `package.json` 或安装任何测试包**，原生支持对 Go、Python、Java、Rust 等纯后端或异构项目开箱执行 API 与 E2E 回归套件。
3. **契约 ③：`storageState.json` 登录态跨轨自动复用**
   - Milestone 2 在右侧受控浏览器支持人工介入完成复杂登录/扫码/验证码后，一键导出保存至项目工作区（`qa-workspace/projects/<slug>/evidence/auth/storageState.json`）；
   - 该 `storageState.json` 在 Milestone 2 重启受控浏览器、Milestone 3 运行 `*.spec.ts`（运行器自动注入 `storageState` 配置）以及同源 `http_probe` 接口探测（宿主按域名/路径自动匹配附加 Cookie，且落盘收据自动脱敏隐去凭证原值）中**全链路自动复用**，严禁让模型在脚本里硬编码明文 Cookie / Token。
4. **配套模块**：
   - `src/main/services/terminal-shell-hub.ts`（Milestone 2）：纯 Node `child_process` 交互式彩色终端（Windows `PowerShell` / macOS `zsh` + `FORCE_COLOR=1`），仅供用户人工启停服务，对测试模型物理隐藏；
   - `src/main/tools/http-probe.ts` & `src/main/guards/ast-assertion-gate.ts`（Milestone 3）：带敏感头自动脱敏与只读 `evidence/` 收据落盘的 HTTP 探测工具 + 仅拦截语法错误与字面量恒真假断言的放宽版 AST 门禁。

#### 3. Milestone 2 五大模块完整实现规格（吸收 `PI-Desktop` 纯 TS / UI 精华）
1. **`BrowserStageView.tsx`（右栏按项目隔离实时双向浏览器 + 零 DOM 污染 AI 光标动画层）**
   - **顶栏对标 `PI-Desktop` `browser.html`**：采用 `36px` 高紧凑工具栏，左侧 `28×28` 无描边圆角后退 / 前进 / 刷新（`isLoading` 时切换为停止加载 `browser:stop`）按钮 + 中间胶囊圆角 URL 地址栏（`--radius-pill`）+ **节奏开关胶囊（`👁️ 演示` 默认 `420ms` 视觉驻留 ↔ `⚡ 极速` `0ms` 全速）** + **视口切换胶囊（`自适应` 1:1 铺满 ↔ `1280×800` 桌面锁定）** + 右侧「保存登录态」胶囊按钮，全程严守零裸色值门禁；
   - **`ResizeObserver` 1:1 动态视口与原生错误覆盖层**：默认 `fit` 模式通过 `ResizeObserver`（`80ms` 防抖，隐藏或 `< 240×180` 自动跳过）驱动 CDP `Emulation.setDeviceMetricsOverride` 与 `Page.startScreencast` 实时 1:1 铺满消除黑边；发生 `loadError` 或未打开有效页面时隐藏 `<canvas>`（绝不暴露刺眼白底原生错误页），渲染基于 `tokens.css` 的原生状态引导卡（本地端口拒绝连接时提供一键 **「`>_ 去右栏终端启动服务`」** 按钮直达终端页签）；
   - **画布外置 `pointer-events: none` AI 操作可视化层（对标 `computer-cursor.css`）**：在 `<canvas>` 实际渲染矩形上方建立 1:1 百分比对齐穿透层（兼容 `fit` 与 `1280×800` 双模式，100% 引用 `tokens.css` 语义变量），实时渲染 **`180ms` 贝塞尔平滑指针**、**目标控件高亮框**、**`600ms` 扩散消隐水波纹（Ripple）** 与 **防边缘裁切的动作胶囊提示牌**（如 `点击 · Submit Order`、`输入 · "-2"`，`1.6s` 自动柔和淡出）；
   - **全输入转发与跨项目 0ms 恢复**：精准换算坐标转发鼠标与键盘事件，支持 `Cmd/Ctrl+V` 粘贴与中文输入法（走 CDP `Input.insertText`）；随 `activeProject` 切换 **0ms 原位恢复对应项目的独立页面帧、已填表单与实时测试画面**。
2. **`src/main/services/browser-cdp-hub.ts`（按项目物理分池的受控浏览器与零污染取证中枢）**
   - **按项目独立浏览器池（`Map<projectId, ProjectBrowserInstance>`）+ 按需懒加载与空闲上限回收（`MAX_PROJECT_BROWSERS = 3`）**：废弃单实例切换清场，与 `TerminalShellHub` 完全对称地按 `projectId` 独立拥有临时 `userDataDir`、独立 `--remote-debugging-port=0` CDP 端口、独立 `RawCdpMultiplexer`、独立 `diagnostics` 计数、独立 `lastScreencastFrame` 与独立 `evidence/auth/storageState.json`（进程级天然物理隔离 Cookie 与登录态）；未用到浏览器的项目占 `0` 进程，实例数超 `3` 个时仅淘汰最早且 `!isProjectStreaming(projectId)` 的空闲项目（绝不打断后台正在跑测试的项目，被淘汰项目下次执行时由 `before_agent_start` 自动拉起热重连）；修改 `preferredBrowserChannel` 时仅立即重启空闲实例，流式运行中实例待本轮 `agent_settled` 后生效；
   - **同项目多会话标签页亲和（`sessionTargetMap`）+ `about:blank` 不抢焦点**：`Target.targetCreated` 遇到初始空白页仅后台 `attach` 挂载监听，绝不抢走已有有效页面的 `activeTargetId`（仅实际发起非空白 `http(s)` 导航或交互时激活）；通过 `sessionTargetMap` 记录各会话操作的标签页，同项目切会话时有绑定有效页则自动切过去，纯文字会话则保留当前项目有效画面绝不闪白；
   - **零 DOM 污染 CDP 动作探针与诊断去噪**：通过 `Runtime.addBinding({ name: "__piQaReportAction" })` + 捕获阶段被动事件监听提取 `mousedown`/`click`/`focusin`/`input`/`change` 的视口坐标、矩形框与可读标签（**被测页面 DOM 节点数 100% 零增加**，确保截图取证与断言绝对纯净），并在 `250ms` 人工 `<canvas>` 输入窗口内自动过滤人工自身操作；同时集成 `normalizeUrl()`、`--disable-auto-reload`、双通道 Console/Network `100` 条环形缓冲（过滤 `chrome-error://` 并对连续重复网络错误去重，异常落盘至只读 `evidence/browser/`）及 `Emulation.setFocusEmulationEnabled({ enabled: true })`。
3. **`src/main/services/playwright-mcp-bridge.ts` + `pi-session-host.ts` + `path-secret-guard.ts`（AI 浏览器工具桥与演示节拍）**
   - **按项目绑定直出 `@playwright/mcp`**：向 `DefaultResourceLoader` 注入 `createMcpExtension()`（锁定隔离 `loadConfig` 与 `mcp.log`），在 `before_agent_start` 按 `projectId` 懒启动或热重连项目专属 `--cdp-endpoint`；交互类 `mcp__playwright__*` 工具在 `visualPacing === true` 时自动施加前对焦 + 执行后 `420ms` 视觉驻留并抓取最新帧（**完整保留 `browser_type` 原生 `fill` 清空语义**，切至「极速」时 `0ms` 全速执行）；
   - **MCP 本地路径护栏覆盖**：在 `path-secret-guard.ts` 中对 `mcp__playwright__browser_file_upload` 等含本地路径参数的 MCP 工具施加密钥文件拉黑与绑定边界越界拦截。
4. **`src/main/services/terminal-shell-hub.ts` + `TerminalView.tsx`（按项目隔离的人工彩色终端池，对模型物理隐藏）**
   - **按项目分池隔离与回放缓冲（对标 `PI-Desktop` `terminal.ts`）**：`TerminalShellHub` 采用 `Map<projectId, ProjectTerminalInstance>` 按绑定项目独立管理 Shell 子进程、固定 `rootDir` `cwd` 与有界输出环形缓冲（`64KB` / `300` 条块，通过 `terminal:state` 无损回放），项目 A 挂着后台服务时切去项目 B 直接进入项目 B 根目录干净终端，切回项目 A 原服务与实时日志完好无损；探测本机可用 Shell 列表供切换（Windows `pwsh` / `powershell` / `cmd` / `git-bash`，macOS/Linux `$SHELL` / `zsh` / `bash` / `sh`），注入 `FORCE_COLOR=1`，对 AI 工具注册表 100% 物理不可见；
   - **纯 TS ANSI 解析与进程树干净回收**：`TerminalView.tsx` 采用纯 TS 解析 ANSI SGR 色彩序列并严格映射至 `tokens.css` 语义变量（零裸色值），支持按项目记忆历史命令、中断、清屏与重启；中断、删除项目或退出应用时 Windows 调用 `taskkill /PID <pid> /T /F`、Unix 向负 PID 进程组发送信号，彻底清理整棵子进程树防端口残留。
5. **配套自动化门禁 `scripts/verify-m2.ts`（合入 `package.json` `verify:m2`）**
   - 自动化覆盖：① 非空会话未落盘尾部消息投影、并发打开 `inFlightOpens` 单飞复用与 `qa-workspace` 短路径缩写；② 按项目独立浏览器池（独立 CDP 端口、跨项目保留页面 URL/DOM/帧缓存不跳 `about:blank`、跨项目 Cookie 严格 `0` 泄漏、空闲上限回收保护流式实例）与同项目新建 `about:blank` 不抢夺 `activeTargetId`；③ 零 DOM 污染 `onAgentAction` 坐标/标签上报（被测页面 DOM 节点数零增加 + 人工输入窗口自动过滤）；④ `TerminalShellHub` 按 `projectId` 多实例隔离与环形缓冲回放，以及 `check-style-tokens.mjs` 渲染层零裸色值检查。

### 规格四：洁净室版权合规与自动化裸色值门禁

- **100% 洁净室实现**：不拷贝 `PI-Desktop` 源码文件，彻底规避 `LGPL-3.0` 传染。
- **`scripts/check-style-tokens.mjs`**：先用词法状态机剥离 CSS/TS 块注释与行注释（保留字符串字面量防误伤 URL），再扫描 `src/renderer/` 下除 `tokens.css` 外的全部 `.css/.ts/.tsx` 文件，零容忍拦截任何裸 `#hex`、`rgb/rgba()`、`hsl/hsla()` 字面量。

---

## 三、 四阶段路线图与 Git 分支封板节奏

1. **Milestone 1（已完成封板 `v0.1.0-m1`）**：对齐四大规格的三栏桌面工作台、用户消息分支树与全场景中断恢复、跨步探查聚合、`path-secret-guard.ts`、原生 Skill/提示词模板生态打通与 `verify:m1` 自动化门禁。
2. **Milestone 2（分支 `feat/milestone-2`）**：落地 `browser-cdp-hub.ts`（含活跃 Page 自动跟踪与 `storageState.json` 保存）+ `@playwright/mcp` 右栏实时双向浏览器直播 + 跨平台彩色人工终端。
3. **Milestone 3（分支 `feat/milestone-3`）**：落地 `http_probe` 脱敏取证（复用 `storageState.json`）+ 放宽版 `ast-assertion-gate.ts` + 内置 `Vitest`/`Playwright` 运行器（右栏实时同步画面 + 被测目录前后快照校验）+ 带源码行号归因的测试报告预览与导出。
4. **Milestone 4（分支 `feat/milestone-4`）**：外部独立被测项目端到端闭环验收 + Windows `.exe` / macOS `.dmg` 打包验证 + 一键替换参考项目 `tokens.css` 色系与 `BrandLogo`。
