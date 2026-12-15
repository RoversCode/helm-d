---
title: Mobile HTTPS MITM Selection & Redirection Guide
domain: mobile
tags: [mitm, https, proxy, burp, mitmproxy, android, ca, cacerts, ipv6, 抓包, 流量拦截, 证书安装, 移动端]
summary: Choose the right mobile HTTPS interception architecture, install system CAs, redirect IPv4/IPv6 traffic safely, and avoid emulator pitfalls.
---

# Mobile HTTPS MITM Selection & Redirection Guide

Use this playbook to choose and troubleshoot mobile HTTPS interception setups on Android and iOS.

## 1. Architecture Selection Matrix

| Plan | Mechanism | Best For | Can Tamper In-App? |
|---|---|---|---|
| **A: Standard Proxy** | Wi-Fi proxy + user/system CA + `mitmproxy`/Burp | Standard apps with no SSL pinning | Yes |
| **B: System CA Injection** | Push CA to `/system/etc/security/cacerts/` (or Android 14+ APEX mount) | Rooted Android apps that ignore User CAs (`targetSdk >= 24`) | Yes |
| **C: SSL Bypass + Proxy** | Frida SSL bypass (`mobile/ssl-pinning-bypass.md` or `mobile/flutter-ssl-bypass.md`) + Proxy/VPN | Apps enforcing certificate pinning (OkHttp, Conscrypt, BoringSSL) | Yes |
| **D: Native `read`/`write` Hook** | Frida hook on plaintext TLS APIs (`SSL_read`/`SSL_write`) | Mutual TLS (mTLS) or custom pinning where proxy breaks handshake | Log only |

## 2. Install Proxy CA as Android System Certificate

Android >= 7 ignores user-installed CAs by default unless explicitly trusted in `network_security_config.xml`.

```bash
# 1. Compute Android old-style subject hash from PEM CA
HASH=$(openssl x509 -inform PEM -subject_hash_old -in mitmproxy-ca-cert.pem -noout)
cp mitmproxy-ca-cert.pem "${HASH}.0"

# 2. Push to system store (rooted emulator / device with writable /system or Magisk overlay)
adb root && adb remount
adb push "${HASH}.0" /system/etc/security/cacerts/
adb shell chmod 644 "/system/etc/security/cacerts/${HASH}.0"
```
Note: On Android 14+, certificates live in the read-only Conscrypt APEX (`/apex/com.android.conscrypt/cacerts`); bind-mount a tmpfs overlay copying existing certs plus `${HASH}.0`, or use a Magisk trust-user-certs module.

## 3. Redirect Proxy-Unaware Apps (Flutter / Native Sockets)

Flutter and raw native sockets ignore Android Wi-Fi proxy settings.

**Preferred on emulators (avoid `iptables OUTPUT DNAT` which can crash emulator system services like `perfetto_hprof`!)**:
1. Run `mitmproxy --mode reverse:https://api.target.com -p 44300` (or transparent mode on host).
2. Map port over ADB: `adb reverse tcp:44300 tcp:44300`.
3. Redirect DNS + `connect()` in Frida (handle **both** IPv4 and IPv6 — `getaddrinfo("127.0.0.1")` often returns `::1` which `adb reverse` drops!):

```javascript
"use strict";
const libc = Process.getModuleByName("libc.so");
// Pre-allocate globally so GC never collects the string buffer!
const LOOPBACK_STR = Memory.allocUtf8String("127.0.0.1");
const TARGET_HOST = "api.target.com";
const PROXY_PORT = 44300;

Interceptor.attach(libc.getExportByName("getaddrinfo"), {
    onEnter(args) {
        const host = args[0].isNull() ? "" : args[0].readUtf8String();
        if (host === TARGET_HOST) args[0] = LOOPBACK_STR;
    }
});

Interceptor.attach(libc.getExportByName("connect"), {
    onEnter(args) {
        const sa = args[1];
        const family = sa.readU16();
        const port = (sa.add(2).readU8() << 8) | sa.add(3).readU8();
        if (port !== 443) return;
        if (family === 2) { // AF_INET
            sa.add(2).writeU8(PROXY_PORT >> 8);
            sa.add(3).writeU8(PROXY_PORT & 0xFF);
        } else if (family === 10) { // AF_INET6 -> rewrite to IPv4 127.0.0.1 for adb reverse
            const v4 = Memory.alloc(16);
            v4.writeU16(2);
            v4.add(2).writeU8(PROXY_PORT >> 8);
            v4.add(3).writeU8(PROXY_PORT & 0xFF);
            v4.add(4).writeByteArray([127, 0, 0, 1]);
            args[1] = v4;
            args[2] = ptr(16);
        }
    }
});
```

## 4. Fast Troubleshooting Table

| Symptom | Cause | Fix |
|---|---|---|
| Zero traffic in proxy | App ignores Wi-Fi proxy or uses hardcoded IP / QUIC (UDP 443) | Block UDP 443 so HTTP/3 falls back to TCP; use VPN/transparent proxy or Frida redirect |
| TLS handshake error after CA install | Certificate pinning active or expired CA | Apply `mobile/ssl-pinning-bypass.md` or `mobile/flutter-ssl-bypass.md` |
| App crashes after tampering body | `Content-Length` mismatch or chunked framing broken | Let proxy recalculate `Content-Length` automatically |
| Frida redirect crashes randomly | `Memory.allocUtf8String` allocated locally and GC'd | Allocate redirected strings in top-level global variables |
