---
title: Cross-Platform Tool Installation & Verification
domain: core
tags: [install, setup, brew, apt, winget, scoop, pip, go, verification, 工具安装, 环境配置, 安装指南]
summary: Cross-platform commands to install and verify core reverse-engineering, mobile, web, and forensics CLIs.
---

# Cross-Platform Tool Installation & Verification

Always check what is already installed first (`toolbox(probe=true)`, `which <bin>`, or `Get-Command <bin>`). If downloads stall or fail, follow `core/network-egress.md` to detect a working local proxy or switch mirrors.

## 1. macOS (Homebrew)

```bash
# Reverse engineering & binary analysis
brew install radare2 binutils capstone unicorn lldb checksec yara
brew install --cask ghidra

# Mobile (Android / iOS)
brew install jadx apktool android-platform-tools scrcpy mitmproxy

# Web, API & protocol
brew install ffuf nuclei httpx subfinder katana sqlmap nmap wireshark grpcurl protobuf
```

## 2. Linux (Debian / Ubuntu & Arch)

```bash
# Debian / Ubuntu
sudo apt update && sudo apt install -y \
  file binutils gdb ltrace strace radare2 yara tshark tcpdump \
  adb apktool nmap sqlmap protobuf-compiler python3-pip python3-venv

# Arch Linux
sudo pacman -S --needed \
  binutils gdb strace radare2 yara wireshark-cli android-tools \
  apktool jadx nmap sqlmap mitmproxy protobuf
```

## 3. Windows (winget / scoop)

```powershell
# Scoop (convenient for portable CLI security tools)
scoop bucket add extras
scoop bucket add java
scoop install git adb radare2 apktool extras/jadx extras/x64dbg mitmproxy nmap

# Winget alternatives
winget install -e --id WiresharkFoundation.Wireshark
winget install -e --id Skylot.Jadx
winget install -e --id Google.PlatformTools
```

## 4. Python Security Stack (Use a Virtualenv)

```bash
python3 -m venv ~/.venvs/sec && source ~/.venvs/sec/bin/activate
# Windows PowerShell: ~\.venvs\sec\Scripts\Activate.ps1

pip install --upgrade pip
pip install frida frida-tools capstone keystone-engine unicorn lief pefile pyelftools
pip install androguard mitmproxy scapy yara-python volatility3 httpx playwright
# Optional Linux PWN:
pip install pwntools ropper
```

## 5. Go & GitHub Releases Tools

```bash
# ProjectDiscovery & fuzzing tools (requires Go >= 1.22)
go install github.com/ffuf/ffuf/v2@latest
go install github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest
go install github.com/projectdiscovery/httpx/cmd/httpx@latest
go install github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest
go install github.com/projectdiscovery/katana/cmd/katana@latest
go install github.com/fullstorydev/grpcurl/cmd/grpcurl@latest
```

Prebuilt releases (prefer official GitHub Releases over building from source):
- **Ghidra**: `NationalSecurityAgency/ghidra` (needs JDK 17–21)
- **Detect It Easy (`diec`)**: `horsicq/Detect-It-Easy`
- **garlic** (fast C APK/DEX/JAR/ARM64 analyzer): `neocanable/garlic`
- **jadx**: `skylot/jadx`
- **frida-server** (device-side binary, must match local `frida --version`!): `frida/frida`

## 6. Verification Checklist

Run a quick smoke check after installation and save versions if relevant to the case:

```bash
frida --version && python3 -c "import frida, lief, capstone; print('py ok')"
radare2 -v | head -1
jadx --version
tshark --version | head -1
nuclei -version
```

## 7. Common Installation Pitfalls

| Symptom | Root Cause | Fix |
|---|---|---|
| `frida` client/server protocol error | Version mismatch between host `frida` and device `frida-server` | Pin exact same `X.Y.Z` release on both sides |
| `pip install` times out | Corporate firewall / blocked PyPI | Detect proxy via `core/network-egress.md`, pass `--proxy` or `-i https://pypi.tuna.tsinghua.edu.cn/simple` |
| `jadx` / `ghidra` fails to start | Missing or incompatible JDK | Install JDK 17 or 21 (`corretto` / `temurin`) and export `JAVA_HOME` |
| `tshark` permission denied on Linux | Non-root user lacks capture group | `sudo usermod -aG wireshark $USER` (or read offline `.pcap` files without root) |
| Windows `adb` / `jadx` scoop shim fails | Shim path or DLL mismatch | Invoke `platform-tools\adb.exe` or `jadx\current\bin\jadx.bat` directly |
| `go install` binaries not found | `GOPATH/bin` not in `PATH` | Add `$(go env GOPATH)/bin` to shell `PATH` |
