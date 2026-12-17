// Helmd workbench HTTP API — clean 14-route surface mounted on DSH webServer.
//
// JSON routes return `{ ok: true, data }` or `{ ok: false, error }`.
// Report/SARIF export routes return raw downloadable files (not JSON envelopes).

import {
  bindCaseByName,
  getBoundCase,
  getCaseMeta,
  listCasesOnDisk,
  listEvidenceMeta,
  loadFindings,
  readEvidenceContent,
  renderCaseReport,
  renderCaseSarif,
  updateFindingStatus,
  type FindingStatus,
} from './case.js'
import {
  CUSTOM_INSTRUCTIONS_MAX_CHARS,
  loadCustomInstructions,
  saveCustomInstructions,
} from './custom-instructions.js'
import { listProfiles, loadProfile, switchProfile } from './profile.js'
import { onContextDispose } from './seam.js'
import { loadSettings, saveSettings } from './settings.js'
import { getInterceptSummary } from './llm-stream-hook.js'
import { filterCatalog } from './toolbox/catalog.js'
import { probeCatalog } from './toolbox/health.js'
import { checkForUpdate } from './update-check.js'

const ROUTE_BASE = '/api/helmd'
const VALID_FINDING_STATUSES = new Set<FindingStatus>(['candidate', 'verified', 'false_positive', 'fixed'])

export interface ApiRouteOptions {
  version: string
  getHealthStatus: () => { status: string; detail?: string; needsRestart?: boolean }
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function requestMethod(req: unknown): string {
  const raw = (req as { method?: unknown } | null | undefined)?.method
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim().toUpperCase() : 'GET'
}

function requireMethod(req: unknown, expected: 'GET' | 'POST'): void {
  if (requestMethod(req) !== expected) {
    throw new HttpError(405, `${expected} required`)
  }
}

/** Require application/json on state-changing local routes to block drive-by form POSTs. */
function requireJson(req: unknown): void {
  const headers = (req as { headers?: Record<string, unknown> } | null | undefined)?.headers
  const contentType = String(headers?.['content-type'] ?? '')
  if (!/^application\/json\b/i.test(contentType)) {
    throw new HttpError(415, 'content-type must be application/json')
  }
}

function readJsonBody(req: unknown, limit = 16384): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const stream = req as { on?: (event: string, cb: (arg: never) => void) => void } | null | undefined
    if (stream === null || stream === undefined || typeof stream.on !== 'function') {
      reject(new HttpError(400, 'request body unavailable'))
      return
    }
    let size = 0
    let settled = false
    const chunks: Buffer[] = []
    const fail = (err: HttpError) => {
      if (settled) return
      settled = true
      reject(err)
    }
    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buf.length
      if (size > limit) {
        fail(new HttpError(413, `request body exceeds ${limit} bytes`))
        return
      }
      chunks.push(buf)
    })
    stream.on('end', () => {
      if (settled) return
      settled = true
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text.trim() === '' ? undefined : JSON.parse(text))
      } catch {
        reject(new HttpError(400, 'request body must be valid JSON'))
      }
    })
    stream.on('error', (error: Error) => fail(new HttpError(400, error.message)))
  })
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'request body must be a JSON object')
  }
  return value as Record<string, unknown>
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function queryParam(req: unknown, name: string): string | undefined {
  const url = String((req as { url?: unknown } | null | undefined)?.url ?? '')
  const q = url.indexOf('?')
  if (q < 0) return undefined
  try {
    const value = new URLSearchParams(url.slice(q + 1)).get(name)
    return value !== null && value.trim() !== '' ? value.trim() : undefined
  } catch {
    return undefined
  }
}

function safeFilename(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^\.+/, '').slice(0, 80)
  return cleaned || 'case'
}

interface WebPeerLike {
  principal?: { kind?: unknown } | null
}

/**
 * Enforce DSH 0.3.x owner-only boundary when the host webServer supplies an
 * authenticated peer object (e.g. LiveShare / remote guests carry non-owner
 * principals). Remains transparent when `peer` is omitted (dsh 0.2.x / mocks).
 */
function isNonOwnerPeer(peer: unknown): boolean {
  if (peer === undefined || peer === null) return false
  if (typeof peer !== 'object') return true
  const principal = (peer as WebPeerLike).principal
  if (principal === undefined || principal === null) return false
  return principal.kind !== 'owner'
}

