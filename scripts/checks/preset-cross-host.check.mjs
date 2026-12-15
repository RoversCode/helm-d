// Subject: preset generation and read-only health verification across EVERY
// host standard fixture in dsh-host-manifest.json.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { distDir, distReady, repoRoot } from './artifacts.mjs'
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

  await report.check('symmetric tool-document / tool-office generation guards both rows from either source', () => {
    const v023a1 = manifest.hosts.find((h) => h.version === '0.2.3-alpha.1')
    const v030rc2 = manifest.hosts.find((h) => h.version === '0.3.0-rc.2')
    for (const text of [generated.get(v023a1.standard.sha256), generated.get(v030rc2.standard.sha256)]) {
      assert.match(text, /- id: tool-document\n\s+name: '@deepseek-ai\/dsh-tool-document'\n\s+disabled: !!js /)
      assert.match(text, /- id: tool-office\n\s+name: '@deepseek-ai\/dsh-tool-office'\n\s+disabled: !!js /)
      assert.match(text, /- id: tool-cordis\n\s+name: '@deepseek-ai\/dsh-tool-cordis'\n\s+disabled: !!js /)
      assert.match(text, /- id: tool-schedule\n\s+name: '@deepseek-ai\/dsh-tool-schedule'\n\s+disabled: !!js /)
      assert.match(text, /- id: time-context\n\s+name: '@deepseek-ai\/dsh-time-context'\n\s+disabled: !!js /)
    }
  })

  await report.check('shipped preset.generated.patch.yml !!js guards evaluate accurately in real cordis-plugin-loader across 0.2.0 / 0.2.3-alpha.2 / 0.3.0-rc.2 hosts', async () => {
    const pkgReq = createRequire(join(repoRoot, 'packages', 'helmd', 'package.json'))
    const cordisPath = pkgReq.resolve('@deepseek-ai/cordis')
    const cordisReq = createRequire(cordisPath)
    const { Context } = await import(pathToFileURL(cordisPath).href)
    const loaderMod = await import(pathToFileURL(cordisReq.resolve('@deepseek-ai/cordis-plugin-loader')).href)
    const includePath = cordisReq.resolve('@deepseek-ai/cordis-plugin-include')
    const includeMod = await import(pathToFileURL(includePath).href)
    const yaml = createRequire(includePath)('js-yaml')

    const shipped = readFileSync(join(repoRoot, 'packages', 'helmd', 'preset.generated.patch.yml'), 'utf8')
    const patchList = yaml.load(shipped, { schema: includeMod.entryListSchema })
    const presetRow = patchList[0].insert[0]
    assert.equal(presetRow.id, 'preset-helmd')
    const GUARDED_IDS = ['time-context', 'tool-schedule', 'tool-cordis', 'tool-document', 'tool-office']
    const guardedRows = presetRow.config.plugins.filter((row) => GUARDED_IDS.includes(row.id))
    assert.deepEqual(guardedRows.map((r) => r.id).sort(), [...GUARDED_IDS].sort())

    const writeStubPkg = (baseDir, pkgName) => {
      const dir = join(baseDir, 'node_modules', ...pkgName.split('/'))
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: pkgName, type: 'module', main: 'index.js' }))
      writeFileSync(join(dir, 'index.js'), 'export function apply() {}\n')
      return dir
    }

    const evaluateInLoader = async (treeDir, pluginPackages = null) => {
      writeFileSync(join(treeDir, 'package.json'), JSON.stringify({ name: 'mock-host', type: 'module' }))
      const ctx = new Context()
      if (pluginPackages !== null) ctx.provide('pluginPackages', pluginPackages)
      const baseUrl = pathToFileURL(join(treeDir, 'cordis.yml')).href
      const loader = new loaderMod.Loader(ctx, { baseUrl })
      const results = {}
      for (const row of guardedRows) {
        const entry = new loaderMod.Entry(loader)
        entry.parent = loader.root
        entry.options = structuredClone(row)
        results[row.id] = entry.disabled
      }
      return results
    }

    // (a) 0.3.0-rc.2 hoisted layout: has time-context, tool-schedule, tool-cordis, tool-document; NO tool-office
    const dir030 = join(home, 'host-030-rc2')
    mkdirSync(dir030, { recursive: true })
    for (const p of ['@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-schedule', '@deepseek-ai/dsh-tool-cordis', '@deepseek-ai/dsh-tool-document']) {
      writeStubPkg(dir030, p)
    }
    assert.deepEqual(await evaluateInLoader(dir030), {
      'time-context': false,
      'tool-schedule': false,
      'tool-cordis': false,
      'tool-document': false,
      'tool-office': true,
    })

    // (b) 0.2.3-alpha.2 nested layout: dsh -> dsh-web-app -> tool-office + cordis/schedule/time-context; NO tool-document
    const dir023 = join(home, 'host-023-alpha2')
    mkdirSync(dir023, { recursive: true })
    const dshDir = writeStubPkg(dir023, '@deepseek-ai/dsh')
    const webAppDir = writeStubPkg(dshDir, '@deepseek-ai/dsh-web-app')
    for (const p of ['@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-schedule', '@deepseek-ai/dsh-tool-cordis', '@deepseek-ai/dsh-tool-office']) {
      writeStubPkg(webAppDir, p)
    }
    assert.deepEqual(await evaluateInLoader(dir023), {
      'time-context': false,
      'tool-schedule': false,
      'tool-cordis': false,
      'tool-document': true,
      'tool-office': false,
    })

    // (c) 0.2.0-rc.1 minimal layout: NONE of the 5 packages exist
    const dir020 = join(home, 'host-020-rc1')
    mkdirSync(dir020, { recursive: true })
    assert.deepEqual(await evaluateInLoader(dir020), {
      'time-context': true,
      'tool-schedule': true,
      'tool-cordis': true,
      'tool-document': true,
      'tool-office': true,
    })

    // (d) Live profile runtime interception (pluginPackages.resolution present): authoritative even if stray package exists on disk
    const dirProfile = join(home, 'host-profile-intercept')
    mkdirSync(dirProfile, { recursive: true })
    writeStubPkg(dirProfile, '@deepseek-ai/dsh-tool-office') // stray unrelated package on disk
    const available = new Set(['@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-schedule', '@deepseek-ai/dsh-tool-cordis', '@deepseek-ai/dsh-tool-document'])
    assert.deepEqual(await evaluateInLoader(dirProfile, {
      resolution: {},
      packageOf: (spec) => (available.has(spec) ? { name: spec } : undefined),
    }), {
      'time-context': false,
      'tool-schedule': false,
      'tool-cordis': false,
      'tool-document': false,
      'tool-office': true,
    })
  })
} finally {
  for (const key of ['DSH_HOST_STANDARD_YML', 'DSH_HOST_VERSION', 'HELMD_PRESET_PATCH']) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
