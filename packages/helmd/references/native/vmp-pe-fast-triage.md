---
title: VMProtect PE Fast Triage & Decision Tree
domain: native
tags: [vmprotect, vmp, pe, windows, frida, defender, triage, packer, 虚拟机保护, 脱壳, 动态分析]
summary: Three-step PE inspection for VMProtect candidates, Windows Defender exit-33 pitfall, and dynamic observation strategy.
---

# VMProtect PE Fast Triage & Decision Tree

Use after `native/protection-detection-methodology.md` when triaging a Windows PE suspected of VMProtect (or similar commercial virtualization). Section names and missing URLs are candidate clues only — never proof of VMP or full encryption.

## 1. Three-Step Fast Inspection

### Step 1: Inspect PE Sections & Entry RVA
```bash
python3 -c "
import struct, sys
data = open(sys.argv[1], 'rb').read()
pe = struct.unpack_from('<I', data, 0x3C)[0]
nsec = struct.unpack_from('<H', data, pe + 6)[0]
magic = struct.unpack_from('<H', data, pe + 0x18)[0]
entry_rva = struct.unpack_from('<I', data, pe + 0x28)[0]
opt_sz = struct.unpack_from('<H', data, pe + 20)[0]
off = pe + 24 + opt_sz
print(f'PE64={magic==0x20b} sections={nsec} entry_rva=0x{entry_rva:x}')
for i in range(nsec):
    s = off + i * 40
    name = data[s:s+8].rstrip(b'\x00').decode('ascii', 'ignore')
    vsz, vaddr, rsz, rptr = struct.unpack_from('<4I', data, s + 8)
    print(f'  {name:10s} va=0x{vaddr:08x} vsz=0x{vsz:x} raw=0x{rptr:x} rsz=0x{rsz:x}')
" target.exe
```
- Common candidate section names: `.vmp0`, `.vmp1`, `.winlice`, `.boot` (easily renamed or spoofed).
- Entry RVA landing inside a high-entropy trailing section is a loader-stub clue, not proof of full-image encryption.

### Step 2: Check Static Surface Visibility
```bash
python3 -c "
import re, sys
data = open(sys.argv[1], 'rb').read()
urls = re.findall(rb'https?://[\x20-\x7e]{8,}', data)
print('ASCII URLs:', len(urls), urls[:5])
u16 = re.findall(rb'(?:h\x00t\x00t\x00p\x00)[\x20-\x7e\x00]{16,120}', data)
print('UTF-16 URLs:', len(u16))
" target.exe
```
Zero matches only show static ASCII/UTF-16 URLs were not found; also inspect imports, `.rsrc`, overlay, and XOR/base64 blobs before concluding code is hidden.

### Step 3: Decide Observation Channel (Isolated Copy Only)

```text
Target logic hidden & isolated Windows environment available?
├─ Yes (GUI VM / sandbox)
│  ├─ Path A: Frida spawn + ntdll Nt* export hooks (Frida 17.x API)
│  │  - Hook NtDeviceIoControlFile (AFD ioctls: 0x120007 connect / 0x12000f send) or NtCreateFile
│  │  - Calibrate with a positive control; direct syscalls can bypass user-mode ntdll hooks
│  ├─ Path B: Delayed Frida memory scan (offline verification)
│  │  - Wait for unpack completion (~8-12s) -> scan UTF-16LE / ASCII indicators in readable ranges
│  │  - Note: Qt6 GUIs often ignore SendInput/WM_CHAR; trigger UI via pywinauto UIA backend
│  ├─ Path C: Local HTTPS proxy (Fiddler / mitmproxy) for network-checked binaries
│  │  - Captures WinHTTP/WinINET/OpenSSL traffic without attaching a debugger
│  └─ Path D: User-mode debugger (x64dbg)
│     - VMP 3.x detects standard ScyllaHide quickly; prefer Frida Nt* hooks or kernel/hypervisor tracing
└─ No GUI / headless Linux/macOS host
   ├─ Static slice of entry stub, imports, resources, and overlay
   ├─ Inspect network endpoints/protocol if server-side validation is in scope
   └─ Request isolated Windows trace/PCAP from operator
```

## 2. Critical Operational Pitfall: Windows Defender Exit Code 33

On Windows hosts, Defender real-time protection often terminates or quarantines VMP-packed test copies ~5–10 seconds after launch (commonly returning exit code `33` or `ACCESS_DENIED`), which looks deceptively like anti-debug or anti-Frida crash.
- Always run inside an isolated analysis VM with a dedicated excluded scratch directory before attributing early termination to VMP anti-analysis.
- Confirm whether the process exits identically *without* Frida attached (baseline control!) before debugging Frida hooks.
