# PiScope (pi-qa-harness) — 架构设计蓝图与实现规格（v3.0 权威母本）

本文档为仓库内权威架构与实现规格母本。任何模块拆分、会话状态机、样式令牌、安全护栏或跨里程碑契约变更，均须第一时间同步更新本文档，严防上下文失忆与实现跑偏。

---

## 一、 产品定位与 5 条防跑偏核心铁律

**一句话定义**：基于 **纯 TypeScript + Electron + React 19** 构建、底层直连 `@earendil-works/pi-coding-agent` SDK 的**独立对话式全栈 QA 桌面客户端**——零 Rust、零 C++ 原生编译包，支持 `< 0.5s` 开发热更新与直出 Windows `.exe` / macOS `.dmg`，精准吸收 `PI-Desktop` 非 Rust 三栏桌面质感，专注依据被测项目文档执行 **UI 可视化测试 + 后端接口集成测试**、沉淀可复用中文《测试用例》与标准测试套件，并输出带源码行号归因与只读证据链的《测试报告》。

1. **反黑箱迷雾与严禁抢跑**：确认设计或关闭窗口不等于批准跨阶段写代码；未经明确指令严禁超前开发下一里程碑；每站交付必须提供 **1 分钟内在桌面窗口亲眼看到、亲手点到的实机验收步骤**。
2. **100% 零原生编译枷锁**：全仓严禁引入 Rust 或 `node-gyp` C++ `.node` 原生模块（跨平台终端统一用纯 Node `child_process` 流桥接并注入 `FORCE_COLOR=1`；数据状态验证统一走受控 HTTP 接口读写回查，不设冗余本地查库工具）；废除会破坏 `Vitest` `worker_threads` 与 `Playwright` 子进程的 `node --permission` 开关；通过 `process.execPath` 拉起任何 Node 子进程强制注入 `ELECTRON_RUN_AS_NODE=1`。
3. **Pi 原生生态全打通 + 受控三源严格隔离 + `@playwright/mcp` 共享浏览器**：开启 `DefaultResourceLoader`（`noSkills: false`、`noPromptTemplates: false`），通过 `projectTrusted: false` + 抑制隐式自动扫描 + `skillsOverride` / `promptsOverride` 受控根目录白名单（`src/main/services/skill-isolation.ts`），**严格仅加载「内置 `skills/` + 设置页显式填写的外部本地目录（`communitySkillPaths`）+ 显式填写的社区 `pi-package`（`communityPackages`）」三类受控来源**，彻底屏蔽宿主机 `~/.agents/skills`（如 Windows `C:\Users\<user>\.agents\skills`）与被测仓库自带 `.agents` / `.pi` 开发技能的静默混入、同名覆盖及 `guardCtx.skillDirs` 越权放行；每次 `reload()` 后仅将上述受控已发现目录动态并入 `guardCtx.skillDirs` 防护栏误拦；Milestone 2 复用官方 `@playwright/mcp`（`--cdp-endpoint` 共享系统 Edge/Chrome 受控实例），严禁重复手搓残血浏览器工具。
4. **零内置靶场耦合、前后端平等、默认兼容 Windows**：仓库源码、提示词与内置 Skill 零特定示例业务硬编码；纯前端、纯后端（含 Go / Python / Java / Rust 等无 Node 依赖项目）、全栈项目均为一等公民；跨平台标题栏（macOS `hiddenInset` vs Windows/Linux `frame: false` + 自定义窗口按钮，防双排关闭按钮）、路径解析与 `electron-builder`（`app.isPackaged` 下 `qa-workspace` 自动落于系统可写 `userData/qa-workspace`，`skills/` 列入 `extraResources`）默认双平台兼容。
5. **对话驱动四步测试闭环 + 五类项目工作区与证据防伪**：右栏第 3 个页签统一为 **`📄 报告与用例`**（不做脱离对话的手动跑脚本控制台），严格执行「① 先弄清楚 ➔ ② 用例确认落盘 `cases/` ➔ ③ 首次真实摸索、同步生成脚本 ➔ ④ 按编号复用与四类归因更新」纪律；`path-secret-guard.ts` 彻底禁用 Agent 侧 `bash/powershell`，锁死只读边界并物理拉黑 `.env`/`*.pem`/`*secret*`（仅放行 `.env.example`/`.env.sample`/`.env.template`）及 `evidence/auth/storageState.json`（禁止模型 `read/grep` 读取明文）；模型 `write/edit` 仅限 `qa-workspace/projects/<slug>/` 下的 `cases/`、`suites/` 与 `reports/`，宿主自动采集的 `evidence/`、用户导入的 `attachments/` 与被测项目源码对模型严格只读。

---

## 二、 《PI-Desktop 非 Rust 精华精准移植与实现规格》（四大可执行规格）

### 规格一：双层视觉令牌体系与 7 份模块化样式规范

1. **`src/renderer/styles/tokens.css`**
   - **第 1 层底层色阶**：中性石墨灰阶 `--gray-0`..`--gray-1000`（深色主底板 `#181818`、侧栏底 `#0d0d0d`、抽屉底 `#121212`、悬浮层 `#212121`；窗口启动 `backgroundColor` 同步设为 `#181818`）与品牌色阶 `--accent-50`..`--accent-900`；
   - **第 2 层语义令牌**：`--ds-bg-primary/sidebar/dock/surface/elevated/composer/code/hover/active`；文字层采用 `color-mix(in oklab, var(--gray-0) X%, transparent)` 透明阶梯（`--ds-text-primary`、`--ds-text-secondary` 70%、`--ds-text-muted` 52%、`--ds-text-faint` 38%）；圆角 `--radius-xs/sm/md/lg/lg-plus/pill`；工作台常量 `--ds-main-pane-min-width: 450px`、`--chat-content-max-width: 760px`；
   - **一键换肤硬约束**：同时支持 `:root[data-theme="dark"]` 与 `:root[data-theme="light"]`；除 `tokens.css` 外全仓渲染层严禁出现任何硬编码裸色值。
2. **`src/renderer/styles/shell-layout.css`**：无边框拖拽区 `.drag`/`.no-drag`、左栏折叠动画与拖拽调宽、中栏 `min-width: 450px` 保底、对话内容 `760px` 居中限宽、`.session-panes` 叠放保活（LRU 上限 5 个会话 DOM，删除后台会话时按存活列表即时过滤清理）。
3. **`src/renderer/styles/messages-prose.css`**：
   - **用户气泡 1:1 对齐 `PI-Desktop` 无边框实心质感**：`.user-turn-bubble` 不设 `border`，采用 `background: color-mix(in oklab, var(--ds-text-primary) 8%, transparent)` + `--radius-lg-plus` 圆角，彻底消除浅色模式下白底套白框现象；支持用户气泡内图片附件缩略图网格与点击全屏灯箱放大预览、文件附件标签展示；底部 `.user-action-btn` 采用 `28×28` 无描边圆形软底悬停（`--radius-pill`），顶部悬浮提示采用胶囊圆角；
   - **`TurnProcess`、`ProcessActivityGroup`、`ThinkingRow`、`ToolRow` 与 `WorkingIndicator` 1:1 对齐 `PI-Desktop` 极简无边框体系**：外层 `.turn-process` 无四周边框与底色，顶栏 `.turn-process-header` 采用单底部分隔细线（`border-bottom: 1px solid var(--ds-border-subtle)`，hover 仅提亮文字/图标不铺底色）；显式声明 `.turn-process-body[hidden]` / `.process-activity-body[hidden]` / `.thinking-row-body[hidden]` / `.tool-row-body[hidden]` 为 `display: none !important` 以配合 `hidden={!open}` 保活子树状态；通用 `.disclosure-collapse-rail` 静止透明、悬停显现 `2px` 细线；`.prose-markdown.turn-process-commentary` 与外部 `.prose-markdown.assistant-turn-answer` 共享 `13.8px / 1.68`、`x = 0` 左边缘、`gap: 8px` 与首尾零外边距基准（仅字色平滑降为 `--ds-text-secondary`），实现归位瞬间 $\Delta X = 0\text{px},\ \Delta Y = 0\text{px}$ 零像素跳动；配套底部常驻三颗 `4px` 错峰呼吸圆点 `.working-indicator`、中止/异常恢复操作栏 `.turn-interrupted-bar` 与 `.turn-error-banner`。
