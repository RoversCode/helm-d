// Subject: per-session case ownership across sessions and restarts, safe named
// recovery inside casesRoot, and the literal helm-d:case prompt section.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const caseEntry = join(distDir, 'case.js')
const contextEntry = join(distDir, 'case-context.js')
if (!existsSync(caseEntry) || !existsSync(contextEntry)) skip('case-session', 'need packages/helmd/dist (run pnpm build)')

const home = mkdtempSync(join(tmpdir(), 'helmd-case-session-'))
const savedEnv = { DSH_HOME: process.env.DSH_HOME, HELMD_CASES_DIR: process.env.HELMD_CASES_DIR }
process.env.DSH_HOME = home
process.env.HELMD_CASES_DIR = home

const {
  bindCase,
  bindCaseByName,
  createCase,
  getBoundCase,
  listCasesOnDisk,
  saveEvidence,
  summarizeCaseSync,
  unbindCase,
  upsertFinding,
} = await import(pathToFileURL(caseEntry).href)
const { CASE_SECTION, renderCaseContext, registerCaseContext } = await import(pathToFileURL(contextEntry).href)
const report = createReporter('case-session')

try {
  const meta = await createCase({
    goal: 'prove the case is session-bound',
    name: 'binding-test',
    scope: ['example.com'],
    root: home,
  })
  bindCase('sess-A', meta)
  const bindingFile = join(home, 'storages', 'helmd', 'sessions', createHash('sha256').update('sess-A').digest('hex') + '.json')

  await report.check('binding a case writes a session-keyed file and resolves for that session', () => {
    assert.ok(existsSync(bindingFile), 'binding file was not written')
    assert.equal(getBoundCase('sess-A')?.name, meta.name)
    assert.deepEqual(getBoundCase('sess-A')?.scope, ['example.com'])
  })

  await report.check('another session never sees the binding', () => {
    assert.equal(getBoundCase('sess-B'), undefined)
  })

  await report.check('named binding stays strictly inside casesRoot and rejects traversal', async () => {
    const listed = await listCasesOnDisk(home)
    assert.equal(listed.length, 1)
    assert.equal(listed[0].name, meta.name)

    const rebound = await bindCaseByName('sess-C', meta.name, home)
    assert.equal(rebound?.name, meta.name)
    assert.deepEqual(rebound?.scope, ['example.com'])
    unbindCase('sess-C')

    await assert.rejects(() => bindCaseByName('sess-C', '../' + meta.name, home), /out of scope/)
    await assert.rejects(() => bindCaseByName('sess-C', meta.dir, join(home, 'other-workspace')), /out of scope/)
    assert.equal(await bindCaseByName('sess-C', 'nonexistent-case-xyz', home), null)
  })

  await report.check('a fresh module (host restart) reloads the binding from disk', async () => {
    const fresh = await import(pathToFileURL(caseEntry).href + '?restart=' + Date.now())
    assert.equal(fresh.getBoundCase('sess-A')?.name, meta.name)
  })

  await report.check('the prompt section renders anti-drift dashboard, evidence/findings summary, and >4KB redirection guidance', async () => {
    const emptySummary = summarizeCaseSync(meta.dir)
    assert.deepEqual(emptySummary, { evidenceCount: 0, recentEvidence: [], findings: [] })
    assert.deepEqual(summarizeCaseSync(join(home, 'nonexistent-case-dir')), { evidenceCount: 0, recentEvidence: [], findings: [] })

    const emptyText = renderCaseContext(meta)
    assert.match(emptyText, new RegExp(`Active case: ${meta.name}`))
    assert.match(emptyText, /Goal: prove the case is session-bound/)
    assert.match(emptyText, /Evidence \(0\): none/)
    assert.match(emptyText, /Findings \(0\): none/)
    assert.match(emptyText, /Stay focused on Goal above/)
    assert.match(emptyText, />4KB.*\/evidence\/.*save_evidence\(file=\.\.\.\)/)
    assert.match(emptyText, /case_status\(\)/)
    assert.match(emptyText, /save_evidence\(\)/)
    assert.match(emptyText, /record_finding\(\)/)
    assert.match(emptyText, /end_case\(\)/)

    const ev1 = await saveEvidence(meta.dir, 'nmap-scan', 'PORT 8080/tcp open http', 'initial scan', { cmd: 'nmap -p 8080 example.com' })
    const ev2 = await saveEvidence(meta.dir, 'headers', 'HTTP/1.1 200 OK', 'headers dump')
    await upsertFinding(meta.dir, {
      title: 'Low noise info',
      severity: 'low',
      status: 'false_positive',
      detail: 'ruled out',
      evidenceIds: [ev1.id],
      reproCmd: 'curl -I http://example.com',
    })
    await upsertFinding(meta.dir, {
      title: 'SQLi on items endpoint',
      severity: 'high',
      status: 'verified',
      detail: 'confirmed boolean diff',
      evidenceIds: [ev2.id],
      reproCmd: 'curl http://example.com/items?id=1',
    })

    const populated = summarizeCaseSync(meta.dir)
    assert.equal(populated.evidenceCount, 2)
    assert.deepEqual(populated.recentEvidence.map((e) => e.id), [ev1.id, ev2.id])
    assert.equal(populated.findings.length, 2)
    assert.equal(populated.findings[0].severity, 'high', 'high severity active finding must sort ahead of false_positive')
    assert.equal(populated.findings[1].status, 'false_positive')

    const popText = renderCaseContext(meta)
    assert.match(popText, /Evidence \(2\): E-001\(nmap-scan\), E-002\(headers\)/)
    assert.match(popText, /Findings \(2\): F-002 \[high\/verified\] SQLi on items endpoint/)
  })

  await report.check('the assembly listener injects a literal section only for the bound session', async () => {
    let assemble
    const ctx = {
      on(name, handler) {
        if (name === 'system-prompt/assemble') assemble = handler
        return () => {}
      },
    }
    registerCaseContext(ctx)
    assert.equal(typeof assemble, 'function', 'case context did not register an assembly listener')
    const bound = await assemble({}, { agent: { id: 'sess-A' } }, async () => ({ sections: [] }))
    const sec = bound.sections.find((s) => s.name === CASE_SECTION)
    assert.ok(sec && sec.text.includes(meta.name))
    assert.equal(sec.interpolate, false)

    const other = await assemble({}, { agent: { id: 'sess-B' } }, async () => ({ sections: [] }))
    assert.equal(other.sections.find((s) => s.name === CASE_SECTION)?.text, '')
  })

  await report.check('closing/unbinding removes the persisted binding', () => {
    unbindCase('sess-A')
    assert.equal(getBoundCase('sess-A'), undefined)
    assert.equal(existsSync(bindingFile), false)
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
