---
title: Frida 17.x Hook Templates (Native & Mobile)
domain: native
tags: [frida, hook, templates, interceptor, java, native, memory, dump, android, 插桩, 模板, 内存读取]
summary: Ready-to-adapt Frida 17.x templates for native argument tracing, memory dumping, delayed SO loading, and Java overload hooking.
---

# Frida 17.x Hook Templates (Native & Mobile)

All templates below follow Frida 17.x APIs (`Process.getModuleByName`, `NativePointer` methods) and mobile hook iron laws (no wrapper retention, IIFE closures, log before call). See `mobile/frida-hook-principles.md` for Java Bridge pitfalls.

## 1. Native Export / Offset Trace

```javascript
"use strict";

function hookNative(modName, exportOrOffset) {
    const mod = Process.getModuleByName(modName);
    const target = typeof exportOrOffset === "string"
        ? mod.getExportByName(exportOrOffset)
        : mod.base.add(exportOrOffset);

    Interceptor.attach(target, {
        onEnter(args) {
            this.a0 = args[0];
            this.a1 = args[1];
            console.log(`[+] enter ${modName}!${exportOrOffset} a0=${args[0]} a1=${args[1]}`);
        },
        onLeave(retval) {
            console.log(`[-] leave ${modName}!${exportOrOffset} ret=${retval}`);
        }
    });
}
```

## 2. Delayed Shared-Library Load (`android_dlopen_ext` / `dlopen`)

Use when target `.so` is loaded after app startup:

```javascript
function waitForLibrary(libName, onLoaded) {
    const existing = Process.findModuleByName(libName);
    if (existing) { onLoaded(existing); return; }

    const linker = Process.findModuleByName("linker64") || Process.getModuleByName("libc.so");
    const dlopen = linker.findExportByName("android_dlopen_ext") || Module.findGlobalExportByName("dlopen");
    if (!dlopen) throw new Error("dlopen export not found");

    const listener = Interceptor.attach(dlopen, {
        onEnter(args) {
            this.path = args[0].isNull() ? "" : args[0].readUtf8String();
        },
        onLeave() {
            if (this.path && this.path.indexOf(libName) !== -1) {
                const mod = Process.findModuleByName(libName);
                if (mod) { listener.detach(); onLoaded(mod); }
            }
        }
    });
}
```

## 3. Chunked Memory Dump Over RPC (Python + Frida)

```javascript
// Agent snippet
rpc.exports = {
    dump(baseHex, size) {
        const base = ptr(baseHex);
        const CHUNK = 64 * 1024;
        for (let off = 0; off < size; off += CHUNK) {
            const len = Math.min(CHUNK, size - off);
            send({ type: "chunk", offset: off }, base.add(off).readByteArray(len));
        }
        send({ type: "done", size });
    }
};
```

## 4. Safe Java Method & Overload Hooking (CLI or Compiled Bridge)

```javascript
function tsLog(msg) {
    const d = new Date();
    const t = d.toISOString().slice(11, 23);
    console.log("[" + t + "] " + msg);
}

function hookAllOverloads(className, methodName) {
    Java.perform(function () {
        const cls = Java.use(className);
        const overloads = cls[methodName].overloads;
        for (let i = 0; i < overloads.length; i++) {
            (function (ov) {
                ov.implementation = function () {
                    const argsStr = [];
                    for (let j = 0; j < arguments.length; j++) {
                        argsStr.push("" + arguments[j]);
                    }
                    tsLog(className + "." + methodName + "(" + argsStr.join(", ") + ")");
                    const ret = ov.apply(this, arguments);
                    tsLog("  => " + ret);
                    return ret;
                };
            })(overloads[i]);
        }
    });
}
```

## 5. Safe OkHttp3 Passive Interception (No One-Shot Body Crash)

Never call `response.body().string()` inside an interceptor hook — it consumes the stream and crashes the app. Log headers on request/response and passively hook `ResponseBody.string()` instead:

```javascript
Java.perform(function () {
    const ResponseBody = Java.use("okhttp3.ResponseBody");
    ResponseBody.string.implementation = function () {
        const text = "" + this.string();
        tsLog("[OkHttp RespBody] " + text.slice(0, 500));
        return text;
    };
});
```

## 6. Runtime Function Return Override (Verify Only on Isolated Copy)

```javascript
const mod = Process.getModuleByName("libtarget.so");
Interceptor.replace(
    mod.base.add(0x12340),
    new NativeCallback(function () { return 1; }, "int", [])
);
```
Always pair with a negative-control test (confirm original path rejects invalid input before applying override).
