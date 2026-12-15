---
title: Security Analysis & Triage Methodology
domain: core
tags: [methodology, triage, workflow, decision-tree, intake, case, evidence, 方法论, 分诊, 决策树, 样本分析, 工作流]
summary: Standard security analysis workflow, sample intake, evidence discipline, and domain routing decision tree.
---

# Security Analysis & Triage Methodology

Use this playbook at the start of an unfamiliar engagement or binary/web/mobile/malware triage.

## 1. Intake: Answer Four Questions First

Before diving deep, establish:
1. **Target & Scope**: Exact file path, URL/host/CIDR, app package, or model endpoint. Never guess out-of-scope targets.
2. **Goal**: Vulnerability audit, reverse engineering, license/protection analysis, malware triage, or exploit verification.
3. **Available Material**: Binary/APK/source/PCAP/credentials/accounts. If critical material is missing, state the minimal collection plan immediately.
4. **Done Criteria**: What proof settles the task (reproducible PoC, decrypted config/algorithm, root-cause offset, or documented blocker).

Initialize tracking immediately with `begin_case(goal, samples)` so original sample hashes and raw outputs stay chained in `evidence/`.

## 2. Standard Workflow

```text
Intake (begin_case + hash + file type)
  -> Triage (format, entropy, imports, strings, stack/endpoints -> save_evidence)
  -> Focused Analysis (search_references -> read_reference -> specialist CLI)
  -> Verification (positive + negative control, independent reproduction)
  -> Recording (record_finding with E-ids + repro_cmd)
  -> Closure (end_case with summary + outcome + coverage/unknowns)
```

- **Preserve originals read-only**: Patch, unpack, or instrument copies only.
- **Stop after 3 dead attempts**: If the same tactic yields no new evidence 3 times, record the blocker/first difference and pivot mechanisms.
- **Separate facts from inference**: One string, log line, or decompiler guess is never a confirmed call chain or exploit.

## 3. Domain Triage Decision Tree

| Observed Artifact / Goal | First Commands (shell -> `save_evidence`) | Next Playbooks (`read_reference`) |
|---|---|---|
| Unknown file / binary | `file`, `sha256sum` / `Get-FileHash`, `strings -n 6` | `native/elf-pe-triage.md`, `native/protection-detection-methodology.md` |
| Packed / obfuscated PE or ELF | `diec` / `readelf -S` / `objdump -p` | `native/packer-handling.md`, `native/vmp-pe-fast-triage.md` |
| Android APK / AAB / DEX | `garlic target.apk -o out/`, `apktool d`, `jadx` | `mobile/android-static-dynamic.md`, `mobile/android-unpacking.md` |
| iOS IPA / Mach-O | `unzip`, `otool -L`, `plutil -p Info.plist` | `mobile/ios-reverse-pentest.md` |
| JAR / JVM / Forge mod | `unzip -l`, `javap -c -p`, `jadx` | `native/jvm-deobf-workflow.md` |
| Web app / REST / GraphQL API | `curl -isk`, JS bundle download, OpenAPI/Swagger probe | `web/web-api-recon.md`, `web/sqli.md`, `web/idor-access-control.md` |
| PCAP / binary network traffic | `tshark -r cap.pcap -q -z io,phs`, `conv,tcp` | `protocol/traffic-analysis-pcap.md`, `protocol/grpc-protobuf.md` |
| Suspected malware / RAM dump | `yara`, `strings`, `vol -f mem.raw windows.info` | `malware/malware-triage.md`, `malware/memory-forensics.md` |
| LLM / RAG / MCP / AI agent | Baseline prompt probes via `curl`/Python | `ai-security/llm-prompt-injection.md`, `ai-security/mcp-tool-abuse.md` |
| Outbound download/network failure | Direct test -> proxy discovery -> mirror fallback | `core/network-egress.md`, `core/tool-install.md` |

## 4. Anti-Rationalization Rules

| Shortcut Excuse | Why It Fails | Required Practice |
|---|---|---|
| "Just take a quick look" | Skips baseline, misses packed/split surfaces | Run hash + format + surface triage first |
| "I recognize this packer" | Custom or updated builds break signature assumptions | Treat signatures/entropy as candidates; verify mappings |
| "Static analysis is enough" | Packed/encrypted/runtime-loaded code stays hidden | Escalate to bounded dynamic analysis when code is invisible |
| "Patching one check is enough" | Apps often duplicate integrity/license checks | Enumerate all xrefs/call sites; test cold + warm + repeat runs |
| "Citing an E-id proves it" | E-id only proves saved raw text | Independently verify root cause, offsets, and negative control |
| "Verbal summary is fine" | Findings and commands get lost across turns | Call `record_finding` + `end_case` with reproducible commands |

## 5. Evidence & Verification Standards

- **Raw tool output**: Persist stdout/stderr with `save_evidence(label, content, summary, cmd)` before citing.
- **Dump validation**: Verify headers, section/segment mappings, imports, and loadability in a consumer tool (`jadx`, `readelf`, `objdump`, Ghidra) before calling an unpack complete.
- **Patch/bypass validation**: Compare baseline vs patched across cold start, warm restart, and negative input.
- **Honest unknowns**: If blocked by missing symbols, hardware, or access, close with `end_case(summary, outcome="blocked"|"inconclusive")` and list exact next collection steps.
