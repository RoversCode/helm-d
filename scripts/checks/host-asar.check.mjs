// Subject: zero-dependency Electron app.asar reader & read-only preset health
// detection (dist/health.js): reads committed desktop-app.asar, returns null on
// unreadable/truncated archives, reads unpacked entries, reports HOST_UPGRADED
// without mutating disk files, and self-anchors process.execPath.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { distDir, distReady } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

if (!distReady()) skip('host-asar', 'need packages/helmd/dist (run pnpm build)')

const report = createReporter('host-asar')
const here = dirname(fileURLToPath(import.meta.url))
const fixtures = join(here, 'fixtures')
const manifest = JSON.parse(readFileSync(join(fixtures, 'dsh-host-manifest.json'), 'utf8'))
const { readAsarEntry, evaluatePresetHealth } = await import(pathToFileURL(join(distDir, 'health.js')).href)

const archive = join(fixtures, 'desktop-app.asar')
const ENTRY = 'dsh/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml'
const oldest = manifest.hosts[0]
const newest = manifest.hosts.find((host) => host.version === '0.2.2-rc.5')
assert.ok(newest, 'the captured desktop version must remain in the manifest')

await report.check('the committed desktop archive yields the newest host standard', () => {
  const text = readAsarEntry(archive, ENTRY)
  assert.ok(text !== null, 'the fixture archive must carry the host standard')
  const norm = (t) => t.replace(/\r\n/g, '\n')
  const expected = readFileSync(join(fixtures, newest.standard.fixture), 'utf8')
  assert.equal(norm(text), norm(expected), 'archive content must match the manifest standard')
  assert.equal(createHash('sha256').update(norm(text), 'utf8').digest('hex'), newest.standard.sha256)
})

await report.check('wrong-shape, foreign and truncated archives read as null', () => {
  assert.equal(readAsarEntry(archive, 'dsh/nope.yml'), null, 'a missing entry is null')
  assert.equal(readAsarEntry(join(fixtures, 'host-standard.patch.yml'), ENTRY), null, 'a yaml file is not an archive')
  const home = mkdtempSync(join(tmpdir(), 'helmd-asar-'))
  try {
    const cut = join(home, 'cut.asar')
    writeFileSync(cut, readFileSync(archive).slice(0, 40), 'utf8')
    assert.equal(readAsarEntry(cut, ENTRY), null, 'a truncated header is null')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

await report.check('an unpacked entry is read from the app.asar.unpacked sibling', () => {
  const home = mkdtempSync(join(tmpdir(), 'helmd-asar-'))
  try {
    const json = JSON.stringify({ files: { 'a.txt': { size: 5, offset: '0', unpacked: true } } })
    const frame = Buffer.from([4, 0, 0, 0, 0x8c, 1, 0, 0, 0x88, 1, 0, 0, 0x82, 1, 0, 0])
    const arc = join(home, 'x.asar')
    writeFileSync(arc, Buffer.concat([frame, Buffer.from(json)]))
    mkdirSync(join(home, 'x.asar.unpacked'), { recursive: true })
    writeFileSync(join(home, 'x.asar.unpacked', 'a.txt'), 'hello', 'utf8')
    assert.equal(readAsarEntry(arc, 'a.txt'), 'hello')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

const home = mkdtempSync(join(tmpdir(), 'helmd-asar-'))
const saved = { ...process.env }
try {
  const patchPath = join(home, 'preset.generated.patch.yml')
  execFileSync(process.execPath, [join(here, '..', 'gen-preset.mjs'), '--out', join(home, 'old')], {
    encoding: 'utf8',
    env: { ...process.env, DSH_HOST_STANDARD_YML: join(fixtures, oldest.standard.fixture) },
  })
  const oldContent = readFileSync(join(home, 'old', 'preset.generated.patch.yml'), 'utf8')
  writeFileSync(patchPath, oldContent, 'utf8')

  process.env.DSH_DESKTOP_APP_ASAR = archive
  delete process.env.DSH_HOST_STANDARD_YML
  process.env.HELMD_PRESET_PATCH = patchPath

  await report.check('a pinned desktop archive detects HOST_UPGRADED read-only without mutating disk', () => {
    const verdict = evaluatePresetHealth()
    assert.equal(verdict.hostPath, `${archive}!${ENTRY}`, 'the located host must display as archive!entry')
    assert.equal(verdict.hostFingerprint, newest.standard.sha256.slice(0, 12))
    assert.equal(verdict.status, 'HOST_UPGRADED')
    assert.equal(verdict.needsRestart, true)
    assert.equal(readFileSync(patchPath, 'utf8'), oldContent, 'evaluatePresetHealth must never mutate node_modules/disk')
  })

  await report.check('the running executable anchors its own resources/app.asar', () => {
    const anchor = join(home, 'anchor')
    const resources = join(anchor, 'resources')
    mkdirSync(resources, { recursive: true })
    copyFileSync(archive, join(resources, 'app.asar'))
    const presetProbe = join(anchor, 'preset.patch.yml')
    // Generate a patch matching the archive's captured standard (0.2.2-rc.5) so
    // self-anchoring verifies OK even as the shipped preset advances to newer hosts.
    execFileSync(process.execPath, [join(here, '..', 'gen-preset.mjs'), '--out', presetProbe], {
      encoding: 'utf8',
      env: { ...process.env, DSH_HOST_STANDARD_YML: join(fixtures, newest.standard.fixture) },
    })
    const probe = join(anchor, 'probe.mjs')
    writeFileSync(probe, [
      "import { pathToFileURL } from 'node:url'",
      `Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(join(anchor, 'DeepSeek Harness.exe'))} })`,
      `const health = await import(pathToFileURL(${JSON.stringify(join(distDir, 'health.js'))}).href)`,
      'const verdict = health.evaluatePresetHealth()',
      'process.stdout.write(JSON.stringify({ status: verdict.status, hostPath: verdict.hostPath }))',
      '',
    ].join('\n'), 'utf8')
    const stdout = execFileSync(process.execPath, [probe], {
      encoding: 'utf8',
      env: { ...process.env, PATH: '', DSH_DESKTOP_APP_ASAR: '', DSH_HOST_STANDARD_YML: '', HELMD_PRESET_PATCH: presetProbe },
    })
    const parsed = JSON.parse(stdout)
    assert.equal(parsed.hostPath, `${join(resources, 'app.asar')}!${ENTRY}`,
      'process.execPath must anchor <exe dir>/resources/app.asar')
    assert.equal(parsed.status, 'OK', 'a matching preset must report OK against the self-anchored host')
  })
} finally {
  for (const key of ['DSH_DESKTOP_APP_ASAR', 'DSH_HOST_STANDARD_YML', 'HELMD_PRESET_PATCH']) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
