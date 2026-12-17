// Subject: the 5-tool Case lifecycle contract (begin_case, case_status,
// save_evidence, record_finding, end_case) wired through dist/index.js:
// sample hashing, disk resume/binding, structured end_case outcomes, report.md
// generation, and session unbinding.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir, pluginEntry } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const entry = pluginEntry()
if (entry === null) skip('case-close', 'need packages/helmd/dist (run pnpm build)')

const home = mkdtempSync(join(tmpdir(), 'helmd-case-close-'))
const savedEnv = {
  DSH_HOME: process.env.DSH_HOME,
  HELMD_CASES_DIR: process.env.HELMD_CASES_DIR,
}
process.env.DSH_HOME = join(home, 'dsh')
process.env.HELMD_CASES_DIR = home
const report = createReporter('case-close')

const tools = []
const ctx = new Proxy({}, {
  get(target, prop) {
    if (prop === 'tools') {
      target.tools ??= { register: (def) => { if (def?.name) tools.push(def) } }
      return target.tools
    }
    if (prop === 'on') return () => () => {}
    if (prop === 'get') return () => undefined
    if (typeof prop === 'string') return target[prop]
    return undefined
  },
  set() { return true },
})

const { apply } = await import(pathToFileURL(entry).href)
apply(ctx)
const T = Object.fromEntries(tools.map((def) => [def.name, def]))
const agent = { agent: { id: 'check-session' } }

