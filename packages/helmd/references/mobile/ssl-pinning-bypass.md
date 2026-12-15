---
title: Mobile SSL Pinning Identification & Bypass
domain: mobile
tags: [ssl-pinning, tls, okhttp, conscrypt, trustmanager, android, ios, frida, bypass, 证书绑定, 抓包, 绕过]
summary: Identify Android and iOS certificate-pinning implementations (OkHttp, Conscrypt, TrustManager, WebView, SecTrust) and bypass cleanly for authorized traffic inspection.
---

# Mobile SSL Pinning Identification & Bypass

Use this playbook for Java/Kotlin Android and ObjC/Swift iOS apps. For Flutter (`libflutter.so`), use `mobile/flutter-ssl-bypass.md` instead.

## 1. Identify the Pinning Mechanism Statically First

```bash
# Search decompiled APK for pinning libraries & configs
garlic target.apk -f "CertificatePinner|TrustManager|X509TrustManager|networkSecurityConfig|onReceivedSslError|pin-set"
```

| Finding | Pinning Layer | Bypass Approach |
|---|---|---|
| `res/xml/network_security_config.xml` (`<pin-set>` or missing `<certificates src="user"/>`) | Android OS Network Security Config | System CA install (`mobile/mitm-methodology.md`), Frida `TrustManagerImpl`, or repackage XML |
| `okhttp3.CertificatePinner` | OkHttp3 / Retrofit | Hook `CertificatePinner.check` / `check$okhttp` |
| `com.android.org.conscrypt.TrustManagerImpl` | Android Conscrypt TLS | Hook `verifyChain` / `checkTrustedRecursive` |
| `WebViewClient.onReceivedSslError` | Android WebView | Hook `onReceivedSslError` -> `handler.proceed()` |
| Custom `X509TrustManager` / `HostnameVerifier` | App Java code | Hook concrete `checkServerTrusted` & `verify` -> return `true` |
| iOS `SecTrustEvaluateWithError` / TrustKit / Alamofire | iOS Security.framework | Hook `SecTrustEvaluateWithError` or TrustKit validator |

## 2. Android Multi-Layer Frida Bypass (CLI / Frida 17.x)

Run via `frida -U -f com.target.app -l android_ssl_bypass.js` (remember: Python SDK needs `frida.Compiler` + `frida-java-bridge`):

```javascript
Java.perform(function () {
    function tryHook(name, fn) {
        try { fn(Java.use(name)); console.log("[+] hooked " + name); }
        catch (_) {}
    }

    // 1. Conscrypt TrustManagerImpl (covers Android 7-14 default TLS & Network Security Config)
    tryHook("com.android.org.conscrypt.TrustManagerImpl", function (TMI) {
        TMI.verifyChain.implementation = function (untrustedChain) {
            return untrustedChain;
        };
    });

    // 2. OkHttp3 CertificatePinner (both Java and Kotlin internal overloads)
    tryHook("okhttp3.CertificatePinner", function (CP) {
        CP.check.overloads.forEach(function (ov) {
            ov.implementation = function () { return; };
        });
        if (CP["check$okhttp"]) {
            CP["check$okhttp"].overloads.forEach(function (ov) {
                ov.implementation = function () { return; };
            });
        }
    });

    // 3. WebViewClient SSL error handler
    tryHook("android.webkit.WebViewClient", function (WVC) {
        WVC.onReceivedSslError.implementation = function (view, handler, err) {
            handler.proceed();
        };
    });
});
```

## 3. iOS `SecTrustEvaluateWithError` Bypass (Frida 17.x)

```javascript
const sec = Process.findModuleByName("Security");
const fn = sec && sec.findExportByName("SecTrustEvaluateWithError");
if (fn) {
    Interceptor.replace(
        fn,
        new NativeCallback(function (trust, errPtr) {
            if (!errPtr.isNull()) errPtr.writePointer(ptr(0));
            return 1; // true = trusted
        }, "uint8", ["pointer", "pointer"])
    );
    console.log("[+] SecTrustEvaluateWithError bypassed");
}
```

## 4. Repackaging Fallback (When Anti-Frida Blocks Runtime Attach)

1. `apktool d target.apk -o out/`
2. Edit `res/xml/network_security_config.xml` (or add `<base-config><trust-anchors><certificates src="system"/><certificates src="user"/></trust-anchors></base-config>` and reference it in `AndroidManifest.xml`).
3. `apktool b out/ -o patched.apk && zipalign -p 4 patched.apk aligned.apk && apksigner sign --ks debug.keystore aligned.apk`.
4. Note: fails if the app verifies its own APK signature at runtime (check `PackageManager.GET_SIGNATURES` / native signature checks first).
