---
title: Safe Binary Patching & Verification Workflow
domain: native
tags: [patch, binary-patching, assembly, x86, arm64, rva, offset, verification, 补丁, 二进制修改, 验证]
summary: Safe workflow for binary patching on copies: VA-to-file-offset conversion, common x86-64/ARM64 opcodes, and control verification.
---

# Safe Binary Patching & Verification Workflow

Always work on a **copy** of the original binary (`cp target.bin target.patched.bin`). Never overwrite the original sample.

## 1. Before Patching: Enumerate All Check Sites

A single conditional branch rarely covers every validation path:
1. Search all xrefs to the target helper, error string, and return value consumers.
2. Check whether the binary verifies its own integrity (CRC/SHA over `.text`, Authenticode, APK v2/v3 signature, macOS `codesign`).
3. Record exact `(virtual_address, file_offset, original_bytes_hex, disassembly)` before modifying a single byte.

## 2. Virtual Address (VA) to File Offset Mapping

Never apply a Ghidra/IDA VA directly as a file offset without checking section alignment:
- **ELF**: `file_offset = vaddr - segment.p_vaddr + segment.p_offset` (from `readelf -lW`; remember Ghidra adds `+0x100000` default image base to PIE ELFs!).
- **PE**: `file_offset = (va - ImageBase) - section.VirtualAddress + section.PointerToRawData` (verify with `pefile` `pe.get_offset_from_rva(rva)`).
- **Verify before writing**: Read the bytes at `file_offset` and confirm they match the expected original instruction bytes verbatim!

```python
# Safe, verified binary patch snippet (operates on a copy)
from pathlib import Path

src = Path("target.bin").read_bytes()
off = 0x1234
expected = bytes.fromhex("74 1a")      # jz +0x1a
replacement = bytes.fromhex("90 90")   # nop; nop

assert src[off:off + len(expected)] == expected, f"Mismatch at {hex(off)}: {src[off:off+len(expected)].hex()}"
patched = src[:off] + replacement + src[off + len(expected):]
Path("target.patched.bin").write_bytes(patched)
```

## 3. Common Patch Opcodes Quick Reference

| Architecture | Intent | Bytes (Hex) | Notes |
|---|---|---|---|
| x86 / x86-64 | NOP (1 byte) | `90` | Pad leftover bytes cleanly |
| x86 / x86-64 | Short JMP (rel8) | `EB <rel8>` | Replaces `74`/`75` (`jz`/`jnz`) |
| x86 / x86-64 | Return `1` (`true`) | `B8 01 00 00 00 C3` | `mov eax, 1; ret` (6 bytes) |
| x86 / x86-64 | Return `0` (`false`) | `31 C0 C3` | `xor eax, eax; ret` (3 bytes) |
| ARM64 (AArch64) | NOP (4 bytes) | `1F 20 03 D5` | All instructions are 4-byte aligned |
| ARM64 (AArch64) | Return `1` (`true`) | `20 00 80 52 C0 03 5F D6` | `mov w0, #1; ret` (8 bytes) |
| ARM64 (AArch64) | Return `0` (`false`) | `00 00 80 52 C0 03 5F D6` | `mov w0, #0; ret` (8 bytes) |
| ARM32 (Thumb-2) | NOP (2 bytes) | `00 BF` | Check Thumb bit (`addr & 1`) |

Verify exact encoding with `keystone-engine` or `rasm2 -a arm -b 64 "mov w0, 1; ret"` rather than hand-encoding branches.

## 4. Post-Patch Signing & Verification Matrix

- **macOS (Apple Silicon)**: Ad-hoc re-sign modified Mach-O or kernel kills with `SIGKILL (Code Signature Invalid)`: `codesign --force --sign - target.patched`.
- **Android APK**: Repack + `zipalign -p 4` + `apksigner sign`.
- **Mandatory 4-point validation**:
  1. **Baseline**: Original binary exhibits original behavior on test input.
  2. **Cold start**: Patched binary succeeds from clean state.
  3. **Warm / repeat run**: Behavior persists across restarts and secondary screens/commands.
  4. **Diff + Hash**: Record original SHA-256, patched SHA-256, exact offsets, and `save_evidence` of outputs.
