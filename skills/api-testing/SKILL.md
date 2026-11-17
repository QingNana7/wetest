---
name: api-testing
description: Pure-local HTTP and persistence invariant verification, lightweight Promise.all concurrency & idempotency checks, anti-500 malformed input testing, 401/403/IDOR auth checks, and portable Vitest suite authoring.
---

# API & Data-Flow Integration Testing

A `200` or `201` HTTP status code alone never proves correctness. Every integration test must establish that response payloads, subsequent API reads, and persisted state honor the project specification.

## 1. Cross-Layer State & Oracle Discipline
1. **Deterministic Baseline**: Reset or seed state before probing and inside `beforeEach` in Vitest whenever a reset endpoint or setup hook is available.
2. **Read-After-Write Verification**:
   - After any mutating `POST` / `PUT` / `PATCH` / `DELETE` request, verify state transitions via follow-up `GET` reads (and read-only database inspection when available).
   - Exercise `quantity > 1` or multi-step updates to verify exact arithmetic (`initial - quantity`, exact totals/discounts).
3. **Never Weaken Assertions on Red**:
   - Derive every `expect(...)` from the specification. When the live service violates a rule, keep the test asserting the true specification expectation so it fails cleanly (Red) until the application bug is fixed.

## 2. Concurrency, Idempotency & Anti-`500` Resilience
- **Lightweight Race Check (`Promise.all`)**: Fire 2–5 simultaneous `fetch` requests competing for finite supply; assert zero `500` responses, clean `409` conflict rejection on excess demand, and non-negative final state.
- **Malformed Inputs**: Missing fields, wrong types, negative numbers, and invalid IDs must return `400`/`404`/`409`/`422` and leave persisted data unchanged.
- **Auth & IDOR**: Verify `401` on unauthenticated calls and `403`/`404` on cross-account access; read credentials only from runtime `process.env.*` variables (never hardcode secrets).

## 3. Portable Suite Storage Rules
- Save reusable Vitest files exclusively under `qa-workspace/<project>/suites/` using `write` or update existing suites surgically with `edit`.
- Read `process.env.SUT_API_BASE_URL` / `process.env.SUT_BASE_URL` dynamically rather than hardcoding ephemeral ports; Page Object or helper functions are welcome as long as tests assert real outcomes.
