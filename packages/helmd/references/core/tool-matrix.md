---
title: Security CLI Tool Matrix
domain: core
tags: [tools, matrix, cli, toolbox, decompiler, debugger, scanner, 工具矩阵, 工具选型, 逆向工具, 渗透工具]
summary: Cross-platform mapping from security analysis task to preferred CLI tool, fallback, and evidence artifact.
---

# Security CLI Tool Matrix

Run `toolbox(probe=true)` first to see which specialist CLIs are already installed locally. Run external tools in the host shell and persist raw output with `save_evidence`.

## 1. General Triage

| Task | Preferred CLI | Fallback | Evidence Artifact |
|---|---|---|---|
| File type & magic | `file <target>` | `xxd -l 64 <target>` | Format, arch, magic bytes |
| SHA-256 hash | `sha256sum` / `shasum -a 256` | `Get-FileHash -Algorithm SHA256` | Immutable sample identity |
| Strings extraction | `strings -n 6` / `rafind2` | Python regex on UTF-8 / UTF-16LE | URLs, paths, APIs, markers |
| Packer / compiler candidate | `diec` (Detect It Easy CLI) | `rabin2 -I` / `pefile` entropy | Candidate signature + section entropy |

## 2. Native / Binary Reverse Engineering

| Task | Preferred CLI | Fallback | Evidence Artifact |
|---|---|---|---|
| Quick ELF/PE/Mach-O inspect | `rabin2 -I/-S/-i/-E` | `readelf` / `objdump` / `otool` | Headers, sections, imports, exports |
| Mitigation check | `checksec --file=<bin>` | `readelf -lW` + `readelf -d` | PIE, NX, Canary, RELRO, FORTIFY |
| Headless decompilation | `analyzeHeadless` (Ghidra) | `r2 -c aaa;pdf` + `r2ghidra` | Decompiled C, xrefs, call graph |
| Commercial headless IDA | `headless-ida` (`idalib`) | Interactive IDA + IDAPython | Pseudocode, structs, patches |
| Runtime instrumentation | `frida` / `frida-trace` | `gdb` / `lldb` / `x64dbg` | Function args, return values, dumps |
| Emulation / symbolic | Python `unicorn` / `qiling` | `angr` / `capstone` + `keystone` | Decoded buffers, solved constraints |
| Binary patching | `r2 -w` / Python `lief` | `dd` / Python byte slice on copy | Patched copy + diff + hash |

## 3. Mobile (Android & iOS)

| Task | Preferred CLI | Fallback | Evidence Artifact |
|---|---|---|---|
| Fast APK/DEX/JAR decompile | `garlic <apk> -o out/` | `jadx -d out/ <apk>` | Decompiled Java source |
| Fast regex search in APK | `garlic <apk> -f "<regex>"` | `rg` on `jadx` output | Matching classes/methods |
| APK unpack / smali / repack | `apktool d` / `apktool b` | `apkanalyzer` + `apksigner` | `AndroidManifest.xml`, smali, res |
| No-JDK APK static inspection | `androguard` (Python) | `unzip` + `aapt2` | Permissions, components, DEX info |
| Device & runtime control | `adb` + `frida -U` | `rustFrida` (ARM64 anti-detect) | Process list, logcat, hook traces |
| iOS IPA / Mach-O inspect | `otool` / `nm` / `plutil` | `jtool2` / `ipsw` / `frida` | Entitlements, ObjC classes, URLs |
| Mobile HTTPS interception | `mitmproxy` / `mitmdump` | Burp Suite / Charles | Decrypted HTTP/HTTPS flows |

## 4. Web & API Security

| Task | Preferred CLI | Fallback | Evidence Artifact |
|---|---|---|---|
| Raw HTTP replay & diff | `curl -isk --path-as-is` | Python `httpx` / `requests` | Exact request/response transcripts |
| Tech & endpoint discovery | `httpx`, `katana`, `ffuf` | `curl` + `rg` over JS bundles | Live hosts, status codes, paths |
| Known CVE / template scan | `nuclei -t cves/` | `gh api search/repositories` | Template match (requires PoC confirm) |
| SQLi confirmation | Manual differential `curl` | `sqlmap --batch --level=2` | Reproducible query/output diff |
| Headless browser / DOM XSS | Playwright CLI / Python | Chrome DevTools Protocol | Executed sink trace / DOM snapshot |
| Subdomain & DNS recon | `subfinder`, `dnsx` | `dig` / `crt.sh` API | Verified hostnames & IP bindings |

## 5. Protocol, Malware & AI Security

| Task | Preferred CLI | Fallback | Evidence Artifact |
|---|---|---|---|
| PCAP triage & extraction | `tshark` | `tcpdump` / Python `scapy` | Protocol hierarchy, streams, objects |
| gRPC / Protobuf inspect | `grpcurl`, `protoc --decode_raw` | `tshark` HTTP/2 dissector | Service schemas & decoded payloads |
| YARA & IOC matching | `yara -s`, `rg` | Python `yara-python` | Rule matches + byte offsets |
| Memory forensics | `vol` (Volatility 3) | `strings` + `bulk_extractor` | Process tree, `malfind`, `netscan` |
| Isolated Linux trace | `strace -f` / `ltrace` | `tcpdump` + container sandbox | Syscall, file, and socket timeline |
| LLM / MCP endpoint probing | `curl` / Python `httpx` | `promptfoo` / custom harness | Request/response pairs across trials |

## Selection Discipline

- Always record the tool name, version (`--version`), exact command, and target SHA-256.
- Prefer read-only native tools (`file`, `readelf`, `tshark`, `curl`) for fast first-hop facts before launching heavy decompilers or scanners.
- Decompiler output and scanner alerts are hypotheses until backed by cross-references, runtime trace, or differential reproduction.
