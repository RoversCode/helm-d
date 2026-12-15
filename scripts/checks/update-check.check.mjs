// Subject: SemVer update comparison (dist/update-check.js) and read-only
// guarantee of `scripts/update.sh --check` (P1 regression: check mode must
// never mutate package.json or delete directories under DSH_HOME).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir, repoRoot } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const entry = join(distDir, 'update-check.js')
if (!existsSync(entry)) skip('update-check', 'need packages/helmd/dist (run pnpm build)')
const { normalizeVersion, isNewerVersion, parseReleaseNotes } = await import(pathToFileURL(entry).href)
const report = createReporter('update-check')

await report.check('normalizeVersion strips a leading v and whitespace', () => {
  assert.equal(normalizeVersion(' v0.7.2 '), '0.7.2')
  assert.equal(normalizeVersion('V0.8.0-alpha.1'), '0.8.0-alpha.1')
  assert.equal(normalizeVersion(undefined), '')
})

await report.check('isNewerVersion enforces strict SemVer ordering (local dev/newer never triggers update)', () => {
  assert.equal(isNewerVersion('v0.7.2', '0.7.2'), false)
  assert.equal(isNewerVersion('0.7.2', '0.8.0'), false, 'newer local/dev version must not trigger update')
  assert.equal(isNewerVersion('0.7.1', '0.7.2'), false)
  assert.equal(isNewerVersion('0.8.0', '0.7.2'), true)
  assert.equal(isNewerVersion('0.8.0', '0.8.0-rc.1'), true, 'stable release beats prerelease')
  assert.equal(isNewerVersion('0.8.0-rc.1', '0.8.0'), false, 'prerelease does not beat stable')
  assert.equal(isNewerVersion('0.8.0-rc.2', '0.8.0-rc.1'), true)
  assert.equal(isNewerVersion('', '0.7.2'), false)
  assert.equal(isNewerVersion('not-semver', '0.7.2'), false)
})

await report.check('parseReleaseNotes extracts release bullets and strips emphasis', () => {
  const notes = parseReleaseNotes('## Changes\n- **Hot switch** persona profiles\n* 8 core tools\n\nplain line')
  assert.deepEqual(notes, ['Hot switch persona profiles', '8 core tools'])
  assert.deepEqual(parseReleaseNotes(undefined), [])
  assert.deepEqual(parseReleaseNotes(''), [])
})

if (process.platform !== 'win32') {
  await report.check('scripts/update.sh --check rejects blank curl args and is strictly read-only, and SemVer prerelease upgrade/downgrade works', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'helmd-update-check-'))
    try {
      const binDir = join(tmp, 'bin')
      const dshHome = join(tmp, 'dsh')
      const profDir = join(dshHome, 'profiles', 'web')
      const helmdPkgDir = join(profDir, 'node_modules', '@adwmc', 'helm-d')
      const legacyDir = join(profDir, 'node_modules', '@dsh-security', 'legacy-bundle')
      mkdirSync(binDir, { recursive: true })
      mkdirSync(helmdPkgDir, { recursive: true })
      mkdirSync(legacyDir, { recursive: true })

      // Strict fake curl: fails loudly if ANY argument is blank "" (mirrors real curl).
      const fakeCurl = join(binDir, 'curl')
      writeFileSync(
        fakeCurl,
        '#!/usr/bin/env bash\nfor a in "$@"; do\n  if [ -z "$a" ]; then\n    echo "curl: blank argument where content is expected" >&2\n    exit 2\n  fi\ndone\nif [ -n "${FAKE_TAG:-}" ]; then\n  echo "{\\"tag_name\\":\\"$FAKE_TAG\\"}"\nfi\n',
        'utf8',
      )
      chmodSync(fakeCurl, 0o755)

      const fakeDsh = join(binDir, 'dsh')
      writeFileSync(fakeDsh, '#!/usr/bin/env bash\necho "MOCK_DSH_INSTALL $*"\n', 'utf8')
      chmodSync(fakeDsh, 0o755)

      const pkgPath = join(profDir, 'package.json')
      const origPkg = JSON.stringify({ dependencies: { '@dsh-security/legacy-bundle': '0.1.0' } }, null, 2) + '\n'
      writeFileSync(pkgPath, origPkg, 'utf8')
      const markerPath = join(legacyDir, 'keep.txt')
      writeFileSync(markerPath, 'must survive --check', 'utf8')

      const runUpdate = (installed, fakeTag, args = []) => {
        writeFileSync(join(helmdPkgDir, 'package.json'), JSON.stringify({ version: installed }), 'utf8')
        const env = { ...process.env, DSH_HOME: dshHome, FAKE_TAG: fakeTag, PATH: `${binDir}:${process.env.PATH ?? ''}` }
        delete env.GH_TOKEN
        delete env.GITHUB_TOKEN
        return spawnSync('bash', [join(repoRoot, 'scripts', 'update.sh'), ...args], { encoding: 'utf8', env })
      }

      // 1. --check with GH_TOKEN unset: no blank curl arg + strictly read-only
      const checkRes = runUpdate('0.7.2', 'v9.9.9', ['--check'])
      assert.equal(checkRes.status, 0, checkRes.stderr || checkRes.stdout)
      assert.equal(readFileSync(pkgPath, 'utf8'), origPkg, '--check must not edit profile package.json')
      assert.equal(existsSync(markerPath), true, '--check must not delete legacy directories')

      // 2. Downgrade refusals: stable -> prerelease, prerelease -> older stable, rc.10 -> rc.2
      for (const [installed, tag] of [['0.8.0', 'v0.8.0-rc.1'], ['0.8.0-rc.1', 'v0.7.2'], ['0.8.0-rc.10', 'v0.8.0-rc.2']]) {
        const down = runUpdate(installed, tag)
        assert.equal(down.status, 1, `expected downgrade refusal for ${installed} -> ${tag}: ${down.stdout}`)
        assert.match(down.stdout, /refusing to downgrade/)
      }

      // 3. Prerelease upgrade 0.8.0-rc.1 -> 0.8.0 must proceed to install
      const up = runUpdate('0.8.0-rc.1', 'v0.8.0')
      assert.equal(up.status, 0, up.stderr || up.stdout)
      assert.match(up.stdout, /MOCK_DSH_INSTALL/)
      assert.match(up.stdout, /\[done\] helm-d -> 0\.8\.0/)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
} else {
  console.log('  SKIP update.sh --check POSIX test on win32')
}