4. **`src/renderer/styles/composer.css`**：悬浮圆角输入舱 `--ds-bg-composer`、待发图片/文件附件预览条、已选技能胶囊与 `/ Skills (N)` 独立布尔开关浮层、**对齐参考设计的运行中可交互待发送队列栏（支持 `↑/↓` 调序、`立即发送`、`✎ 编辑回填`、`× 移除`）**、向上弹出的 `/` 斜杠菜单、**向上弹出的 `ComposerModelPicker` 已就绪模型秒切与思考强度菜单（`bottom: calc(100% + 10px)`）**、以及防底边裁切的上下文统计浮层 `.context-inspector-popover`。
5. **`src/renderer/styles/work-panel.css`**：右栏独立停靠抽屉 `--ds-bg-dock`（默认宽 `480px`，首次打开后 DOM 保活；**移除 `.collapsed` 中导致瞬时塌缩的 `flex-basis: 0`，采用锁定内宽 `.work-panel-inner` + 外层 `width` / `min-width` 过渡实现展开与收起双向对称平滑滑入滑出**）、左边缘拖拽调宽（实时扣除左栏实际占宽 `sidebarCollapsed ? 0 : sidebarWidth` 并保底中栏 `450px`）+ **双击分割线重置回 `480px`** + 一键最大化切换、**Antigravity 风格无外框平铺标签栏 + 圆形软底 `+` 新标签启动页（`WorkPanelLauncherView`）+ 微圆角内嵌 Sheet 画布（`.work-panel-sheet`）+ 终端活跃子进程关闭防误杀确认条（`.work-panel-busy-guard`）**，以及浏览器原生主题错误引导卡与画布外置 AI 操作动画层。
6. **`src/renderer/styles/api-waterfall.css`**：右栏「接口与测试透视」独立业务样式表（零侵入 `work-panel.css`，100% 消费 `tokens.css` 语义变量），通过 `container-type: inline-size`（`waterfall-panel`）自适应标准抽屉 `< 680px`「上紧凑请求表 + 可拖拽分隔条 + 下分段详情检视器」与宽屏 `>= 680px`「左表右详」双栏并排布局，并统一以 `.waterfall-code-surface`（无 `<pre>`）承载脱敏载荷与断言堆栈以直通划词 `❝ 引用`。
7. **`src/renderer/styles/dialogs.css`**：统一遮罩、`min(1040px, 95vw) × min(720px, 90vh)` 的统一模型服务设置工作台（极简三段式左导轨 `settings-rail`、带 `ServiceMonogram` 单字徽标的 **4 列响应式预设服务瓷砖网格**、以及纵向撑满的双栏模型选择面板）、项目绑定弹窗、FIFO 扩展交互确认框。

### 规格二：前端核心 React 组件职责映射（`src/renderer/components/`）

1. **`BrandLogo.tsx`**：读取 `src/shared/brand-config.ts` 默认品牌名（开源主线 `PiScope`，参赛分支一键切为 `wetest`），`MutationObserver` 监听 `html[data-theme]` 自动切换 `logo-dark.svg` / `logo-light.svg`，支持双平台左侧栏顶栏展示（Mac 与 Windows 均保留左上角品牌标）及 `iconOnly` / 自定义尺寸模式（供空会话中央 `48px` 徽标复用）。
2. **`AppShell.tsx`**：三栏骨架编排、左栏折叠与拖拽调宽（支持双击分割线恢复默认宽度、拖窄 `<160px` 自动收起）、全局快捷键（`Cmd/Ctrl+B` 切换左栏、`Cmd/Ctrl+J` 切换右栏抽屉）。
3. **`SidebarLeft.tsx`**：对齐 `PI-Desktop` §3.2 紧凑项目目录树（每个绑定项目为可折叠目录头，悬停右侧显现 `+` 直接新建会话与 `⋯` 自定义项目菜单，支持编辑路径/URL 及弹窗确认解绑移除项目且绝不触碰磁盘源码）、会话行悬停快捷操作与两步点击防误删、极简底栏（设置 + 深浅主题持久化切换 + 版本号徽章）。
4. **`ProjectBindDialog.tsx`**：原生目录选择绑定被测项目根目录（100% 只读保护）+ 配置前后端 URL。
5. **`ChatSurface.tsx` + `App.tsx`**：对齐 `PI-Desktop` `46px` 会话顶栏（`[📁 项目名 / 会话标题]` 面包屑、会话标题点击原位无框重命名、纯图标右栏开关）、对齐 `PI-Desktop` `D206` 透明无框居中空会话欢迎页（`48px` 品牌图形标 + 自定义主题下拉 `HomeProjectSwitcher` + `UI / API URL` 快捷配置胶囊，纯留白不设冗余引导卡片）、**续聊发送第 0ms 乐观用户气泡上屏（`optimisticUserMessage` 无感衔接落盘消息）与发送强制贴底滚动重置**、5 格 LRU `.session-panes` 保活与删除即时回收、**整轮流式尾部 `mergeLiveTurnProcess` 与单一 `renderedTurnNodes` Fiber 数组无缝合并（`toolcall_start` 0ms 锁定 `live-commentary`，前序 `tailMsg.text` 自动降级为 `commentary`，杜绝多步工具调用拆碎或组件重挂载）**、**流式期间底部常驻 `.transcript-runtime-status > <WorkingIndicator />` 通道**、**按 `projectId` 记忆右栏 `{ activeTab, selectedReportPath }` 上下文**、底部报错横幅一键撤回/重试与“回到底部”悬浮钮。
6. **`UserTurnRow.tsx`**：对标 `PI-Desktop` `MessageRow` 用户回合——首词 `/skill` 胶囊高亮、**用户气泡缩略图渲染与点击全屏放大预览**、底部时间戳、**`< 1 / 2 >` 分支版本切换器**、复制、**原位编辑并基于父节点创建新分支重发**、整轮删除。
7. **`AssistantTurn.tsx` + `TurnProcess.tsx`**：
   - **`TurnProcess.tsx` + `WorkingIndicator`（1:1 对齐 `PI-Desktop` 原生时间轴与运行态指示器）**：当 `steps.length === 0` 时直接返回 `null`（不挂载空顶栏，整轮运行态交由底部三点呼吸 `WorkingIndicator` 常驻承载，杜绝 `Thinking: Off` 时先吐字再调工具造成的顶栏闪现跳动）；顶栏采用无外框单底细线与 `PI-Desktop` `zh-CN` 原生状态文案（`思考` / `执行中` / `运行完成` / `已停止` / `失败` + 秒级计时 + `N 个工具` + 紧随折叠箭头 + 右侧可选 `右栏查看用例 / 右栏查看报告` 胶囊）；全层级使用 `hidden={!open}` 保活子树 DOM 状态；内层 `ThinkingStepRow` 1:1 对齐 `ThinkingRow`（左对齐紧凑 `<Sparkles /> 思考 >`，展开态渲染无局部滚动条限制的 GFM Markdown 与左侧悬停收起导轨）；同时保留整轮流式稳定展开、`agent_settled` 自动平滑收起、`manualOpen` 手动接管与 `ownsReadingPosition` 阅读保护；
   - **`AssistantTurn.tsx`**：在 `TurnProcess` 正下方以 `.prose-markdown.assistant-turn-answer` 独立无外框渲染最终答复 GFM Markdown（与过程内 `.prose-markdown.turn-process-commentary` 保持严格 $\Delta X = 0,\ \Delta Y = 0$ 几何一致，代码块右上角配备一键复制按钮），非流式完成后在正下方左对齐渲染 `PI-Desktop` `D137` 纯图标无字悬停操作栏（`Copy` 复制全文 + `Fork` 分叉新会话 + `Regenerate` 重新生成 + 胶囊 Tooltip），并承载全场景中断恢复操作栏（一键「撤回至输入框 / 重新生成 / 删除本轮」）。
8. **`ToolActivityGroup.tsx`**：导出 `ProcessActivityGroup`、`DisclosureCollapseRail`、`SingleCardRow`、`ReadonlyBatchGroup` 与 `ToolActivityGroup`——其中 `ProcessActivityGroup` 1:1 对齐 `PI-Desktop` 连续活动分组规则（以 `commentary` 为硬边界聚合相邻 `thinking` 与 `tool`：单项 `singleton` 直接在 `x = 0` 平铺无分组头、无缩进；多项 `grouped` 采用 `进行了思考、搜索并读取文件 · N 次操作 / N 段` 动作短语聚合，流式运行中自动展开、整轮结束后自动收起为单行摘要，展开态缩进 `12px` 并配左侧悬停导轨）；`SingleCardRow` 采用无边框紧凑 `ToolRow` 样式、`hidden={!open}` 保活详情，同时完整保留 QA 专属 `http_probe` / `run_tests` 状态徽章与报告/用例右栏跳转胶囊。
9. **`Composer.tsx` + `ComposerModelPicker.tsx` + `SlashMenu.tsx`**：对齐 `PI-Desktop` `D297` / `D347` 无内部分割线 `20px` 圆角柔和阴影输入舱、**`textarea` 随行数 `1~7` 行自动平滑增高与完整 Markdown 列表按键缩进闭环（行首 `1.`/`1)`/`-`/`*`/`+` 加 `Space` 自动 `2` 空格视觉缩进、空项 `Backspace` 一键退回顶格与多级逐级退格、`Tab / Shift+Tab` 增减缩进、`Shift+Enter` 自动续写编号与无残留退出）**、**非代码块划词 `Quote` 顶部可移除引用条**、**剪贴板截图粘贴（含原生右键菜单粘贴）/ 文件拖拽 / `+` 选择上传至项目隔离 `attachments/` 目录**、**`/ Skills (N)` 独立布尔开关浮层与已选技能胶囊**、`/` 实时检索本地/社区 Skill 与提示词模板、**`ComposerModelPicker` 向上弹出秒切菜单与窄屏 `450px` 渐进紧凑规则**、**右下角单一 `30×30` 纯图标圆形提交/急停槽位（空草稿流式态 `⏹` 停止 ↔ 有草稿 `↑` 发送/入队 + Tooltip）**、**`queuedPrompts` 可交互待发送队列栏（支持 `↑/↓` 调序、`立即发送`、`✎ 编辑回填`、`× 移除`）以及 `Option/Alt+Enter` `steer` 第 0ms 即刻转向**。
10. **`ContextUsageBadge.tsx`**：SVG 环形进度实时展示上下文占用百分比、累计 Token 与 API 费用估算，支持一键 `/compact` 压缩及窄栏紧凑显示。
11. **`WorkPanelRight.tsx` + `WorkPanelTabBar.tsx` + `WorkPanelLauncherView.tsx` + `WorkPanelDocView.tsx` + `WorkPanelApiWaterfallView.tsx` + `BrowserStageView.tsx` + `TerminalView.tsx`**：支持双向对称平滑滑入滑出的停靠抽屉与 Sheet-in-Dock 微圆角内嵌画布，顶栏采用 `WorkPanelTabBar.tsx` 无外框动态标签条（支持 **`5px` 阈值静态槽位投影 + `translate3d` 120fps GPU 跟手平移 + 邻居滑移让位 + `150ms` 松手磁吸与 `useLayoutEffect` 同帧零闪跳归位 + 边缘 `28px` 自动微滚 + `Alt+ArrowLeft/Right` 键盘无障碍调序**、终端 `6px` 活跃状态圆点、双击标签无框原位改名、圆形 `+` 打开 `WorkPanelLauncherView.tsx` 二合一 URL/关键词新标签启动页、**关光最后一个标签自动平滑收起隐藏右栏并在下次展开时自动聚焦启动页搜索框**、最大化与收起抽屉纯图标），同项目支持 0ms 挂载保活单实例 `BrowserStageView.tsx`、单实例 `WorkPanelApiWaterfallView.tsx`（`Activity` 图标「接口与测试透视」：紧凑 HTTP 调用链 + 按需并发分槽检视 + 套件结果失败置顶 + `createPortal` 失败截图灯箱 + `data-quote-zone="waterfall"` 划词引用）、最多 8 个独立进程并行 `TerminalView.tsx`（含 `data-quote-zone="terminal"` 划词报错直接引用至输入舱与关闭活跃子进程防误杀确认条）以及多标签并排对照阅读的 `WorkPanelDocView.tsx`（支持 `reports/` 与 `cases/` 切换、安全本地截图放大与 `.md/.html` 导出）。
12. **`ModelSettingsModal.tsx` + `ExtensionPromptHost.tsx`**：
    - **`ModelSettingsModal.tsx`（统一单一模型服务体系）**：左导轨彻底移除未配置内置静态厂商干扰，仅保留「`+ 添加模型服务`」+「`已就绪供应商 (N)`」（带 `ServiceMonogram` 圆角方徽标）+「`Skills 与浏览器`」；添加视图采用 4 列预设瓷砖选择器（覆盖自定义端点及 29 项国内外主流 API Key / 本地免密服务），编辑视图自适应命名预设与自定义端点，配备纵向撑满的双栏面板（左栏「该服务的模型」支持智能防抖获取、静态目录兜底与新建首次自动调用 `pickRecommendedModels` 推荐勾选；右栏分为上方「模型设置」已选列表与底部「自定义」模型添加栏）；「Skills 与浏览器」已发现列表与 `Composer` `/` 斜杠菜单统一展示结构化来源标签（`内置 QA` / `本地目录` / `pi-package`）与来源路径提示；
    - **`ExtensionPromptHost.tsx`**：按会话维护 FIFO 队列且支持 `Escape` 自动取消防死锁的扩展交互宿主。

