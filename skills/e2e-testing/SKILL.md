---
name: e2e-testing
description: 通过右栏共享受控浏览器真实探路或复跑 UI 用例，验证前后端契约联动与报错防死锁恢复，沉淀带 TC-UI-xxx 编号的标准 Playwright 脚本。
---

# 前端 Web UI 端到端测试与脚本沉淀

依托右栏实时同屏受控浏览器验证真实渲染、用户交互闭环与异常恢复，并维护 100% 标准可复用的 `@playwright/test` 脚本。

## 1. 存量脚本复用 vs 首次真实探路（严禁盲写脚本）
1. **先核对 `cases/` 与 `suites/*.spec.ts`**：
   - 若对应 `TC-UI-xxx` 在 `suites/` 下**已有匹配 `.spec.ts` 脚本**，且当前会话工具列表已启用 `run_tests`，优先调用 `run_tests`（可传入 `caseIds` 精准挑跑目标编号，画面同样在右栏受控浏览器实时展示）；
   - 若**尚无对应脚本**（或用户要求重探新流程），**严禁凭空猜测 DOM 选择器直接盲写 `.spec.ts` 充数**——必须先使用 `mcp__playwright__*` 工具在右栏共享浏览器中真实走通流程、核实无障碍快照（`browser_snapshot`）与控制台/网络表现后，再将验证过的交互同步固化为 `.spec.ts`。
2. **环境阻塞与人工接力规则**：
   - **服务未启动（`ERR_CONNECTION_REFUSED`）**：立即停止继续尝试或编写空泛脚本！先只读查看项目启动配置给出准确启动命令，引导用户在右栏**「`>_ 终端`」**页签启动前后端服务，待用户确认后再继续；
   - **人工登录与验证码**：遇到扫码、SSO、MFA 或图形验证码时，提示用户直接在右栏浏览器画面人工完成登录并点击顶栏**「保存登录态」**（宿主自动存为只读 `storageState.json` 供后续复用），严禁尝试破解验证码或硬编码真实密码；
   - **取证截图**：调用 `mcp__playwright__browser_take_screenshot` 时默认省略 `filename`，由宿主自动归档至防篡改的 `evidence/mcp-artifacts/`。

## 2. 定位器与必查交互断言准则
1. **稳健语义定位与自动等待**：优先采用经实时快照与前端源码核实的 `getByTestId`、`getByRole`、`getByLabel` 或明确语义属性；统一使用 Playwright Web-First 自动重试断言（如 `await expect(locator).toBeVisible()`），禁止硬写脆弱的 `page.waitForTimeout()`。
2. **正常流与异常防死锁双断言**：
   - **正向成功流**：断言成功反馈可见、错误横幅隐藏（`toBeHidden()`），且列表/库存/状态等页面数据真实刷新（绝不能仅凭页面打开不白屏就判 `PASS`）；
   - **异常拦截流（`4xx/5xx`）**：对照控制台与网络响应，断言前端未将 `4xx/5xx` 错误体误渲染为成功或 `"undefined"`，明确展示可读错误提示（`toBeVisible()`）、隐藏假成功横幅，并**断言提交按钮恢复可点击（`await expect(submitBtn).toBeEnabled()`）防止表单死锁**。

## 3. 标准 `@playwright/test` 固化与失败三方比对更新
1. **100% 零私有胶水 + 编号强绑定**：
   - 脚本统一写入 `qa-workspace/suites/*.spec.ts`（允许提取干净的 Page Object 或辅助函数）；
   - **标题必须保留对应 `TC-UI-xxx` 编号**（例如：`test("TC-UI-001: 正常多件商品结算并刷新库存", async ({ page }) => { ... })`），以便后续按 `caseIds` 精准挑跑；
   - 严禁在 `.spec.ts` 中写死 `localhost:<port>` 或私有 CDP 连接代码，统一使用相对路径 `await page.goto("/")`（由宿主运行器外部注入 `baseURL`、`storageState` 与右栏同屏连接）。
2. **共因排查与三方比对分流**：
   - 多条用例挂红时先查共因（服务掉线、登录态失效、公共导航组件改版）；
   - 对失败项做 **`测试断言 <-> 需求文档 <-> 前端源码（只读）`** 比对：若业务功能正常、仅因前端合法改版导致旧定位器过期（`FAIL_AUTOMATION`），使用 `edit` 局部更新 `.spec.ts`；若页面本身违背需求契约（`FAIL_PRODUCT`），**严禁改松断言抹绿，也严禁修改被测项目代码**，保留红灯证据交由报告归因。
