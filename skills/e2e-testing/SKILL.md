---
name: e2e-testing
description: Live browser exploration via Playwright MCP (--cdp-endpoint shared browser), frontend-backend HTTP error alignment, anti-deadlock form recovery checks, and clean standard Playwright spec authoring.
---

# Web UI End-to-End Testing

Verify real browser rendering, user interactions, frontend-to-backend HTTP contract handling, and recoverable error states using standard `@playwright/test` scripts.

## 1. Live Browser Exploration via Playwright MCP
1. **Shared Right-Drawer Browser**: Navigate and inspect the live application through `mcp__playwright__*` tools (`mcp__playwright__browser_navigate`, `mcp__playwright__browser_snapshot`, `mcp__playwright__browser_click`, `mcp__playwright__browser_type`, `mcp__playwright__browser_console_messages`, `mcp__playwright__browser_take_screenshot`), which stream directly in the right-hand Browser drawer.
2. **Target Service Not Running (`ERR_CONNECTION_REFUSED`)**:
   - The right-hand drawer provides a human-exclusive **「`>_ 终端`」** tab rooted at the bound target project directory (physically hidden from AI tools).
   - If `mcp__playwright__browser_navigate` fails with `net::ERR_CONNECTION_REFUSED` or an unreachable local port, **STOP immediately**—do NOT spam speculative test suites or write an all-`NOT_VERIFIED` final report. Instead, inspect the read-only repository structure to suggest the exact start command, ask the user to start the target service in the right-drawer **「`>_ 终端`」** tab, and wait for their confirmation before resuming live probing.
3. **Evidence & Manual Auth (`storageState.json`)**:
   - When taking evidence screenshots via `mcp__playwright__browser_take_screenshot`, omit `filename` so the host automatically archives tamper-proof artifacts under `evidence/mcp-artifacts/` (or save report-embedded copies inside `reports/`).
   - If a page requires manual login, SSO, QR scan, or CAPTCHA, ask the user to complete it directly on the right-drawer browser canvas and click **「保存登录态」** (`evidence/auth/storageState.json`), then resume testing without hardcoding credentials.
4. **Resilient Selectors**: Prefer `getByTestId`, `getByRole`, `getByLabel`, or semantic IDs confirmed via live accessibility snapshots and read-only frontend source inspection.
5. **Frontend–Backend Contract Alignment**:
   - Correlate visible DOM updates with actual HTTP status codes and console/network errors.
   - Flag cases where frontend code mishandles `4xx`/`5xx` JSON errors as successes (e.g., rendering `"undefined"` or false success banners) or throws uncaught exceptions.

## 2. Happy-Path & Anti-Deadlock Assertions
- **Valid Flow**: Assert visible confirmation UI, hidden error banners (`toBeHidden()`), and refreshed DOM data.
- **Error Flow (`4xx`/`5xx`)**: Assert visible error feedback (`toBeVisible()`), hidden false-confirmation UI, and **re-enabled submit buttons (`toBeEnabled()`)** so users are never trapped in a disabled-button deadlock.

## 3. Clean, Standard `@playwright/test` Solidification
- Save or update `.spec.ts` files under `qa-workspace/<project>/suites/` via `write` / `edit` (Page Object classes and helper modules are allowed).
- **100% Standard Playwright Code**: Never inject private CDP connection boilerplate or hardcoded `127.0.0.1:<port>` URLs into `.spec.ts` files—always use relative `page.goto("/")` (relying on `use.baseURL` injected by the harness runner).