### 规格三：Electron 主进程纯 TS 模块化架构（严格控制单文件体积，零 Rust）

#### 1. 主进程与共享契约核心模块（`src/shared/` + `src/main/`）
- **`src/shared/brand-config.ts`**：全仓唯一品牌与首帧主题配置源（开源主线定名为 `PiScope`，底层 `storageDirName` 固定为 `"pi-qa-harness"` 保障存量数据兼容，统一管理窗口标题、空态徽标、深浅色首帧启动底色、AI 助手自称与导出报告页脚署名；参赛分支仅改本文件及图标/色阶即可一键切换 `wetest`）。
- **`src/shared/provider-presets.ts`**：定义 `CustomProviderApi` 四协议类型、包含 `monogram` 单字徽标与 `cleanEndpoint` 域名的 30 项国内外 API Key / 本地免密预设 `PROVIDER_PRESETS`、自动过滤非对话模型并优选主力模型的 `pickRecommendedModels()`、自动裁除误粘贴操作后缀（保留 `/v1`）的 `normalizeProviderBaseUrl()` 与协议智能识别 `inferApiFromBaseUrl()`。
- **`index.ts`**：窗口生命周期（根据 `ConfigStore` 持久化主题与 `brand-config.ts` 动态匹配深浅色首帧 `backgroundColor` 消除启动闪黑、跨平台无冲突标题栏、macOS 红叉隐藏保活与运行中/活跃终端关闭防误杀确认）、**严格保留 `PI_QA_TEST_USER_DATA` 与 `--user-data-dir` 优先级，常规运行时将 `userData` 固定至 `appData/pi-qa-harness` 并于 `app.isPackaged === true` 时将 `ConfigStore` 工作区切换至 `path.join(app.getPath("userData"), "qa-workspace")`（严禁指向只读 `app.asar` 内部且 100% 兼容存量配置）**、**可编辑控件（剪切/复制/粘贴截图/全选）与只读区选中文本（复制）原生右键菜单**、原生目录/导出对话框与类型化 IPC 路由（含项目解绑清理、会话 `Fork` 分叉、主题设置持久化、`models:discover`、`models:testConnection`、`models:deleteCustomProvider`、附件导入与待发队列控制）。
- **`subprocess-env.ts`**：统一封装 `buildNodeSubprocessEnv()`（`ELECTRON_RUN_AS_NODE=1`）、`buildTerminalSubprocessEnv()`（`FORCE_COLOR=1`）、`detectPreferredBrowserChannel()`（系统 `msedge`/`chrome` 自动探测）与打包态 `extraResources/skills` 路径解析。
- **`config-store.ts`**：管理 `qa-workspace/` 下项目注册表、全局设置（含 `migratedBuiltinProviders` 记录存量 `auth.json` 一次性纳管状态，防止用户删除后重启复活；向后兼容旧版单 `modelId` 归一化，支持 `deleteCustomProvider` 同步清理 `auth.json`）、会话自定义标题及每绑定项目 `qa-workspace/projects/<slug>/` 下五类职责隔离目录：`sessions/`、`cases/`（`casesDir`，持久复用确认后的中文《测试用例》）、`suites/`、`reports/`、`evidence/` 与 `attachments/`（`attachmentsDir`）。
- **`services/composer-attachments.ts`**（已在 `feat/milestone-3` `5766d10` 落地）：管理按项目隔离的 `qa-workspace/projects/<slug>/attachments/` 目录，支持剪贴板截图粘贴（含右键菜单粘贴）落盘、文件拖拽与 `+` 选择上传、`qa-workspace/attachments/...` 短路径别名自动解析，以及用户气泡缩略图与放大预览读取。
- **`services/evidence-waterfall-reader.ts`**（独立只读收据透视模块，零侵入 `pi-session-host.ts`）：复用 `path-secret-guard.ts` 与 `readWorkspaceImageAsDataUrl` 实施项目边界隔离与防逃逸校验（严格限制于 `<projectWorkspaceDir>/evidence/http/*.json` 与 `evidence/runs/*.json`，物理拒绝 `evidence/auth/storageState.json`、`.env`、`..` 越界、符号链接逃逸与跨项目路径），提供轻量索引 `listProjectWaterfallIndex`（HTTP 按 `capturedAt` 升序排列并聚合单路/并发状态与 `tone`，套件运行按 `timestamp` 降序置顶）、按需详情读取 `readProjectEvidenceReceipt` 与 E2E 失败截图安全读取 `readProjectEvidenceScreenshot`。
- **`services/skill-isolation.ts`**（独立 Skill 受控根白名单隔离与来源归类模块，零膨胀 `pi-session-host.ts`）：通过双层防线实现严格环境隔离——第 1 层 `createIsolatedSettingsManager` 设置 `projectTrusted: false` 并抑制隐式用户级/项目级自动扫描（防止宿主机 `~/.agents/skills` 同名技能在 `loadSkills` 去重阶段抢占覆盖内置 QA 技能）；第 2 层 `createControlledResourceOverrides` 在 `skillsOverride` / `promptsOverride` 按规范化真实路径严格校验仅放行「内置 `skills/` + `communitySkillPaths` + `communityPackages`」，并通过 `buildDiscoveredSkillItems` 输出 `builtin` / `local-dir` / `package` 结构化来源徽章与路径提示。
- **`session-meta-cache.ts`**：**严格以规范化 `path.resolve(sessionFile)` 为唯一缓存主键**，仅用 `(size, mtimeMs, ino)` 做变更失效校验（彻底规避 Windows 下 `fs.statSync` `ino=0` 导致的跨文件撞车），免 SQLite 秒级列出会话元数据。
- **`session-tree-ops.ts`**：基于 Pi SDK `SessionManager` 原生有向树实现 `< activeRevision / revisionCount >` 兄弟分支归组、`branchBeforeUserEntry` 编辑分叉、`activateUserSiblingBranch` 分支叶节点跳转及 `deleteUserTurnEntries`（`appendContextEdit(id, null)` 整轮无损移除）。
- **`transcript-projector.ts`**：纯函数消息投影——包含 `parseSkillBlock` 用户命令与已选技能还原、用户附件缩略图与 `qa-workspace/attachments/...` 别名解析、**被测目录相对路径与 `qa-workspace/projects/<slug>/...` 工作区短路径双层缩写**、**非空会话内存未落盘尾部消息（`liveMessages`）实时补齐投影**、**运行中 `Option/Alt+Enter` `steer` 第 0ms 即刻投影为正式用户气泡**、**对标 `PI-Desktop` `projectTurnProcess` 的整轮合一投影（同一用户回合内所有 `assistant` 子步全部聚合成唯一一条 `UiChatMessage`，中间思考、过渡文本 `commentary` 与工具调用按序推入 `workSteps` 并汇总 `workStartedAt`/`workDurationMs`，仅最后一个无工具子步的正文作为外部最终答复 `msg.text`）**，以及全场景中止识别。
- **`extension-ui-bridge.ts`**：桥接 Pi `ExtensionUIContext`（`select`/`confirm`/`input`/`notify`/`setStatus`）。
- **`model-catalog-service.ts`**：收敛为单一统一供应商模型——启动时先拍下内置静态目录快照 `builtinCatalogByVendor` 并一次性平滑纳管存量 `auth.json` 已就绪凭证；`registerCustomProvider` 三路区分显式 Key、底层继承凭证与本地免密端点；`discoverProviderModels` 在 `/models` 返回 404/405 时自动回退内置静态目录（`source: "catalog"`）；`buildCatalogState()` 与 `pickEffectiveModel()` 严格仅输出用户已在 `customProviders` 中配置并勾选的模型，使 `ComposerModelPicker` 绝对纯净。
- **`pi-session-host.ts`**：核心多会话宿主（已在 `d35c896` 落地**运行中 `queuedPrompts` 可交互队列管理——支持 `↑/↓` 调序、`立即发送`、`✎ 编辑回填`、`× 移除`，以及 `Option/Alt+Enter` `steer` 第 0ms 即刻上屏正式用户气泡、未启动排队工具自动让路与回合结算防漏单**），内置 **`inFlightOpens` 单飞并发打开锁**、`sendPrompt` 启动第 0ms 视图推送、助手子步 `message_end` 落盘后微任务清空 `liveThinking`/`liveText` 防重影、**后台非激活项目写完测试报告仅弹 Toast 不抢切前景抽屉**；开启 `noSkills: false` 与 `noPromptTemplates: false`，每次 `reload()` 自动同步 `guardCtx.skillDirs`；**严守模块化瘦身红线，严禁继续向本文件堆砌新业务代码**。
- **`qa-agent-extension.ts`**（Milestone 3 独立抽离模块）：从 `pi-session-host.ts` 解耦抽离，专门承载 QA 系统提示词与写实四步测试闭环纪律注入、`http_probe` / `run_tests` 工具注册及安全/语法护栏扩展装配。
- **`guards/path-secret-guard.ts`**：工具调用前物理拦截越界、符号链接逃逸、敏感密钥读取（含物理拉黑禁止模型通过 `read/grep` 直接读取 `evidence/auth/storageState.json` 明文）与非允许目录写入（仅放行 `cases/`、`suites/`、`reports/` 的 `write/edit`，锁死 `evidence/`、`attachments/` 与被测项目源码只读），并对目录搜索结果脱敏。
- **`guards/qa-workflow-gate.ts`**（Milestone 4 轻量工作流微护栏）：纯函数实现每轮 `context_with_system` 内存克隆尾随注入单行工作区实时资产快照（零 `.jsonl` 污染、零 System Prompt 缓存击穿）、排除 `auth/` 与连接拒绝假收据的有效执行证据统计、无有效证据时拦截向 `reports/*.md` 写入正向 `PASS` 结论（放行 `PASS: 0` 的 `ENV_BLOCKED` 诚实报告），以及仅在当轮刚检测到服务连接拒绝（`ECONNREFUSED` / `ERR_CONNECTION_REFUSED`）且无存量有效证据时拦截盲写新测试脚本（不干预正常对话新建与修改脚本）。

