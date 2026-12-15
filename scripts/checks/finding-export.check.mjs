// Subject: deterministic Markdown report and SARIF 2.1.0 case exports
// (renderCaseReport, renderCaseSarif): ordering by severity, level mapping,
// false_positive handling, and Evidence Index projection.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const entry = join(distDir, 'case.js')
if (!existsSync(entry)) skip('finding-export', 'need packages/helmd/dist (run pnpm build)')

const home = mkdtempSync(join(tmpdir(), 'helmd-export-'))
const savedEnv = { DSH_HOME: process.env.DSH_HOME, HELMD_CASES_DIR: process.env.HELMD_CASES_DIR }
process.env.DSH_HOME = join(home, 'dsh')
process.env.HELMD_CASES_DIR = home
const caseApi = await import(pathToFileURL(entry).href)
const report = createReporter('finding-export')

try {
  const meta = await caseApi.createCase({ goal: 'Export test', name: 'export-case', scope: ['app.test'], root: home })
  const e1 = await caseApi.saveEvidence(meta.dir, 'http-trace', 'HTTP/1.1 200 OK\nsecret', 'trace', { cmd: 'curl https://app.test' })

  await caseApi.upsertFinding(meta.dir, {
    title: 'Low noise finding',
    severity: 'low',
    detail: 'False positive note',
    evidenceIds: [e1.id],
    reproCmd: 'curl https://app.test/fp',
    target: '/fp',
    status: 'false_positive',
  })
  await caseApi.upsertFinding(meta.dir, {
    title: 'Medium XSS',
    severity: 'medium',
    detail: 'Reflected XSS',
    evidenceIds: [e1.id],
    reproCmd: 'curl https://app.test/xss',
    target: '/xss',
    status: 'candidate',
  })
  await caseApi.upsertFinding(meta.dir, {
    title: 'Critical RCE',
    severity: 'critical',
    detail: 'Command injection',
    evidenceIds: [e1.id],
    reproCmd: 'curl https://app.test/rce',
    target: '/rce',
    status: 'verified',
  })

  await report.check('SARIF 2.1.0 export is deterministic, severity-ordered, and excludes false_positive', async () => {
    const one = await caseApi.renderCaseSarif(meta.dir)
    const two = await caseApi.renderCaseSarif(meta.dir)
    assert.deepEqual(one, two)
    assert.equal(one.version, '2.1.0')
    const results = one.runs[0].results
    assert.equal(results.length, 2, 'false_positive must be excluded from SARIF results')
    assert.equal(results[0].properties.severity, 'critical')
    assert.equal(results[0].level, 'error')
    assert.deepEqual(results[0].properties.evidenceIds, ['E-001'])
    assert.equal(results[1].properties.severity, 'medium')
    assert.equal(results[1].level, 'warning')
  })

  await report.check('Markdown report is deterministic, separates False Positives, and includes Evidence Index', async () => {
    const md1 = await caseApi.renderCaseReport(meta.dir)
    const md2 = await caseApi.renderCaseReport(meta.dir)
    assert.equal(md1, md2)
    assert.match(md1, /# .+ — Security Analysis Report/)
    assert.match(md1, /## Findings/)
    assert.match(md1, /Critical RCE/)
    assert.match(md1, /## False Positives/)
    assert.match(md1, /Low noise finding/)
    assert.match(md1, /## Evidence Index/)
    assert.match(md1, /\| E-001 \| http-trace \|/)
    assert.ok(md1.indexOf('Critical RCE') < md1.indexOf('Medium XSS'), 'critical findings appear before medium')
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
