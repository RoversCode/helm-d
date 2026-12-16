<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/helm-d-dark.svg">
  <img src="assets/helm-d-light.svg" width="104" alt="helm-d icon">
</picture>

# helm-d

**A streamlined security-analysis workflow plugin for DeepSeek Harness.**

8 zero-friction core tools · 52 curated playbooks · resumable cases & full evidence chain · 3 hot-swappable personas

[![Release](https://img.shields.io/github/v/release/ADWMC/helm-d?style=flat-square&label=release)](https://github.com/ADWMC/helm-d/releases)
[![Stars](https://img.shields.io/github/stars/ADWMC/helm-d?style=flat-square&logo=github&label=stars)](https://github.com/ADWMC/helm-d/stargazers)
[![CI](https://img.shields.io/github/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ADWMC/helm-d/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square)](LICENSE)
[![Telegram](https://img.shields.io/badge/Telegram-%40helm__xD-26A5E4?style=flat-square&logo=telegram&logoColor=white)](https://t.me/helm_xD)

[Install](#install) · [Quick start](#quick-start) · [Workbench](#workbench) · [Tools](#tools) · [Docs](#docs) · [中文](README.md)

</div>

> **For authorized security testing only.** Full legal terms in [DISCLAIMER.en.md](DISCLAIMER.en.md).

## What it is

helm-d is a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin. It leaves the host binary untouched and adds four focused capabilities via Cordis hooks:

- **8 ready-to-use orchestration tools**: all tools are available from turn 1 (no bootstrap wall), covering knowledge search, case lifecycle, full-content evidence capture, findings with repro verification, and local CLI discovery.
- **Resumable cases & anti-drift evidence chain**: run specialist CLIs via the host shell, store full unmodified outputs and SHA-256 hashes with `save_evidence` (steering large outputs via file redirection), keep active goal/evidence/finding state anchored across turns, and export raw Markdown reports and SARIF 2.1.0.
- **Zero-gate smart hints & 52 curated playbooks**: spans `core`, `native`, `mobile`, `web`, `protocol`, `malware`, and `ai-security`; probes local PATH CLIs asynchronously and surfaces compact 1–2 line playbook pointers only on high-confidence security turns (zero noise on regular chat).
- **Dual-anchor personas + highest-priority custom instructions + soft-refusal retry**: plaintext `ds4.1f` / `stealth` / `redteam-max` hot-switched with a high-recency tail execution anchor, workbench-editable custom instructions persisted across restarts, and fast-pass streaming retry that catches delayed/soft refusals without adding TTFB to technical output.

## Install

**Requirements**: Node >= 22.19 and the [`dsh`](https://github.com/deepseek-ai/deepseek-harness) CLI.

```bash
dsh plugin --profile web add https://github.com/ADWMC/helm-d/releases/download/v0.7.2/helm-d.tgz
dsh web
```

> Always use a versioned `vX.Y.Z` URL. `releases/latest/download/*` is rolling and breaks pnpm lockfile sha512 integrity on subsequent releases (`ERR_PNPM_TARBALL_INTEGRITY`). See [install troubleshooting](docs/install-troubleshooting.md).

## Quick start

1. Start a DSH session and select the **helmd** agent preset.
2. Give your security analysis task directly (sending `helmd` alone still returns a quick readiness ack).
3. Typical investigation flow:

```text
search_references(query) / read_reference(path)
  → begin_case(goal, samples)
  → run specialist CLIs in host shell (discover/probe installed CLIs via toolbox)
  → save_evidence(label, content/file, cmd)   # full output saved in evidence/ (E-001…)
  → record_finding(title, severity, detail, evidence_ids, repro_cmd)
  → end_case(summary, outcome)
```

- `record_finding` verifies every cited `E-xxx` exists on disk and requires a reproducible `repro_cmd`.
- Pass an existing `id` (e.g., `F-001`) to update a finding in place; after compaction or reconnection, call `case_status` to resume from disk.

## Workbench

Open the right sidebar via `helmd` in the DSH session header (four focused tabs, active-tab-only fetching, no polling storm):

- **Case (default tab)**: displays the session-bound case; when unbound, supports **1-click bind/resume** of recent disk cases; when bound, offers severity/status filters, finding triage (`verified` / `false_positive` / `candidate` / `fixed`), **click-to-preview inline evidence**, and direct `.md` / `.sarif.json` file downloads.
- **Profile**: instant zero-restart switching across `ds4.1f` (default), `stealth`, and `redteam-max`, plus a persistent **Custom Instructions (highest priority)** editor with 1-click preference chips.
- **Tools**: 36 curated cross-platform security CLIs showing live PATH probe status and OS-matched install commands (macOS / Linux / Windows) with 1-click copy.
- **Settings**: persistent toggle for optional stream refusal retry, compact retry stats and recent log, plus on-demand update check generating exact target-version `remove` + `add` commands.

<details>
<summary>Persona profiles</summary>

| Profile | Focus | Source |
|---|---|---|
| **ds4.1f** | Default general security operator | `packages/helmd/presets/profiles/ds4.1f.md` |
| **stealth** | Low-noise / read-first / single-target | `packages/helmd/presets/profiles/stealth.md` |
| **redteam-max** | Full attack-chain / complete deliverables | `packages/helmd/presets/profiles/redteam-max.md` |

All three live as plaintext Markdown in the repository; switching disposes and re-registers the prompt section in place without restarting DSH.

</details>

## Tools

**8 tools** registered and available from turn 1:

| Category | Tool | Purpose |
|---|---|---|
| **Knowledge** | `search_references` | Bilingual EN/ZH search across 52 curated playbooks |
| **Knowledge** | `read_reference` | Read a playbook directly (400-line default window, no receipt lock) |
| **Case** | `begin_case` | Create and bind a case workspace; hash local samples |
| **Case** | `case_status` | Inspect current case or bind/resume an on-disk case by name |
| **Evidence** | `save_evidence` | Persist full unmodified CLI output or file to `evidence/` with SHA-256 & `cmd` |
| **Findings** | `record_finding` | Create or update (by `id`) a finding; validates `evidence_ids` & `repro_cmd` |
| **Close** | `end_case` | Finalize case with structured `outcome` and write `report.md` |
| **Toolbox** | `toolbox` | Search curated security CLIs, probe local PATH, show OS install hints |

## Compatibility, update & uninstall

| Item | Requirement |
|---|---|
| DSH | `0.2.0-rc.1` – `0.2.2-rc.5`, `0.2.3-alpha.1` – `.4`, `0.3.0-alpha.1`, `0.3.0-rc.1` / **`0.3.0-rc.2`** (and `0.3.0`); bundled preset targets `0.3.0-rc.2` (`dsh-tool-document`), verified in an isolated `0.3.0-rc.2` install with cold start, HTTP APIs, all 8 tools, and 24/24 checks (live browser rendering and real-model sessions unverified) |
| Node | Plugin `>= 22.19.0`; DSH `0.3.0-rc.2` declares `^24.22.3 \|\| >= 26.13.1` |
| Platforms | macOS / Linux (`bash`), Windows (`pwsh`) |

```bash
# Update: remove first, then install the target version tag
dsh plugin --profile web remove @adwmc/helm-d
dsh plugin --profile web add https://github.com/ADWMC/helm-d/releases/download/v0.7.2/helm-d.tgz

# Uninstall
dsh plugin --profile web remove @adwmc/helm-d
```

## Docs

- [Install troubleshooting (`ERR_PNPM_TARBALL_INTEGRITY`)](docs/install-troubleshooting.md)
- [Development & release guide](docs/development.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy & trust boundaries](SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Case study: BoosterX .NET license bypass](docs/case-studies/boosterx-dotnet-license-bypass.md)

## Community & sponsors

- Issues: [GitHub Issues](https://github.com/ADWMC/helm-d/issues)
- Directories: [dshfind](https://dshfind.com/en/plugins/ADWMC/helm-d) · [DeepSeek Harness Plugin](https://deepseek-harness-plugin.com/plugins/helm-d/) · [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/ADWMC/helm-d--packages-helmd/)

<details>
<summary>Sponsors & acknowledgements (expand)</summary>
<br/>

<table>
<tr>
<td width="180" align="center" valign="middle"><a href="https://github.com/3641397194-wq/gpt6-Astra"><img src="https://github.com/3641397194-wq.png?size=200" alt="toki · 冷咖啡" width="150"></a></td>
<td><strong>Thanks to toki</strong> · <a href="https://github.com/3641397194-wq/gpt6-Astra">冷咖啡 · 破甲工作台</a> · <a href="https://coldcoffeeai.com/">Relay</a></td>
</tr>
<tr>
<td width="180" align="center" valign="middle"><a href="https://huablog.org/register?aff=ATEp"><img src="https://cloudflareimg.cdn.sn/i/6a255150f1770_1780830544.jpeg" alt="Hua · Vector" width="150"></a></td>
<td><strong>Thanks to Hua</strong> · <a href="https://huablog.org/register?aff=ATEp">Vector</a></td>
</tr>
<tr>
<td width="180" align="center" valign="middle"><a href="https://tg.starontop.best/"><img src="https://tg.starontop.best/assets/common/images/default.jpg" alt="Quandianqian · TG accounts" width="150"></a></td>
<td><strong>Partner link</strong> · <a href="https://tg.starontop.best/">Quandianqian · TG account shop</a></td>
</tr>
</table>

Acknowledgements: [ADWMC/helm-x](https://github.com/ADWMC/helm-x) · [yynxxxxx/Codex-X](https://github.com/yynxxxxx/Codex-X) · [dsh-purge](https://github.com/YuJunZhiXue/dsh-purge).

</details>

## License & Disclaimer

- License: [AGPL-3.0-or-later](LICENSE), Copyright (C) 2026 ADWMC. Releases ship plaintext compiled artifacts directly from `packages/helmd/`.
- Disclaimer: authorized security assessments only; provided "as is" without warranty; unaffiliated with DeepSeek or DeepSeek Harness. Full 17-section legal terms in **[DISCLAIMER.en.md](DISCLAIMER.en.md)**.
