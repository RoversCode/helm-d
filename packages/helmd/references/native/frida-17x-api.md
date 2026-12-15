---
title: Frida 17.x Breaking API Changes
domain: native
tags: [frida, frida-17, api, migration, module, memory, bridge, hook, 迁移, 插桩, 兼容性]
summary: Breaking API changes in Frida 17.x (removed Module static methods and unbundled Java/ObjC/Swift bridges) to prevent script errors.
---

# Frida 17.x Breaking API Changes

Read this before writing any Frida script on Frida >= 17.0. Most training-era Frida examples use 16.x APIs that immediately throw `TypeError` or `ReferenceError` on Frida 17.x.

## 1. Change Summary

| Area | Frida 17.x Status | Key Change |
|---|---|---|
| `Module.*` static methods | **BREAKING** | `Module` became a constructor; static lookup helpers removed |
| `Java` / `ObjC` / `Swift` Bridges | **BREAKING** | No longer bundled inside GumJS runtime (only bundled in `frida` CLI REPL) |
| `Memory.read*` / `Memory.write*` | **Deprecated / Removed** | Use `NativePointer` instance methods (`ptr.readU32()`, `ptr.readByteArray()`) |
| `Process.*` / `Interceptor.*` / `NativeFunction` | Compatible | Unchanged |

## 2. `Module` API Migration

### Broken in Frida 17.x (Do NOT Use)
```javascript
Module.findExportByName("libc.so", "open");    // TypeError
Module.getExportByName("libc.so", "open");     // TypeError
Module.findBaseAddress("libnative.so");        // TypeError
Module.enumerateExports("libnative.so");       // TypeError
```

### Correct in Frida 17.x (Works in 16.x+ and 17.x)
```javascript
// Lookup a loaded module (throws if absent; use findModuleByName for nullable)
const mod = Process.getModuleByName("libc.so");
const base = mod.base;                         // NativePointer
const size = mod.size;                         // number

// Export lookup & enumeration on Module instance
const openPtr = mod.getExportByName("open");
const optPtr  = mod.findExportByName("open");  // returns null if missing
const exports = mod.enumerateExports();

// Global export lookup (only static lookup retained on Module)
const mallocPtr = Module.getGlobalExportByName("malloc");
const optGlobal = Module.findGlobalExportByName("malloc");
```

### Safe Lazy Module Helper
```javascript
function getExport(modName, expName) {
    const mod = Process.findModuleByName(modName);
    return mod ? mod.findExportByName(expName) : null;
}
```

## 3. `NativePointer` Memory Access

Always call read/write methods on `NativePointer` instances instead of legacy `Memory.*` globals:

```javascript
const buf = Memory.alloc(256);
buf.writeU32(0x41414141);
const v = buf.readU32();
const bytes = buf.readByteArray(32);
const str = args[0].readUtf8String();
const wStr = args[0].readUtf16String();
```

For runtime patching, prefer `Memory.protect(addr, size, "rwx")` + `addr.writeByteArray([...])` if `Memory.patchCode` hangs on your target OS/architecture.

## 4. Bridge Runtime Split (Quick Rule)

| Execution Mode | `Java` / `ObjC` / `Swift` Available? | Action |
|---|---|---|
| `frida -U -l hook.js` (CLI) | Yes (CLI bundles bridges) | Use `Java.perform(...)` directly |
| `frida-trace` | Yes | Direct CLI usage |
| Python SDK `session.create_script(js)` (Native only) | Not needed | Pass pure JS string directly |
| Python SDK `session.create_script(js)` (Java/ObjC/Swift) | **NO (`undefined`)** | Compile TS via `frida.Compiler` — see `native/frida-17x-bridge.md` |

## 5. Quick Verification One-Liner

```bash
frida --version && python3 -c "import frida; print('python frida:', frida.__version__)"
```
Ensure host `frida` and device `frida-server` share the exact `MAJOR.MINOR.PATCH` version.
