---
title: Garlic Fast APK/DEX/JAR & ARM64 ELF Analyzer
domain: mobile
tags: [garlic, apk, dex, jar, decompiler, elf, arm64, jadx, 反编译, 快速分析, 字符串搜索]
summary: CLI usage guide for garlic (fast C-based APK/DEX/JAR decompiler and aarch64 ELF analyzer) and when to pair it with jadx/apktool.
---

# Garlic Fast APK/DEX/JAR & ARM64 ELF Analyzer

`garlic` (`github.com/neocanable/garlic`) is a zero-JDK, multi-threaded C decompiler that processes large APKs (~200 MB) in seconds, making it ideal for initial triage and regex search before launching heavier `jadx` or Ghidra runs.

## 1. Essential Commands

```bash
# Decompile APK / DEX / JAR to Java source
garlic target.apk -o out_src/ -t 8
garlic classes.dex -o out_dex/
garlic library.jar -o out_jar/

# Built-in regex string search across classes (no full export needed)
garlic target.apk -f "https?://|checkLicense|SECRET|X509TrustManager"
garlic target.jar -f "DESKeySpec|Cipher"

# javap / dexdump-style bytecode disassembly
garlic target.class -p
garlic classes.dex -p

# Fast aarch64 ELF inspection (CFG, IR, imports, exports, strings, call graph)
garlic libnative.so -n
```

## 2. When to Use `garlic` vs `jadx` vs `apktool`

| Tool | Best For | Limitation |
|---|---|---|
| **`garlic`** | Ultra-fast triage, regex search across huge APKs, quick aarch64 `.so` overview, no-JDK environments | Less polished complex Java syntax recovery than `jadx` |
| **`jadx`** | Deep Java/Kotlin decompilation, accurate cross-references, deobfuscation (`--deobf`) | Slower & RAM-hungry on >100 MB APKs; requires JDK |
| **`apktool`** | Decoding `AndroidManifest.xml`, resources, smali patching, and APK repacking | Outputs smali, not Java source |

## 3. Recommended Fast APK Workflow

1. `garlic target.apk -f "api|token|auth|pinning|native"` -> locate high-value classes in seconds.
2. `garlic target.apk -o out_src/` -> inspect target classes quickly.
3. Hand complex obfuscated methods to `jadx --deobf` and native `.so` functions to Ghidra/IDA.
4. Save key command outputs with `save_evidence` before recording findings.
