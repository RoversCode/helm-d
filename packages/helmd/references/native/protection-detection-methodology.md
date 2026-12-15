---
title: PE/ELF Protection Detection Methodology
domain: native
tags: [packer, protection, entropy, upx, vmprotect, themida, ollvm, triage, 壳, 加壳, 保护识别, 脱壳, 熵]
summary: Candidate-first triage card for PE/ELF packers, virtualizers, and obfuscators without jumping to blind unpacking.
---

# PE/ELF Protection Detection Methodology

Use this triage card when a PE/ELF/Mach-O sample shows suspicious sections, high entropy, sparse imports, or packer signatures. Keep original samples read-only and never execute unknown binaries outside isolation.

## 1. Signal -> Candidate -> Required Verification

| Observable Signal | Candidate Explanation | Must Verify or Rule Out |
|---|---|---|
| `UPX!`, `.upx`, `.vmp`, `.themida`, `.winlice` names/strings | Known family or spoofed section/marker | Valid PE/ELF headers, real segment/section mappings, entry-point code flow; a name alone proves neither product nor algorithm |
| High file/section entropy (>7.0) or few imports | Packed/encrypted code, compressed resources, media assets, or compiler layout | Check whether target functions are still statically visible and whether entry/loader reads the high-entropy region |
| Entry stub writes to RX/RWX memory then jumps | Runtime unpacker, loader, or JIT | Source/target ranges, page permissions, control transfer, and observer coverage |
| Large dispatcher loop + indirect jumps + bytecode table | Local virtualization (VMP/OLLVM-VM) or normal interpreter | Business function I/O boundaries and bytecode consumers; do not assume whole-binary packing |
| Disk bytes differ from runtime memory | Relocations, IAT fixups, self-modifying code, or runtime patch | Base address, page timestamp, input state, and cross-check with an independent reader |

## 2. Classification Discipline

Run external identifiers (`diec`, `rabin2 -I`, `readelf -S -l`, `objdump -p`) in the shell and save raw output with `save_evidence`. Grade protection claims strictly:

- **`suspected`**: Signature/section/entropy hint only. Never trigger `upx -d` or assume "Frida required" / "static impossible" from `suspected` alone.
- **`structural`**: Confirmed section/program-header layout, entry RVA inside stub, or verified loader/import structure.
- **`observed`**: Direct runtime write->execute trace or reproducible offline transformation/recomputation matching target bytes.

## 3. Decision Exits

- **Target logic is statically visible**: Slice directly along target input/output; verify behavior with positive/negative controls on the original binary. High-entropy resources elsewhere do not change this.
- **Target logic is hidden AND loader-transform evidence exists**: Read `native/packer-handling.md`; define a discriminating test, check isolation and observer calibration before running dynamically.
- **Only a signature matched**: Inspect this build's headers, mappings, and entry stub first — do not blindly run an unpacker.
- **Dynamic run crashes or misses events**: Mark inconclusive, log tool/environment failure, and fall back to bounded static stub slicing rather than claiming behavior is absent.

Every verified claim must anchor to the sample SHA-256, file offset / RVA mapping, and saved `E-xxx` evidence IDs.