#### 2. Milestone 2 & Milestone 3 核心模块与三条防跑偏硬契约
1. **契约 ①：右栏浏览器实时追踪最新活跃 Page Target + 外部 `connectOverCDP` 引导确保 `*.spec.ts` 100% 零私有胶水 + 被测目录快照校验**
   - `src/main/services/browser-cdp-hub.ts` 启动受控浏览器（优先系统 Edge/Chrome）并监听 CDP Target / BrowserContext 生命周期事件，**自动跟踪最新创建或激活的 `Page` Target 动态切换 `Page.startScreencast` 帧流与双向键鼠焦点**；
   - **重要协议校准**：`@playwright/test` 原生配置项 `use.connectOptions` 走 Playwright 专有 WebSocket 服务端协议，**不兼容原始 Chrome CDP 协议**；因此 Milestone 3 运行器必须在 `suites/` 之外的外部运行期目录（`.runner-runtime/`）通过 `chromium.connectOverCDP` 外部引导透明复用当前绑定项目的右栏受控浏览器（连接建立后立即从客户端侧 `browser._contexts` / `chromium._contexts` / `_contextsForSelectors` 摘除宿主存量默认上下文，防止失败截图 `_allPages()` 混入常驻 `about:blank` 空白陪跑图；每条用例新建干净的上下文 / `Page`，执行结束仅关闭测试页与临时上下文、绝不关闭宿主受控浏览器）；
   - 借此机制，无论 Milestone 2 AI 通过 `@playwright/mcp`（`--cdp-endpoint`）探路新开标签页，还是 Milestone 3 运行标准 `*.spec.ts` 新建测试页，右侧 `<canvas>` 均能**自动无缝切过去实时同屏直播**，且固化落盘至 `suites/*.spec.ts` 的代码 **保持 100% 零私有胶水的标准 `@playwright/test` 代码**（拷入任何标准工程均可直接独立运行）；
   - Milestone 3 测试运行器在每次执行测试前后，自动对绑定被测项目目录计算轻量文件指纹快照对比，若发现任何外部服务副作用改动被测目录立即向用户显著告警。
2. **契约 ②：内置锁齐同版本的 `@playwright/test` 与纯 TS `Vitest` 引擎，零侵入支持 Go / Python / Java 等任意后端项目**
   - Milestone 3 的 `src/main/services/test-runner.ts` 直接复用 `pi-qa-harness` 自身内置打包的 `vitest` 与 `@playwright/test` 依赖（通过 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 与宿主模块解析运行，同步加入 `package.json` `build.asarUnpack`），**绝不要求被测项目目录存在 `package.json` 或安装任何测试包**，原生支持对 Go、Python、Java、Rust 等纯后端或异构项目开箱执行 API 与 E2E 回归套件；
   - **版本精确锁齐铁律**：`@playwright/test` 的版本 **必须与仓内 `@playwright/mcp` 依赖的 `playwright` 精确锁齐同一版本（`1.66.0-alpha-2026-11-09`）**，严防双 `playwright-core` 实例冲突。
3. **契约 ③：`storageState.json` 登录态跨轨自动复用与物理防泄密**
   - Milestone 2 在右侧受控浏览器支持人工介入完成复杂登录/扫码/验证码后，一键导出保存至项目工作区（`qa-workspace/projects/<slug>/evidence/auth/storageState.json`）；
   - 该 `storageState.json` 对模型物理拉黑（禁止 `read/grep` 直接读取明文），但在 Milestone 2 重启受控浏览器、Milestone 3 运行 `*.spec.ts`（运行器外部自动注入 `storageState`）以及同源 `http_probe` 接口探测（宿主自动匹配附加 Cookie，工具输出严禁回显明文 Cookie，且落盘收据自动脱敏隐去凭证原值）中**全链路自动复用**，严禁让模型在脚本里硬编码明文 Cookie / Token。
4. **配套模块**：
   - `src/main/services/terminal-shell-hub.ts`（Milestone 2）：纯 Node `child_process` 交互式彩色终端（Windows `PowerShell` / macOS `zsh` + `FORCE_COLOR=1`），仅供用户人工启停服务，对测试模型物理隐藏；
   - `src/main/tools/http-probe.ts`、`src/main/guards/ast-assertion-gate.ts` & `src/main/services/markdown-html-exporter.ts`（Milestone 3）：主进程并发取证与敏感字段脱敏 HTTP 探测工具 + 仅拦截语法错误与字面量恒真假断言的放宽版 AST 门禁 + 纯 TS 单文件 Base64 图文 `.html` 导出器。

#### 3. Milestone 2 五大模块完整实现规格（吸收 `PI-Desktop` 纯 TS / UI 精华）
1. **`BrowserStageView.tsx`（右栏按项目隔离实时双向浏览器 + 零 DOM 污染 AI 光标动画层）**
   - **顶栏对标 `PI-Desktop` `browser.html`**：采用 `36px` 高紧凑工具栏，左侧 `28×28` 无描边圆角后退 / 前进 / 刷新（`isLoading` 时切换为停止加载 `browser:stop`）按钮 + 中间胶囊圆角 URL 地址栏（`--radius-pill`）+ **节奏开关胶囊（`👁️ 演示` 默认 `420ms` 视觉驻留 ↔ `⚡ 极速` `0ms` 全速）** + **视口切换胶囊（`自适应` 1:1 铺满 ↔ `1280×800` 桌面锁定）** + 右侧「保存登录态」胶囊按钮，全程严守零裸色值门禁；
   - **`ResizeObserver` 1:1 动态视口与原生错误覆盖层**：默认 `fit` 模式通过 `ResizeObserver`（`80ms` 防抖，隐藏或 `< 240×180` 自动跳过）驱动 CDP `Emulation.setDeviceMetricsOverride` 与 `Page.startScreencast` 实时 1:1 铺满消除黑边；发生 `loadError` 或未打开有效页面时隐藏 `<canvas>`（绝不暴露刺眼白底原生错误页），渲染基于 `tokens.css` 的原生状态引导卡（本地端口拒绝连接时提供一键 **「`>_ 去右栏终端启动服务`」** 按钮直达终端页签）；
   - **画布外置 `pointer-events: none` AI 操作可视化层（对标 `computer-cursor.css`）**：在 `<canvas>` 实际渲染矩形上方建立 1:1 百分比对齐穿透层（监听 `[isVisible, showCanvas]` 在首帧显隐切换时同步 `requestAnimationFrame` 对齐矩形，兼容 `fit` 与 `1280×800` 双模式，100% 引用 `tokens.css` 语义变量），实时渲染 **`180ms` 贝塞尔平滑指针**、**目标控件高亮框**、**`600ms` 扩散消隐水波纹（Ripple）** 与 **防边缘裁切的动作胶囊提示牌**（`1.6s` 自动柔和淡出）；
   - **全输入转发与跨项目 0ms 恢复**：精准换算坐标转发鼠标与键盘事件，支持 `Cmd/Ctrl+V` 粘贴与中文输入法（走 CDP `Input.insertText`）；随 `activeProject` 切换 **0ms 原位恢复对应项目的独立页面帧、已填表单与实时测试画面**。
