# scripts/update.ps1 -- self-update the installed helm-d bundle.
# Compares the profile's installed version against the latest GitHub release;
# if newer, downloads the prebuilt tarball and reinstalls into the profile.
#
# Usage:
#   .\scripts\update.ps1                  # update profile "web" if newer exists
#   .\scripts\update.ps1 -Profile headless
#   .\scripts\update.ps1 -CheckOnly       # print versions, change nothing
#   .\scripts\update.ps1 -Force           # reinstall even when versions match

param(
    [string]$Profile = "web",
    [switch]$CheckOnly,
    [switch]$Force,
    [switch]$AllowDowngrade
)
$ErrorActionPreference = "Stop"

$Repo = "RoversCode/helm-d"
$Bundle = "@adwmc/helm-d"
$DSH_HOME = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE ".dsh" }

function Get-InstalledVersion {
    $pkg = Join-Path $DSH_HOME ("profiles\" + $Profile + "\node_modules\@adwmc\helm-d\package.json")
    if (-not (Test-Path -LiteralPath $pkg)) { return $null }
    try { return ((Get-Content -LiteralPath $pkg -Raw | ConvertFrom-Json).version) } catch { return $null }
}

function Normalize([string]$v) {
    if (-not $v) { return $null }
    return ($v.TrimStart("v") -replace '\s', '')
}

# Uninstall legacy @dsh-security/* bundles (superseded by the @adwmc/helm-d package):
# strips stale dependency entries from the profile package.json AND deletes
# their node_modules directories (incl. pnpm tmp leftovers). Safe to run often.
function Remove-LegacyBundles {
    $profDir = Join-Path $DSH_HOME ("profiles\" + $Profile)
    $pkgPath = Join-Path $profDir "package.json"
    if (Test-Path -LiteralPath $pkgPath -PathType Leaf) {
        $strip = @'
const fs = require("fs");
const p = process.argv[2];
if (!p || !fs.existsSync(p)) { console.log("bad-path"); process.exit(1); }
const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
let changed = false;
for (const sec of ["dependencies", "devDependencies", "optionalDependencies"]) {
  const m = pkg[sec];
  if (!m || typeof m !== "object") continue;
  for (const k of Object.keys(m)) {
    if (k.startsWith("@dsh-security/")) { delete m[k]; changed = true; }
  }
}
if (changed) fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + "\n");
console.log(changed ? "deps-stripped" : "deps-clean");
'@
        try {
            $out = ($strip | & node - $pkgPath)
            if ($LASTEXITCODE -ne 0) { $out = "node-exit-$LASTEXITCODE" }
            Write-Host ("  [deps] " + $(if ($out) { $out } else { "skipped (no output)" }))
        } catch { Write-Host "  [deps] skipped ($($_.Exception.Message))" }
    }
    $sec = Join-Path $profDir "node_modules\@dsh-security"
    if (Test-Path $sec) {
        Get-ChildItem $sec -Directory | ForEach-Object {
            Remove-Item $_.FullName -Recurse -Force
            Write-Host ("  [removed] " + $_.Name)
        }
    }
}

$installed = Normalize (Get-InstalledVersion)
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$headers = @{ "User-Agent" = "helmd-updater" }
$ghToken = if ($env:GH_TOKEN) { $env:GH_TOKEN } elseif ($env:GITHUB_TOKEN) { $env:GITHUB_TOKEN }
if ($ghToken) { $headers["Authorization"] = "Bearer $ghToken" }

try {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $headers
    $latestTag = $release.tag_name
} catch {
    Write-Host "[!] cannot reach GitHub releases: $($_.Exception.Message)"
    exit 1
}
$latest = Normalize $latestTag

Write-Host ("installed : {0}" -f ($(if ($installed) { "$Bundle $installed" } else { "not installed" })))
Write-Host ("latest    : {0} ({1})" -f $latest, $latestTag)

function Compare-Semver([string]$a, [string]$b) {
    $script = @'
const parse = (s) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(s || "").trim());
  if (!m) return null;
  return { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split(".") : [] };
};
const x = parse(process.argv[2]), y = parse(process.argv[3]);
if (!x || !y) { console.log("invalid"); process.exit(0); }
for (let i = 0; i < 3; i++) {
  if (x.core[i] !== y.core[i]) { console.log(x.core[i] > y.core[i] ? 1 : -1); process.exit(0); }
}
if (!x.pre.length && !y.pre.length) { console.log(0); process.exit(0); }
if (!x.pre.length) { console.log(1); process.exit(0); }
if (!y.pre.length) { console.log(-1); process.exit(0); }
const len = Math.max(x.pre.length, y.pre.length);
for (let i = 0; i < len; i++) {
  if (i >= x.pre.length) { console.log(-1); process.exit(0); }
  if (i >= y.pre.length) { console.log(1); process.exit(0); }
  const a1 = x.pre[i], b1 = y.pre[i];
  if (a1 === b1) continue;
  const an = /^\d+$/.test(a1), bn = /^\d+$/.test(b1);
  if (an && bn) { console.log(+a1 > +b1 ? 1 : -1); process.exit(0); }
  if (an !== bn) { console.log(an ? -1 : 1); process.exit(0); }
  console.log(a1 > b1 ? 1 : -1); process.exit(0);
}
console.log(0);
'@
    $res = ($script | & node - $a $b | Select-Object -Last 1)
    if ($LASTEXITCODE -ne 0) { throw "semver comparison failed (node exit $LASTEXITCODE)" }
    return ([string]$res).Trim()
}

