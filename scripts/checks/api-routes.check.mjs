// Subject: the 12-route workbench HTTP API registered by dist/health.js +
// dist/api-routes.js. Verifies route registration, Cordis inject boundaries,
// raw Markdown/SARIF downloads, case bind/evidence/triage (including verified
// protection findings), JSON CSRF guard, 500 propagation on unwritable settings,
// absence of deleted legacy routes, and dispose teardown.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const entry = join(distDir, 'health.js')
if (!existsSync(entry)) skip('api-routes', 'need packages/helmd/dist (run pnpm build)')

const dshHome = mkdtempSync(join(tmpdir(), 'helmd-api-home-'))
const casesHome = mkdtempSync(join(tmpdir(), 'helmd-api-cases-'))
const presetProbeHome = mkdtempSync(join(tmpdir(), 'helmd-api-preset-'))
const presetProbe = join(presetProbeHome, 'preset.generated.patch.yml')
writeFileSync(presetProbe, readFileSync(join(distDir, '..', 'preset.generated.patch.yml'), 'utf8'), 'utf8')

const savedEnv = {
  DSH_HOME: process.env.DSH_HOME,
  HELMD_CASES_DIR: process.env.HELMD_CASES_DIR,
  HELMD_PRESET_PATCH: process.env.HELMD_PRESET_PATCH,
}
process.env.DSH_HOME = dshHome
process.env.HELMD_CASES_DIR = casesHome
process.env.HELMD_PRESET_PATCH = presetProbe

const report = createReporter('api-routes')
const ROUTE_BASE = '/api/helmd'
const EXPECTED_PATHS = [
  'health',
  'update',
  'profile',
  'instructions',
  'case',
  'case/bind',
  'case/findings',
  'case/evidence',
  'case/report',
  'case/sarif',
  'tools',
  'settings',
]
const REMOVED_PATHS = [
  'intercept',
  'gate',
  'gate/retry',
  'tools/catalog',
  'tools/install',
  'tools/update',
  'tools/uninstall',
  'tools/mirror',
  'case/hypotheses',
  'case/trend',
]

const routes = new Map()
const disposeCallbacks = []
const services = {
  webServer: {
    register(route) {
      const key = `${route.kind}\u0000${route.path}`
      routes.set(key, route)
      return () => { routes.delete(key) }
    },
  },
}

function makeContext(grants) {
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'inject') return (deps, cb) => cb(makeContext([...grants, ...deps]))
      if (prop === 'on') {
        return (event, cb) => {
          if (event === 'dispose' && typeof cb === 'function') disposeCallbacks.push(cb)
          return () => {}
        }
      }
      if (prop === 'emit') return () => {}
      if (prop === 'get') return (name) => services[name]
      if (typeof prop === 'string' && Object.hasOwn(services, prop)) {
        if (!grants.includes(prop)) throw new Error(`cannot get property "${prop}" without inject`)
        return services[prop]
      }
      return undefined
    },
    set: () => true,
  })
}

const healthMod = await import(pathToFileURL(entry).href)
const { apply } = healthMod
apply(makeContext([]))

async function requestRaw(path, req = {}, peer = undefined) {
  const route = routes.get(`exact\u0000${path}`)
  assert.ok(route, `route ${path} was not registered`)
  const headers = {}
  const res = {
    statusCode: 0,
    body: '',
    headers,
    setHeader(k, v) { headers[String(k).toLowerCase()] = String(v) },
    end(chunk) { this.body = String(chunk ?? '') },
  }
  await route.handler(req, res, peer)
  return { status: res.statusCode, headers, body: res.body }
}

async function callJson(path, req = {}, peer = undefined) {
  const res = await requestRaw(path, req, peer)
  return { status: res.status, headers: res.headers, payload: JSON.parse(res.body) }
}

