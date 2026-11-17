---
name: contract-review
description: Read target project specifications and inspect source structure (read-only) to identify contract gaps, REST/UI invariants, concurrency & auth risks, and produce a confirmable test scenario checklist before execution.
---

# Contract Review & Test Scenario Planning

Design high-signal integration and end-to-end verification plans from project documentation without letting implementation bugs dictate expected outcomes.

## 1. Test Oracle Discipline (Documentation = Truth, Source = Structure)
1. **Specifications First**: Locate and read requirement docs, OpenAPI/Swagger schemas, READMEs, and acceptance criteria in the bound target project using `find`, `ls`, and `read`.
2. **Read-Only Source Inspection for Structure Only**:
   - You MAY use `find`, `grep`, and `read` on the target project's source code to map exact HTTP routes, request/response field names, database schemas, and frontend DOM selectors/routes.
   - **Never Bless Implementation Bugs**: If source code contradicts a requirement document (or omits required validation/error handling), treat the specification as the expected truth and flag the discrepancy—never copy buggy code into expected outcomes.
3. **Clarify Ambiguities Early**: When specifications are missing or silent on critical business rules (e.g., auth headers, stock/balance boundaries, error recovery), surface concise questions to the user before locking assertions.

## 2. Mandatory Scenario Coverage Checklist
Keep scenario checklists concise, structured, and high-signal across applicable layers:
1. **Baseline & Multi-Unit State Invariants**:
   - Single-item happy path AND multi-unit (`quantity > 1`) or multi-step workflows where off-by-one or hardcoded `- 1` bugs hide behind `200`/`201` responses.
2. **Idempotency & Lightweight Concurrency Race Conditions**:
   - For finite-resource or uniqueness-sensitive endpoints (inventory, balance, coupon, booking), plan lightweight `Promise.all` burst checks (2–5 simultaneous requests) verifying zero `500` errors and zero negative stock/double deductions.
3. **Malformed Input & Boundary Checks (Zero-`500` Tolerance)**:
   - Missing required fields, wrong primitive types, zero/negative values, exact threshold boundaries, and unknown IDs must return clean `400`/`404`/`409`/`422` errors with untouched persisted state—never `500`.
4. **Authentication (`401`/`403`) & Horizontal Privilege Escalation (IDOR)**:
   - When auth applies, verify `401` on missing/invalid credentials and `403`/`404` on cross-user resource access without data leakage.
5. **Frontend Web UI Happy Path & Error Recovery** (when a frontend URL is configured):
   - Verify DOM confirmation + refreshed data on success, AND visible error feedback + hidden false-success banners + **re-enabled submit controls (anti-deadlock)** on `4xx`/`5xx` responses.

## 3. Confirmation Gate Before Execution
- Present the proposed **《待测用例清单》** grouped clearly by track (`UI E2E` / `API Integration`), stating each scenario's input, expected specification outcome, and target route/page.
- Wait for user confirmation or adjustments in the chat before executing destructive/mutating probes or writing test suites.
