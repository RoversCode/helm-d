---
title: Flutter Native SSL Pinning Bypass (libflutter.so)
domain: mobile
tags: [flutter, ssl, tls, pinning, libflutter, boringssl, frida, android, ios, 抓包, 绕过, 证书校验]
summary: Locate TrustBuiltinRoots in libflutter.so, verify device ABI, and bypass Flutter BoringSSL certificate pinning via Frida spawn mode.
---

# Flutter Native SSL Pinning Bypass (`libflutter.so`)

Flutter uses its own bundled BoringSSL inside `libflutter.so` and ignores Android Java `TrustManager` and system proxy settings. Java-layer SSL bypass scripts have zero effect on Flutter apps.

## 1. Verify Real Device ABI & Pull the Exact `libflutter.so`

Emulators often report `x86_64` while running ARM64 via translation. Always trust `uname -m` and pull the exact binary from the device:

```bash
adb shell uname -m                           # aarch64 -> arm64-v8a
adb shell pm path com.target.app             # find installed base.apk directory
adb pull /data/app/.../lib/arm64/libflutter.so ./libflutter.so
```
Offsets vary across Flutter engine versions — never reuse offsets from a different APK/version without comparing hashes (`md5sum`/`sha256sum`).

## 2. Locate Verification Hook Target in `libflutter.so`

Two reliable strategies in Ghidra / IDA / radare2:

### Strategy A: `ssl_crypto_x509_session_verify_cert_chain` (Recommended — Works in Release Builds)
1. Search strings in `.rodata` for `"ssl_client"` or `"third_party/boringssl/src/ssl/ssl_x509.cc"` (or `ssl_crypto_x509_session_verify_cert_chain`).
2. Follow xrefs (or use ARM64 `ADRP+ADD` search in `native/ghidra-headless-workflow.md`) to the function verifying the peer certificate chain.
3. Confirm it returns `bool`/`int` (`1` = valid) and hook/replace its return value with `1`.

### Strategy B: `TrustBuiltinRoots` (Re-load Android System CA Store)
1. Search `.rodata` for `"TrustBuiltinRoots"`.
2. Verify the referencing function takes a native `peer` pointer (`*(peer + 16)` -> `SSL*`, `*(SSL* + 104)` -> `X509_STORE*`) and loads `/system/etc/security/cacerts/`.
3. Also locate the `SSLFilter` native peer extractor function and invoke `TrustBuiltinRoots(peer)` when the peer is created (pairs with installing your CA into `/system/etc/security/cacerts/` — see `mobile/mitm-methodology.md`).

## 3. Must Use Spawn Mode (`frida -f`)

Flutter initializes BoringSSL contexts during early engine startup. Attaching *after* launch often misses initialization.

```bash
frida -U -f com.target.app -l flutter_ssl_bypass.js
```

Minimal Frida 17.x template (pure native — no Java Bridge needed):
```javascript
"use strict";
const VERIFY_OFFSET = 0x0; // Replace with verified offset in this exact libflutter.so

function hookFlutter(mod) {
    console.log("[*] libflutter.so base:", mod.base);
    Interceptor.replace(
        mod.base.add(VERIFY_OFFSET),
        new NativeCallback(function () { return 1; }, "int", ["pointer", "pointer"])
    );
    console.log("[+] BoringSSL verify callback overridden");
}

const existing = Process.findModuleByName("libflutter.so");
if (existing) {
    hookFlutter(existing);
} else {
    const linker = Process.findModuleByName("linker64") || Process.getModuleByName("libc.so");
    const dlopen = linker.findExportByName("android_dlopen_ext");
    const h = Interceptor.attach(dlopen, {
        onEnter(args) { this.path = args[0].isNull() ? "" : args[0].readUtf8String(); },
        onLeave() {
            if (this.path && this.path.indexOf("libflutter.so") !== -1) {
                const m = Process.findModuleByName("libflutter.so");
                if (m) { h.detach(); hookFlutter(m); }
            }
        }
    });
}
```

## 4. Common Failure Modes

- **Traffic still doesn't reach Burp/mitmproxy**: Flutter ignores Wi-Fi HTTP proxy settings! Use `mitmproxy --mode transparent`, ProxyDroid/VPN, or Frida `getaddrinfo` + `connect` redirection (see `mobile/mitm-methodology.md`).
- **Handshake still fails after bypass**: Check proxy CA expiry (`openssl x509 -in ca.crt -noout -dates`) and confirm SAN extension exists on leaf cert.
- **`TrustBuiltinRoots` string stripped in Release build**: Switch to Strategy A (`ssl_client` / `X509_STORE_add_cert` / `SSL_CTX_set_verify` xrefs).
