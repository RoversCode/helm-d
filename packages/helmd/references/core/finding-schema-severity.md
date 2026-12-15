---
title: Finding Schema & Severity Scoring (CVSS 3.1)
domain: core
tags: [finding, severity, cvss, scoring, triage, schema, cwe, sarif, 严重度, 评分, 漏洞定级, 发现结构]
summary: Standardized finding fields, triage lifecycle statuses, practical severity rubric, and CVSS v3.1 calculation reference.
---

# Finding Schema & Severity Scoring (CVSS 3.1)

Use this reference when recording findings via `record_finding` so severity, status, and evidence stay consistent across reports and SARIF exports.

## 1. Finding Fields & Lifecycle

Core fields tracked by `record_finding`:
- `title`: Specific defect + component (e.g. `IDOR in GET /api/v2/invoices/{id} leaks other tenants' PDFs`)
- `severity`: `critical` | `high` | `medium` | `low` | `info`
- `status`:
  - `candidate`: Plausible defect from static analysis, scanner hit, or single indicator — not yet independently proven.
  - `verified`: Confirmed reproducible with positive proof and negative control (or verified root cause + impact).
  - `false_positive`: Disproven by control test or compensating defense.
  - `fixed`: Retested after remediation and confirmed resolved.
- `target`: URL/endpoint, binary+offset, package+class, or service.
- `evidence_ids`: Saved `E-xxx` artifacts backing both the defect and control.
- `repro_cmd`: Minimal command/script to reproduce.

## 2. Practical Severity Rubric

| Severity | Typical Criteria | Concrete Examples |
|---|---|---|
| **Critical** | Pre-auth RCE, full auth bypass to admin, mass tenant data exfiltration, arbitrary signing key theft | Unauth SQLi dumping DB, JWT signature bypass to admin, unauth SSRF to IAM creds |
| **High** | Authenticated RCE/LPE, cross-account IDOR on sensitive PII/money, stored XSS targeting admins, core license/DRM bypass | Cross-tenant invoice download, SUID/kernel privesc, account takeover via OAuth `redirect_uri` |
| **Medium** | Conditional exploit, user interaction required, limited data exposure, CSRF on sensitive non-auth action | Reflected XSS with CSP limits, missing rate-limit on OTP, CORS reflection without credentials |
| **Low** | Defense-in-depth weakness, minor info leak, hard-to-exploit edge case | Verbose stack traces, weak cookie flags on non-session cookie, clickjacking on low-impact page |
| **Info** | Hardening observation with no direct exploit path | Exposed version banners, missing `HSTS`, debug symbols in non-sensitive binary |

**Rule**: Rate by *demonstrated* impact, not speculative chain potential. Seeing a dangerous function or file write without execution proof is not RCE.

## 3. CVSS v3.1 Quick Reference

Vector format: `CVSS:3.1/AV:<N|A|L|P>/AC:<L|H>/PR:<N|L|H>/UI:<N|R>/S:<U|C>/C:<N|L|H>/I:<N|L|H>/A:<N|L|H>`

| Metric | Values & Weights |
|---|---|
| Attack Vector (`AV`) | Network `0.85` · Adjacent `0.62` · Local `0.55` · Physical `0.20` |
| Attack Complexity (`AC`) | Low `0.77` · High `0.44` |
| Privileges Required (`PR`) | None `0.85` · Low `0.62` (`0.68` if `S:C`) · High `0.27` (`0.50` if `S:C`) |
| User Interaction (`UI`) | None `0.85` · Required `0.62` |
| Confidentiality / Integrity / Availability (`C/I/A`) | High `0.56` · Low `0.22` · None `0.00` |

Calculation:
- `ISS = 1 - (1 - C) * (1 - I) * (1 - A)`
- If `S:U`: `Impact = 6.42 * ISS`
- If `S:C`: `Impact = 7.52 * (ISS - 0.029) - 3.25 * (ISS - 0.02)^15`
- `Exploitability = 8.22 * AV * AC * PR * UI`
- If `Impact <= 0` -> `0.0`; else `Roundup(min(Impact + Exploitability, 10))` (or `min(1.08 * (Impact + Exploitability), 10)` if `S:C`).
- Bands: `9.0–10.0` Critical · `7.0–8.9` High · `4.0–6.9` Medium · `0.1–3.9` Low · `0.0` None/Info.

## 4. Evidence Pairing Standard

Before upgrading a finding from `candidate` to `verified`, check all four:
1. **Reachability**: Can an attacker actually reach the vulnerable sink under realistic preconditions?
2. **Differential Control**: Does a benign/control input fail to trigger the effect while the crafted input triggers it?
3. **Downstream Controls**: Are WAF, RBAC, sandbox, or signing checks actually bypassed end-to-end?
4. **Alternative Explanations**: Could caching, error pages, or client-side validation explain the observation?
