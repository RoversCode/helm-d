---
title: Network Egress & Proxy Discovery
domain: core
tags: [network, egress, proxy, timeout, dns, curl, mirror, no_proxy, 出站通道, 代理, 超时, 网络不通, 换源]
summary: Discover and verify a working local proxy for outbound downloads/lookups while keeping target traffic strictly direct.
---

# Network Egress & Proxy Discovery

Read this playbook when an outbound request to an external authoritative source (GitHub, PyPI, NVD, package registry, docs) times out, fails DNS, resets TLS, or gets connection refused. Never guess fixed proxy ports from memory.

## 1. Decision Order

| Step | Action | If Successful |
|---|---|---|
| 0 | **Classify destination first**: task targets, RFC1918/private IPs, link-local, `localhost` -> **ALWAYS direct, never proxy** | Run direct |
| 1 | Try direct once with `--max-time 15` | Stay direct |
| 2 | Direct failed -> collect candidate proxies via A -> B -> C and **verify each with a control request** | Retry external request via verified proxy |
| 3 | All candidates fail -> fall back to direct + official mirror / cached package; record dead end | Report unreachable source + tried paths |
| 4 | Cap total discovery at <= 60s (stop on first verified hit) | Do not block main analysis |

## 2. Candidate Collection (A -> B -> C)

### A. Environment Variables
Check `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` (and lowercase variants).
- `http_proxy` does not cover HTTPS; `no_proxy` silently bypasses matching hosts.
- `git` (`http.proxy`) and `curl` do not share proxy config; pass explicitly per tool.
- Being set does not mean reachable — still verify.

### B. OS System Proxy

```bash
# macOS
scutil --proxy

# Linux (GNOME)
gsettings get org.gnome.system.proxy mode
gsettings get org.gnome.system.proxy.http host; gsettings get org.gnome.system.proxy.http port
```

```powershell
# Windows
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' | Select-Object ProxyEnable,ProxyServer
netsh winhttp show proxy
```

If a PAC URL (`AutoConfigURL`) is configured, fetch the PAC script to extract host:port rather than passing the PAC URL as `-x`.

### C. Loopback Listening Port Scan

Include both IPv4 and IPv6 wildcard listeners (`::` is common for proxy clients on Windows/macOS):

```bash
# macOS
lsof -nP -iTCP -sTCP:LISTEN -a -i 127.0.0.1 -i ::1 | awk 'NR>1{n=$9; sub(/.*:/,"",n); print n}' | sort -un

# Linux
ss -ltnH | awk '{print $4}' | sed 's/.*://' | sort -un
```

```powershell
# Windows
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalAddress -in '127.0.0.1','::1','0.0.0.0','::' } |
  Select-Object -ExpandProperty LocalPort -Unique
```

Test each discovered port as `http://127.0.0.1:<port>` (IPv6 `::` dual-stack listeners accept IPv4 loopback too).

## 3. Control-Request Verification

A candidate is valid ONLY after receiving a real upstream HTTP status code:

```bash
curl -s -o /dev/null -w '%{http_code}' --max-time 6 -x http://<host>:<port> https://api.github.com
```

| HTTP Code / Behavior | Verdict |
|---|---|
| `200`, `301`, `302`, `401`, `403` | **Valid proxy** (status came from real upstream) |
| `000` / timeout / connection refused | Not a usable HTTP proxy; discard |
| Port open but TLS handshake fails | Retry once as SOCKS5: `--socks5-hostname <host>:<port>` |

### One-Shot PowerShell Discovery (Windows)

```powershell
function Test-Proxy([string]$u) {
  if (-not $u) { return $false }
  $c = (curl.exe -s -o NUL -w '%{http_code}' --max-time 2 -x $u https://api.github.com 2>$null)
  return $c -match '^(200|301|401|403)$'
}
$cands = [System.Collections.Generic.List[string]]::new()
foreach ($n in 'HTTPS_PROXY','https_proxy','ALL_PROXY','all_proxy') {
  if ($v = [Environment]::GetEnvironmentVariable($n)) { $cands.Add($v) }
}
$ie = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
if ($ie.ProxyEnable -eq 1 -and $ie.ProxyServer) {
  $ie.ProxyServer -split ';' | ForEach-Object { if ($_ -notmatch '=') { $cands.Add("http://$_") } }
}
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalAddress -in '127.0.0.1','::1','0.0.0.0','::' } |
  Select-Object -ExpandProperty LocalPort -Unique |
  ForEach-Object { $cands.Add("http://127.0.0.1:$_") }
$seen = @{}
foreach ($c in $cands) {
  if (-not $c -or $seen[$c]) { continue }; $seen[$c] = 1
  if (Test-Proxy $c) { "PROXY=$c"; return }
}
"PROXY=NONE"
```

## 4. Hard Boundaries

1. **Never route engagement targets or internal IPs through an external proxy**: Always set `NO_PROXY=localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` (and target hostnames).
2. **Do not mix egress paths during evidence comparison**: Proxy exit IPs change WAF, GeoIP, CDN, and rate-limit behavior — state which egress path produced each observation.
3. **Redact proxy credentials**: Never echo `http://user:pass@host:port` into logs, evidence files, or reports.
4. **Do not hardcode old ports across sessions**: Re-verify if a previously saved proxy stops responding.
