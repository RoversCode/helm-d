---
title: Anti-Debugging & Anti-Instrumentation Analysis Reference
domain: native
tags: [anti-debug, ptrace, frida, windows, linux, android, ntquery, debugger, 反调试, 反分析, 调试检测]
summary: Diagnostic taxonomy of Windows, Linux, and Android anti-debugging and instrumentation checks with Frida 17.x analysis techniques.
---

# Anti-Debugging & Anti-Instrumentation Analysis Reference

Use this reference when a binary terminates, changes behavior, or stalls under a debugger or Frida in an isolated analysis lab. Always run an **uninstrumented baseline control** first to rule out missing dependencies or OS security kills (e.g., Defender exit code 33).

## 1. Windows Anti-Debugging Signals

| Mechanism | API / Artifact | What to Inspect |
|---|---|---|
| PEB flag | `IsDebuggerPresent` / `PEB.BeingDebugged` (`+0x2`) | Check return value / PEB byte in debugger or trace |
| Remote debug port | `CheckRemoteDebuggerPresent` | Inspect `BOOL *pbDebuggerPresent` out-parameter |
| Native process info | `NtQueryInformationProcess` | Info classes: `0x07` (`ProcessDebugPort`), `0x1E` (`ProcessDebugObjectHandle`), `0x1F` (`ProcessDebugFlags`, non-debug = `1`) |
| Thread hiding | `NtSetInformationThread` | Info class `0x11` (`ThreadHideFromDebugger`) detaches debugger notifications |
| Heap flags | `PEB.NtGlobalFlag` (`0x70` when debugged) | Heap `Flags` / `ForceFlags` checked by custom stubs |
| Timing delta | `RDTSC`, `QueryPerformanceCounter`, `GetTickCount64` | Large delta between two consecutive timestamps indicates single-stepping |
| Hardware breakpoints | `GetThreadContext` (`Dr0`–`Dr3`) | Non-zero debug registers checked inside exception handlers |

Frida 17.x diagnostic hook for Windows `ntdll` / `kernel32` checks:
```javascript
const k32 = Process.getModuleByName("kernel32.dll");
Interceptor.attach(k32.getExportByName("IsDebuggerPresent"), {
    onLeave(retval) {
        if (retval.toInt32() !== 0) {
            console.log("[anti-debug] IsDebuggerPresent -> overriding to 0");
            retval.replace(0);
        }
    }
});

const ntdll = Process.getModuleByName("ntdll.dll");
Interceptor.attach(ntdll.getExportByName("NtQueryInformationProcess"), {
    onEnter(args) {
        this.cls = args[1].toInt32();
        this.out = args[2];
    },
    onLeave(retval) {
        if (this.cls === 0x07 && retval.toInt32() === 0) this.out.writePointer(ptr(0));      // ProcessDebugPort
        if (this.cls === 0x1E && retval.toInt32() === 0) retval.replace(ptr("0xC0000353"));  // STATUS_PORT_NOT_SET
        if (this.cls === 0x1F && retval.toInt32() === 0) this.out.writeU32(1);               // ProcessDebugFlags
    }
});
```

## 2. Linux & Android Anti-Debugging Signals

| Mechanism | Artifact / Syscall | Diagnostic Check |
|---|---|---|
| Self-trace lock | `ptrace(PTRACE_TRACEME, ...)` | Returns `-1` if already traced; trace `ptrace` entry/exit |
| Procfs inspection | `/proc/self/status` (`TracerPid:`) | Inspect `open`/`openat`/`read` calls touching `/proc/` |
| Memory-map scan | `/proc/self/maps` (`frida`, `gum-js-loop`, `linjector`) | Check string searches over maps or `/proc/self/task/*/status` |
| Dumpability flag | `prctl(PR_SET_DUMPABLE, 0)` | Blocks non-root attach/core dumps; inspect `prctl(4, ...)` |
| Thread & port checks | `gmain`, `gdbus`, TCP port `27042`, D-Bus auth probe | Custom `frida-server -l` port or stripped binary name |
| Android Java checks | `Debug.isDebuggerConnected()`, `Settings.Global.ADB_ENABLED` | Trace via Java hook or inspect smali xrefs |
| Direct syscalls | Inline `svc #0` (ARM64) / `syscall` (x86-64) | Bypasses libc hooks; detect via static disassembly (`objdump`/`Ghidra`) |

Frida 17.x trace for Linux/Android `/proc/` probes:
```javascript
const libc = Process.getModuleByName("libc.so");
const openat = libc.findExportByName("openat");
if (openat) {
    Interceptor.attach(openat, {
        onEnter(args) {
            const p = args[1].isNull() ? "" : args[1].readUtf8String();
            if (p && p.indexOf("/proc/") === 0) console.log("[proc-probe] openat:", p);
        }
    });
}
```

## 3. Escalation Strategy When Checks Persist

1. **Log first, override second**: Enumerate *all* anti-debug triggers before altering return values.
2. **Timing vs mode**: If checks run during `.init_array` / `DllMain`, test spawn mode (`frida -f`) vs post-init attach.
3. **If inline syscalls / CRC checks defeat user-mode hooks**: Stop repeating identical Frida attaches after 2–3 failures — pivot to static disassembly, Unicorn emulation of the target function, or kernel/emulator tracing.
