# Pi QA Harness — 架构设计蓝图与实现规格（v2.2 完整规格版）

本文档为仓库内权威架构与实现规格存档，与设计蓝图保持完全一致。任何架构、样式令牌或组件边界变更均须同步更新本文档。

---

## 一、 产品定位与 5 条防跑偏准则

**一句话定义**：基于 **纯 TypeScript + Electron + React 19** 构建、底层直连 `@earendil-works/pi-coding-agent` SDK 的**独立对话式全栈 QA 桌面客户端**——零 Rust、零 C++ 原生编译包，支持 `< 0.5s` 开发热更新与直出 Windows `.exe` / macOS `.dmg`。

1. **反黑箱迷雾与严禁抢跑**：未经明确指令不跨里程碑编码；每站交付必须可在桌面窗口亲手点击验收。
2. **100% 零原生编译枷锁**：严禁引入 Rust 或 `node-gyp` C++ `.node` 模块；废除 `node --permission` 开关；子进程终端注入 `FORCE_COLOR=1`，`process.execPath` 拉起 Node 脚本强制注入 `ELECTRON_RUN_AS_NODE=1`。
3. **Pi 原生按需 Skill 发现 + `@playwright/mcp` 共享浏览器**：启用 `DefaultResourceLoader`（`noSkills: false`）与社区 `pi-package` 挂载入口；Milestone 2 复用 `@playwright/mcp`（`--cdp-endpoint` 共享系统 Edge/Chrome 受控实例）。
4. **零内置靶场耦合、前后端平等、默认兼容 Windows**：仓库零示例业务硬编码；`skills/` 列入 `electron-builder` `extraResources`。
5. **文档定预期、源码查结构 + 证据链防伪**：`path-secret-guard.ts` 锁死只读边界并物理拉黑 `.env`/`*.pem`/`*secret*`（仅放行 `.env.example`/`.env.sample`/`.env.template`）；`write/edit` 仅限 `qa-workspace/projects/<slug>/suites/` 与 `reports/`，底层采集的 `evidence/` 对模型严格只读。

---

## 二、 《PI-Desktop 非 Rust 精华精准移植与实现规格》（四大可执行规格）

### 规格一：双层视觉令牌体系与 6 份样式文件规范

1. **`src/renderer/styles/tokens.css`**
   - 底层定义中性石墨灰阶 `--gray-0`..`--gray-1000`（深色主底板 `#181818`、侧栏底 `#0d0d0d`、悬浮层 `#212121`）与品牌色阶 `--accent-50`..`--accent-900`；
   - 上层派生语义变量：`--ds-bg-primary`、`--ds-bg-sidebar`、`--ds-bg-dock`、`--ds-bg-elevated`、`--ds-bg-composer`、`--ds-bg-hover`、`--ds-bg-active`；文字层采用 `color-mix(in oklab, var(--gray-0) X%, transparent)` 透明阶梯（`--ds-text-primary` 100%、`--ds-text-secondary` 70%、`--ds-text-muted` 52%、`--ds-text-faint` 38%）；边框与动效 `--ds-border-subtle/default/strong`、`--radius-xs/sm/md/lg/lg-plus`、`--motion-duration-fast/normal`、`--ds-main-pane-min-width: 450px`、`--chat-content-max-width: 760px`；
   - 同时支持 `:root[data-theme="dark"]` 与 `:root[data-theme="light"]`；除 `tokens.css` 外严禁出现硬编码裸色值。
2. **`src/renderer/styles/shell-layout.css`**：无边框拖拽区 `.drag`/`.no-drag`、左栏折叠与调宽、中栏 `min-width: 450px` 保底、对话内容 `760px` 居中限宽、`.session-panes` 叠放切换滚动条保活。
3. **`src/renderer/styles/messages-prose.css`**：用户右对齐自适应气泡（`width: max-content; max-width: 100%; border-bottom-right-radius: var(--radius-xs)`）、助手无外框流式排版、单行摘要折叠 `Thinking`、连续工具聚合 `ActivityGroup`、GFM 表格与代码块。
4. **`src/renderer/styles/composer.css`**：悬浮圆角输入舱 `--ds-bg-composer`、向上弹出的 `/` 斜杠技能过滤菜单、模型胶囊、Token 用量环、发送/停止/插话按钮。
5. **`src/renderer/styles/work-panel.css`**：右栏停靠抽屉 `--ds-bg-dock`、左边缘拖拽调宽 + 一键最大化切换、三 Tab 胶囊条。
6. **`src/renderer/styles/dialogs.css`**：统一遮罩、左侧分类导轨式模型厂商/API Key 设置窗、项目绑定弹窗、FIFO 扩展交互确认框。

### 规格二：前端 12 个核心 React 组件提纯映射表

