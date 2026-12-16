#!/usr/bin/env bash
# scripts/update.sh -- self-update the installed helm-d bundle.
# Compares the profile's installed version against the latest GitHub release;
# if newer, downloads the prebuilt tarball and reinstalls into the profile.
#
# Usage:
#   ./scripts/update.sh                    # update profile "web" if newer exists
#   PROFILE=headless ./scripts/update.sh
#   ./scripts/update.sh --check            # print versions, change nothing
#   ./scripts/update.sh --force            # reinstall even when versions match

set -euo pipefail

PROFILE="${PROFILE:-web}"
CHECK=0; FORCE=0; DOWN=0
for arg in "$@"; do
  case "$arg" in
    --check) CHECK=1 ;;
    --force) FORCE=1 ;;
    --allow-downgrade) DOWN=1 ;;
    *) echo "unknown arg: $arg"; exit 2 ;;
  esac
done

REPO="RoversCode/helm-d"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PKG="$DSH_HOME/profiles/$PROFILE/node_modules/@adwmc/helm-d/package.json"

installed=""
[ -f "$PKG" ] && installed=$(node -p "require('$PKG').version" 2>/dev/null || true)

# Uninstall everything @helm-d/* except the unified helmd bundle:
# strips stale dependency entries AND deletes their node_modules dirs.
remove_legacy_bundles() {
  prof="$DSH_HOME/profiles/$PROFILE"
  pkgf="$prof/package.json"
  if [ -f "$pkgf" ] && command -v node >/dev/null 2>&1; then
    out=$(node -e '
const fs=require("fs");
const p=process.argv[1];
const pkg=JSON.parse(fs.readFileSync(p,"utf8"));
let changed=false;
for(const sec of ["dependencies","devDependencies","optionalDependencies"]){const m=pkg[sec];if(!m||typeof m!=="object")continue;for(const k of Object.keys(m)){if(k.startsWith("@dsh-security/")){delete m[k];changed=true;}}}
if(changed)fs.writeFileSync(p,JSON.stringify(pkg,null,2)+"\n");
console.log(changed?"deps-stripped":"deps-clean");
' "$pkgf" 2>/dev/null || true)
    echo "  [deps] ${out:-skipped}"
  fi
  secdir="$prof/node_modules/@dsh-security"
  if [ -d "$secdir" ]; then
    for d in "$secdir"/*/; do
      [ -d "$d" ] || continue
      b=$(basename "$d")
      rm -rf "$d"; echo "  [removed] $b"
    done
  fi
}

# Strict SemVer 2.0.0 comparator: prints 1 (a > b), 0 (a == b), -1 (a < b), or invalid.
cmp_semver() {
  node -e '
const parse = (s) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(s || "").trim());
  if (!m) return null;
  return { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split(".") : [] };
};
const a = parse(process.argv[1]), b = parse(process.argv[2]);
if (!a || !b) { console.log("invalid"); process.exit(0); }
for (let i = 0; i < 3; i++) {
  if (a.core[i] !== b.core[i]) { console.log(a.core[i] > b.core[i] ? 1 : -1); process.exit(0); }
}
if (!a.pre.length && !b.pre.length) { console.log(0); process.exit(0); }
if (!a.pre.length) { console.log(1); process.exit(0); }
if (!b.pre.length) { console.log(-1); process.exit(0); }
const len = Math.max(a.pre.length, b.pre.length);
for (let i = 0; i < len; i++) {
  if (i >= a.pre.length) { console.log(-1); process.exit(0); }
  if (i >= b.pre.length) { console.log(1); process.exit(0); }
  const x = a.pre[i], y = b.pre[i];
  if (x === y) continue;
  const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
  if (xn && yn) { console.log(+x > +y ? 1 : -1); process.exit(0); }
  if (xn !== yn) { console.log(xn ? -1 : 1); process.exit(0); }
  console.log(x > y ? 1 : -1); process.exit(0);
}
console.log(0);
' "$1" "$2"
}

GH_AUTH_TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
if [ -n "$GH_AUTH_TOKEN" ]; then
  release_json=$(curl -fsSL -H "User-Agent: helmd-updater" -H "Authorization: Bearer $GH_AUTH_TOKEN" \
    "https://api.github.com/repos/$REPO/releases/latest")
else
  release_json=$(curl -fsSL -H "User-Agent: helmd-updater" \
    "https://api.github.com/repos/$REPO/releases/latest")
fi
latest_tag=$(printf '%s' "$release_json" | node -e \
  'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).tag_name||""))')
latest="${latest_tag#v}"

echo "installed : ${installed:-not installed}"
echo "latest    : $latest ($latest_tag)"

[ "$CHECK" = "1" ] && exit 0

newer=false
older=false
if [ -z "$installed" ]; then
  newer=true
else
  cmp=$(cmp_semver "$latest" "$installed")
  case "$cmp" in
    1) newer=true ;;
    0) ;;
    -1) older=true ;;
    *)
      if [ "$latest" != "$installed" ]; then
        if [ "$FORCE" != "1" ]; then
          echo "[!] cannot compare non-SemVer versions ($installed vs $latest). Pass --force to override."
          exit 1
        fi
        newer=true
      fi
      ;;
  esac
fi

# never silently downgrade: a local/dev build can be newer than the last release
if [ "$older" = "true" ] && [ "$DOWN" != "1" ]; then
  echo "[!] installed $installed is NEWER than latest release $latest (local build?)."
  echo "    refusing to downgrade. Publish a new release or pass --allow-downgrade."
  exit 1
fi

if [ "$newer" != "true" ] && [ "$FORCE" != "1" ] && ! { [ "$older" = "true" ] && [ "$DOWN" = "1" ]; }; then
  echo "[OK] already up to date."
  exit 0
fi

# sweep legacy bundles only on mutating installs (never on --check or up-to-date exit)
remove_legacy_bundles

name="helmd.tgz"
url="https://github.com/$REPO/releases/download/$latest_tag/$name"
cache="$DSH_HOME/.tgz-cache"
mkdir -p "$cache"
tgz="$cache/$name"

echo "[1/2] downloading $name ..."
curl -fsSL -o "$tgz" "$url"

echo "[2/2] installing into profile '$PROFILE' ..."
if command -v dsh >/dev/null 2>&1; then
  dsh plugin --profile "$PROFILE" add "$tgz"
else
  npx --yes @deepseek-ai/dsh plugin --profile "$PROFILE" add "$tgz"
fi

# pnpm's atomic swap can leave tmp dirs behind; sweep once more post-install
remove_legacy_bundles

echo "[done] helm-d -> $latest"
echo "NOTE: bundle updated. Restart dsh if it is running."
