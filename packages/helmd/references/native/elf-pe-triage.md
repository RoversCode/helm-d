---
title: ELF / PE / Mach-O Static Triage Checklist
domain: native
tags: [elf, pe, macho, binary, triage, checksec, readelf, objdump, otool, 二进制, 静态分析, 逆向, 缓解措施]
summary: Fast CLI triage commands for ELF, PE, and Mach-O headers, sections, imports/exports, entropy, and exploit mitigations.
---

# ELF / PE / Mach-O Static Triage Checklist

Run these read-only commands first on any unfamiliar native binary and save raw outputs with `save_evidence`.

## 1. Identity & Baseline (Cross-Platform)

```bash
file target.bin
sha256sum target.bin 2>/dev/null || shasum -a 256 target.bin
strings -n 6 target.bin | head -n 120
```

Quick per-section/file Shannon entropy check:
```bash
python3 -c "
import math, sys
from collections import Counter
b = open(sys.argv[1], 'rb').read()
n = len(b)
h = -sum((c/n)*math.log2(c/n) for c in Counter(b).values()) if n else 0
print(f'size={n} bytes entropy={h:.3f} bits/byte')
" target.bin
```

## 2. ELF (Linux / Android `.so`)

```bash
readelf -h target.elf                  # arch, ABI, type (EXEC vs DYN/PIE), entry point
readelf -lW target.elf                 # program headers (PT_LOAD permissions, RWX, GNU_STACK, GNU_RELRO)
readelf -SW target.elf                 # sections & flags
readelf -d target.elf | grep NEEDED    # shared library dependencies
nm -D --defined-only target.so         # dynamic exports
readelf -rW target.elf | head -n 60    # GOT/PLT relocations
checksec --file=target.elf             # PIE, NX, Canary, RELRO, FORTIFY
```

What to flag:
- `GNU_STACK` with `RWE` -> executable stack (NX off).
- `PT_LOAD` segment with `RWE` -> self-modifying or packed code candidate.
- Stripped binary (`no section header` or `.symtab` absent) -> use `rabin2 -E/-i` or Ghidra/r2.

## 3. PE (Windows `.exe` / `.dll` / `.sys`)

```bash
objdump -p target.exe | grep -E "DLL Name|Subsystem|DllCharacteristics"
rabin2 -I target.exe                   # arch, stripped, canary, nx, pic, signed
rabin2 -S target.exe                   # sections, permissions, entropy
rabin2 -i target.exe | head -n 80      # imports
rabin2 -E target.exe | head -n 80      # exports
```

Python `pefile` one-liner (timestamps, sections, imports, overlay):
```bash
python3 -c "
import pefile, sys
pe = pefile.PE(sys.argv[1])
print('Entry RVA:', hex(pe.OPTIONAL_HEADER.AddressOfEntryPoint), 'ImageBase:', hex(pe.OPTIONAL_HEADER.ImageBase))
for s in pe.sections:
    print(f'{s.Name.decode(errors=\"ignore\").strip(chr(0)):10s} va={hex(s.VirtualAddress)} raw={hex(s.SizeOfRawData)} ent={s.get_entropy():.2f}')
ov = pe.get_overlay_data_start_offset()
if ov: print('Overlay at:', hex(ov), 'bytes:', len(pe.__data__) - ov)
" target.exe
```

## 4. Mach-O (macOS / iOS)

```bash
lipo -info target.macho                # universal fat slices
otool -hv target.macho                 # header flags (PIE, etc.)
otool -L target.macho                  # linked dylibs & frameworks
otool -l target.macho | grep -A4 LC_ENCRYPTION_INFO   # cryptid=1 -> FairPlay encrypted
codesign -dv --entitlements - target.macho 2>&1
```

## 5. Escalation Triggers

- High entropy + minimal imports -> read `native/protection-detection-methodology.md`.
- Stripped ARM64/x64 binary needing pseudocode -> read `native/ghidra-headless-workflow.md`.
- Memory corruption audit -> read `native/heap-pwn-checklist.md`.