try {
  await report.check('begin_case creates workspace, hashes samples, and binds session', async () => {
    const sample = join(home, 'sample.bin')
    writeFileSync(sample, 'MZ\x00\x01\x02 sample payload')
    const opened = await T.begin_case.execute({ goal: 'Analyze binary sample', samples: [sample], scope: ['sample.bin'] }, agent)
    assert.match(opened, /Case opened:/)
    assert.match(opened, /Samples hashed: sample\.bin/)

    const casesDir = join(home, 'helmd-cases')
    const names = readdirSync(casesDir)
    assert.equal(names.length, 1)
    const caseDir = join(casesDir, names[0])
    assert.equal(existsSync(join(caseDir, 'CASE.md')), true)
    assert.equal(existsSync(join(caseDir, 'case.json')), true)
    assert.match(readFileSync(join(caseDir, 'CASE.md'), 'utf8'), /status: open/)
  })

  await report.check('case_status inspects active case and resumes named cases from disk', async () => {
    const status = await T.case_status.execute({}, agent)
    assert.match(status, /Case: /)
    assert.match(status, /Evidence \(1\):/)
    assert.match(status, /Scope: sample\.bin/)

    const caseName = readdirSync(join(home, 'helmd-cases'))[0]
    const otherAgent = { agent: { id: 'other-session' } }
    const unbound = await T.case_status.execute({}, otherAgent)
    assert.match(unbound, /No active case bound/)
    assert.match(unbound, new RegExp(caseName))

    const resumed = await T.case_status.execute({ name: caseName }, otherAgent)
    assert.match(resumed, new RegExp(`Case: ${caseName}`))
  })

  await report.check('end_case supports all 4 structured outcomes, writes report.md, and rejects invalid outcomes', async () => {
    const outcomes = ['completed', 'inconclusive', 'blocked', 'budget_exhausted']
    for (const outcome of outcomes) {
      const sess = { agent: { id: `sess-${outcome}` } }
      await T.begin_case.execute({ goal: `case for ${outcome}`, name: `case-${outcome}` }, sess)
      await T.save_evidence.execute({ label: 'probe', content: `output for ${outcome}`, cmd: 'echo ok' }, sess)

      // Invalid outcome must be rejected while leaving the case open.
      const rejected = await T.end_case.execute({ summary: 'bad outcome test', outcome: 'bogus' }, sess)
      assert.match(rejected, /REJECTED/)

      const closed = await T.end_case.execute({ summary: `finished as ${outcome}`, outcome }, sess)
      assert.match(closed, new RegExp(`Case closed: .*\\[${outcome}\\]`))

      const caseDir = readdirSync(join(home, 'helmd-cases'))
        .map((n) => join(home, 'helmd-cases', n))
        .find((p) => p.endsWith(`case-${outcome}`))
      assert.ok(caseDir, `expected directory for ${outcome}`)
      assert.match(readFileSync(join(caseDir, 'CASE.md'), 'utf8'), new RegExp(`status: ${outcome}`))
      assert.equal(JSON.parse(readFileSync(join(caseDir, 'case.json'), 'utf8')).status, outcome)
      assert.equal(existsSync(join(caseDir, 'report.md')), true, 'end_case must write report.md')

      // After close, session is unbound.
      const after = await T.case_status.execute({}, sess)
      assert.match(after, /No active case bound/)
    }
  })

  await report.check('concurrent createCase calls reserve distinct dirs with zero clobbering', async () => {
    const { createCase } = await import(pathToFileURL(join(distDir, 'case.js')).href)
    const metas = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        createCase({ goal: `concurrent goal ${i}`, name: 'race-slug', root: home }),
      ),
    )
    const dirs = new Set(metas.map((m) => m.dir))
    assert.equal(dirs.size, 5, 'all 5 concurrent cases must receive distinct directories')
    for (let i = 0; i < metas.length; i++) {
      const disk = JSON.parse(readFileSync(join(metas[i].dir, 'case.json'), 'utf8'))
      assert.equal(disk.goal, `concurrent goal ${i}`, 'each case directory must preserve its own metadata')
    }
  })

  await report.check('begin_case with colliding sample basenames archives both intact with unique names', async () => {
    const dirA = join(home, 'src-a')
    const dirB = join(home, 'src-b')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })
    const fileA = join(dirA, 'sample.exe')
    const fileB = join(dirB, 'sample.exe')
    writeFileSync(fileA, 'PAYLOAD_ALPHA_1111', 'utf8')
    writeFileSync(fileB, 'PAYLOAD_BETA_2222', 'utf8')
    const shaA = createHash('sha256').update('PAYLOAD_ALPHA_1111').digest('hex')
    const shaB = createHash('sha256').update('PAYLOAD_BETA_2222').digest('hex')

    const sess = { agent: { id: 'sess-collide' } }
    const out = await T.begin_case.execute({ goal: 'colliding samples', name: 'collide-case', samples: [fileA, fileB] }, sess)
    assert.match(out, /Case opened:/)
    const caseDir = readdirSync(join(home, 'helmd-cases'))
      .map((n) => join(home, 'helmd-cases', n))
      .find((p) => p.endsWith('collide-case'))
    assert.ok(caseDir)
    const archived = readdirSync(join(caseDir, 'sample')).sort()
    assert.deepEqual(archived, ['sample-2.exe', 'sample.exe'])
    assert.equal(readFileSync(join(caseDir, 'sample', 'sample.exe'), 'utf8'), 'PAYLOAD_ALPHA_1111')
    assert.equal(readFileSync(join(caseDir, 'sample', 'sample-2.exe'), 'utf8'), 'PAYLOAD_BETA_2222')
    const meta = JSON.parse(readFileSync(join(caseDir, 'case.json'), 'utf8'))
    assert.deepEqual(meta.samples, [
      { name: 'sample.exe', sha256: shaA },
      { name: 'sample-2.exe', sha256: shaB },
    ])
  })

  await report.check('DSH 0.3.x workingDirectory projection takes precedence over missing/stale session.header.cwd', async () => {
    const dynamicWs = join(home, 'dynamic-workspace')
    const fallbackWs = join(home, 'fallback-workspace')
    mkdirSync(dynamicWs, { recursive: true })
    mkdirSync(fallbackWs, { recursive: true })
    const localArtifact = join(dynamicWs, 'trace.log')
    writeFileSync(localArtifact, 'frida hook output line 1\n', 'utf8')

    let activeDir = dynamicWs
    let shouldThrow = false
    const wdTools = []
    const wdCtx = new Proxy({}, {
      get(target, prop) {
        if (prop === 'tools') {
          target.tools ??= { register: (def) => { if (def?.name) wdTools.push(def) } }
          return target.tools
        }
        if (prop === 'on') return () => () => {}
        if (prop === 'get') {
          return (name) => name === 'workingDirectory'
            ? {
                get() {
                  if (shouldThrow) throw new Error('untracked mock session')
                  return activeDir
                },
              }
            : undefined
        }
        if (typeof prop === 'string') return target[prop]
        return undefined
      },
      set() { return true },
    })

    apply(wdCtx)
    const WT = Object.fromEntries(wdTools.map((def) => [def.name, def]))

    // Blank DSH 0.3.0-rc.3 session: session.header.cwd is undefined, workingDirectory supplies activeDir.
    const blankSession = { agent: { id: 'sess-wd-proj', session: { id: 'sess-wd-proj', header: {} } } }
    const opened = await WT.begin_case.execute({ goal: 'dynamic wd case', name: 'wd-proj-case' }, blankSession)
    assert.match(opened, /Case opened:/)
    assert.ok(opened.includes(join(dynamicWs, 'helmd-cases')), `expected case under dynamicWs, got: ${opened}`)

    // save_evidence(file=...) resolves relative to the dynamic workspace, not process.cwd().
    const ev = await WT.save_evidence.execute({ label: 'trace', file: 'trace.log', cmd: 'frida' }, blankSession)
    assert.match(ev, /\[evidence: E-001 saved/)

    // Closing unbinds; when workingDirectory.get() throws, falls back to session.header.cwd cleanly.
    await WT.end_case.execute({ summary: 'done', outcome: 'completed' }, blankSession)
    shouldThrow = true
    const fallbackSession = { agent: { id: 'sess-wd-fallback', session: { id: 'sess-wd-fallback', header: { cwd: fallbackWs } } } }
    const openedFallback = await WT.begin_case.execute({ goal: 'fallback wd case', name: 'wd-fallback-case' }, fallbackSession)
    assert.ok(openedFallback.includes(join(fallbackWs, 'helmd-cases')), `expected fallbackWs, got: ${openedFallback}`)
    await WT.end_case.execute({ summary: 'done', outcome: 'completed' }, fallbackSession)
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
