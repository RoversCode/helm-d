---
title: Ghidra Headless Analysis Workflow & Pitfalls
domain: native
tags: [ghidra, analyzeHeadless, decompile, arm64, adrp, xref, headless, 反编译, 静态分析, 批处理]
summary: Practical analyzeHeadless invocation, Ghidra 12.x pitfalls, minimal Java decompile script, and ARM64 ADRP+ADD xref finder.
---

# Ghidra Headless Analysis Workflow & Pitfalls

Use this playbook to automate batch disassembly/decompilation with Ghidra `analyzeHeadless` without hitting silent CLI traps.

## 1. Core Invocations

```bash
# Ensure JDK 17–21 is active (on Windows, prefer native backslash paths)
export JAVA_HOME="/path/to/jdk-21"
export GHIDRA_JAVA_OPTS="-Xmx2G"

# First import + auto-analysis + postScript
analyzeHeadless /tmp/ghidra_proj MyProj \
  -import /path/to/target.so \
  -postScript DecompileTarget.java \
  -scriptPath /tmp/ghidra_scripts

# Reuse existing project without re-analyzing (MUST pass -process!)
analyzeHeadless /tmp/ghidra_proj MyProj \
  -process target.so \
  -noanalysis \
  -postScript DecompileTarget.java \
  -scriptPath /tmp/ghidra_scripts
```

## 2. High-Frequency Pitfalls (Saves Hours)

| Pitfall | Symptom | Fix |
|---|---|---|
| Python `.py` script in headless | `Ghidra was not started with PyGhidra. Python is not available` | Write a `.java` script (`extends GhidraScript`), or invoke via `pyghidra` explicitly |
| `-max-jvm-heap` flag on Ghidra 12.x | Rejected / ignored CLI option | Set `export GHIDRA_JAVA_OPTS="-Xmx2G"` (or edit `support/launch.properties`) |
| `-noanalysis` without `-process` | `currentProgram` is `null` in script | Always pair `-noanalysis` with `-process "<imported_filename>"` |
| ELF base address mismatch | `getFunctionAt(toAddr(readelf_vaddr))` returns `null` | Ghidra defaults PIE ELF image base to `0x100000`: use `readelf_addr + 0x100000`, or pass `-loader ElfLoader -loader-imagebase 0` |
| Public class name mismatch | `ClassNotFoundException` | File `DecompileTarget.java` must declare `public class DecompileTarget extends GhidraScript` |
| OOM on large binaries | JVM crashes on >10 MB ELF/SO | Reserve >= 1–2 GB free RAM (`-Xmx2G`); 1 MB ELF ~30s / 300 MB, 11 MB ARM64 ELF ~300s / 1+ GB |
| Wrong package import | Compile failure on `Reference` | Import `ghidra.program.model.symbol.Reference` (not `listing`) |

## 3. Minimal Self-Contained Java Decompiler Script

Save as `/tmp/ghidra_scripts/DecompileTarget.java`:

```java
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.listing.Function;

public class DecompileTarget extends GhidraScript {
    @Override
    public void run() throws Exception {
        String filter = getScriptArgs().length > 0 ? getScriptArgs()[0] : "";
        DecompInterface decomp = new DecompInterface();
        decomp.openProgram(currentProgram);
        try {
            for (Function fn : currentProgram.getFunctionManager().getFunctions(true)) {
                if (!filter.isEmpty() && !fn.getName().contains(filter)) continue;
                DecompileResults res = decomp.decompileFunction(fn, 60, monitor);
                if (res.getDecompiledFunction() != null) {
                    println("=== " + fn.getName() + " @ " + fn.getEntryPoint() + " ===");
                    println(res.getDecompiledFunction().getC());
                }
            }
        } finally {
            decomp.dispose();
        }
    }
}
```
Pass filter arg right after script name: `-postScript DecompileTarget.java "checkLicense"`.

## 4. Fallback: Offline ARM64 `ADRP+ADD` String Xref Search

When stripped ARM64 `.so` binaries miss string xrefs in Ghidra/IDA, scan the `.text` file range directly in Python:

```python
import struct

def find_adrp_add_xrefs(data: bytes, target_va: int, text_off: int, text_end: int, va_bias: int = 0):
    """Locate ARM64 ADRP + ADD imm12 pairs resolving to target_va."""
    page = target_va & ~0xFFF
    page_off = target_va & 0xFFF
    hits = []
    for off in range(text_off, text_end - 4, 4):
        insn = struct.unpack_from("<I", data, off)[0]
        if (insn & 0x9F000000) != 0x90000000:  # ADRP
            continue
        rd = insn & 0x1F
        imm = (((insn >> 5) & 0x7FFFF) << 2) | ((insn >> 29) & 0x3)
        if imm & 0x100000:
            imm -= 0x200000
        pc = off + va_bias
        if ((pc & ~0xFFF) + (imm << 12)) != page:
            continue
        nxt = struct.unpack_from("<I", data, off + 4)[0]
        if (nxt & 0xFFC00000) == 0x91000000:  # ADD Xd, Xn, #imm12
            if ((nxt >> 5) & 0x1F) == rd and ((nxt >> 10) & 0xFFF) == page_off:
                hits.append(pc)
    return hits
```
