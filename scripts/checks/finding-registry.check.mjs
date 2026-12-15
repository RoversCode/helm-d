// Subject: finding registry contracts (upsertFinding, updateFindingStatus,
// loadFindings, validateEvidenceIds):
//   - Requires cited evidence_ids to exist in evidence/
//   - Creates F-001 (default candidate) and updates in place when id is passed
//   - Allows verified status on protection/packer findings (P0 no-deadlock regression)
//   - Validates severity & status enums cleanly
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const entry = join(distDir, 'case.js')
if (!existsSync(entry)) skip('finding-registry', 'need packages/helmd/dist (run pnpm build)')

const home = mkdtempSync(join(tmpdir(), 'helmd-findings-'))
const savedEnv = { DSH_HOME: process.env.DSH_HOME, HELMD_CASES_DIR: process.env.HELMD_CASES_DIR }
process.env.DSH_HOME = join(home, 'dsh')
process.env.HELMD_CASES_DIR = home
const caseApi = await import(pathToFileURL(entry).href)
const report = createReporter('finding-registry')

try {
  await report.check('upsertFinding rejects missing or nonexistent evidence_ids', async () => {
    const meta = await caseApi.createCase({ goal: 'evidence gate', name: 'ev-gate', root: home })
    await assert.rejects(
      () => caseApi.upsertFinding(meta.dir, {
        title: 'No evidence finding',
        severity: 'high',
        detail: 'd',
        evidenceIds: [],
        reproCmd: 'curl https://target/',
      }),
      /evidence_ids|evidence/i,
    )
    await assert.rejects(
      () => caseApi.upsertFinding(meta.dir, {
        title: 'Invented evidence',
        severity: 'high',
        detail: 'd',
        evidenceIds: ['E-999'],
        reproCmd: 'curl https://target/',
      }),
      /E-999/,
    )
  })

  await report.check('upsertFinding creates F-001, updates in-place by id, and persists findings.json', async () => {
    const meta = await caseApi.createCase({ goal: 'upsert', name: 'upsert-case', root: home })
    const e1 = await caseApi.saveEvidence(meta.dir, 'sqli-req', 'HTTP/1.1 200 OK\nadmin:hash', 'sqli response')
    const e2 = await caseApi.saveEvidence(meta.dir, 'sqli-neg', 'HTTP/1.1 404 Not Found', 'negative control')

    const created = await caseApi.upsertFinding(meta.dir, {
      title: 'SQL injection in /api/user',
      severity: 'critical',
      detail: 'Unsanitized id parameter allows UNION SELECT',
      evidenceIds: [e1.id],
      reproCmd: 'curl "https://target/api/user?id=1 UNION SELECT 1"',
      target: '/api/user',
    })
    assert.equal(created.created, true)
    assert.equal(created.finding.id, 'F-001')
    assert.equal(created.finding.severity, 'critical', 'no artificial single-evidence downgrade')
    assert.equal(created.finding.status, 'candidate')

    const updated = await caseApi.upsertFinding(meta.dir, {
      id: 'F-001',
      title: 'SQL injection in /api/user (confirmed)',
      severity: 'critical',
      detail: 'Confirmed with negative control',
      evidenceIds: [e1.id, e2.id],
      reproCmd: 'sqlmap -u https://target/api/user?id=1',
      target: '/api/user',
      status: 'verified',
    })
    assert.equal(updated.created, false)
    assert.equal(updated.finding.id, 'F-001')
    assert.equal(updated.finding.status, 'verified')
    assert.deepEqual(updated.finding.evidenceIds, ['E-001', 'E-002'])

    const loaded = await caseApi.loadFindings(meta.dir)
    assert.equal(loaded.length, 1)
    assert.equal(loaded[0].status, 'verified')
    const persisted = JSON.parse(readFileSync(join(meta.dir, 'findings.json'), 'utf8'))
    assert.equal(persisted.length, 1)
    assert.equal(persisted[0].title, 'SQL injection in /api/user (confirmed)')
  })

  await report.check('protection/packer findings can be recorded and promoted to verified without deadlock', async () => {
    const meta = await caseApi.createCase({ goal: 'unpack sample', name: 'packer-case', root: home })
    const e1 = await caseApi.saveEvidence(meta.dir, 'upx-dump', 'Restored OEP 0x401000, valid PE imports', 'unpacked')

    const created = await caseApi.upsertFinding(meta.dir, {
      title: 'UPX / VMProtect unpacked image verified',
      severity: 'medium',
      detail: 'Restored original entry point and import table',
      evidenceIds: [e1.id],
      reproCmd: 'upx -d sample.exe && rabin2 -i sample.exe',
      status: 'verified',
    })
    assert.equal(created.finding.status, 'verified')

    const toggled = await caseApi.updateFindingStatus(meta.dir, created.finding.id, 'candidate')
    assert.equal(toggled?.status, 'candidate')
    const reVerified = await caseApi.updateFindingStatus(meta.dir, created.finding.id, 'verified')
    assert.equal(reVerified?.status, 'verified')
  })

  await report.check('updateFindingStatus supports all 4 statuses and rejects invalid enums', async () => {
    const meta = await caseApi.createCase({ goal: 'statuses', name: 'status-case', root: home })
    const e1 = await caseApi.saveEvidence(meta.dir, 'probe', 'finding evidence', 'probe')
    const { finding } = await caseApi.upsertFinding(meta.dir, {
      title: 'CORS reflection',
      severity: 'medium',
      detail: 'Reflects arbitrary Origin with credentials',
      evidenceIds: [e1.id],
      reproCmd: 'curl -H "Origin: https://evil.test" https://target/',
    })

    for (const st of ['verified', 'false_positive', 'fixed', 'candidate']) {
      const res = await caseApi.updateFindingStatus(meta.dir, finding.id, st)
      assert.equal(res?.status, st)
    }
    await assert.rejects(() => caseApi.updateFindingStatus(meta.dir, finding.id, 'bogus'), /invalid.*status/i)
    assert.equal(await caseApi.updateFindingStatus(meta.dir, 'F-999', 'verified'), null)
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
