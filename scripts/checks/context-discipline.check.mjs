// Subject: evidence integrity & large-output discipline (P0 regressions):
//   1. Concurrent saveEvidence() calls assign unique E-001..E-005 IDs with zero overwrite.
//   2. Large outputs (>300KB) are stored COMPLETE on disk (no disk truncation; exact SHA-256),
//      while readEvidenceContent() provides bounded preview truncation.
//   3. Identical content deduplicates via .meta.json SHA-256 without creating duplicate files.
//   4. save_evidence rejects ingesting files that escape workspace/case/tmpdir.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const caseEntry = join(distDir, 'case.js')
const caseflowEntry = join(distDir, 'tools', 'caseflow.js')
if (!existsSync(caseEntry) || !existsSync(caseflowEntry)) skip('context-discipline', 'need packages/helmd/dist (run pnpm build)')

const home = mkdtempSync(join(tmpdir(), 'helmd-evidence-'))
const savedEnv = { DSH_HOME: process.env.DSH_HOME, HELMD_CASES_DIR: process.env.HELMD_CASES_DIR }
process.env.DSH_HOME = join(home, 'dsh')
process.env.HELMD_CASES_DIR = home

const caseApi = await import(pathToFileURL(caseEntry).href)
const { registerCaseTools } = await import(pathToFileURL(caseflowEntry).href)
const report = createReporter('context-discipline')

try {
  await report.check('concurrent saveEvidence calls assign distinct sequential E-IDs with zero overwrites', async () => {
    const meta = await caseApi.createCase({ goal: 'concurrency check', name: 'concurrent-ev', root: home })
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        caseApi.saveEvidence(meta.dir, `tool-${i}`, `unique-payload-${i}-${'a'.repeat(50)}`, `summary ${i}`),
      ),
    )
    const ids = results.map((r) => r.id).sort()
    assert.deepEqual(ids, ['E-001', 'E-002', 'E-003', 'E-004', 'E-005'])
    const metas = await caseApi.listEvidenceMeta(meta.dir)
    assert.equal(metas.length, 5)
    for (const r of results) {
      assert.equal(existsSync(r.path), true, `missing evidence file ${r.path}`)
      assert.equal(readFileSync(r.path, 'utf8').length, r.bytes)
    }
  })

  await report.check('large evidence (>300KB) is stored complete on disk with full SHA-256 and bounded preview', async () => {
    const meta = await caseApi.createCase({ goal: 'large output check', name: 'large-ev', root: home })
    const large = 'HEAD_MARKER\n' + 'x'.repeat(320 * 1024) + '\nTAIL_MARKER'
    const expectedSha = createHash('sha256').update(large, 'utf8').digest('hex')
    const saved = await caseApi.saveEvidence(meta.dir, 'nmap-full', large, 'large scan', { cmd: 'nmap -sV target' })

    assert.equal(saved.id, 'E-001')
    assert.equal(saved.sha256, expectedSha, 'SHA-256 must cover the complete raw output')
    assert.equal(saved.bytes, Buffer.byteLength(large, 'utf8'))
    assert.equal(statSync(saved.path).size, Buffer.byteLength(large, 'utf8'), 'on-disk evidence must never be truncated')
    const onDisk = readFileSync(saved.path, 'utf8')
    assert.ok(onDisk.startsWith('HEAD_MARKER\n') && onDisk.endsWith('\nTAIL_MARKER'))

    const preview = await caseApi.readEvidenceContent(meta.dir, saved.id, 4096)
    assert.ok(preview !== null)
    assert.equal(preview.truncated, true)
    assert.equal(preview.totalChars, large.length)
    assert.ok(preview.content.length <= 4096)

    const metas = await caseApi.listEvidenceMeta(meta.dir)
    assert.equal(metas.length, 1)
    assert.equal(metas[0].cmd, 'nmap -sV target')
    assert.equal(metas[0].sha256, expectedSha)
  })

  await report.check('identical content deduplicates via .meta.json SHA-256 without overwriting', async () => {
    const meta = await caseApi.createCase({ goal: 'dedup check', name: 'dedup-ev', root: home })
    const first = await caseApi.saveEvidence(meta.dir, 'probe', 'exact same bytes\n', 'first')
    const second = await caseApi.saveEvidence(meta.dir, 'probe-again', 'exact same bytes\n', 'second')
    assert.equal(second.id, first.id)
    assert.equal(second.dedup, first.id)
    assert.equal((await caseApi.listEvidenceMeta(meta.dir)).length, 1)
  })

  await report.check('save_evidence rejects ingesting files outside allowed roots', async () => {
    const meta = await caseApi.createCase({ goal: 'path fence', name: 'fence-ev', root: home })
    caseApi.bindCase('sess-fence', meta)
    const tools = new Map()
    registerCaseTools({ tools: { register: (def) => tools.set(def.name, def) } })
    const out = await tools.get('save_evidence').execute(
      { label: 'escape', file: '/etc/passwd' },
      { agent: { id: 'sess-fence', cwd: meta.dir } },
    )
    assert.match(out, /REJECTED/)
    caseApi.unbindCase('sess-fence')
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
