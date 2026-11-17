---
name: test-report
description: Synthesize verified read-only evidence artifacts, suite execution results, and source-code line-number root-cause attribution into a structured Markdown QA report under qa-workspace/<project>/reports/.
---

# Evidence-Backed QA Report & Root-Cause Attribution

Produce trustworthy, developer-ready QA verification reports grounded strictly in captured runtime evidence and read-only source inspection.

## 1. Anti-Forgery Evidence Rules
1. **Read-Only Evidence Source**: Inspect real execution receipts, screenshots, console/network logs, and runner summaries inside `qa-workspace/<project>/evidence/` using `ls` and `read`.
2. **Zero Fabricated Outputs**: Never invent HTTP payloads, screenshot paths, or pass counts that do not exist in `evidence/`. If a scenario could not be executed due to missing prerequisites, mark it `NOT_VERIFIED` rather than `PASS`.
3. **Never Mask Failures**: Never edit a failing test in `suites/` to weaken an assertion just to turn a report green.

## 2. Required Report Structure (`qa-workspace/<project>/reports/latest-report.md`)
Write the report to `qa-workspace/<project>/reports/` (e.g., `latest-report.md` or timestamped `<topic>-report.md`) containing:
1. **Executive Summary**: Target project, tested URLs, total scenarios (`PASS` / `FAIL` / `NOT_VERIFIED`), and overall release readiness.
2. **Scenario Matrix**: Table mapping each confirmed scenario ID, layer (`UI E2E` / `API`), expected specification behavior, observed result, and linked evidence file/suite path.
3. **Defect Details & Source Line-Number Attribution** (for every `FAIL`):
   - **Reproduction Steps & Evidence**: Exact HTTP request/response receipt or UI step + screenshot/console error from `evidence/`;
   - **Expected vs. Observed**: Specification rule vs. actual behavior;
   - **Source Root-Cause Hypothesis (File + Line Range)**: Use read-only `grep` and `read` on the target project source code to pinpoint the exact file path, function, and line numbers responsible for the defect, plus a concrete fix recommendation.