async function postJson(path, body, headers = { 'content-type': 'application/json' }) {
  const route = routes.get(`exact\u0000${path}`)
  assert.ok(route, `route ${path} was not registered`)
  const listeners = new Map()
  const req = {
    method: 'POST',
    headers,
    on(event, callback) {
      const list = listeners.get(event) ?? []
      list.push(callback)
      listeners.set(event, list)
      return req
    },
  }
  const resHeaders = {}
  const res = {
    statusCode: 0,
    body: '',
    setHeader(k, v) { resHeaders[String(k).toLowerCase()] = String(v) },
    end(chunk) { this.body = String(chunk ?? '') },
  }
  const pending = route.handler(req, res)
  const chunk = Buffer.from(JSON.stringify(body), 'utf8')
  for (const callback of listeners.get('data') ?? []) callback(chunk)
  for (const callback of listeners.get('end') ?? []) callback()
  await pending
  return { status: res.statusCode, headers: resHeaders, payload: JSON.parse(res.body) }
}

try {
  await report.check('all 12 clean workbench paths are registered and legacy routes are absent', () => {
    for (const name of EXPECTED_PATHS) {
      assert.ok(routes.has(`exact\u0000${ROUTE_BASE}/${name}`), `missing route: ${ROUTE_BASE}/${name}`)
    }
    for (const removed of REMOVED_PATHS) {
      assert.equal(routes.has(`exact\u0000${ROUTE_BASE}/${removed}`), false, `legacy route must be gone: ${ROUTE_BASE}/${removed}`)
    }
  })

  await report.check('GET /health returns version and preset health status', async () => {
    const { status, payload } = await callJson(`${ROUTE_BASE}/health`)
    assert.equal(status, 200)
    assert.equal(payload.ok, true)
    assert.match(payload.data.version, /^\d+\.\d+\.\d+/)
    assert.equal(typeof payload.data.status, 'string')
  })

  await report.check('GET/POST /profile lists plaintext profiles, hot-switches, and guards input', async () => {
    const initial = await callJson(`${ROUTE_BASE}/profile`)
    assert.equal(initial.status, 200)
    assert.equal(initial.payload.data.active, 'ds4.1f')
    assert.deepEqual(initial.payload.data.profiles.map((p) => p.id).sort(), ['ds4.1f', 'redteam-max', 'stealth'])

    const switched = await postJson(`${ROUTE_BASE}/profile`, { profile: 'stealth' })
    assert.equal(switched.status, 200, switched.payload?.error ?? '')
    assert.equal(switched.payload.data.profile, 'stealth')
    const saved = JSON.parse(readFileSync(join(dshHome, 'storages', 'helmd', 'profile.json'), 'utf8'))
    assert.equal(saved.activeId, 'stealth')

    const unknown = await postJson(`${ROUTE_BASE}/profile`, { profile: 'ghost' })
    assert.equal(unknown.status, 400)
    assert.equal(unknown.payload.ok, false)

    const empty = await postJson(`${ROUTE_BASE}/profile`, {})
    assert.equal(empty.status, 400)

    const wrongCt = await postJson(`${ROUTE_BASE}/profile`, { profile: 'ds4.1f' }, { 'content-type': 'text/plain' })
    assert.equal(wrongCt.status, 415)
  })

  await report.check('GET/POST /instructions persists, hot-applies, validates, withdraws, and propagates 500', async () => {
    const ciMod = await import(pathToFileURL(join(distDir, 'custom-instructions.js')).href)
    const mountedSections = new Map()
    const mountedDispose = []
    const liveCtx = {
      systemPrompt: {
        section(def) {
          if (mountedSections.has(def.name)) throw new Error(`duplicate section ${def.name}`)
          mountedSections.set(def.name, def)
          return () => { mountedSections.delete(def.name) }
        },
      },
      on(event, cb) {
        if (event === 'dispose' && typeof cb === 'function') mountedDispose.push(cb)
        return () => {}
      },
    }
    ciMod.registerCustomInstructions(liveCtx)
    try {
      const initial = await callJson(`${ROUTE_BASE}/instructions`)
      assert.equal(initial.status, 200)
      assert.equal(initial.payload.ok, true)
      assert.equal(initial.payload.data.text, '')
      assert.equal(initial.payload.data.updatedAt, null)
      assert.equal(initial.payload.data.maxChars, 8000)

      const saved = await postJson(`${ROUTE_BASE}/instructions`, { text: '  优先只读命令\r\n原样保留目标 IP  ' })
      assert.equal(saved.status, 200, saved.payload?.error ?? '')
      assert.equal(saved.payload.data.text, '优先只读命令\n原样保留目标 IP')
      assert.equal(typeof saved.payload.data.updatedAt, 'string')
      assert.ok(mountedSections.get(ciMod.CUSTOM_INSTRUCTIONS_SECTION)?.text.includes('优先只读命令\n原样保留目标 IP'))

      const fetched = await callJson(`${ROUTE_BASE}/instructions`)
      assert.equal(fetched.status, 200)
      assert.equal(fetched.payload.data.text, '优先只读命令\n原样保留目标 IP')

      // Large multi-byte UTF-8 payload within 8000 chars must not trip 413.
      const bigCjk = await postJson(`${ROUTE_BASE}/instructions`, { text: '测'.repeat(7500) })
      assert.equal(bigCjk.status, 200, bigCjk.payload?.error ?? '')
      assert.equal(bigCjk.payload.data.text.length, 7500)

      // Validation & CSRF guards.
      const tooLong = await postJson(`${ROUTE_BASE}/instructions`, { text: 'x'.repeat(8001) })
      assert.equal(tooLong.status, 400)
      assert.equal(tooLong.payload.ok, false)

      const nonString = await postJson(`${ROUTE_BASE}/instructions`, { text: 123 })
      assert.equal(nonString.status, 400)

      const missingField = await postJson(`${ROUTE_BASE}/instructions`, {})
      assert.equal(missingField.status, 400)

      const wrongCt = await postJson(`${ROUTE_BASE}/instructions`, { text: 'ok' }, { 'content-type': 'text/plain' })
      assert.equal(wrongCt.status, 415)

      const wrongMethod = await callJson(`${ROUTE_BASE}/instructions`, { method: 'DELETE' })
      assert.equal(wrongMethod.status, 405)

      // Empty clear removes file and explicitly withdraws live section to ''.
      const cleared = await postJson(`${ROUTE_BASE}/instructions`, { text: '   ' })
      assert.equal(cleared.status, 200)
      assert.equal(cleared.payload.data.text, '')
      assert.equal(cleared.payload.data.updatedAt, null)
      assert.equal(mountedSections.get(ciMod.CUSTOM_INSTRUCTIONS_SECTION)?.text, '')

      // Unwritable path returns HTTP 500.
      const blocker = join(dshHome, 'instructions-not-a-dir')
      writeFileSync(blocker, 'block')
      process.env.DSH_HOME = blocker
      try {
        const failed = await postJson(`${ROUTE_BASE}/instructions`, { text: 'should fail' })
        assert.equal(failed.status, 500, `expected HTTP 500 on unwritable instructions, got ${failed.status}`)
        assert.equal(failed.payload.ok, false)
      } finally {
        process.env.DSH_HOME = dshHome
      }
    } finally {
      for (const cb of mountedDispose) cb()
    }
    assert.equal(mountedSections.size, 0, 'custom-instructions dispose must remove mounted section')
  })

  // Seed a real case on disk with evidence and a protection finding.
  const caseApi = await import(pathToFileURL(join(distDir, 'case.js')).href)
  const meta = await caseApi.createCase({ goal: 'API integration test', name: 'api-case' })
  const ev = await caseApi.saveEvidence(meta.dir, 'upx-check', 'UPX unpacked ELF payload verified\nline 2', 'unpack dump', { cmd: 'upx -d sample' })
  const { finding } = await caseApi.upsertFinding(meta.dir, {
    title: 'UPX unpacked image',
    severity: 'medium',
    detail: 'Verified restored ELF entry point',
    evidenceIds: [ev.id],
    reproCmd: 'upx -d sample && readelf -h sample',
    target: 'sample.elf',
  })
  caseApi.bindCase('sess-api', meta)

  await report.check('GET /case returns consolidated session-bound case and isolates other sessions', async () => {
    const bound = await callJson(`${ROUTE_BASE}/case`, { url: `${ROUTE_BASE}/case?sessionId=sess-api` })
    assert.equal(bound.status, 200)
    assert.equal(bound.payload.data.active, true)
    assert.equal(bound.payload.data.case.name, meta.name)
    assert.equal(bound.payload.data.case.evidence.length, 1)
    assert.equal(bound.payload.data.case.findings.length, 1)
    assert.ok(bound.payload.data.recentCases.some((c) => c.name === meta.name))

    const other = await callJson(`${ROUTE_BASE}/case`, { url: `${ROUTE_BASE}/case?sessionId=sess-other` })
    assert.equal(other.payload.data.active, false)
    assert.ok(other.payload.data.recentCases.some((c) => c.name === meta.name))
  })

  await report.check('POST /case/bind binds an existing disk case and rejects missing/traversal names', async () => {
    const ok = await postJson(`${ROUTE_BASE}/case/bind`, { sessionId: 'sess-bound-2', name: meta.name })
    assert.equal(ok.status, 200, ok.payload?.error ?? '')
    assert.equal(ok.payload.data.bound, true)
    assert.equal(ok.payload.data.name, meta.name)

    const missing = await postJson(`${ROUTE_BASE}/case/bind`, { sessionId: 'sess-bound-2', name: 'does-not-exist' })
    assert.equal(missing.status, 404)

    const traversal = await postJson(`${ROUTE_BASE}/case/bind`, { sessionId: 'sess-bound-2', name: '../escape' })
    assert.ok(traversal.status === 400 || traversal.status === 404, `expected 400/404 on traversal, got ${traversal.status}`)
  })

  await report.check('GET /case/evidence previews stored evidence and 404s on missing id', async () => {
    const ok = await callJson(`${ROUTE_BASE}/case/evidence`, { url: `${ROUTE_BASE}/case/evidence?sessionId=sess-api&id=${ev.id}` })
    assert.equal(ok.status, 200, ok.payload?.error ?? '')
    assert.equal(ok.payload.data.id, ev.id)
    assert.match(ok.payload.data.content, /UPX unpacked ELF/)
    assert.equal(ok.payload.data.truncated, false)

    const missing = await callJson(`${ROUTE_BASE}/case/evidence`, { url: `${ROUTE_BASE}/case/evidence?sessionId=sess-api&id=E-999` })
    assert.equal(missing.status, 404)
  })

  await report.check('POST /case/findings allows verified on protection findings and validates enums', async () => {
    const promoted = await postJson(`${ROUTE_BASE}/case/findings`, {
      sessionId: 'sess-api',
      findingId: finding.id,
      status: 'verified',
    })
    assert.equal(promoted.status, 200, promoted.payload?.error ?? '')
    assert.equal(promoted.payload.data.finding.status, 'verified')

    const badStatus = await postJson(`${ROUTE_BASE}/case/findings`, {
      sessionId: 'sess-api',
      findingId: finding.id,
      status: 'bogus',
    })
    assert.equal(badStatus.status, 400)

    const missing = await postJson(`${ROUTE_BASE}/case/findings`, {
      sessionId: 'sess-api',
      findingId: 'F-999',
      status: 'fixed',
    })
    assert.equal(missing.status, 404)
  })

  await report.check('POST /case/findings rejects stale caseName with HTTP 409 after session rebinds', async () => {
    const metaB = await caseApi.createCase({ goal: 'Second case B', name: 'api-case-b' })
    const evB = await caseApi.saveEvidence(metaB.dir, 'probe-b', 'evidence B', 'probe b')
    const { finding: findingB } = await caseApi.upsertFinding(metaB.dir, {
      title: 'Case B finding',
      severity: 'high',
      detail: 'Must not be mutated by stale Case A UI',
      evidenceIds: [evB.id],
      reproCmd: 'echo b',
    })
    const rebound = await postJson(`${ROUTE_BASE}/case/bind`, { sessionId: 'sess-stale', name: metaB.name })
    assert.equal(rebound.status, 200)

    const stale = await postJson(`${ROUTE_BASE}/case/findings`, {
      sessionId: 'sess-stale',
      caseName: meta.name,
      findingId: findingB.id,
      status: 'false_positive',
    })
    assert.equal(stale.status, 409, `expected HTTP 409 on stale caseName, got ${stale.status}`)
    assert.equal(stale.payload.ok, false)
    assert.equal((await caseApi.loadFindings(metaB.dir))[0].status, 'candidate', 'Case B finding must stay untouched')

    const fresh = await postJson(`${ROUTE_BASE}/case/findings`, {
      sessionId: 'sess-stale',
      caseName: metaB.name,
      findingId: findingB.id,
      status: 'verified',
    })
    assert.equal(fresh.status, 200)
    assert.equal(fresh.payload.data.finding.status, 'verified')
  })

  await report.check('GET /case/report and /case/sarif return raw downloadable files (not JSON envelopes)', async () => {
    const md = await requestRaw(`${ROUTE_BASE}/case/report`, { url: `${ROUTE_BASE}/case/report?sessionId=sess-api` })
    assert.equal(md.status, 200)
    assert.match(md.headers['content-type'], /^text\/markdown/i)
    assert.match(md.headers['content-disposition'], /^attachment;\s*filename="[^"]+-report\.md"/)
    assert.match(md.body, /^# .+ — Security Analysis Report/m)
    assert.match(md.body, /UPX unpacked image/)
    assert.equal(md.body.trimStart().startsWith('{'), false, 'report must be raw Markdown, not JSON')

    const sarif = await requestRaw(`${ROUTE_BASE}/case/sarif`, { url: `${ROUTE_BASE}/case/sarif?sessionId=sess-api` })
    assert.equal(sarif.status, 200)
    assert.match(sarif.headers['content-type'], /^application\/sarif\+json/i)
    assert.match(sarif.headers['content-disposition'], /^attachment;\s*filename="[^"]+\.sarif\.json"/)
    const parsed = JSON.parse(sarif.body)
    assert.equal(parsed.version, '2.1.0')
    assert.equal(parsed.ok, undefined, 'SARIF must be raw SARIF JSON, not {ok,data} envelope')
    assert.equal(parsed.runs[0].results.length, 1)
  })

  await report.check('GET /tools returns cross-platform probed catalog with query/domain filtering', async () => {
    const all = await callJson(`${ROUTE_BASE}/tools`)
    assert.equal(all.status, 200)
    assert.equal(all.payload.data.platform, process.platform)
    assert.ok(Array.isArray(all.payload.data.tools) && all.payload.data.tools.length >= 20)

    const filtered = await callJson(`${ROUTE_BASE}/tools`, { url: `${ROUTE_BASE}/tools?domain=web&q=nuclei` })
    assert.equal(filtered.status, 200)
    assert.ok(filtered.payload.data.tools.some((t) => t.id === 'nuclei' && typeof t.installed === 'boolean'))
  })

  await report.check('GET/POST /settings persists cleanly and returns HTTP 500 on write failure', async () => {
    const initial = await callJson(`${ROUTE_BASE}/settings`)
    assert.equal(initial.status, 200)
    assert.equal(initial.payload.data.settings.intercept.enabled, true)
    assert.equal(typeof initial.payload.data.intercept.total, 'number')

    const updated = await postJson(`${ROUTE_BASE}/settings`, { intercept: { enabled: false } })
    assert.equal(updated.status, 200)
    assert.equal(updated.payload.data.settings.intercept.enabled, false)

    // Force write failure by pointing DSH_HOME at a regular file instead of a directory.
    const blocker = join(dshHome, 'not-a-dir')
    writeFileSync(blocker, 'block')
    process.env.DSH_HOME = blocker
    try {
      const failed = await postJson(`${ROUTE_BASE}/settings`, { intercept: { enabled: true } })
      assert.equal(failed.status, 500, `expected HTTP 500 on unwritable settings, got ${failed.status}`)
      assert.equal(failed.payload.ok, false)
    } finally {
      process.env.DSH_HOME = dshHome
    }
  })

  await report.check('routes require auth and reject non-owner DSH 0.3.x peers with HTTP 403', async () => {
    for (const rel of EXPECTED_PATHS) {
      const route = routes.get(`exact\u0000${ROUTE_BASE}/${rel}`)
      assert.equal(route?.auth, 'required', `${rel} must declare auth: "required"`)
    }

    // Owner peer succeeds on both JSON and raw export routes.
    const ownerPeer = { principal: { kind: 'owner' } }
    const ownerHealth = await callJson(`${ROUTE_BASE}/health`, { method: 'GET' }, ownerPeer)
    assert.equal(ownerHealth.status, 200)
    assert.equal(ownerHealth.payload.ok, true)

    // Non-owner / remote guest / malformed peers are rejected with HTTP 403 on JSON and raw routes.
    for (const badPeer of [{ principal: { kind: 'guest' } }, { principal: {} }, 'invalid-peer']) {
      const deniedJson = await callJson(`${ROUTE_BASE}/health`, { method: 'GET' }, badPeer)
      assert.equal(deniedJson.status, 403)
      assert.equal(deniedJson.payload.ok, false)
      assert.match(deniedJson.payload.error, /owner access required/i)

      const deniedRaw = await requestRaw(`${ROUTE_BASE}/case/report`, { method: 'GET' }, badPeer)
      assert.equal(deniedRaw.status, 403)
      assert.equal(JSON.parse(deniedRaw.body).ok, false)
    }
  })

  await report.check('dispose tears down every registered route', () => {
    for (const cb of disposeCallbacks) cb()
    assert.equal(routes.size, 0, 'all workbench routes must unregister on dispose')
  })

  await report.check('real Cordis Context activates helmd-health and mounts routes when webServer arrives', async () => {
    const pkgRequire = createRequire(entry)
    const { Context } = await import(pathToFileURL(pkgRequire.resolve('@deepseek-ai/cordis')).href)
    const cordisRoutes = new Map()
    const ctx = new Context()
    const fiber = ctx.plugin(healthMod)
    try {
      ctx.provide('webServer', {
        register(route) {
          const key = `${route.kind}\u0000${route.path}`
          cordisRoutes.set(key, route)
          return () => { cordisRoutes.delete(key) }
        },
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.ok(cordisRoutes.has(`exact\u0000${ROUTE_BASE}/health`), 'helmd-health did not activate under real Cordis (check inject declaration)')
      assert.equal(cordisRoutes.size, EXPECTED_PATHS.length, `expected ${EXPECTED_PATHS.length} routes under real Cordis, got ${cordisRoutes.size}`)
    } finally {
      await fiber.dispose()
    }
    assert.equal(cordisRoutes.size, 0, 'real Cordis fiber.dispose() must unregister every mounted route')
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(dshHome, { recursive: true, force: true })
  rmSync(casesHome, { recursive: true, force: true })
  rmSync(presetProbeHome, { recursive: true, force: true })
}

report.finish()
