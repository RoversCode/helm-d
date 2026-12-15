// Subject: read-only preset health status states (dist/health.js).
// Runs offline against the committed host-standard fixture (no global dsh required):
// verifies NOT_GENERATED, LEGACY_PRESET, HOST_UPGRADED, and OK without ever
// mutating files on disk.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { distDir, distReady } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

if (!distReady()) skip('preset-heal', 'need packages/helmd/dist (run pnpm build)')

const here = dirname(fileURLToPath(import.meta.url))
const fixtureHost = join(here, 'fixtures', 'host-standard.patch.yml')
const { evaluatePresetHealth } = await import(pathToFileURL(join(distDir, 'health.js')).href)
const report = createReporter('preset-heal')

const home = mkdtempSync(join(tmpdir(), 'helmd-preset-health-'))
const patchPath = join(home, 'preset.generated.patch.yml')
const saved = { ...process.env }
process.env.DSH_HOST_STANDARD_YML = fixtureHost
process.env.HELMD_PRESET_PATCH = patchPath

try {
  await report.check('missing preset patch reports NOT_GENERATED', () => {
    const verdict = evaluatePresetHealth()
    assert.equal(verdict.status, 'NOT_GENERATED')
    assert.equal(verdict.needsRestart, true)
  })

  await report.check('header-less preset patch reports LEGACY_PRESET and stays untouched', () => {
    const headerless = '# hand-written patch without fingerprint\n- id: persona\n'
    writeFileSync(patchPath, headerless, 'utf8')
    const verdict = evaluatePresetHealth()
    assert.equal(verdict.status, 'LEGACY_PRESET')
    assert.equal(verdict.needsRestart, true)
    assert.equal(readFileSync(patchPath, 'utf8'), headerless)
  })

  await report.check('mismatched host fingerprint reports HOST_UPGRADED and stays untouched', () => {
    const stale = `# gen-preset: host=${'f'.repeat(64)}\n\n- id: persona\n`
    writeFileSync(patchPath, stale, 'utf8')
    const verdict = evaluatePresetHealth()
    assert.equal(verdict.status, 'HOST_UPGRADED')
    assert.equal(verdict.needsRestart, true)
    assert.equal(readFileSync(patchPath, 'utf8'), stale)
  })

  await report.check('freshly generated preset patch reports OK with needsRestart=false', () => {
    unlinkSync(patchPath)
    execFileSync(process.execPath, [join(here, '..', 'gen-preset.mjs'), '--out', patchPath], {
      encoding: 'utf8',
      env: process.env,
    })
    const verdict = evaluatePresetHealth()
    assert.equal(verdict.status, 'OK', verdict.detail)
    assert.equal(verdict.needsRestart, false)
  })
} finally {
  for (const k of ['DSH_HOST_STANDARD_YML', 'HELMD_PRESET_PATCH']) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
