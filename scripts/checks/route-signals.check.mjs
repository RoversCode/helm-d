// Subject: plaintext reference search and reading (dist/router.js).
// Runs offline without requiring a global dsh install: verifies curated
// frontmatter corpus, bilingual (EN + ZH) search accuracy, path normalization,
// pagination, fail-closed traversal/symlink rejection, and 2-tool registration.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const routerEntry = join(distDir, 'router.js')
if (!existsSync(routerEntry)) skip('route-signals', 'need packages/helmd/dist/router.js (run pnpm build)')

const router = await import(pathToFileURL(routerEntry).href)
const report = createReporter('route-signals')

await report.check('curated plaintext reference corpus loads cleanly with valid frontmatter', async () => {
  router.clearReferenceCache()
  const all = await router.listReferences()
  assert.ok(all.length >= 40 && all.length <= 70, `expected 40..70 curated docs, got ${all.length}`)
  for (const doc of all) {
    assert.ok(doc.title.trim().length > 0, `missing title: ${doc.path}`)
    assert.ok(doc.domain.trim().length > 0, `missing domain: ${doc.path}`)
    assert.ok(doc.summary.trim().length > 0, `missing summary: ${doc.path}`)
    assert.ok(doc.tags.length > 0, `missing tags: ${doc.path}`)
    assert.ok(doc.lines <= 320, `doc exceeds concise line cap (${doc.lines}L): ${doc.path}`)
  }
})

await report.check('bilingual EN & ZH queries return the exact canonical doc at #1', async () => {
  const expectedTop = [
    ['SQL injection', 'web/sqli.md'],
    ['SQL 注入', 'web/sqli.md'],
    ['HTTP request smuggling', 'web/request-smuggling-cache.md'],
    ['Frida 17', 'native/frida-17x-api.md'],
    ['APK 脱壳', 'mobile/android-unpacking.md'],
    ['prompt injection', 'ai-security/llm-prompt-injection.md'],
    ['PCAP', 'protocol/traffic-analysis-pcap.md'],
  ]
  for (const [query, target] of expectedTop) {
    const hits = await router.searchReferences(query, undefined, 5)
    assert.ok(hits.length > 0, `no hits for "${query}"`)
    assert.equal(hits[0].path, target, `query "${query}" returned ${hits[0].path}, expected ${target}`)
  }
})

await report.check('readReference normalizes paths, paginates, and rejects traversal and symlink escapes', async () => {
  for (const variant of ['web/sqli.md', 'web/sqli', './web/sqli.md', '/references/web/sqli.md']) {
    const res = await router.readReference(variant)
    assert.equal('error' in res, false, `failed to read "${variant}": ${res.error ?? ''}`)
    assert.equal(res.path, 'web/sqli.md')
    assert.equal(res.truncated, false, 'default limit=400 should return concise doc in 1 call')
  }

  const paged = await router.readReference('web/sqli.md', 0, 20)
  assert.equal('error' in paged, false)
  assert.equal(paged.truncated, true)
  assert.equal(paged.offset, 0)

  for (const bad of ['../package.json', 'web/../../../package.json', '/etc/passwd']) {
    const blocked = await router.readReference(bad)
    assert.equal('error' in blocked, true, `traversal must be rejected: ${bad}`)
  }

  // Symlink escape inside a throwaway references root must be rejected fail-closed.
  const tmp = mkdtempSync(join(tmpdir(), 'helmd-ref-sym-'))
  try {
    const refsDir = join(tmp, 'refs')
    const secret = join(tmp, 'secret.md')
    writeFileSync(secret, 'TOP SECRET')
    await import('node:fs/promises').then((fs) => fs.mkdir(refsDir, { recursive: true }))
    symlinkSync(secret, join(refsDir, 'escape.md'))
    const blocked = await router.readReference('escape.md', 0, 100, refsDir)
    assert.equal('error' in blocked, true, 'symlink escaping references root must be rejected')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

await report.check('registerKnowledgeTools exposes search_references and read_reference cleanly', async () => {
  const tools = new Map()
  router.registerKnowledgeTools({ tools: { register: (def) => tools.set(def.name, def) } })
  assert.deepEqual([...tools.keys()].sort(), ['read_reference', 'search_references'])
  const searchOut = await tools.get('search_references').execute({ query: 'SQL 注入' })
  assert.match(searchOut, /web\/sqli\.md/)
  const overviewOut = await tools.get('search_references').execute({})
  assert.match(overviewOut, /web|native|mobile/)
  const readOut = await tools.get('read_reference').execute({ path: 'web/sqli' })
  assert.match(readOut, /SQL Injection|SQL 注入/i)
})

report.finish()
