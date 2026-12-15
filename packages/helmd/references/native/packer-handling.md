---
title: Packer Handling & Runtime Transform Card
domain: native
tags: [packer, unpacking, upx, dump, oep, vm, obfuscation, dynamic-analysis, 脱壳, 加壳, 内存转储, 反混淆]
summary: Task-driven decision card for choosing static slicing vs isolated dynamic analysis and grading recovered binary artifacts.
---

# Packer Handling & Runtime Transform Card

Read `native/protection-detection-methodology.md` first for candidate signals. Use this card only when target logic is hidden or the protection layer itself is the analysis target. Experiment exclusively on copies inside an isolated environment.

## 1. Decision Inputs

Before choosing a recovery path, record:
- Exact analysis question, sample SHA-256, format/architecture, and entry/section mappings.
- What is statically visible vs hidden.
- Isolation availability, observer reliability (debugger/Frida/emulator), and time budget.

High entropy, section names, or detector labels never automatically authorize `upx -d` or a full process dump.

## 2. Channel Escalation Rules

1. **Static chain visible**: Analyze disassembly/xrefs directly and validate behavior with positive/negative controls on the original binary.
2. **Hidden code + write-to-exec / decode stub evidence**: Formulate a discriminating question ("which write populates range X, when does execution transfer?"). Escalate to isolated dynamic execution only when isolation, observer coverage, and two distinguishable predictions exist. Never declare OEP from a heuristic byte pattern alone.
3. **Local VM / bytecode / CFF (OLLVM / VMP)**: Focus on business I/O boundaries, dispatcher, and target handlers. Do not assume a single clean "unpacked" disk image exists. For JIT/SMC, snapshot page versions with base addresses and timestamps.
4. **No safe runtime / observer drops events / timeout**: Fall back to bounded static slicing of the loader/decoder stub or emulation (Unicorn). Record the limit honestly — static analysis is a peer path, not a last resort.

Before any dynamic run, fix: `question | two competing predictions | target range | input summary | observation window | observer calibration | timeout fallback`.

## 3. Match Recovery to Observed Transform (Not Product Name)

| Observed Transform | Must Check First | Recovery Options |
|---|---|---|
| Standard version-matched compression (e.g., UPX) | Block boundaries, output length, overlay, imports/relocs, loader checks | Test matching unpacker on a **copy**, then verify artifacts by tier; failure is rarely fixed by patching magic bytes |
| Chunked / modified UPX variant | Block table offsets, stream framing, PHDR/LOAD gap, `DYNAMIC` table | Inspect actual stub decompression loop; do not assume stock NRV2B/NRV2D |
| XOR / ADD / ROL / custom byte loop | Unit width, key source, state update, round count, exact bounds | Recompute over 2+ distinct blocks & boundary bytes; one matching fragment does not prove the algorithm |
| Runtime-derived encryption key | Key derivation chain, IV/nonce, cipher mode, env inputs | If only behavior/output matters, capture decrypted buffer right before use; offline decryptor requires reproducing the full KDF |
| Local VM / virtualized function | Dispatcher, handler table, virtual registers, business I/O | Recover semantic slice around target logic rather than chasing whole-image dump |
| Multi-stage / JIT loader | Write->exec timeline, base addresses, per-stage parent hash | Capture per-stage snapshots with mappings; one dump is not the full code set |

## 4. Five-Tier Artifact Verification

Label recovered artifacts by the highest **proven** tier — never conflate tiers:

1. **`captured-bytes`**: Raw memory/file bytes saved with base address, length, and capture point.
2. **`structural`**: Valid PE/ELF headers, sections/segments, imports, and relocations parse cleanly (`readelf`, `pefile`, `objdump`).
3. **`analyzable`**: Independent tool (Ghidra/IDA/r2/jadx) resolves target functions/strings without corrupt CFG.
4. **`loader-accepted`**: Target OS loader accepts and maps the rebuilt binary.
5. **`behavior-replayed`**: Recovered artifact matches original behavior under positive and negative control inputs.

> `file` recognizing a dump, size changing, or finding a few strings never proves unpacking succeeded. PE memory dumps commonly lack rebuilt IATs; ELF dumps often miss LOAD gaps or overlays. If a partial slice already answers the goal, do not waste cycles reconstructing a runnable image.
