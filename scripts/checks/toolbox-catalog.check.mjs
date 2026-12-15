// Subject: cross-platform external CLI catalog, read-only cached PATH probe,
// and single `toolbox` tool registration (zero Windows-only installer bloat).
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const catalogEntry = join(distDir, 'toolbox', 'catalog.js')
const healthEntry = join(distDir, 'toolbox', 'health.js')
const toolEntry = join(distDir, 'tools', 'toolbox.js')
if (!existsSync(catalogEntry) || !existsSync(healthEntry) || !existsSync(toolEntry)) {
  skip('toolbox-catalog', 'need packages/helmd/dist (run pnpm build)')
}

const catalog = await import(pathToFileURL(catalogEntry).href)
const health = await import(pathToFileURL(healthEntry).href)
const toolbox = await import(pathToFileURL(toolEntry).href)
const report = createReporter('toolbox-catalog')

const VALID_DOMAINS = new Set(['web', 'native', 'mobile', 'protocol', 'malware', 'code', 'ai'])

await report.check('every catalog entry has a unique id, valid domain, bin, usage, and cross-platform install hints', () => {
  assert.ok(catalog.TOOL_CATALOG.length >= 25, `expected curated catalog (>=25), got ${catalog.TOOL_CATALOG.length}`)
  const ids = new Set()
  for (const entry of catalog.TOOL_CATALOG) {
    assert.ok(entry.id && !ids.has(entry.id), `duplicate/empty catalog id: ${entry.id}`)
    ids.add(entry.id)
    assert.ok(VALID_DOMAINS.has(entry.domain), `${entry.id}: invalid domain ${entry.domain}`)
    assert.ok(entry.bin && entry.bin.trim().length > 0, `${entry.id}: missing bin`)
    assert.ok(entry.usage && entry.usage.trim().length > 0, `${entry.id}: missing usage`)
    const installValues = Object.values(entry.install ?? {}).filter((v) => typeof v === 'string' && v.trim() !== '')
    assert.ok(installValues.length > 0, `${entry.id}: missing install hints`)
    assert.doesNotMatch(JSON.stringify(entry), /X:\\\\Reverse|X:\\Reverse/, `${entry.id}: must not hardcode Windows drive paths`)
  }
})

await report.check('filterCatalog filters accurately by query and domain', () => {
  const web = catalog.filterCatalog(undefined, 'web')
  assert.ok(web.length > 0 && web.every((t) => t.domain === 'web'))
  const jadx = catalog.filterCatalog('jadx')
  assert.ok(jadx.some((t) => t.id === 'jadx'))
  const mobileApk = catalog.filterCatalog('apk', 'mobile')
  assert.ok(mobileApk.length > 0 && mobileApk.every((t) => t.domain === 'mobile'))
})

await report.check('local command probe is read-only, cached, and reports missing binaries', () => {
  health.clearProbeCache()
  const first = health.probeCommand('node')
  assert.equal(first.installed, true)
  assert.ok(first.binPath, 'node binary path should resolve on PATH')
  const second = health.probeCommand('node')
  assert.equal(second.checkedAt, first.checkedAt, 'second probe must hit the TTL cache')

  const missing = health.probeCommand('definitely-not-a-real-tool-xyz-999')
  assert.equal(missing.installed, false)
  assert.equal(missing.binPath, undefined)

  const probed = health.probeCatalog(catalog.filterCatalog('nuclei'))
  assert.ok(probed.length > 0 && typeof probed[0].installed === 'boolean')
})

await report.check('registerToolboxTools exposes only the single `toolbox` tool and answers queries', async () => {
  const tools = new Map()
  toolbox.registerToolboxTools({ tools: { register: (def) => tools.set(def.name, def) } })
  assert.deepEqual([...tools.keys()], ['toolbox'])
  const out = await tools.get('toolbox').execute({ query: 'jadx', probe: false })
  assert.match(out, /jadx/i)
  assert.match(out, /Usage:/i)
})

report.finish()