2. **`src/main/services/browser-cdp-hub.ts`（按项目物理分池的受控浏览器与零污染取证中枢）**
   - **按项目独立浏览器池（`Map<projectId, ProjectBrowserInstance>`）+ 按需懒加载与空闲上限回收（`MAX_PROJECT_BROWSERS = 3`）**：按 `projectId` 独立拥有临时 `userDataDir`、独立 `--remote-debugging-port=0` CDP 端口、独立 `RawCdpMultiplexer`、独立 `diagnostics` 计数、独立 `lastScreencastFrame` 与独立 `evidence/auth/storageState.json`（进程级天然物理隔离 Cookie 与登录态）；未用到浏览器的项目占 `0` 进程，实例数超 `3` 个时仅淘汰最早且 `!isProjectStreaming(projectId)` 的空闲项目；修改 `preferredBrowserChannel` 时仅立即重启空闲实例，流式运行中实例待本轮 `agent_settled` 后生效；
   - **同项目多会话标签页亲和（`sessionTargetMap`）+ `about:blank` 不抢焦点**：`Target.targetCreated` 遇到初始空白页仅后台 `attach` 挂载监听，绝不抢走已有有效页面的 `activeTargetId`；通过 `sessionTargetMap` 记录各会话操作的标签页，同项目切会话平滑切换或保留有效画面；
   - **零 DOM 污染 CDP 动作探针与诊断去噪**：通过 `Runtime.addBinding({ name: "__piQaReportAction" })` + 捕获阶段被动事件监听提取视口坐标、矩形框与可读标签（**被测页面 DOM 节点数 100% 零增加**），并在 `250ms` 人工 `<canvas>` 输入窗口内自动过滤人工自身操作；集成 `normalizeUrl()`、`--disable-auto-reload`、双通道 Console/Network `100` 条环形缓冲（异常落盘至只读 `evidence/browser/`）及 `Emulation.setFocusEmulationEnabled({ enabled: true })`。
3. **`src/main/services/playwright-mcp-bridge.ts` + `pi-session-host.ts` + `path-secret-guard.ts`（AI 浏览器工具桥与演示节拍）**
   - **按项目绑定直出 `@playwright/mcp`**：向 `DefaultResourceLoader` 注入 `createMcpExtension()`，在 `before_agent_start` 按 `projectId` 懒启动或热重连项目专属 `--cdp-endpoint`（轮询 `pi.getActiveTools().includes("mcp__playwright__browser_navigate")` 消除 `hideTools` 隐藏态假阳性）；交互类 `mcp__playwright__*` 工具在 `visualPacing === true` 时自动施加前对焦 + 执行后 `420ms` 视觉驻留并抓取最新帧（切至「极速」时 `0ms` 全速执行）；
   - **MCP 本地路径护栏覆盖**：在 `path-secret-guard.ts` 中对 `mcp__playwright__browser_file_upload` 等含本地路径参数的 MCP 工具施加密钥文件拉黑与绑定边界越界拦截。
4. **`src/main/services/terminal-shell-hub.ts` + `TerminalView.tsx`（按项目隔离的人工彩色终端池，对模型物理隐藏）**
   - **按项目分池隔离与回放缓冲（对标 `PI-Desktop` `terminal.ts`）**：`TerminalShellHub` 采用 `Map<projectId, ProjectTerminalInstance>` 按绑定项目独立管理 Shell 子进程、固定 `rootDir` `cwd` 与有界输出环形缓冲（`64KB` / `300` 条块），探测本机可用 Shell 列表供切换，注入 `FORCE_COLOR=1`，对 AI 工具注册表 100% 物理不可见；
   - **纯 TS ANSI 解析与进程树干净回收**：`TerminalView.tsx` 纯 TS 解析 ANSI SGR 色彩序列映射至 `tokens.css` 语义变量（零裸色值），退出或删除项目时跨平台干净回收整棵子进程树。
5. **配套自动化门禁 `scripts/verify-m2.ts`（合入 `package.json` `verify:m2`）**
   - 自动化覆盖：① 非空会话未落盘尾部消息投影、并发打开 `inFlightOpens` 单飞复用与 `qa-workspace` 短路径缩写；② 按项目独立浏览器池（双独立 CDP 端口、零 Cookie 泄漏、跨项目保留 DOM/帧缓存）与 `about:blank` 不抢占；③ 零 DOM 污染 `onAgentAction` 坐标/标签上报与人工输入窗口过滤；④ `TerminalShellHub` 多项目隔离与环形缓冲回放；⑤ **`TurnProcess` 多步对话整轮合一投影（中间 `commentary`/工具进 `workSteps`，`msg.text` 仅保留最终结论，保留报告路径）**；⑥ **`normalizeProviderBaseUrl`、本地 Mock `/v1/models` 模型自动发现、多模型多协议（含 `anthropic-messages` 与免 Key 本地端点）注册及 `deleteCustomProvider` 清理**；以及 `check-style-tokens.mjs` 全仓渲染层零裸色值检查。

#### 4. Milestone 3 五大模块完整实现规格

1. **模块 1：打包路径修复 + `cases/` 用例持久层 + QA 扩展抽离瘦身 + 4 份内置 Skill 升级**
   - **打包态工作区路径修复（`src/main/index.ts`）**：初始化 `ConfigStore` 时判断 `app.isPackaged`——当 `app.isPackaged === true` 时，强制将 `qa-workspace` 切换至系统可写目录 `path.join(app.getPath("userData"), "qa-workspace")`，严禁指向只读 `app.asar` 内部；开发态仍默认落于仓库根目录 `qa-workspace/`；
   - **`cases/` 用例持久层与护栏加固（`src/main/config-store.ts` + `src/main/guards/path-secret-guard.ts`）**：`config-store.ts` 为每个绑定项目新增 `casesDir`（`qa-workspace/projects/<slug>/cases/`）；`path-secret-guard.ts` 放行模型对 `cases/`、`suites/`、`reports/` 的 `write` / `edit` 操作，保持 `evidence/`、`attachments/` 与被测项目源码严格只读，并物理拦截模型通过 `read` / `grep` 直接读取 `evidence/auth/storageState.json` 明文；
   - **QA 扩展独立抽离瘦身（`src/main/qa-agent-extension.ts`）**：严控单文件体积，严禁继续向 `pi-session-host.ts` 堆砌新代码；抽离新建独立模块 `src/main/qa-agent-extension.ts` 专门承载 QA 系统提示词与工具/护栏扩展装配；
   - **升级 4 份内置 Skill（`skills/{contract-review,e2e-testing,api-testing,test-report}/SKILL.md`）**：保持**零 GJB 438C 八股、零 Python 外部脚本依赖、零特定靶场硬编码**，完整落实写实对话驱动的四步测试纪律：**① 先弄清楚**（缺待测地址、测试账号或文档未定义判定标准时先一次性问清，严禁瞎猜编造）➔ **② 按完整业务流程与多样本合并落盘 `cases/`**（输出带统一编号 `TC-UI-xxx` / `TC-API-xxx` 的中文《测试用例清单》，用户确认后保存至 `cases/`，范围未变时跨会话直接复用）➔ **③ 首次真实摸索核实后同步生成脚本**（无匹配脚本时严禁盲猜页面/接口直接写脚本充数，须先通过右栏受控浏览器 MCP / `http_probe` 真实摸索核实跑通，再同步生成保留相同编号的标准脚本存入 `suites/`）➔ **④ 四类归因指导脚本更新与缺陷报告**（后续通过 `run_tests` 及 `caseIds` 按编号精准挑跑复用；遇失败严格区分 `FAIL_PRODUCT` 真缺陷禁抹绿附源码行号写报告、`FAIL_AUTOMATION` 页面/需求正常改版允许 `edit` 更新脚本、`ENV_BLOCKED` 引导右栏终端起服务或手动登录存态、`REQUIREMENT_GAP` 询问用户）。
2. **模块 2：`src/main/tools/http-probe.ts`（受控 HTTP 接口探测与并发取证工具）**
   - **主进程直发与轻量并发探测**：由 Electron 主进程直发 HTTP 请求（天然无视浏览器 CORS，原生支持纯后端 HTTP API 项目），支持 `method`、`url`（传入相对路径时自动拼接当前绑定项目的 `apiBaseUrl || frontendUrl`）、`headers`、`body`、`timeoutMs` 以及 `concurrency: 1..5`（基于 `Promise.all` 执行 1~5 路轻量并发竞态/幂等性探测）；
   - **同源登录态自动附加且零明文回显**：同源请求默认自动匹配附加 `evidence/auth/storageState.json` 中的有效 Cookie（工具输出与返回结果中严禁回显明文 Cookie）；
   - **双向敏感脱敏与只读收据落盘**：对请求/响应中的敏感头（如 `Authorization`、`Cookie`、`Set-Cookie`、`X-Api-Key` 等）与常见凭证字段（如 `password`、`secret`、`token`、`accessToken`、`apiKey` 等）自动脱敏后，写入模型只读的 `evidence/http/<timestamp>-<method>-<route>.json` 并返回证据相对路径。