export function registerHelmdApi(ctx: any, opts: ApiRouteOptions): void {
  const webServer = ctx?.webServer
  if (typeof webServer?.register !== 'function') return

  const seen = new Set<string>()
  const disposers: Array<() => void> = []

  function registerExact(path: string, handler: (req: any, res: any, peer?: unknown) => Promise<void>): void {
    const routeKey = `exact\u0000${path}`
    if (seen.has(routeKey)) return
    seen.add(routeKey)
    const guarded = async (req: any, res: any, peer?: unknown): Promise<void> => {
      if (isNonOwnerPeer(peer)) {
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.statusCode = 403
        res.end(JSON.stringify({ ok: false, error: 'owner access required' }))
        return
      }
      await handler(req, res, peer)
    }
    const dispose = webServer.register({ kind: 'exact', auth: 'required', path, handler: guarded })
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  function jsonRoute(path: string, handler: (req: any) => Promise<unknown> | unknown): void {
    registerExact(path, async (req: any, res: any) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      try {
        const data = await handler(req)
        res.statusCode = 200
        res.end(JSON.stringify({ ok: true, data }))
      } catch (error) {
        res.statusCode = error instanceof HttpError ? error.status : 500
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      }
    })
  }

  function rawRoute(path: string, handler: (req: any, res: any) => Promise<void>): void {
    registerExact(path, async (req: any, res: any) => {
      try {
        await handler(req, res)
      } catch (error) {
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.statusCode = error instanceof HttpError ? error.status : 500
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      }
    })
  }

  // 1. Preset & host health status
  jsonRoute(`${ROUTE_BASE}/health`, (req) => {
    requireMethod(req, 'GET')
    const health = opts.getHealthStatus()
    return {
      version: opts.version,
      status: health.status,
      ...(health.detail !== undefined ? { detail: health.detail } : {}),
      ...(health.needsRestart !== undefined ? { needsRestart: health.needsRestart } : {}),
    }
  })

  // 2. On-demand update check (GitHub / npm)
  jsonRoute(`${ROUTE_BASE}/update`, async (req) => {
    requireMethod(req, 'GET')
    const forceRaw = (queryParam(req, 'force') ?? '').toLowerCase()
    const force = forceRaw === '1' || forceRaw === 'true'
    return await checkForUpdate(opts.version, force)
  })

  // 3 & 4. Persona profile read + hot-switch
  jsonRoute(`${ROUTE_BASE}/profile`, async (req) => {
    const method = requestMethod(req)
    if (method === 'GET') {
      return { active: loadProfile(), profiles: listProfiles() }
    }
    if (method !== 'POST') {
      throw new HttpError(405, 'GET or POST required')
    }
    requireJson(req)
    const body = asRecord(await readJsonBody(req))
    const profile = readString(body, 'profile') ?? readString(body, 'id')
    if (profile === undefined) {
      throw new HttpError(400, 'body must be JSON: {"profile":"<id>"}')
    }
    try {
      return switchProfile(profile)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (/unknown|invalid|unsupported/i.test(msg)) {
        throw new HttpError(400, msg)
      }
      throw error
    }
  })

  // 5 & 6. Operator custom instructions read + hot-save (max 8000 chars)
  jsonRoute(`${ROUTE_BASE}/instructions`, async (req) => {
    const method = requestMethod(req)
    if (method === 'GET') {
      return loadCustomInstructions()
    }
    if (method !== 'POST') {
      throw new HttpError(405, 'GET or POST required')
    }
    requireJson(req)
    // Allow up to 64 KiB JSON payload so 8000 multi-byte UTF-8 chars + escapes never trip 413.
    const body = asRecord(await readJsonBody(req, 65536))
    if (typeof body.text !== 'string') {
      throw new HttpError(400, 'body must be JSON: {"text":"..."}')
    }
    if (body.text.replace(/\r\n/g, '\n').trim().length > CUSTOM_INSTRUCTIONS_MAX_CHARS) {
      throw new HttpError(400, `custom instructions exceed ${CUSTOM_INSTRUCTIONS_MAX_CHARS} characters`)
    }
    return saveCustomInstructions(body.text)
  })

  // 7. Consolidated session-bound Case payload + recent disk cases
  jsonRoute(`${ROUTE_BASE}/case`, async (req) => {
    requireMethod(req, 'GET')
    const sessionId = queryParam(req, 'sessionId')
    const [bound, recentCases] = await Promise.all([
      sessionId !== undefined ? Promise.resolve(getBoundCase(sessionId)) : Promise.resolve(undefined),
      listCasesOnDisk(),
    ])
    if (bound !== undefined && bound !== null) {
      const [meta, evidence, findings] = await Promise.all([
        getCaseMeta(bound.dir),
        listEvidenceMeta(bound.dir),
        loadFindings(bound.dir),
      ])
      return {
        active: true,
        sessionId,
        case: { name: bound.name, dir: bound.dir, meta: meta ?? bound, evidence, findings },
        recentCases,
      }
    }
    return {
      active: false,
      ...(sessionId !== undefined ? { sessionId } : {}),
      recentCases,
    }
  })

  // 6. Bind an existing disk case to the current session
  jsonRoute(`${ROUTE_BASE}/case/bind`, async (req) => {
    requireMethod(req, 'POST')
    requireJson(req)
    const body = asRecord(await readJsonBody(req))
    const sessionId = readString(body, 'sessionId')
    const name = readString(body, 'name')
    if (sessionId === undefined || name === undefined) {
      throw new HttpError(400, 'body must be JSON: {"sessionId":"...","name":"..."}')
    }
    try {
      const bound = await bindCaseByName(sessionId, name)
      if (bound === null) {
        throw new HttpError(404, `case not found: ${name}`)
      }
      return { bound: true, name: bound.name }
    } catch (error) {
      if (error instanceof HttpError) throw error
      const msg = error instanceof Error ? error.message : String(error)
      if (/not found|enoent/i.test(msg)) throw new HttpError(404, msg)
      if (/invalid|out of scope|escape/i.test(msg)) throw new HttpError(400, msg)
      throw error
    }
  })

  // 7. Finding triage status update
  jsonRoute(`${ROUTE_BASE}/case/findings`, async (req) => {
    requireMethod(req, 'POST')
    requireJson(req)
    const body = asRecord(await readJsonBody(req))
    const sessionId = readString(body, 'sessionId')
    const caseName = readString(body, 'caseName')
    const findingId = readString(body, 'findingId') ?? readString(body, 'id')
    const status = readString(body, 'status')
    if (sessionId === undefined) throw new HttpError(400, 'sessionId is required')
    if (findingId === undefined) throw new HttpError(400, 'findingId is required')
    if (status === undefined || !VALID_FINDING_STATUSES.has(status as FindingStatus)) {
      throw new HttpError(400, 'status must be one of: candidate, verified, false_positive, fixed')
    }
    const bound = await getBoundCase(sessionId)
    if (bound === undefined || bound === null) {
      throw new HttpError(400, 'no active case for this session')
    }
    if (caseName !== undefined && bound.name !== caseName) {
      throw new HttpError(409, `case changed: expected ${caseName}, active is ${bound.name}`)
    }
    const finding = await updateFindingStatus(bound.dir, findingId, status as FindingStatus)
    if (finding === undefined || finding === null) {
      throw new HttpError(404, `unknown finding: ${findingId}`)
    }
    return { finding }
  })

  // 8. On-demand evidence content preview
  jsonRoute(`${ROUTE_BASE}/case/evidence`, async (req) => {
    requireMethod(req, 'GET')
    const sessionId = queryParam(req, 'sessionId')
    const id = queryParam(req, 'id')
    if (sessionId === undefined) throw new HttpError(400, 'sessionId is required')
    if (id === undefined) throw new HttpError(400, 'id is required')
    const bound = await getBoundCase(sessionId)
    if (bound === undefined || bound === null) {
      throw new HttpError(400, 'no active case for this session')
    }
    const result = await readEvidenceContent(bound.dir, id, 64000)
    if (result === null) {
      throw new HttpError(404, `evidence not found: ${id}`)
    }
    return { id: result.id, content: result.content, truncated: result.truncated }
  })

  // 9. Raw Markdown case report download
  rawRoute(`${ROUTE_BASE}/case/report`, async (req, res) => {
    requireMethod(req, 'GET')
    const sessionId = queryParam(req, 'sessionId')
    const bound = sessionId !== undefined ? await getBoundCase(sessionId) : undefined
    if (bound === undefined || bound === null) {
      throw new HttpError(400, 'no active case for this session')
    }
    const markdown = await renderCaseReport(bound.dir)
    res.setHeader('content-type', 'text/markdown; charset=utf-8')
    res.setHeader('content-disposition', `attachment; filename="${safeFilename(bound.name)}-report.md"`)
    res.statusCode = 200
    res.end(markdown)
  })

  // 10. Raw SARIF 2.1.0 case export download
  rawRoute(`${ROUTE_BASE}/case/sarif`, async (req, res) => {
    requireMethod(req, 'GET')
    const sessionId = queryParam(req, 'sessionId')
    const bound = sessionId !== undefined ? await getBoundCase(sessionId) : undefined
    if (bound === undefined || bound === null) {
      throw new HttpError(400, 'no active case for this session')
    }
    const sarif = await renderCaseSarif(bound.dir)
    res.setHeader('content-type', 'application/sarif+json; charset=utf-8')
    res.setHeader('content-disposition', `attachment; filename="${safeFilename(bound.name)}.sarif.json"`)
    res.statusCode = 200
    res.end(JSON.stringify(sarif, null, 2))
  })

  // 11. Cross-platform external CLI catalog + local probe
  jsonRoute(`${ROUTE_BASE}/tools`, async (req) => {
    requireMethod(req, 'GET')
    const q = queryParam(req, 'q')
    const domain = queryParam(req, 'domain')
    const tools = await probeCatalog(filterCatalog(q, domain))
    return { platform: process.platform, tools }
  })

  // 12. Settings + stream intercept summary (save errors surface as HTTP 500)
  jsonRoute(`${ROUTE_BASE}/settings`, async (req) => {
    const method = requestMethod(req)
    if (method === 'GET') {
      return { settings: loadSettings(), intercept: getInterceptSummary(30) }
    }
    if (method !== 'POST') {
      throw new HttpError(405, 'GET or POST required')
    }
    requireJson(req)
    const body = asRecord(await readJsonBody(req))
    const settings = saveSettings(body)
    return { settings, intercept: getInterceptSummary(30) }
  })

  onContextDispose(ctx, () => {
    for (const dispose of disposers) {
      try { dispose() } catch { /* ignore host teardown errors */ }
    }
    disposers.length = 0
    seen.clear()
  })
}
