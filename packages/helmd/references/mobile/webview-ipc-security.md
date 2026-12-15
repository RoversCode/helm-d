---
title: Android WebView, Deep Link & IPC Security Checklist
domain: mobile
tags: [android, webview, deeplink, intent, broadcast, contentprovider, ipc, xss, 安卓, 深链, 组件安全, 广播]
summary: Audit checklist and adb verification commands for Android WebView bridges, deep link hijacking, intent redirection, ContentProviders, and exported receivers.
---

# Android WebView, Deep Link & IPC Security Checklist

Use this playbook when auditing exported Android components (`Activity`, `Service`, `BroadcastReceiver`, `ContentProvider`) and hybrid `WebView` containers.

## 1. Enumerate Exported Surfaces

```bash
apktool d target.apk -o out/
# Extract exported components and intent-filters
python3 -c "
import xml.etree.ElementTree as ET
NS = '{http://schemas.android.com/apk/res/android}'
root = ET.parse('out/AndroidManifest.xml').getroot()
for tag in ('activity', 'activity-alias', 'service', 'receiver', 'provider'):
    for el in root.findall(f'.//{tag}'):
        exp = el.get(NS + 'exported')
        has_filter = el.find('intent-filter') is not None
        perm = el.get(NS + 'permission')
        if exp == 'true' or (exp is None and has_filter):
            print(f'{tag:10s} name={el.get(NS+\"name\")} exported={exp} perm={perm}')
"
```

## 2. Deep Link Hijacking & Unvalidated App Links

- **Risk**: Custom schemes (`myapp://oauth`) or `https://` `<intent-filter>` without `android:autoVerify="true"` and valid `/.well-known/assetlinks.json` allow another installed app to intercept OAuth codes, password-reset tokens, or payment callbacks.
- **Check**:
  ```bash
  curl -sSf https://target.example/.well-known/assetlinks.json
  adb shell pm get-app-links com.target.app
  ```
- **Verify**: Trace `getIntent().getData()` in the handler activity — check whether query parameters (`url`, `redirect`, `token`, `next`) flow into `WebView.loadUrl()`, `startActivity()`, or privileged API calls without strict allow-listing.

## 3. WebView Attack Surface

Search decompiled code for high-risk WebView APIs:
```bash
rg -n "loadUrl|loadDataWithBaseURL|addJavascriptInterface|setJavaScriptEnabled|setAllowFileAccess|setAllowUniversalAccessFromFileURLs|shouldOverrideUrlLoading" out_src/
```

| Dangerous Pattern | Impact | Verification (`adb`) |
|---|---|---|
| Unvalidated deep link / Intent extra -> `WebView.loadUrl(url)` | Arbitrary origin loading, JS bridge abuse, token theft | `adb shell am start -W -a android.intent.action.VIEW -d "myapp://open?url=https://attacker.test"` |
| `addJavascriptInterface` exposed to untrusted origins | Privileged native bridge calls from attacker JS | Confirm host allow-list check uses `Uri.getHost()` exact match (not `startsWith`/`contains` bypassable via `trusted.com.evil.test`!) |
| `setAllowFileAccess(true)` + `setAllowUniversalAccessFromFileURLs(true)` | Local file exfiltration (`file:///data/data/<pkg>/shared_prefs/...`) | Test `file://` URL handling in exported WebView activity |
| `javascript:` or `data:` scheme not blocked | XSS inside authenticated WebView | Test `myapp://open?url=javascript:alert(origin)` |

## 4. Intent Redirection, Broadcast Receivers & ContentProviders

- **Intent Redirection**: Exported activity extracts a nested `Parcelable` `Intent` (`getParcelableExtra("next_intent")`) and passes it to `startActivity()` / `startService()` / `setResult()` -> grants caller access to non-exported internal components or private `FileProvider` URIs (`FLAG_GRANT_READ_URI_PERMISSION`).
- **Unprotected Broadcast Receivers / Sticky Broadcasts**: `exported="true"` without `android:permission` (signature level) may leak tokens/metadata or trigger privileged state changes via `adb shell am broadcast -a <ACTION> --es key val`.
- **ContentProvider Path Traversal / SQLi**: Inspect `openFile(Uri, mode)` for uncanonicalized `uri.getLastPathSegment()` (`../` traversal into `shared_prefs/` or databases) and `query()` for raw SQL concatenation. Test directly with:
  ```bash
  adb shell content query --uri content://com.target.provider/items
  adb shell content read --uri "content://com.target.provider/..%2Fshared_prefs%2Fauth.xml"
  ```