3. **模块 3：`src/main/guards/ast-assertion-gate.ts`（放宽版底线语法与防假断言门禁）**
   - **拦截范围与 `edit` 内存推演**：基于仓内内置 `typescript` AST（`ts.createSourceFile`）对 `suites/**/*.spec.ts` 与 `suites/**/*.test.ts` 的 `write` / `edit` 操作进行校验（其中 `edit` 先在内存中读取原文件推演替换后的完整源码再解析校验）；
   - **仅拦两类硬错误、明确放行工程化写法**：仅拦截 ① TypeScript 语法解析错误；② 字面量恒真假断言（如 `expect(true).toBe(true)`、`expect(1).toBe(1)`、`assert.ok(true)` 等静态字面量自比）；明确放行 Page Object 封装、公共辅助模块、`test.skip` 与循环内断言。
4. **模块 4：`src/main/services/test-runner.ts`（`run_tests` 双轨脚本执行与按编号复用引擎）**
   - **同版本锁齐与零外部 Node 依赖执行**：安装与 `@playwright/mcp` 所依赖 `playwright` 精确锁齐同版本（`1.66.0-alpha-2026-11-09`）的 `@playwright/test` 以及纯 TS `vitest`（同步加入 `package.json` `build.asarUnpack`），通过 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 与宿主模块解析运行，使外部异构后端项目零 Node 依赖即可直接跑通；
   - **`run_tests` 工具注册与按编号精准挑跑**：注册 `run_tests` 工具，支持跑全部套件、指定单个测试文件，或传入 `caseIds: string[]`（映射 `-g` 按 `TC-xxx` 用例编号精准筛选复跑），并与当前会话 `AbortSignal`（「停止」按钮）联动跨平台干净回收测试子进程树；
   - **外部 `.runner-runtime/` CDP 桥接实时直播**：跑 `*.spec.ts` 时在 `suites/` 之外的 `.runner-runtime/` 生成临时配置与 `chromium.connectOverCDP` 桥接连入当前项目右栏受控浏览器（自动滑出右栏浏览器实时同屏直播，自动注入 `baseURL` 与 `storageState.json`，每条用例新建干净上下文/Page 且结束仅关闭测试页不关闭宿主浏览器，`suites/*.spec.ts` 保持 100% 标准代码）；
   - **被测目录快照告警与运行证据归档**：运行前后对绑定被测项目目录做轻量文件指纹快照比对告警，并将结构化统计结果与失败截图归档至只读 `evidence/runs/*.json`。
5. **模块 5：右栏 `📄 报告与用例` 视图升级 + 纯 TS 单文件图文 `.html` 导出 + 过程证据徽章 + `verify:m3`**
   - **右栏 `📄 报告与用例` 视图升级（`WorkPanelRight.tsx`）**：右栏第 3 个页签定名为 **`📄 报告与用例`**，顶栏提供 `测试报告 (reports/)` 与 `测试用例 (cases/)` 极简切换、文档下拉选择、刷新与 `.md` / `.html` 导出；
   - **安全本地证据图片渲染与放大**：提供安全受控的本地项目证据图片读取能力，彻底修复 Markdown 引用 `evidence/` 本地截图裂图问题并支持点击放大预览；
   - **纯 TS 单文件图文 `.html` 导出器（`src/main/services/markdown-html-exporter.ts`）**：新建纯 TS 模块（零 Python 依赖），将 Markdown 表格、代码块与本地截图（自动编码内嵌为 Base64 Data URI）渲染为独立可离线打开的单文件图文 `.html`；
   - **工具卡片过程证据徽章（`ToolActivityGroup.tsx`）**：升级 `ToolActivityGroup.tsx`，为 `http_probe` 与 `run_tests` 工具卡片头部展示直观的 HTTP 状态码徽章与用例 `PASS / FAIL` 统计徽章；
   - **全自动验证门禁 `scripts/verify-m3.ts`（合入 `package.json` `verify:m3`）**：全自动验证 `cases/` 可写与 `storageState.json` 物理禁读护栏、AST 语法与防假断言门禁（含 `edit` 推演与放行项）、`http_probe` 并发/Cookie 注入零回显/脱敏落盘、无 `package.json` 隔离目录双轨运行器（含 `connectOverCDP`、`caseIds` 精准筛选与被测目录快照零篡改校验）及单文件 Base64 `.html` 导出。

#### 5. Milestone 4 四大模块完整实现规格

1. **模块 1：轻量防失忆与报告防伪微护栏（`src/main/guards/qa-workflow-gate.ts` + `src/main/qa-agent-extension.ts`）**
   - **尾随实时工作区快照**：`before_agent_start` 采样冻结当轮 `cases/`、`suites/`、`reports/`、有效运行证据数与 `storageState.json` 状态，通过 `context_with_system` 瞬态追加至最后一条 `user` 消息末尾（不落盘 `.jsonl`、不改头部 System Prompt、不产生连续 `user` 消息）；
   - **有效证据防伪门禁**：递归统计 `evidence/{http,runs,mcp-artifacts,browser}` 真实有效文件（排除 `auth/storageState.json`、隐藏文件及纯 `CONN_ERR` / `ERR_CONNECTION_REFUSED` 失败记录）；无有效运行证据时拦截 `write`/`edit` 向 `reports/*.md` 写入正向通过结论（`PASS >= 1`、表格 `| PASS |` 或整体结论 `通过`），100% 放行 `PASS: 0` 的阻塞报告；
   - **克制型防连接拒绝盲写**：仅在当轮刚发生连接拒绝且无有效证据时拦截盲目新建 `suites/` 脚本，正常对话新建或编辑脚本完全放行。
2. **模块 2：打包态运行环境加固——macOS Finder 登录 `PATH` 补齐与 `asarUnpack` 传递依赖完整性（`src/main/subprocess-env.ts` + `src/main/services/terminal-shell-hub.ts` + `package.json`）**
   - **GUI 启动 `PATH` 补齐与登录 Shell**：修复 macOS/Linux 从 Finder 双击 `.app` 启动时 `PATH` 仅含 `/usr/bin:/bin` 导致右栏终端与子进程找不到 `npm`/`docker`/`go`/`python3` 的问题，启动时通过登录 Shell 探测并兜底合并 `/opt/homebrew/bin`、`/usr/local/bin` 等常用路径，同时为 Unix 终端默认附加 `-l` 登录参数；
   - **`asarUnpack` 完整覆盖运行时依赖链**：更新 `package.json` `build.asarUnpack`（覆盖 `node_modules/**` 运行时包及 `@esbuild` 原生可执行文件），彻底消除 `app.asar.unpacked` 下 `Vitest` / `@playwright/test` / `@playwright/mcp` 子进程的 ESM 传递依赖或二进制缺失报错。
3. **模块 3：正式桌面应用图标套件、macOS 权限配置与独立 `.app` 闭环验证门禁 `verify:m4`**
   - **多平台图标与权限描述**：新增 `build/icon.png`（1024×1024）、`build/icon.icns`（macOS）、`build/icon.ico`（Windows）及 `build/entitlements.mac.plist`（允许 Apple Silicon 下 Electron V8 JIT 与子进程运行），并在非 macOS 窗口挂载应用图标；
   - **打包产物自动化门禁 `scripts/verify-m4.ts`（合入 `package.json` `verify:m4`）**：实跑 `npm run pack:dir` 生成独立应用目录后，直接驱动打包产物内部的 Electron 二进制与 `app.asar` / `app.asar.unpacked` / `extraResources/skills`，实测验证打包态 `userData/qa-workspace` 隔离、`skills` 加载、`@playwright/mcp`、`Vitest` 与 `@playwright/test` 子进程闭环零报错。
4. **模块 4：跨平台安装包交付（macOS `.dmg/.zip` + GitHub Actions Windows `.exe`）与 `README.md` 封板**
   - **本机安装包产出**：实跑 `npm run dist:mac` 产出可双击安装的 `.dmg` 与 `.zip`；
   - **跨平台自动化构建工作流（`.github/workflows/release.yml`）**：支持 `workflow_dispatch` 手动触发与 `v*` 标签触发，在 `windows-latest` 与 `macos-latest` 自动执行门禁并构建上传 Windows NSIS `.exe`、Portable `.exe` 及 macOS `.dmg/.zip` 制品；
   - **项目根文档 `README.md` 与 `v0.4.0-m4` 封板**：编写完整中文使用与构建指南；主线通用版封板 `v0.4.0-m4` 后，支持零侵入切出独立分支通过替换 `brand-config.ts`、`tokens.css` 与 `BrandLogo` 完成参赛定制换肤。

#### 6. Milestone 5（已完成封板 `v0.5.0-m5`，分支 `feat/ui-polish`）五大微步实现规格与 `feat/wetest` 一键换肤契约

> **推进纪律**：严格拆分为 5 个单点微步顺序落地，每步仅修改当步指定模块、跑通 `lint:tokens` / `typecheck` 并经用户桌面实机点击确认后，再进入下一微步，严禁跨步一次性堆改。