if ($CheckOnly) { exit 0 }

$newer = $false
$older = $false
if ($installed -and $latest) {
    $cmp = Compare-Semver $latest $installed
    switch ($cmp) {
        "1"  { $newer = $true }
        "0"  { }
        "-1" { $older = $true }
        default {
            if ($latest -ne $installed) {
                if (-not $Force) {
                    Write-Host "[!] cannot compare non-SemVer versions ($installed vs $latest). Pass -Force to override."
                    exit 1
                }
                $newer = $true
            }
        }
    }
} elseif (-not $installed -and $latest) {
    $newer = $true
}

# never silently downgrade: a local/dev build can be newer than the last release
if ($older -and -not $AllowDowngrade) {
    Write-Host "[!] installed $installed is NEWER than latest release $latest (local build?)."
    Write-Host "    refusing to downgrade. Publish a new release or pass -AllowDowngrade."
    exit 1
}

if (-not $newer -and -not $Force -and -not ($older -and $AllowDowngrade)) {
    Write-Host "[OK] already up to date."
    exit 0
}

# sweep legacy bundles only on mutating installs (never on -CheckOnly or up-to-date exit)
Remove-LegacyBundles

$name = "helmd.tgz"
$url = "https://github.com/$Repo/releases/download/$latestTag/$name"
$cacheDir = Join-Path $DSH_HOME ".tgz-cache"
New-Item -ItemType Directory -Force $cacheDir | Out-Null
$tgz = Join-Path $cacheDir $name

Write-Host "[1/2] downloading $name ..."
Invoke-WebRequest -Uri $url -OutFile $tgz -UseBasicParsing

Write-Host "[2/2] installing into profile '$Profile' ..."
if (Get-Command dsh -ErrorAction SilentlyContinue) {
    & dsh plugin --profile $Profile add $tgz
} else {
    & npx --yes @deepseek-ai/dsh plugin --profile $Profile add $tgz
}
if ($LASTEXITCODE -ne 0) { throw "plugin add failed (exit $LASTEXITCODE)" }

# pnpm's atomic swap can leave tmp dirs behind; sweep once more post-install
Remove-LegacyBundles

Write-Host "[done] $Bundle -> $latest"
Write-Host "NOTE: bundle updated. Restart dsh if it is running."