1. **`components/BrandLogo.tsx`**：`MutationObserver` 监听 `html[data-theme]` 自动切换 `logo-dark` / `logo-light` 品牌图资源。
2. **`components/AppShell.tsx`**：左栏折叠动画与拖拽调宽、中栏 `450px` 保底、右栏展开/收起/最大化及快捷键绑定、跨平台窗口控制栏协调。
3. **`components/SidebarLeft.tsx`**：当前项目工作区卡片、按项目分组会话列表、运行中会话呼吸灯（`ProjectRunIndicator`）、右键重命名/删除会话、底部设置栏。
4. **`components/ProjectBindDialog.tsx`**：原生文件夹选择框选被测项目根目录 + 填写前后端 URL。
5. **`components/ChatSurface.tsx`**：会话顶栏、空会话引导面板、`.session-panes` 滚动条保活、底部“回到底部”悬浮按钮。
6. **`components/AssistantTurn.tsx`**：助手无外框流式回合渲染，`Thinking` 默认单行摘要可点开，Markdown 表格与代码块渲染。
7. **`components/ToolActivityGroup.tsx`**：连续多次只读探查工具自动折叠为一个 `ActivityGroup`（含调用耗时），内嵌 QA 证据卡与点击打开右侧《测试报告》动作。
8. **`components/Composer.tsx`**：底部圆角输入舱、模型与推理强度切换器；运行中发送键变“停止（`abort`）”，继续打字回车触发插话纠偏（`steer`）或排队（`followUp`）。
9. **`components/SlashMenu.tsx`**：输入 `/` 实时过滤本地与社区 QA Skill 及 `/compact`。
10. **`components/ContextUsageBadge.tsx`**：SVG 环形进度实时展示上下文 Token 百分比与会话累计费用估算，支持一键 `/compact`。
11. **`components/WorkPanelRight.tsx`**：右栏可收起/自动滑出停靠抽屉、拖拽调宽 + 一键最大化切换，承载 `🌐 浏览器`、`⌨️ 终端`、`📄 报告与脚本`（含 `.md`/`.html` 导出）。
12. **`components/ModelSettingsModal.tsx` + `components/ExtensionPromptHost.tsx`** *(注：左导轨式模型/API Key/社区生态配置窗 + 按会话维护 FIFO 队列且支持 `Escape` 自动取消与 `setStatus` 状态条的扩展交互宿主)*。

> *(说明：上表按功能域共拆分为 `BrandLogo`、`AppShell`、`SidebarLeft`、`ProjectBindDialog`、`ChatSurface`、`AssistantTurn`、`ToolActivityGroup`、`Composer`、`SlashMenu`、`ContextUsageBadge`、`WorkPanelRight`、`ModelSettingsModal`、`ExtensionPromptHost` 精炼组件集。)*

### 规格三：Electron 主进程 3 大核心 TS 模块去 Rust 移植规范

1. **`src/main/pi-session-host.ts`（Milestone 1）**：
   - 直连 Pi SDK `createAgentSession` / `SessionManager` / `DefaultResourceLoader`；
   - 对会话 `.jsonl` 文件按 `(dev, ino, size, mtimeMs)` 做轻量内存元数据缓存（免 SQLite 秒级列会话标题、消息数、更新时间与模型）；
   - 维护 `activeToolCalls`（含 `durationMs` 耗时）、`getSessionStats()`（Token 与累计 `cost`）及流式 `inflightMessage` 聚合缓存，支持删除会话与 `ExtensionUIContext.setStatus` 广播。
2. **`src/main/services/browser-cdp-hub.ts`（Milestone 2 实施）**：
   - 采用 Playwright 受控浏览器（优先系统 Edge/Chrome）+ CDP `Page.startScreencast` 渲染至右栏 `<canvas>`（不遮挡网页弹窗，兼容 `@playwright/mcp --cdp-endpoint` 与 `*.spec.ts` 直播）；
   - 吸收 `normalizeUrl()`、`Console` 环形缓冲（`MAX_CONSOLE_MESSAGES = 100`）、双向键鼠透传与 `storageState.json` 一键导出。
3. **`src/main/guards/`（Milestone 1 & 3）**：
   - `path-secret-guard.ts`（Milestone 1 已落地）+ 放宽版 `ast-assertion-gate.ts`（Milestone 3 接入）。

### 规格四：版权合规与裸色值自动化门禁

- **100% 洁净室重写**：不拷贝 `PI-Desktop` 业务源码，免除 `LGPL-3.0` 传染限制。
- **`scripts/check-style-tokens.mjs`（Milestone 1 即启用）**：扫描 `src/renderer/` 下除 `tokens.css` 外的全部样式与组件文件，拦截任何硬编码裸 `#hex` / `rgb()` / `rgba()` / `hsl()` 颜色字面量，并挂载进 `npm run verify:m1`。

---

## 三、 四阶段路线图

- **Milestone 1**：对齐上述四大规格的三栏桌面端 + `path-secret-guard.ts` + 原生按需 Skill 发现 + `check-style-tokens.mjs` 门禁。
- **Milestone 2**：落地 `browser-cdp-hub.ts` + `@playwright/mcp` 右栏实时双向浏览器直播 + 跨平台彩色终端。
- **Milestone 3**：落地 `http_probe` 取证 + 放宽版 `ast-assertion-gate.ts` + `Vitest`/`Playwright` 运行器 + 带源码行号归因的测试报告预览与导出。
- **Milestone 4**：外部独立被测项目全闭环实测 + Windows `.exe` 打包验证 + 替换参考项目色系与 Logo。
