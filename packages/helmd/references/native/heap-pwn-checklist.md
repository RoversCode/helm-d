---
title: Binary Exploitation & Heap Audit Checklist
domain: native
tags: [pwn, heap, stack, rop, format-string, glibc, tcache, uaf, overflow, checksec, 堆利用, 栈溢出, 二进制漏洞]
summary: Practical triage checklist for native memory-corruption bugs: mitigations, stack/format-string/heap diagnostics, and GDB verification.
---

# Binary Exploitation & Heap Audit Checklist

Use this checklist when auditing C/C++ binaries for memory corruption (stack/heap overflows, UAF, double-free, format strings, integer overflows) and verifying impact in a local test environment.

## 1. Baseline Environment & Mitigations

Always pin the exact binary protections and libc/loader versions first:

```bash
checksec --file=./target
ldd ./target
./libc.so.6 | head -n 2     # exact glibc version determines heap mitigations
```

| Mitigation | Impact on Audit | Key Diagnostics |
|---|---|---|
| **NX (DEP)** | Stack/heap not executable | Requires existing code reuse (ROP/ret2libc) or RWX mapping |
| **ASLR / PIE** | Randomized code/libc/heap bases | Requires an info leak (pointer print, partial overwrite) |
| **Stack Canary** | Detects linear stack overwrite | Look for leak, arbitrary write, or off-by-one/non-linear bug |
| **Full RELRO** | GOT is read-only after load | GOT overwrite blocked; examine exit handlers, vtables, function pointers |
| **glibc >= 2.32** | Safe-linking XORs tcache/fastbin `fd` (`ptr ^ (pos >> 12)`) | Requires heap address leak to predict mangled `fd` |
| **glibc >= 2.34** | `__free_hook` / `__malloc_hook` removed | Examine `FILE` structures (FSOP), TLS/exit funcs, or app-level pointers |

## 2. Vulnerability Class Triage Matrix

| Bug Class | Static Red Flags | Dynamic Verification (`gdb` + ASan) |
|---|---|---|
| **Stack overflow** | `gets`, `strcpy`, `sprintf`, `scanf("%s")`, `read(fd, buf, n > sizeof(buf))` | Compile/run with `-fsanitize=address` or cyclic pattern in `gdb` to measure exact offset to saved RIP/LR |
| **Format string** | `printf(user_buf)`, `snprintf(dst, n, user_buf)` | Send `%p.%p.%p.%p` and confirm stack/register values leak; verify whether buffer sits on stack |
| **Integer overflow / signedness** | `int len = read_len(); malloc(len + 1);` or `len < MAX` without `len >= 0` | Test boundary values (`0`, `-1`, `0x7fffffff`, `0xffffffff`) to trigger undersized allocation |
| **Use-After-Free (UAF)** | `free(obj)` without `obj = NULL`, shared refcount bug, dangling list/cache entry | Run with ASan or `MALLOC_PERTURB_=0xAA`; verify freed chunk reallocation overlaps target fields |
| **Heap overflow / off-by-one** | Missing NUL room (`strlen(s)` vs `+1`), wrong copy size into heap struct | Inspect adjacent chunk header (`size`/`prev_inuse`) in `gdb-pwndbg` (`vis_heap_chunks`, `bins`) |

## 3. GDB + pwndbg / GEF Verification Commands

```gdb
checksec
vmmap                     # verify RWX segments and base addresses
telescope $rsp 20         # inspect stack frame layout
bins                      # inspect tcache / fastbins / unsorted / small / large bins
heap                      # walk chunks in main arena
find /gx 0x4141414141414141
```

## 4. Reporting Discipline for Memory Bugs

- Record exact binary SHA-256, glibc version, OS/arch, and compiler flags.
- Distinguish **crash / DoS** (`SIGSEGV` on unmapped read) from **controlled corruption** (controlled RIP/PC, controlled write address/value, or verified info leak).
- Provide a minimal self-contained Python (`pwntools` or stdlib `subprocess`) reproduction script plus a benign control input.
