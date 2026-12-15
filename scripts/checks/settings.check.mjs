// Subject: operator settings store (dist/settings.js) + P0 boot persistence fix.
//   - Defaults, atomic merge/persist, fallback on invalid values
//   - P0: saveSettings() MUST throw on write failure (no silent empty catch)
//   - P0: health.ts apply() boot MUST NOT overwrite existing settings.json
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const settingsEntry = join(distDir, 'settings.js')
const healthEntry = join(distDir, 'health.js')
if (!existsSync(settingsEntry) || !existsSync(healthEntry)) skip('settings', 'need packages/helmd/dist (run pnpm build)')

const home = mkdtempSync(join(tmpdir(), 'helmd-settings-'))
const savedEnv = { DSH_HOME: process.env.DSH_HOME, HELMD_PRESET_PATCH: process.env.HELMD_PRESET_PATCH }
process.env.DSH_HOME = home
const presetProbe = join(home, 'preset.generated.patch.yml')
writeFileSync(presetProbe, readFileSync(join(distDir, '..', 'preset.generated.patch.yml'), 'utf8'), 'utf8')
process.env.HELMD_PRESET_PATCH = presetProbe

const settings = await import(pathToFileURL(settingsEntry).href)
const health = await import(pathToFileURL(healthEntry).href)
const report = createReporter('settings')

try {
  await report.check('defaults are returned when no settings file exists', () => {
    assert.equal(existsSync(settings.settingsPath()), false)
    const s = settings.loadSettings()
    assert.deepEqual(s, { intercept: { enabled: true } })
  })

  await report.check('saveSettings atomically persists and normalizes invalid patch values to defaults', () => {
    const disabled = settings.saveSettings({ intercept: { enabled: false } })
    assert.equal(disabled.intercept.enabled, false)
    assert.equal(JSON.parse(readFileSync(settings.settingsPath(), 'utf8')).intercept.enabled, false)

    // Invalid types normalize safely to DEFAULT_SETTINGS instead of writing corrupt types.
    const fallback = settings.saveSettings({ intercept: { enabled: 'not-a-bool' } })
    assert.equal(fallback.intercept.enabled, settings.DEFAULT_SETTINGS.intercept.enabled)
  })

  await report.check('health.ts boot does NOT overwrite existing settings.json', () => {
    settings.saveSettings({ intercept: { enabled: false } })
    const ctx = {
      inject(_deps, cb) { cb({ webServer: { register: () => () => {} }, on: () => {} }) },
    }
    health.apply(ctx)
    assert.equal(settings.loadSettings().intercept.enabled, false, 'boot must preserve operator settings')
    assert.equal(JSON.parse(readFileSync(settings.settingsPath(), 'utf8')).intercept.enabled, false)
  })

  await report.check('saveSettings throws on unwritable path instead of silently swallowing errors', () => {
    const blocker = join(home, 'file-not-dir')
    writeFileSync(blocker, 'block')
    process.env.DSH_HOME = blocker
    try {
      assert.throws(() => settings.saveSettings({ intercept: { enabled: true } }))
    } finally {
      process.env.DSH_HOME = home
    }
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
