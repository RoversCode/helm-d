// Subject: preset generation and read-only health verification across EVERY
// host standard fixture in dsh-host-manifest.json.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { distDir, distReady } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

if (!distReady()) skip('preset-cross-host', 'need packages/helmd/dist (run pnpm build)')

const report = createReporter('preset-cross-host')
const here = dirname(fileURLToPath(import.meta.url))
const fixtures = join(here, 'fixtures')
const manifest = JSON.parse(readFileSync(join(fixtures, 'dsh-host-manifest.json'), 'utf8'))

const bySha = new Map()
for (const host of manifest.hosts) {
  if (!bySha.has(host.standard.sha256)) {
    bySha.set(host.standard.sha256, { sha256: host.standard.sha256, fixture: host.standard.fixture, hosts: [host.version] })
  } else {
    bySha.get(host.standard.sha256).hosts.push(host.version)
  }
}
const standards = [...bySha.values()]
assert.ok(standards.length > 1, 'the interval must span more than one host generation')

const home = mkdtempSync(join(tmpdir(), 'helmd-cross-host-'))
const saved = { ...process.env }
const { evaluatePresetHealth } = await import(pathToFileURL(join(distDir, 'health.js')).href)

const generate = (std) => {
  const out = join(home, std.sha256.slice(0, 12))
  process.env.DSH_HOST_STANDARD_YML = join(fixtures, std.fixture)
  process.env.DSH_HOST_VERSION = std.hosts[0]
  execFileSync(process.execPath, [join(here, '..', 'gen-preset.mjs'), '--out', out], {
    encoding: 'utf8',
    env: process.env,
  })
  return readFileSync(join(out, 'preset.generated.patch.yml'), 'utf8')
}

try {
  const generated = new Map()
  const patchPath = join(home, 'deployed.preset.generated.patch.yml')
  process.env.HELMD_PRESET_PATCH = patchPath

  for (const std of standards) {
    const text = generate(std)
    generated.set(std.sha256, text)

    await report.check(`generated preset for ${std.hosts[0]}… has valid shape and reads OK`, () => {
      assert.match(text, new RegExp(`^# gen-preset: host=${std.sha256}`))
      assert.equal((text.match(/@adwmc\/helm-d/g) ?? []).length, 1, 'helmd must be declared exactly once')
      assert.match(text, /name: '@adwmc\/helm-d\/agent'/)
      assert.match(text, /^ {14}prefix: ""$/m)
      assert.doesNotMatch(text, /agent-team/, 'team rows must not appear')

      writeFileSync(patchPath, text, 'utf8')
      process.env.DSH_HOST_STANDARD_YML = join(fixtures, std.fixture)
      const verdict = evaluatePresetHealth()
      assert.equal(verdict.status, 'OK', `${std.fixture}: ${verdict.detail}`)
      assert.equal(verdict.needsRestart, false)
    })
  }

  await report.check('foreign-host presets are detected as HOST_UPGRADED read-only without mutating disk', () => {
    for (let i = 0; i < standards.length; i++) {
      const target = standards[i]
      const foreign = standards[(i + 1) % standards.length]
      const foreignText = generated.get(foreign.sha256)
      writeFileSync(patchPath, foreignText, 'utf8')
      process.env.DSH_HOST_STANDARD_YML = join(fixtures, target.fixture)
      const verdict = evaluatePresetHealth()
      assert.equal(verdict.status, 'HOST_UPGRADED', `${foreign.hosts[0]} vs ${target.hosts[0]}: ${verdict.detail}`)
      assert.equal(verdict.needsRestart, true)
      assert.equal(readFileSync(patchPath, 'utf8'), foreignText, 'read-only health check must not rewrite patch')
    }
  })
} finally {
  for (const key of ['DSH_HOST_STANDARD_YML', 'DSH_HOST_VERSION', 'HELMD_PRESET_PATCH']) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