await report.check('scripts/update.ps1 pipes JS via stdin (no `node -e`) and executes cleanly on Node', () => {
  const ps1 = readFileSync(join(repoRoot, 'scripts', 'update.ps1'), 'utf8')
  assert.doesNotMatch(ps1, /&\s*node\s+-e\b/, 'update.ps1 must pipe JS via stdin (`| & node -`), never `& node -e`')
  assert.match(ps1, /\$strip\s*\|\s*&\s*node\s+-\s+\$pkgPath/)
  assert.match(ps1, /\$script\s*\|\s*&\s*node\s+-\s+\$a\s+\$b/)

  const cmpMatch = ps1.match(/\$script\s*=\s*@'\r?\n([\s\S]*?)\r?\n'@/)
  assert.ok(cmpMatch, 'Compare-Semver here-string not found in scripts/update.ps1')
  const cmpJs = cmpMatch[1]
  const runCmp = (a, b) => {
    const r = spawnSync(process.execPath, ['-', a, b], { input: cmpJs, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr || r.stdout)
    return r.stdout.trim()
  }
  assert.equal(runCmp('0.8.0', '0.8.0-rc.1'), '1')
  assert.equal(runCmp('0.8.0-rc.1', '0.8.0'), '-1')
  assert.equal(runCmp('0.8.0-rc.1', '0.7.2'), '1')
  assert.equal(runCmp('0.7.2', '0.8.0-rc.1'), '-1')
  assert.equal(runCmp('0.8.0-rc.10', '0.8.0-rc.2'), '1')
  assert.equal(runCmp('0.7.2', '0.7.2'), '0')
  assert.equal(runCmp('not-semver', '0.7.2'), 'invalid')

  const stripMatch = ps1.match(/\$strip\s*=\s*@'\r?\n([\s\S]*?)\r?\n'@/)
  assert.ok(stripMatch, 'Remove-LegacyBundles here-string not found in scripts/update.ps1')
  const tmp = mkdtempSync(join(tmpdir(), 'helmd-ps1-strip-'))
  try {
    const pkgPath = join(tmp, 'package.json')
    writeFileSync(pkgPath, JSON.stringify({
      dependencies: { '@dsh-security/old': '0.1.0', '@adwmc/helm-d': '0.7.2' },
    }), 'utf8')
    const r = spawnSync(process.execPath, ['-', pkgPath], { input: stripMatch[1], encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr || r.stdout)
    assert.equal(r.stdout.trim(), 'deps-stripped')
    const updated = JSON.parse(readFileSync(pkgPath, 'utf8'))
    assert.deepEqual(updated.dependencies, { '@adwmc/helm-d': '0.7.2' })
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

report.finish()
