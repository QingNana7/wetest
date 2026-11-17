---
name: e2e-testing
description: Live browser exploration via Playwright MCP (--cdp-endpoint shared browser), frontend-backend HTTP error alignment, anti-deadlock form recovery checks, and clean standard Playwright spec authoring.
---

# Web UI End-to-End Testing

Verify real browser rendering, user interactions, frontend-to-backend HTTP contract handling, and recoverable error states using standard `@playwright/test` scripts.

## 1. Live Browser Exploration via Playwright MCP
1. **Shared Right-Drawer Browser**: Navigate and inspect the live application through `@playwright/mcp` tools (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_console_messages`), which stream directly in the right-hand Browser drawer.
2. **Resilient Selectors**: Prefer `getByTestId`, `getByRole`, `getByLabel`, or semantic IDs confirmed via live accessibility snapshots and read-only frontend source inspection.
3. **Frontend–Backend Contract Alignment**:
   - Correlate visible DOM updates with actual HTTP status codes and console/network errors.
   - Flag cases where frontend code mishandles `4xx`/`5xx` JSON errors as successes (e.g., rendering `"undefined"` or false success banners) or throws uncaught exceptions.

## 2. Happy-Path & Anti-Deadlock Assertions
- **Valid Flow**: Assert visible confirmation UI, hidden error banners (`toBeHidden()`), and refreshed DOM data.
- **Error Flow (`4xx`/`5xx`)**: Assert visible error feedback (`toBeVisible()`), hidden false-confirmation UI, and **re-enabled submit buttons (`toBeEnabled()`)** so users are never trapped in a disabled-button deadlock.

## 3. Clean, Standard `@playwright/test` Solidification
- Save or update `.spec.ts` files under `qa-workspace/<project>/suites/` via `write` / `edit` (Page Object classes and helper modules are allowed).
- **100% Standard Playwright Code**: Never inject private CDP connection boilerplate or hardcoded `127.0.0.1:<port>` URLs into `.spec.ts` files—always use relative `page.goto("/")` (relying on `use.baseURL` injected by the harness runner).
