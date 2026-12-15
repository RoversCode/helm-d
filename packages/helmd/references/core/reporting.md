---
title: Security Analysis Reporting Template
domain: core
tags: [report, reporting, template, deliverable, evidence, confidence, case, 报告, 报告模板, 存证, 交付]
summary: Standardized Markdown report layout, confidence levels, and required artifact checklist for closing security cases.
---

# Security Analysis Reporting Template

Use this structure when writing a final analysis deliverable or closing a case with `end_case(summary, outcome)`. Every factual claim must trace to a saved `E-xxx` evidence artifact, file offset, or reproducible command.

## 1. Report Skeleton

```markdown
# Security Analysis Report — <Target>

## 1. Executive Summary
- **Goal**: <what was requested>
- **Outcome**: completed | inconclusive | blocked
- **Key Findings**: <1-3 bullets with severity and confidence>

## 2. Target & Environment
- **Sample / Target**: `<filename or URL>`
- **SHA-256**: `<64-hex>` (for file targets)
- **Format / Stack**: `<PE64 / ELF ARM64 / APK / Node.js+Postgres / ...>`
- **Scope & Boundaries**: <in-scope items + explicitly untested surfaces>
- **Tools & Versions**: `<tool version>`

## 3. Triage & Methodology
- Key static/dynamic observations with evidence references (`E-001`, `E-002`).
- Protection/mitigation observations (explicitly separate candidate signals from verified behavior).

## 4. Findings

### [F-001] <Concise Title> (`High` | `verified` | Confidence: High)
- **Location / Target**: `<endpoint, file offset/RVA, class.method>`
- **Root Cause**: <exact technical defect>
- **Impact**: <demonstrated security consequence, not speculative worst-case>
- **Evidence**: `E-003` (positive test), `E-004` (negative control)
- **Reproduction**:
  ```bash
  <minimal copy-pasteable repro command>
  ```
- **Remediation**: <specific code/config fix>

## 5. Unknowns, Blockers & Coverage Gaps
- Explicitly list untested components, missing credentials/symbols, or dead ends.

## 6. Recommended Next Steps
1. <Highest-impact actionable next step>
2. <Second step>
3. <Third step>

## 7. Artifacts
- `E-001`: <description>
- `<patched binary / YARA rule / PoC script / SARIF export>`
```

## 2. Confidence Grading

| Level | Criteria | Required Proof |
|---|---|---|
| **High** | Independently verified and reproducible | Executed PoC with positive + negative control, or cross-verified binary offset + runtime trace |
| **Medium** | Single-source strong technical evidence | Static decompilation/config proof without live exploit execution, or single-run observation |
| **Low** | Hypothesis / candidate only | Signature hit, scanner alert, or indirect indicator; keep finding status as `candidate` |

## 3. Delivery Quality Checklist

- [ ] Every finding cites existing `E-xxx` IDs saved via `save_evidence` and recorded via `record_finding`.
- [ ] Every finding includes a real `repro_cmd` (or explicitly states why reproduction is environment-bound; never fabricate commands).
- [ ] Credentials, cookies, API keys, and proxy passwords are redacted in rendered summaries.
- [ ] Unverified paths and scope limits are stated plainly rather than hidden.
- [ ] Case closed cleanly with `end_case(summary, outcome)` and report/SARIF exported if needed.
