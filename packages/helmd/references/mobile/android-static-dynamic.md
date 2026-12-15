---
title: Android APK Static & Dynamic Triage Workflow
domain: mobile
tags: [android, apk, aab, jadx, apktool, androguard, fingerprint, jni, mobile, 安卓, 移动安全, 反编译, 静态分析]
summary: End-to-end Android APK/AAB triage: framework fingerprinting, manifest and component audit, JNI mapping, and dynamic setup.
---

# Android APK Static & Dynamic Triage Workflow

Use this playbook as the first step on any Android `.apk` / `.aab` / `.xapk` target.

## 1. Framework Fingerprinting (First 30 Seconds)

Inspect archive structure without heavy decompilation to pick the right tool immediately:

```bash
unzip -l target.apk | grep -E "lib/.*\.so|classes.*\.dex|assets/.*bundle|AndroidManifest" | head -n 60
```

| Artifact Inside APK | Framework / Stack | Immediate Next Step |
|---|---|---|
| `libflutter.so` + `libapp.so` | **Flutter (Dart AOT)** | Skip `jadx` for business logic; inspect `libapp.so` / `blutter`; TLS bypass -> `mobile/flutter-ssl-bypass.md` |
| `libhermes.so` + `assets/index.android.bundle` | **React Native (Hermes)** | Disassemble Hermes bytecode (`hbctool` / `hermes-dec`) |
| `libil2cpp.so` + `global-metadata.dat` | **Unity IL2CPP** | Run `Il2CppDumper` to recover method offsets & structs |
| `classes*.dex` + OkHttp/Retrofit | **Java / Kotlin** | Fast decompile with `garlic` (`mobile/garlic.md`) or `jadx` |
| Tiny `classes.dex` + stub `Application` | **Packed APK candidate** | Check `mobile/android-unpacking.md` |

## 2. Static Audit Checklist

```bash
# Fast decompilation & string search
garlic target.apk -o out_src/
garlic target.apk -f "https?://|SECRET|API_KEY|X509TrustManager"

# Manifest & smali inspection
apktool d target.apk -o out_apktool/
```

No-JDK fallback using Python `androguard`:
```bash
python3 -c "
from androguard.core.apk import APK
a = APK('target.apk')
print('pkg:', a.get_package(), 'min/target:', a.get_min_sdk_version(), a.get_target_sdk_version())
print('debuggable:', a.get_attribute_value('application', 'debuggable'))
print('cleartext:', a.get_attribute_value('application', 'usesCleartextTraffic'))
print('activities:', a.get_activities()[:15])
print('receivers:', a.get_receivers())
print('providers:', a.get_providers())
"
```

Priority audit targets:
1. **Manifest flags**: `android:debuggable="true"`, `android:allowBackup="true"`, `android:usesCleartextTraffic="true"`, custom `networkSecurityConfig`.
2. **Exported IPC surfaces**: Activities with `<intent-filter>` (deep links), Services, BroadcastReceivers, ContentProviders lacking signature permissions -> see `mobile/webview-ipc-security.md`.
3. **Hardcoded secrets & endpoints**: API keys, staging URLs, signing salts, `res/values/strings.xml`, `BuildConfig`.
4. **JNI / Native boundary**: Search `System.loadLibrary` and `native ` method declarations, then correlate `Java_<pkg>_<cls>_<method>` or `JNI_OnLoad` in `lib/arm64-v8a/*.so`.

## 3. Dynamic Environment Prep

```bash
adb devices -l
adb shell uname -m                     # confirm real ABI (aarch64 vs x86_64)
adb shell pm path com.example.app      # pull exact installed base.apk & split APKs
adb logcat --pid=$(adb shell pidof com.example.app)
```

For runtime hooking and traffic capture, continue to:
- `mobile/frida-hook-principles.md` (before writing any Frida Java hook)
- `mobile/mitm-methodology.md` & `mobile/ssl-pinning-bypass.md` (for HTTPS capture)
