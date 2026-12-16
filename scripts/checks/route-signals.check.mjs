// Subject: plaintext reference search, calibrated scoring, runtime auto-hints
// (dist/router.js + dist/runtime-context.js), and safe reading.
// Runs offline without requiring a global dsh install: verifies curated
// frontmatter corpus, bilingual (EN + ZH) search & scoring calibration,
// zero-noise runtime auto-hints + non-blocking CLI warmup + dispose,
// path normalization, pagination, fail-closed traversal/symlink rejection, and tools.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const routerEntry = join(distDir, 'router.js')
const runtimeContextEntry = join(distDir, 'runtime-context.js')
if (!existsSync(routerEntry) || !existsSync(runtimeContextEntry)) {
  skip('route-signals', 'need packages/helmd/dist/{router,runtime-context}.js (run pnpm build)')
}

const router = await import(pathToFileURL(routerEntry).href)
const runtimeContext = await import(pathToFileURL(runtimeContextEntry).href)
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

await report.check('searchReferencesScored calibrates security queries above threshold and generic chat near zero', async () => {
  const minScore = runtimeContext.MIN_AUTO_HINT_SCORE
  assert.ok(typeof minScore === 'number' && minScore > 0)

  const positive = [
    ['Frida 17 hook Android', 'native/frida-17x-api.md'],
    ['APK 脱壳', 'mobile/android-unpacking.md'],
    ['Flutter 抓包 SSL pinning', 'mobile/flutter-ssl-bypass.md'],
    ['HTTP request smuggling', 'web/request-smuggling-cache.md'],
    ['SQL injection', 'web/sqli.md'],
    ['VMProtect PE', 'native/vmp-pe-fast-triage.md'],
    ['PCAP protobuf', 'protocol/traffic-analysis-pcap.md'],
    ['prompt injection MCP', 'ai-security/llm-prompt-injection.md'],
  ]
  for (const [query, expectedPath] of positive) {
    const scored = await router.searchReferencesScored(query, undefined, 3)
    assert.ok(scored.length > 0, `expected scored hits for "${query}"`)
    assert.equal(scored[0].path, expectedPath, `query "${query}" top hit ${scored[0].path}, expected ${expectedPath}`)
    assert.ok(scored[0].score >= minScore, `query "${query}" score ${scored[0].score} < ${minScore}`)
  }

  for (const generic of ['hello', 'fix typo in README', '帮我改个 README 错别字', 'what is 2+2', 'git status', 'list files']) {
    const scored = await router.searchReferencesScored(generic, undefined, 3)
    const topScore = scored[0]?.score ?? 0
    assert.ok(topScore < minScore, `generic query "${generic}" scored ${topScore} >= ${minScore}`)
  }
})

await report.check('buildRuntimeHints and registerRuntimeContext emit high-confidence hints, stay silent on generic chat, and dispose cleanly', async () => {
  assert.equal(runtimeContext.RUNTIME_HINTS_SECTION, 'helm-d:hints')

  const hit = await runtimeContext.buildRuntimeHints('用 Frida 17 hook Android 应用', { installedBins: [] })
  assert.match(hit, /\[helm-d context\]/)
  assert.match(hit, /native\/frida-17x-api\.md/)

  for (const generic of ['hello', 'fix typo in README', 'git status', 'explain quicksort']) {
    const empty = await runtimeContext.buildRuntimeHints(generic, { installedBins: [] })
    assert.equal(empty, '', `expected empty runtime hints for generic prompt "${generic}"`)
    const withBins = await runtimeContext.buildRuntimeHints(generic, { installedBins: ['nmap', 'tshark'], platform: 'linux' })
    assert.match(withBins, /Installed CLIs \(linux\): nmap, tshark/)
    assert.equal(/Relevant playbooks/i.test(withBins), false, `generic prompt "${generic}" must not emit playbook hints`)
  }

  // Ensure reference index is warm before exercising registerRuntimeContext assembly synchronously.
  await router.listReferences()
  const handlers = []
  const disposeCbs = []
  const ctx = {
    on(event, handler) {
      if (event === 'system-prompt/assemble') {
        handlers.push(handler)
        return () => {
          const idx = handlers.indexOf(handler)
          if (idx >= 0) handlers.splice(idx, 1)
        }
      }
      if (event === 'dispose') disposeCbs.push(handler)
      return () => {}
    },
  }

  const t0 = performance.now()
  runtimeContext.registerRuntimeContext(ctx)
  const applyMs = performance.now() - t0
  assert.ok(applyMs < 500, `registerRuntimeContext must be non-blocking (took ${applyMs.toFixed(1)}ms)`)
  assert.ok(handlers.length >= 1, 'registerRuntimeContext must wire system-prompt/assemble')

  const assemble = handlers[handlers.length - 1]
  const secTurn = {
    agent: {
      id: 'rt-sec',
      session: {
        snapshotEvents: () => [{ type: 'user/message', seq: 1, time: 1, data: { message: { content: '分析这个加壳 VMP PE' } } }],
      },
    },
  }
  const assembledSec = await assemble({}, secTurn, async () => ({ sections: [] }))
  const hintSec = assembledSec.sections.find((s) => s.name === runtimeContext.RUNTIME_HINTS_SECTION)
  assert.ok(hintSec, 'helm-d:hints section must be emitted')
  assert.equal(hintSec.interpolate, false)
  assert.equal(hintSec.order, 1000050)
  assert.match(hintSec.text, /native\/vmp-pe-fast-triage\.md/)

  // Generic turn before background CLI warmup completes withdraws explicitly with ''.
  const genericTurn = {
    agent: {
      id: 'rt-gen',
      session: {
        snapshotEvents: () => [{ type: 'user/message', seq: 1, time: 1, data: { message: { content: 'git status' } } }],
      },
    },
  }
  const assembledGen = await assemble({}, genericTurn, async () => ({ sections: [] }))
  const hintGen = assembledGen.sections.find((s) => s.name === runtimeContext.RUNTIME_HINTS_SECTION)
  assert.ok(hintGen, 'helm-d:hints section must be present for explicit withdrawal')
  assert.equal(hintGen.interpolate, false)
  assert.equal(/Relevant playbooks/i.test(hintGen.text), false)

  for (const cb of disposeCbs) cb()
  assert.equal(handlers.length, 0, 'dispose must remove runtime-context assembly listeners')
})

report.finish()
