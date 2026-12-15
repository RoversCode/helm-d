// Curated cross-platform security CLI catalog for helm-d.
// Zero OS-locked paths or hardcoded archive patterns: each tool lists its binary
// name, usage template, and cross-platform install hints.

export interface ToolInstallHints {
  brew?: string
  apt?: string
  winget?: string
  pip?: string
  go?: string
  cargo?: string
  url?: string
}

export interface ToolCatalogEntry {
  id: string
  name: string
  domain: 'web' | 'native' | 'mobile' | 'protocol' | 'malware' | 'code' | 'ai'
  bin: string
  description: string
  usage: string
  install: ToolInstallHints
}

export const TOOL_CATALOG: readonly ToolCatalogEntry[] = [
  // ── Web & API ──
  {
    id: 'nuclei',
    name: 'Nuclei',
    domain: 'web',
    bin: 'nuclei',
    description: 'Template-driven vulnerability scanner for HTTP/DNS/network targets',
    usage: 'nuclei -u https://TARGET -severity medium,high,critical -jsonl',
    install: {
      brew: 'brew install nuclei',
      go: 'go install -v github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest',
      url: 'https://github.com/projectdiscovery/nuclei/releases',
    },
  },
  {
    id: 'httpx',
    name: 'httpx',
    domain: 'web',
    bin: 'httpx',
    description: 'Fast HTTP prober for status, title, tech fingerprinting, and TLS info',
    usage: 'httpx -u https://TARGET -title -tech-detect -status-code -json',
    install: {
      brew: 'brew install httpx',
      go: 'go install -v github.com/projectdiscovery/httpx/cmd/httpx@latest',
      url: 'https://github.com/projectdiscovery/httpx/releases',
    },
  },
  {
    id: 'subfinder',
    name: 'subfinder',
    domain: 'web',
    bin: 'subfinder',
    description: 'Passive subdomain discovery across public certificate and DNS sources',
    usage: 'subfinder -d TARGET -silent',
    install: {
      brew: 'brew install subfinder',
      go: 'go install -v github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest',
      url: 'https://github.com/projectdiscovery/subfinder/releases',
    },
  },
  {
    id: 'ffuf',
    name: 'ffuf',
    domain: 'web',
    bin: 'ffuf',
    description: 'Fast web fuzzer for directories, vhosts, and parameters',
    usage: 'ffuf -w wordlist.txt -u https://TARGET/FUZZ -mc 200,301,302,403',
    install: {
      brew: 'brew install ffuf',
      apt: 'sudo apt install ffuf',
      go: 'go install github.com/ffuf/ffuf/v2@latest',
      url: 'https://github.com/ffuf/ffuf/releases',
    },
  },
  {
    id: 'sqlmap',
    name: 'sqlmap',
    domain: 'web',
    bin: 'sqlmap',
    description: 'Automated SQL injection detection and database exploitation',
    usage: 'sqlmap -u "https://TARGET/item?id=1" --batch --risk=1 --level=2',
    install: {
      brew: 'brew install sqlmap',
      apt: 'sudo apt install sqlmap',
      pip: 'pipx install sqlmap',
      url: 'https://github.com/sqlmapproject/sqlmap',
    },
  },
  {
    id: 'mitmproxy',
    name: 'mitmproxy',
    domain: 'web',
    bin: 'mitmdump',
    description: 'Interactive and scriptable TLS-intercepting HTTP/WebSocket proxy',
    usage: 'mitmdump -p 8080 -w capture.flow',
    install: {
      brew: 'brew install mitmproxy',
      apt: 'sudo apt install mitmproxy',
      pip: 'pipx install mitmproxy',
      winget: 'winget install mitmproxy.mitmproxy',
    },
  },
  {
    id: 'nmap',
    name: 'Nmap',
    domain: 'web',
    bin: 'nmap',
    description: 'Network host discovery, port scanning, and service fingerprinting',
    usage: 'nmap -sV -sC -p- TARGET -oN nmap.txt',
    install: {
      brew: 'brew install nmap',
      apt: 'sudo apt install nmap',
      winget: 'winget install Insecure.Nmap',
    },
  },
  {
    id: 'impacket',
    name: 'Impacket',
    domain: 'web',
    bin: 'impacket-secretsdump',
    description: 'Network protocol toolkit for SMB, Kerberos, LDAP, and MSRPC testing',
    usage: 'impacket-secretsdump DOMAIN/USER:PASS@TARGET',
    install: {
      pip: 'pipx install impacket',
      apt: 'sudo apt install python3-impacket',
      url: 'https://github.com/fortra/impacket',
    },
  },
  {
    id: 'netexec',
    name: 'NetExec',
    domain: 'web',
    bin: 'nxc',
    description: 'Network and Active Directory enumeration and validation suite',
    usage: 'nxc smb TARGET -u USER -p PASS --shares',
    install: {
      pip: 'pipx install git+https://github.com/Pennyw0rth/NetExec',
      url: 'https://github.com/Pennyw0rth/NetExec',
    },
  },

  // ── Native & Binary Reverse Engineering ──
  {
    id: 'rizin',
    name: 'Rizin',
    domain: 'native',
    bin: 'rizin',
    description: 'Scriptable CLI reverse-engineering and binary disassembly framework',
    usage: 'rizin -q -c "aaa; afl; iz" SAMPLE',
    install: {
      brew: 'brew install rizin',
      apt: 'sudo apt install rizin',
      winget: 'winget install RizinOrg.Rizin',
      url: 'https://github.com/rizinorg/rizin/releases',
    },
  },
  {
    id: 'radare2',
    name: 'radare2',
    domain: 'native',
    bin: 'r2',
    description: 'CLI disassembler, debugger, and binary analysis toolkit',
    usage: 'r2 -q -c "aaa; afl" SAMPLE',
    install: {
      brew: 'brew install radare2',
      apt: 'sudo apt install radare2',
      url: 'https://github.com/radareorg/radare2/releases',
    },
  },
  {
    id: 'ghidra',
    name: 'Ghidra',
    domain: 'native',
    bin: 'analyzeHeadless',
    description: 'NSA decompiler and headless batch binary analysis platform',
    usage: 'analyzeHeadless /tmp/proj P -import SAMPLE -postScript Export.java',
    install: {
      brew: 'brew install --cask ghidra',
      url: 'https://github.com/NationalSecurityAgency/ghidra/releases',
    },
  },
  {
    id: 'diec',
    name: 'Detect It Easy',
    domain: 'native',
    bin: 'diec',
    description: 'Packer, compiler, protector, and entropy identifier for executables',
    usage: 'diec --json SAMPLE',
    install: {
      brew: 'brew install detect-it-easy',
      url: 'https://github.com/horsicq/Detect-It-Easy/releases',
    },
  },
  {
    id: 'upx',
    name: 'UPX',
    domain: 'native',
    bin: 'upx',
    description: 'Executable packer and unpacker',
    usage: 'upx -t SAMPLE && upx -d SAMPLE -o unpacked.bin',
    install: {
      brew: 'brew install upx',
      apt: 'sudo apt install upx-ucl',
      winget: 'winget install UPX.UPX',
    },
  },
  {
    id: 'frida',
    name: 'Frida',
    domain: 'native',
    bin: 'frida',
    description: 'Cross-platform dynamic instrumentation toolkit for native/mobile hooks',
    usage: 'frida -U -f com.example.app -l hook.js',
    install: {
      pip: 'pip install frida-tools',
      url: 'https://github.com/frida/frida',
    },
  },
  {
    id: 'gdb',
    name: 'GDB',
    domain: 'native',
    bin: 'gdb',
    description: 'GNU native debugger for ELF binaries and exploit development',
    usage: 'gdb -q -ex "checksec" ./SAMPLE',
    install: {
      apt: 'sudo apt install gdb',
      brew: 'brew install gdb',
    },
  },
  {
    id: 'ropgadget',
    name: 'ROPgadget',
    domain: 'native',
    bin: 'ROPgadget',
    description: 'Search ROP/JOP gadgets in ELF, PE, and Mach-O binaries',
    usage: 'ROPgadget --binary ./SAMPLE',
    install: {
      pip: 'pipx install ROPgadget',
      url: 'https://github.com/JonathanSalwan/ROPgadget',
    },
  },
  {
    id: 'pwntools',
    name: 'pwntools',
    domain: 'native',
    bin: 'pwn',
    description: 'Exploit development, binary checksec, and ELF/ROP scripting toolkit',
    usage: 'pwn checksec ./SAMPLE',
    install: {
      pip: 'pip install pwntools',
      url: 'https://github.com/Gallopsled/pwntools',
    },
  },
  {
    id: 'binwalk',
    name: 'binwalk',
    domain: 'native',
    bin: 'binwalk',
    description: 'Firmware image signature analysis and embedded filesystem extraction',
    usage: 'binwalk -e firmware.bin',
    install: {
      brew: 'brew install binwalk',
      apt: 'sudo apt install binwalk',
      cargo: 'cargo install binwalk',
      url: 'https://github.com/ReFirmLabs/binwalk',
    },
  },

  // ── Mobile (Android / iOS) ──
  {
    id: 'jadx',
    name: 'jadx',
    domain: 'mobile',
    bin: 'jadx',
    description: 'DEX/APK to Java source decompiler with CLI batch export',
    usage: 'jadx -d out/ app.apk',
    install: {
      brew: 'brew install jadx',
      apt: 'sudo apt install jadx',
      winget: 'winget install skylot.jadx',
      url: 'https://github.com/skylot/jadx/releases',
    },
  },
  {
    id: 'apktool',
    name: 'apktool',
    domain: 'mobile',
    bin: 'apktool',
    description: 'APK resource decoding, smali disassembly, and repacking',
    usage: 'apktool d app.apk -o out/',
    install: {
      brew: 'brew install apktool',
      apt: 'sudo apt install apktool',
      url: 'https://github.com/iBotPeaches/Apktool/releases',
    },
  },
  {
    id: 'garlic',
    name: 'garlic',
    domain: 'mobile',
    bin: 'garlic',
    description: 'Fast C-based APK/DEX/JAR decompiler and regex string searcher',
    usage: 'garlic -d out/ app.apk',
    install: {
      url: 'https://github.com/neocanable/garlic/releases',
    },
  },
  {
    id: 'adb',
    name: 'ADB',
    domain: 'mobile',
    bin: 'adb',
    description: 'Android Debug Bridge for device shell, logcat, and package inspection',
    usage: 'adb devices && adb shell pm list packages',
    install: {
      brew: 'brew install --cask android-platform-tools',
      apt: 'sudo apt install adb',
      winget: 'winget install Google.PlatformTools',
    },
  },
  {
    id: 'apkid',
    name: 'APKiD',
    domain: 'mobile',
    bin: 'apkid',
    description: 'Identifies Android packers, protectors, obfuscators, and anti-VM checks',
    usage: 'apkid -j app.apk',
    install: {
      pip: 'pipx install apkid',
      url: 'https://github.com/rednaga/APKiD',
    },
  },
  {
    id: 'objection',
    name: 'objection',
    domain: 'mobile',
    bin: 'objection',
    description: 'Frida-powered runtime mobile exploration (SSL pinning, keychain, hooks)',
    usage: 'objection -g com.example.app explore',
    install: {
      pip: 'pipx install objection',
      url: 'https://github.com/sensepost/objection',
    },
  },

  // ── Protocol & Traffic ──
  {
    id: 'tshark',
    name: 'tshark',
    domain: 'protocol',
    bin: 'tshark',
    description: 'Wireshark CLI packet dissector for PCAP/PCAPNG filtering and extraction',
    usage: 'tshark -r capture.pcap -Y "http || tls" -T fields -e ip.src -e http.request.uri',
    install: {
      brew: 'brew install wireshark',
      apt: 'sudo apt install tshark',
      winget: 'winget install WiresharkFoundation.Wireshark',
    },
  },
  {
    id: 'grpcurl',
    name: 'grpcurl',
    domain: 'protocol',
    bin: 'grpcurl',
    description: 'CLI client for gRPC reflection, service enumeration, and method invocation',
    usage: 'grpcurl -plaintext HOST:PORT list',
    install: {
      brew: 'brew install grpcurl',
      go: 'go install github.com/fullstorydev/grpcurl/cmd/grpcurl@latest',
      url: 'https://github.com/fullstorydev/grpcurl/releases',
    },
  },
  {
    id: 'websocat',
    name: 'websocat',
    domain: 'protocol',
    bin: 'websocat',
    description: 'Command-line WebSocket client, proxy, and message tester',
    usage: 'websocat wss://TARGET/ws',
    install: {
      brew: 'brew install websocat',
      cargo: 'cargo install websocat',
      url: 'https://github.com/vi/websocat/releases',
    },
  },

  // ── Malware & Forensics ──
  {
    id: 'yara',
    name: 'YARA',
    domain: 'malware',
    bin: 'yara',
    description: 'Pattern-matching engine for malware classification and IOC hunting',
    usage: 'yara -s rules.yar SAMPLE',
    install: {
      brew: 'brew install yara',
      apt: 'sudo apt install yara',
      url: 'https://github.com/VirusTotal/yara/releases',
    },
  },
  {
    id: 'capa',
    name: 'capa',
    domain: 'malware',
    bin: 'capa',
    description: 'Maps executable capabilities to MITRE ATT&CK and Malware Behavior Catalog',
    usage: 'capa SAMPLE',
    install: {
      pip: 'pipx install flare-capa',
      url: 'https://github.com/mandiant/capa/releases',
    },
  },
  {
    id: 'floss',
    name: 'FLOSS',
    domain: 'malware',
    bin: 'floss',
    description: 'Extracts static, stack, tight, and decoded obfuscated strings from binaries',
    usage: 'floss --only decoded stack SAMPLE',
    install: {
      pip: 'pipx install flare-floss',
      url: 'https://github.com/mandiant/flare-floss/releases',
    },
  },
  {
    id: 'volatility3',
    name: 'Volatility 3',
    domain: 'malware',
    bin: 'vol',
    description: 'Memory forensics framework for Windows, Linux, and macOS RAM dumps',
    usage: 'vol -f memory.raw windows.pslist',
    install: {
      pip: 'pipx install volatility3',
      url: 'https://github.com/volatilityfoundation/volatility3',
    },
  },
  {
    id: 'olevba',
    name: 'oletools',
    domain: 'malware',
    bin: 'olevba',
    description: 'Analyzes Microsoft Office/OLE documents for VBA macros and IOCs',
    usage: 'olevba --decode sample.docm',
    install: {
      pip: 'pipx install oletools',
      url: 'https://github.com/decalage2/oletools',
    },
  },

  // ── Source Audit ──
  {
    id: 'semgrep',
    name: 'Semgrep',
    domain: 'code',
    bin: 'semgrep',
    description: 'Fast pattern-based static analysis and variant hunting across languages',
    usage: 'semgrep --config auto --json .',
    install: {
      brew: 'brew install semgrep',
      pip: 'pipx install semgrep',
      url: 'https://github.com/semgrep/semgrep',
    },
  },
  {
    id: 'trufflehog',
    name: 'TruffleHog',
    domain: 'code',
    bin: 'trufflehog',
    description: 'Secret and credential scanner for git repositories and filesystems',
    usage: 'trufflehog filesystem --directory .',
    install: {
      brew: 'brew install trufflehog',
      url: 'https://github.com/trufflesecurity/trufflehog/releases',
    },
  },

  // ── AI / LLM Security ──
  {
    id: 'garak',
    name: 'garak',
    domain: 'ai',
    bin: 'garak',
    description: 'LLM vulnerability, prompt-injection, and guardrail probing framework',
    usage: 'garak --target_type openai --target_name MODEL --probes promptinject',
    install: {
      pip: 'pip install garak',
      url: 'https://github.com/NVIDIA/garak',
    },
  },
] as const

export function filterCatalog(query?: string, domain?: string): ToolCatalogEntry[] {
  const dom = domain?.trim().toLowerCase() || ''
  const tokens = (query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  return TOOL_CATALOG.filter((entry) => {
    if (dom && entry.domain.toLowerCase() !== dom) return false
    if (tokens.length === 0) return true
    const haystack = `${entry.id} ${entry.name} ${entry.domain} ${entry.bin} ${entry.description} ${entry.usage}`.toLowerCase()
    return tokens.every((tok) => haystack.includes(tok))
  })
}
