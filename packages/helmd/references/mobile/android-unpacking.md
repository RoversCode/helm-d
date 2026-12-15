---
title: Android Packer Detection & DEX Unpacking
domain: mobile
tags: [android, apk, dex, unpacking, packer, jiagu, frida, odex, 脱壳, 加固, 安卓, 360加固, 梆梆]
summary: Identify Android APK packers, dump decrypted DEX via Frida native/ClassLoader strategies, handle 360 jiagu quirks, and verify outputs.
---

# Android Packer Detection & DEX Unpacking

Use this playbook only when target Java/Kotlin classes in an APK are hidden behind a packer. If the target logic lives in native `.so` code, follow `native/protection-detection-methodology.md` instead.

## 1. Fast Packer Identification (Candidate Signals)

```bash
apktool d target.apk -o unpacked/
grep -iE "application|android:name" unpacked/AndroidManifest.xml | head -n 10
ls -la unpacked/lib/*/
ls -la unpacked/classes*.dex
```

| Packer Family | Common Manifest / Native Library Signals (Candidate Only) |
|---|---|
| **360 Jiagu** | `com.stub.StubApp` + `libjiagu.so` / `libjiagu_art.so` |
| **Bangcle (梆梆)** | `com.secneo.apkwrapper` / `NeoGuardApplication` + `libsecexe.so` / `libsecmain.so` |
| **Tencent Legu (乐固)** | `com.tencent.StubShell.TxAppEntry` + `libshell*.so` |
| **Ijiami (爱加密)** | `com.ijiami.ijmip` + `libijiami.so` |
| **NetEase Yidun (易盾)** | `com.netease.nis.*` + `libnesec.so` |
| **Baidu Protect** | `com.baidu.protect.Interceptor` + `libbaiduprotect.so` |
| **Alibaba / Mobisec** | `com.alibaba.wireless.security.open.*` + `libmobisec.so` |

## 2. Three DEX Memory-Dump Strategies

1. **Strategy 1 — `/proc/<pid>/maps` / module scan (Pure Native, no Java Bridge)**:
   Scan mapped `base.odex`, `.vdex`, or anonymous readable regions for DEX magic (`64 65 78 0a`, i.e., `dex\n035\0` or `dex\n037\0`), read `file_size` (uint32 LE at offset `+0x20`), and dump exact length.
2. **Strategy 2 — Full readable range scan (Pure Native)**:
   `Process.enumerateRanges("r--")` + `Memory.scanSync(r.base, r.size, "64 65 78 0a 30 33")`. Finds unmapped/in-memory DEX, but can time out on packers mapping 300+ regions.
3. **Strategy 3 — `BaseDexClassLoader` enumeration (Java Bridge)**:
   Inspect `pathList.dexElements` via `Java.perform`. Accurate for standard apps, but breaks if the packer hooks JNI/ART (see §3). On Frida 17.x Python SDK, Java Bridge requires `frida.Compiler` (see `native/frida-17x-bridge.md`).

## 3. 360 Jiagu (and Similar ART-Blocking Packers) Workaround

| Symptom | Root Cause | Fix |
|---|---|---|
| `Java is not defined` after attach | Jiagu interferes with Frida Java Bridge init | Drop Java Bridge; use pure-native module dump below |
| `device.spawn()` times out | Unpacking takes longer than Frida launch timeout | Launch via `adb shell am start`, sleep 6s, then `attach(pid)` |
| `Process.enumerateRanges` times out | 300+ memory regions stall scan | Use `Process.enumerateModules()` targeting `base.odex` first |

Pure-native `base.odex` chunked dump (Frida 17.x compatible):
```javascript
const mod = Process.enumerateModules().find(m => m.name === "base.odex");
if (mod) {
    const CHUNK = 64 * 1024;
    for (let off = 0; off < mod.size; off += CHUNK) {
        const len = Math.min(CHUNK, mod.size - off);
        send({ type: "chunk", offset: off }, mod.base.add(off).readByteArray(len));
    }
    send({ type: "done", size: mod.size });
}
```
Notice DEX magic reference: `64 65 78 0a 30 33 35 00` (DEX 035), `64 65 78 0a 30 33 37 00` (DEX 037), `6f 61 74 0a` (OAT containing embedded DEX).

## 4. Mandatory Verification After Dump

A single magic hit or non-empty `.dex` file does NOT prove full unpacking:
```bash
xxd dumped.dex | head -n 4                      # verify "dex\n03x\0" and header
jadx -d out_java/ dumped.dex                    # verify business classes decompile cleanly
dexdump -f dumped.dex | grep "class_def" | wc -l
```
Confirm target business classes (not just stub wrapper classes) are present and cross-check any missing methods (method-level extraction packers leave stub `nop` bodies until invoked).