1. **微步 1：`PiScope` 品牌单点收口、图标套件升级、Windows 自选目录向导（`#9`）与深浅主题双端零闪烁持久化**
   - **单一品牌配置源（`src/shared/brand-config.ts`）**：集中导出 `productName: "PiScope"`、`storageDirName: "pi-qa-harness"`、`defaultTheme: "dark"`、`launchBgDark` / `launchBgLight` 与 `THEME_STORAGE_KEY`；收口 `index.html`、`src/main/index.ts`、`BrandLogo.tsx`、`qa-agent-extension.ts` 与 `markdown-html-exporter.ts` 中的全部品牌字面量；
   - **存量数据零迁移保护与沙盒优先级**：严格保留 `PI_QA_TEST_USER_DATA` 环境变量最高优先级（及显式 `--user-data-dir` 参数），仅在常规运行时将 Electron `userData` 固定绑定至 `path.join(app.getPath("appData"), BRAND_CONFIG.storageDirName)`，保持 `package.json` 顶层 `name: "pi-qa-harness"` 不变，更新 `build.productName: "PiScope"`，并令 `scripts/verify-m4.ts` 与 `scripts/verify-session-host.ts` 动态读取 `productName` / `BRAND_CONFIG`；
   - **主线 `PiScope` 矢量标志、多平台图标与 Windows NSIS 安装优化（`#9`）**：采用「π 准星折钩」几何矢量母版更新 `src/renderer/assets/logo-{dark,light}.svg`（**macOS 与 Windows 左侧栏顶栏均保留左上角 `BrandLogo`**，同时扩展 `iconOnly` / 自定义尺寸供空态复用），通过 `scripts/generate-app-icons.ts` 重新生成 `build/icon.{png,icns,ico}`；并在 `package.json` `build.nsis` 配置 `oneClick: false`、`allowToChangeInstallationDirectory: true`、`createDesktopShortcut: true`、`createStartMenuShortcut: true`，支持安装时自由选择盘符路径与展开查看安装详情记录；
   - **深浅主题双端持久化与首帧零闪烁**：`HarnessSettings` 新增 `theme?: "dark" | "light"` 持久化字段，主进程创建窗口时按已保存主题匹配首帧 `backgroundColor`，渲染层 `index.html` `<head>` 同步读取 `localStorage` 缓存的 `data-theme`（切换主题时同步写入 `localStorage` 与 `ConfigStore`），彻底消除浅色模式启动或刷新闪黑。
2. **微步 2：顶栏 `Topbar` 对齐 `PI-Desktop`（面包屑 + 标题原位改名 + 防双 `×`）与关闭窗口保护（`#10`）**
   - **统一 `46px` 顶栏高度节奏**：左栏顶栏、中栏会话顶栏与右栏抽屉顶栏统一 `46px` 高度与细底线；
   - **项目面包屑 + 原位无框重命名（对齐 `PI-Desktop` §2.2）**：移除中栏顶栏重复的绿底安全口号胶囊，改为安静的 `[📁 项目名 / 会话标题]` 面包屑；直接点击顶栏会话标题即可切换为无框输入框原位重命名（`Enter` / 失焦提交，`Escape` 取消，兼容中文输入法 `isComposing`）；
   - **纯图标抽屉开关 + 消除 Windows 右上角双 `×` 冲突（对齐 `PI-Desktop` `D357`）**：中栏顶栏右侧「工作台抽屉」文字框改为 `28×28` 透明底面板图标按钮；右栏 `WorkPanelRight.tsx` 顶栏移除与 Windows 窗口关闭按钮相邻撞车的 `×` 按钮，统一采用面板收起图标切换；
   - **关闭窗口防误杀与 macOS 红叉隐藏保活（`#10`，暂不引入复杂系统托盘 `Tray`）**：macOS 点击左上角红叉（非显式 `Cmd+Q` 退出时）调用 `mainWindow.hide()` 保活窗口与运行态，点击 Dock 图标秒级 `show()` 恢复；当真正关闭/退出窗口且检测到仍有流式运行中的测试会话或活跃终端子进程时，弹出主题防误关确认框（确认后方退出，`Escape` 取消）。
3. **微步 3：左栏 `Sidebar` 对齐 `PI-Desktop`（紧凑项目目录树 + 解绑移除项目 + 会话两步防误删 + 双击重置宽度）**
   - **紧凑 `PROJECTS` 目录分组树（对齐 `PI-Desktop` §1.6 / §3.2）**：移除左栏顶部占高 `.project-card` 大说明框与原生 `<select>`，每个绑定项目渲染为可折叠目录头 `[▾] 📁 项目名`，悬停右侧显现 `+`（直接在该项目下新建会话）与 `⋯` 自定义圆角项目菜单（展示 `UI / API URL` 摘要、`✎ 编辑路径与 URL`、`⊘ 解绑移除项目`）；
   - **安全解绑移除项目（`projects:delete` 联动清理）**：弹出确认对话框明确说明仅移除工作台绑定记录并清理该项目空闲终端/浏览器实例，**100% 不触碰用户磁盘上的被测项目源码目录**；
   - **会话悬停操作与两步点击防误删（对齐 `PI-Desktop` §1.6 `Delete`）**：会话行平时保持干净（仅显示标题与流式呼吸点），悬停或聚焦时右侧显现重命名与删除按钮；首次点击删除切换为高亮 `确认?` 状态，二次点击方执行删除；
   - **左栏拖拽归位与极简底栏**：左栏分割线支持**双击恢复默认宽度**、拖窄至 `<160px` 自动折叠收起；底栏精简为左侧 `⚙ 设置` + `☀/☾` 主题切换、右侧应用版本号徽章。
4. **微步 4：空会话欢迎页纯留白（`D206`）+ 助手底栏 `Copy / Fork / Regenerate`（`#3`）+ 代码块复制（`#5`）+ 克制版划词 `Quote` 引用（`#2`）**
   - **极简居中纯留白空会话首页（对齐 `PI-Desktop` §15.3 / `D206`）**：移除 `.empty-guide-panel` 厚边框灰底框与 4 张快捷引导卡片，改为透明底色垂直居中：**`48px` 品牌纯图形标 + 可点击切换/新建绑定项目的自定义圆角下拉 `HomeProjectSwitcher` + 下方安静的 `UI / API URL · ✎` 胶囊入口**（纯留白，不放快捷技能胶囊）；
   - **助手回答左对齐纯图标悬停栏与会话 `Fork` 分叉（对齐 `PI-Desktop` §8.3 `D137` & `ADR 0023`，`#3`）**：复用底层 Pi SDK `SessionManager.createBranchedSession(leafId)` / `forkFrom` 原生能力，在非流式已完成 `AssistantTurn` 正下方左对齐渲染 `28×28` 无字纯图标悬停按钮：**`Copy`（复制全文）+ `Fork`（截至当前回答分叉为独立新会话）+ `Regenerate`（重新生成）**；
   - **Markdown 代码块一键复制（`#5`）与桌面级选中规范（对齐 `PI-Desktop` §8.7 & §3.2）**：为助手回答与右栏报告中的 `<pre><code>` 代码块右上角补齐一键复制图标按钮；壳层导航与按钮收紧 `user-select: none`，正文与 Toast 保持可自由复制并应用主题柔和 `::selection`；
   - **非代码块克制版划词 `Quote` 引用（`#2`）**：仅在消息正文或报告的**非 `<pre>` 代码块区域（保留正文与报告中的行内 `<code>`）**选中有效文本时，于选区附近浮现轻量 `❝ 引用` 胶囊，点击后挂入输入舱顶部可移除引用条并聚焦输入框。
5. **微步 5：输入舱 `Composer`（无分割线自适应 + 单槽位圆钮 + `#4` 自动列表编号）+ 右栏全自定义下拉 + 真包门禁**
   - **输入舱质感、自适应与自动列表编号续写（对齐 `PI-Desktop` §11.3 / §11.4 + `#4`）**：移除输入舱内部横穿 `border-top` 分隔线（`20px` 圆角柔和阴影），`textarea` 支持 `1~7` 行随内容自动伸缩高度；按 `Shift+Enter` 换行时智能续写有序/无序列表前缀（`1. → 2.`、`- → -`、`* → *`，空前缀行再按自动清除前缀退回普通行）；右下角单一提交槽位采用 `30×30` **纯图标圆形按钮**（流式空草稿显示 `⏹` 停止 ↔ 有草稿显示 `↑` 发送/入队 + 胶囊 Tooltip），并在中栏缩窄至 `450px` 保底宽度时渐进收起次要文字防折行；
   - **右栏消灭最后两处原生 `<select>` + 浏览器工具栏瘦身**：将 `TerminalView` Shell 选择与 `WorkPanelRight` 报告/用例文档选择统一替换为圆角主题下拉浮层（消除 Windows 深色模式白底原生弹窗）；`BrowserStageView` 工具栏将演示/视口开关紧凑化以释放地址栏宽度，登录态按钮明确区分 `存登录态` 与 `✓ 已存态`；
   - **全量回归门禁**：跑通 `npm run lint:tokens && npm run verify:m4` 确保源码与独立打包产物双轨全绿。
