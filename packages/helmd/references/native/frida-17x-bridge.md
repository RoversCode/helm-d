---
title: Frida 17.x Bridge Compilation & Timeout Recovery
domain: native
tags: [frida, frida-17, bridge, frida-java-bridge, frida-objc-bridge, compiler, timeout, android, ios, 桥接编译, 超时排查]
summary: Compile Java/ObjC/Swift bridges via frida.Compiler in Frida 17.x Python SDK and recover from frida-server injection timeouts.
---

# Frida 17.x Bridge Compilation & Timeout Recovery

In Frida >= 17.0, `Java`, `ObjC`, and `Swift` bridges are separate npm packages (`frida-java-bridge`, `frida-objc-bridge`, `frida-swift-bridge`). Pure JS strings passed to Python `session.create_script()` have `typeof Java === "undefined"`.

## 1. Option Selection

1. **Fastest (interactive / one-off)**: Use the `frida` CLI (`frida -U -f <pkg> -l hook.js` or `-p <pid>`). The CLI bundles all three bridges automatically.
2. **Pure Native Hook (Python SDK)**: No bridge needed — call `session.create_script(js_string)` directly using `Process.getModuleByName(...)` and `Interceptor.attach(...)`.
3. **Automated Java / ObjC / Swift Hook (Python SDK)**: Compile a `.ts` agent with `frida.Compiler()`.

## 2. Python SDK + `frida.Compiler` Workflow

### Step 1: Initialize Bridge Project Once
```bash
mkdir -p /tmp/frida-bridge && cd /tmp/frida-bridge
npm init -y
npm install frida-java-bridge     # Android Java
# npm install frida-objc-bridge   # iOS / macOS ObjC
# npm install frida-swift-bridge  # Swift
```

### Step 2: Write Agent (`.ts`) With Explicit Import
```typescript
// /tmp/frida-bridge/hook.ts
import Java from "frida-java-bridge";

if (Java.available) {
    Java.perform(() => {
        const cls = Java.use("com.example.AuthManager");
        cls.verify.implementation = function (token: any) {
            const t = "" + token;
            send({ event: "verify", token: t });
            return this.verify(token);
        };
    });
}
```

For iOS ObjC (`hook_ios.ts`):
```typescript
import ObjC from "frida-objc-bridge";

if (ObjC.available) {
    const m = ObjC.classes.NSURLSession["- dataTaskWithRequest:completionHandler:"];
    Interceptor.attach(m.implementation, {
        onEnter() { send({ event: "dataTask" }); }
    });
}
```

### Step 3: Compile & Inject From Python
```python
import frida, sys

compiler = frida.Compiler()
compiler.on("diagnostics", lambda d: print("[DIAG]", d, file=sys.stderr))
bundle = compiler.build("hook.ts", project_root="/tmp/frida-bridge")

device = frida.get_usb_device(timeout=5)
session = device.attach(device.get_process("com.example.app").pid)
script = session.create_script(bundle)
script.on("message", lambda msg, data: print(msg))
script.load()
```
Note: Compiled bundles are ~600–800 KB because they embed the bridge runtime.

## 3. Common Errors

| Error | Cause | Fix |
|---|---|---|
| `TypeError: Cannot read property 'perform' of undefined` | Used raw JS string in Python SDK on Frida 17.x | Switch to `frida` CLI or compile `.ts` via `frida.Compiler` |
| `Cannot find module 'frida-java-bridge'` | Missing `node_modules` in `project_root` | Run `npm install frida-java-bridge` inside `project_root` |
| `Java.available === false` | Attached to pure native process / zygote | Attach to the app's ART process PID |
| Large bundle (>500 KB) times out over slow ADB | Slow USB/emulator transport | Prefer `frida -U -l hook.js` CLI directly |

## 4. `frida-server` Timeout Recovery SOP

Symptom: `Failed to load script: timeout was reached` or `frida.TransportError: timeout was reached` even on tiny scripts.

1. **Test minimal native ping**:
   `frida -U -p <PID> -e 'console.log("ping")'`
2. **If ping times out, restart `frida-server`** (stuck agent state):
   ```bash
   adb shell "pkill -9 -f frida-server || true"
   sleep 2
   adb shell "nohup /data/local/tmp/frida-server -D >/dev/null 2>&1 &"
   sleep 2
   adb shell "ps -A | grep frida"
   ```
3. **Re-test systematically after restart** (do not stop after only one mode):
   - First try `frida` CLI (`-p <PID>` or `-f <pkg>`).
   - Verify host `frida --version` matches device `frida-server --version`.
   - If attach hangs on packed apps (e.g., 360 jiagu), kill and launch via `adb shell am start`, wait 5–6s, then attach.