6. **后续独立专项分支路线与 `feat/wetest` 一键换肤契约**
   - 本分支 `feat/ui-polish` 验收合入 `main` 后，保持单分支单主题清晰边界，后续可分别单拉独立分支推进：
     - **右栏动态标签与多终端分支（`feat/multi-terminal-tabs`，`#1 + #12 + #6`）**：
       - **主进程多实例终端池（`#1`，100% 向下兼容）**：`TerminalShellHub` 升级为 `${projectId}::${terminalId}` 复合主键（默认首实例 `"term-1"` / `"终端 1"`，单项目上限 `8` 个并行实例），扩展 `terminal:list`（单次批量 `countActiveSubprocessesForShellPids` 采样，杜绝在高频 `emitChunk` / `serializeState` 中同步跑 `ps`）、`terminal:create`、`terminal:rename`、`terminal:close`（`!force` 下检测活跃子进程返回 `{ closed: false, busy: true }` 拦截误杀，`force: true` 干净回收整棵进程组），并在 `disposeProject` 中遍历清理同项目全部实例；
       - **模块化右栏动态标签与新标签启动页（`#12`）**：拆分为 `WorkPanelTabBar.tsx`（无外框平铺标签、终端 `6px` 实时圆点、兼容中文 IME 的双击原位重命名、圆形 `+` 触发器）、`WorkPanelLauncherView.tsx`（顶部二合一搜索/URL 胶囊框支持 `http(s)://` / `localhost` / `127.0.0.1` / `host:port` 回车直达受控浏览器、`ArrowUp/Down + Enter` 键盘导航、新建终端/浏览器/报告入口及实时「报告与用例」「项目终端实例」分组）、`WorkPanelDocView.tsx`（支持多篇用例与报告标签并排对照阅读及独立滚动保活）与 `WorkPanelRight.tsx`（微圆角 `.work-panel-sheet` 内嵌画布、`display: flex/none` + `hidden={!isActive}` 0ms 零闪烁保活、`.work-panel-busy-guard` 内联防误杀确认条及 `App.tsx` 递增 `seq` 外部自动唤醒聚焦）；
       - **克制版终端报错划词引用（`#6`）**：不在终端工具栏堆砌额外按钮或正则脱敏器，直接在 `TerminalView.tsx` 的 `.terminal-output-scroll` 挂载 `data-quote-zone="terminal"` 与 `hidden={!isActive}`，零成本复用全局 `SelectionQuotePopover` 将选中的终端报错堆栈一键 `❝ 引用` 推入 `Composer` 顶部引用条。
     - **右栏标签排序/末标签自动收起与输入舱列表缩进闭环分支（`feat/tab-and-list-polish`）**：
       - **右栏标签 Chrome 同款丝滑拖拽与键盘调序**：`WorkPanelTabBar.tsx` 采用静态槽位快照投影（拖拽中不中途改写 React `tabs` 杜绝异宽标签抖动）、`5px` 阈值触发 `translate3d` 1:1 GPU 跟手平移、邻居标签 `180ms` 平滑滑移让位、距边缘 `28px` 自动微滚 `scrollLeft`、松手 `150ms` 磁吸落槽配合 `useLayoutEffect([tabs])` 同帧清零内联 `transform` 实现 `0.0px` 零闪跳交接（零干扰点击切换与双击终端改名），并支持 `Alt + ArrowLeft/Right` 键盘保焦点调序；
       - **关光末标签自动收起右栏**：`WorkPanelRight.tsx` 在关闭项目最后一个标签（`remaining.length === 0`，含最后仅剩的 `新标签页`）时后台重置干净 `[fallbackLauncher]` 并立即调用 `onClose()` 平滑收起隐藏抽屉，下次展开右栏自动递增 `launcherFocusNonce` 聚焦启动页搜索框；
       - **纯 `<textarea>` Markdown 列表按键缩进闭环**：在 `src/shared/markdown-list-continuation.ts` 扩展零 DOM 依赖纯函数 `computeMarkdownListKeyAction` 并在 `Composer.tsx` 接入（排除 IME `isComposing` 与斜杠菜单激活态），支持行首 `1.`/`1)`/`-`/`*`/`+` + `Space` 即时替换为 `"  " + marker + " "`、空列表前缀 `Backspace` 一键退回顶格（子级 `>= 4` 空格逐级退 `2` 空格）、`Tab / Shift+Tab` 增减 `2` 空格缩进，以及 `Shift+Enter` 继承缩进续行与空项无残留退出。
     - **右栏接口与测试透视分支（`feat/http-waterfall`，`#7`）**：
       - **主进程只读收据服务（`src/main/services/evidence-waterfall-reader.ts`）**：零修改 `pi-session-host.ts`，严格校验项目工作区只读边界（仅放行当前绑定项目 `evidence/http/*.json` 与 `evidence/runs/*.json`，物理拦截 `evidence/auth/storageState.json`、`.env`、`..` 越界、符号链接逃逸与跨项目访问），输出时间升序 HTTP 摘要流、批次降序套件摘要、按需收据详情与安全截图 DataURL，并配套 `scripts/verify-waterfall.ts`（并入 `verify:m1`）；
       - **Chrome DevTools 风格紧凑透视面板（`WorkPanelApiWaterfallView.tsx` + `api-waterfall.css`）**：左起顶栏支持「`接口请求` / `套件结果`」切换、异常/失败胶囊筛选、路由实时过滤与历史批次 `ThemedSelectDropdown` 选择；`接口请求` 模式在标准抽屉宽（`< 680px`）采用上表下详可拖拽分栏、拉宽（`>= 680px`）自动切为左表右详，底部拆分为「响应 / 请求载荷 / Headers / 按需 `⚡ 并发 N 路`」独立分段；`套件结果` 模式将 `failed` 用例置顶默认展开（含 `createPortal` 失败截图放大灯箱与目录快照防篡改回执）、`passed/skipped` 采用无冗余进度条的紧凑单行卡片；全区域使用无 `<pre>` 的 `.waterfall-code-surface` + `data-quote-zone="waterfall"` 零改动兼容划词 `❝ 引用`，并通过 `onSessionUpdate` 事件驱动 `180ms` 防抖静默刷新（零后台轮询）；
     - **日志与压测性能分支**：轻量轮转脱敏日志记录 + 先基准压测再落地的 Screencast 休眠与主进程空闲会话 LRU 回收（`#8 + #11`）；
     - **参赛定制分支 `feat/wetest`**：仅替换 `src/shared/brand-config.ts`、`src/renderer/styles/tokens.css`、`src/renderer/assets/logo-{dark,light}.svg` 与 `build/icon.*` / `productName` 即可全链路零死角一键换肤。

### 规格四：洁净室版权合规与自动化裸色值门禁

- **100% 洁净室实现**：仅对照 `PI-Desktop` 公开交互与视觉设计规范独立实现，不拷贝任何 `PI-Desktop` 源码文件，彻底规避 `LGPL-3.0` 传染。
- **`scripts/check-style-tokens.mjs`**：先用词法状态机剥离 CSS/TS 块注释与行注释（保留字符串字面量防误伤 URL），再扫描 `src/renderer/` 下除 `tokens.css` 外的全部 `.css/.ts/.tsx` 文件，零容忍拦截任何裸 `#hex`、`rgb/rgba()`、`hsl/hsla()` 字面量。

---

## 三、 演进路线图与 Git 分支封板节奏

1. **Milestone 1（已完成封板 `v0.1.0-m1`）**：对齐四大规格的三栏桌面工作台、用户消息分支树与全场景中断恢复、跨步探查聚合、`path-secret-guard.ts`、原生 Skill/提示词模板生态打通与 `verify:m1` 自动化门禁。
2. **Milestone 2（已完成封板 `v0.2.0-m2`）**：落地按项目隔离受控浏览器池 `browser-cdp-hub.ts`（含零 DOM 污染 AI 光标动画、演示/极速切换与 `storageState.json` 保存）+ `@playwright/mcp` 共享浏览器桥 + 按项目隔离彩色人工终端池 + 预设厂商瓷砖与多协议 `/models` 自动发现选模工作台 + `TurnProcess` 统一 `Work` 自动折叠时间轴。
3. **Milestone 3（已完成封板 `v0.3.0-m3`）**：在已完成项目隔离附件/`/ Skills` 浮层、原生右键菜单、运行中待发队列与 `steer` 转向气泡及右栏双向平滑抽屉基础上，落地打包路径修复与 `cases/` 用例持久层、`qa-agent-extension.ts` 抽离与 4 份内置 Skill 升级、`http_probe` 并发脱敏取证、放宽版 `ast-assertion-gate.ts`、基于 `connectOverCDP` 的内置 `Vitest`/`Playwright` 双轨运行器（支持 `caseIds` 挑跑 + 被测目录前后快照校验）、右栏 `📄 报告与用例` 视图与纯 TS 单文件 Base64 图文 `.html` 导出及 `verify:m3` 门禁。
4. **Milestone 4（已完成封板 `v0.4.0-m4`）**：落地轻量防失忆与报告防伪微护栏 `qa-workflow-gate.ts`、macOS Finder 登录 `PATH` 补齐与 `asarUnpack` 运行时传递依赖加固、正式多平台桌面应用图标套件与 `entitlements.mac.plist` 及独立 `.app` 闭环门禁 `verify:m4`、macOS `.dmg/.zip` 本机安装包与 GitHub Actions Windows `.exe` 跨平台交付工作流，以及项目根文档 `README.md` 与 `v0.4.0-m4` 封板。
5. **Milestone 5（已完成封板 `v0.5.0-m5`）**：按 5 个单点微步完成主线 `PiScope` 品牌单点收口与图标升级、Windows NSIS 自选目录与安装详情向导（`#9`）、深浅主题双端零闪烁持久化，并以 `PI-Desktop` 官方 UX 规范为基准完成顶栏面包屑/原位改名/防双 `×` 与运行中关闭保护（`#10`）、左栏紧凑项目树/安全解绑/两步防误删、空会话纯留白欢迎页/助手底栏 `Copy·Fork·Regenerate`（`#3`）/代码块复制（`#5`）/非 `<pre>` 代码块划词 `Quote` 引用（`#2`，保留行内 `<code>`）、输入舱无分割线自适应与 `Shift+Enter` 自动列表编号（`#4`）及右栏全自定义下拉打磨；验收合入 `main` 后，后续再分别单拉独立分支推进多终端动态标签（`#1+#12+#6`）、后端并发可视化（`#7`）、日志与性能压测治理（`#8+#11`）以及 `feat/wetest` 一键换肤。
