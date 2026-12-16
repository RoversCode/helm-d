// Case workspace core — disk-backed investigations, concurrency-safe evidence
// persistence, findings register, and Markdown/SARIF report projection.

import { createHash } from 'node:crypto'
import {
  constants as fsConstants,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { appendFile, copyFile, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { assertWithinRoot } from './seam.js'

export const FINDING_SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number]

export const FINDING_STATUSES = ['candidate', 'verified', 'false_positive', 'fixed'] as const
export type FindingStatus = (typeof FINDING_STATUSES)[number]

export const CASE_OUTCOMES = ['completed', 'inconclusive', 'blocked', 'budget_exhausted'] as const
export type CaseOutcome = (typeof CASE_OUTCOMES)[number]

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
}

export interface CaseMeta {
  name: string
  dir: string
  goal: string
  status: 'open' | CaseOutcome
  scope?: string[]
  samples?: Array<{ name: string; sha256: string }>
  createdAt: string
  updatedAt: string
  summary?: string
}

export interface EvidenceMeta {
  id: string
  file: string
  label: string
  summary: string
  sha256: string
  bytes: number
  cmd?: string
  ts: string
}

export interface Finding {
  id: string
  title: string
  severity: FindingSeverity
  status: FindingStatus
  detail: string
  evidenceIds: string[]
  reproCmd: string
  target?: string
  createdAt: string
  updatedAt: string
}

export interface FindingUpsertInput {
  id?: string
  title: string
  severity: FindingSeverity
  detail: string
  evidenceIds: string[]
  reproCmd: string
  target?: string
  status?: FindingStatus
}

export interface DiskCaseSummary {
  name: string
  dir: string
  goal: string
  status: 'open' | CaseOutcome
  evidenceCount: number
  findingCount: number
  updatedAt: string
}

export interface CaseQuickSummary {
  evidenceCount: number
  recentEvidence: Array<{ id: string; label: string }>
  findings: Array<{ id: string; severity: FindingSeverity; status: FindingStatus; title: string }>
}

export function isFindingSeverity(value: unknown): value is FindingSeverity {
  return typeof value === 'string' && (FINDING_SEVERITIES as readonly string[]).includes(value)
}

export function isFindingStatus(value: unknown): value is FindingStatus {
  return typeof value === 'string' && (FINDING_STATUSES as readonly string[]).includes(value)
}

export function isCaseOutcome(value: unknown): value is CaseOutcome {
  return typeof value === 'string' && (CASE_OUTCOMES as readonly string[]).includes(value)
}

// ── Per-case async lock (serializes concurrent writes inside one case dir) ──

const caseLocks = new Map<string, Promise<void>>()

async function withCaseLock<T>(caseDir: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(caseDir)
  const prev = caseLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const tail = prev.then(() => gate, () => gate)
  caseLocks.set(key, tail)
  await prev.catch(() => {})
  try {
    return await fn()
  } finally {
    release()
    if (caseLocks.get(key) === tail) caseLocks.delete(key)
  }
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const temp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    await writeFile(temp, content, 'utf8')
    await rename(temp, filePath)
  } catch (error) {
    try { await unlink(temp) } catch { /* ignore cleanup failure */ }
    throw error
  }
}

function writeFileAtomicSync(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const temp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    writeFileSync(temp, content, 'utf8')
    renameSync(temp, filePath)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* ignore cleanup failure */ }
    throw error
  }
}

// ── Session binding ──────────────────────────────────────────────────────────

const bindings = new Map<string, CaseMeta>()

function sessionBindingPath(sessionId: string): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const key = createHash('sha256').update(sessionId).digest('hex')
  return join(home, 'storages', 'helmd', 'sessions', `${key}.json`)
}

function readCaseMetaSync(caseDir: string): CaseMeta | null {
  const metaPath = join(caseDir, 'case.json')
  if (existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<CaseMeta>
      if (parsed && typeof parsed === 'object') {
        return normalizeCaseMeta(caseDir, parsed)
      }
    } catch { /* fall through to CASE.md */ }
  }
  const mdPath = join(caseDir, 'CASE.md')
  if (!existsSync(mdPath)) return null
  try {
    return parseCaseMdMeta(caseDir, readFileSync(mdPath, 'utf8'))
  } catch {
    return null
  }
}

function normalizeCaseMeta(caseDir: string, raw: Partial<CaseMeta>): CaseMeta {
  const dir = resolve(caseDir)
  const rawStatus = raw.status
  const status: CaseMeta['status'] = rawStatus === 'open' || isCaseOutcome(rawStatus) ? rawStatus : 'open'
  const now = new Date().toISOString()
  return {
    name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : basename(dir),
    dir,
    goal: typeof raw.goal === 'string' && raw.goal.trim() !== '' ? raw.goal.trim() : 'unspecified',
    status,
    ...(Array.isArray(raw.scope) && raw.scope.length > 0 ? { scope: raw.scope.map(String) } : {}),
    ...(Array.isArray(raw.samples) && raw.samples.length > 0 ? { samples: raw.samples } : {}),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
    ...(typeof raw.summary === 'string' && raw.summary.trim() !== '' ? { summary: raw.summary.trim() } : {}),
  }
}

function parseCaseMdMeta(caseDir: string, md: string): CaseMeta {
  const statusRaw = /^status:\s*(\S+)/m.exec(md)?.[1]?.trim()
  const goal = /^goal:\s*(.*)$/m.exec(md)?.[1]?.trim() || 'unspecified'
  const scopeRaw = /^scope:\s*(.*)$/m.exec(md)?.[1]?.trim()
  const summary = /^summary:\s*(.*)$/m.exec(md)?.[1]?.trim()
  const status: CaseMeta['status'] = statusRaw === 'open' || isCaseOutcome(statusRaw) ? statusRaw : 'open'
  return normalizeCaseMeta(caseDir, {
    name: basename(caseDir),
    goal,
    status,
    ...(scopeRaw ? { scope: scopeRaw.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
    ...(summary ? { summary } : {}),
  })
}

export function bindCase(sessionId: string | undefined, meta: CaseMeta): void {
  const key = sessionId ?? '__global__'
  bindings.set(key, meta)
  if (!sessionId) return
  writeFileAtomicSync(
    sessionBindingPath(sessionId),
    JSON.stringify({ sessionId, ...meta, boundAt: new Date().toISOString() }, null, 2) + '\n',
  )
}

export function getBoundCase(sessionId?: string): CaseMeta | undefined {
  const key = sessionId ?? '__global__'
  const cached = bindings.get(key)
  if (cached) {
    const fresh = readCaseMetaSync(cached.dir)
    if (fresh) {
      bindings.set(key, fresh)
      return fresh
    }
    return existsSync(cached.dir) ? cached : undefined
  }
  if (!sessionId) return undefined
  try {
    const parsed = JSON.parse(readFileSync(sessionBindingPath(sessionId), 'utf8')) as Partial<CaseMeta> | null
    if (parsed && typeof parsed.dir === 'string') {
      const dir = resolve(parsed.dir)
      const fresh = readCaseMetaSync(dir)
      if (fresh) {
        bindings.set(key, fresh)
        return fresh
      }
    }
  } catch { /* unbound session */ }
  return undefined
}

export function unbindCase(sessionId?: string): CaseMeta | undefined {
  const key = sessionId ?? '__global__'
  const prev = bindings.get(key)
  bindings.delete(key)
  if (sessionId) {
    try { unlinkSync(sessionBindingPath(sessionId)) } catch { /* already absent */ }
  }
  return prev
}

/** Root directory for cases: explicit root > HELMD_CASES_DIR > process.cwd(). */
export function casesRoot(root?: string): string {
  const base = root?.trim() || process.env.HELMD_CASES_DIR?.trim() || process.cwd()
  return resolve(base, 'helmd-cases')
}

export function slugify(text: string, max = 48): string {
  const clean = text
    .replace(/[\\/:\*\?"<>\|]+/g, ' ')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '')
  return clean || 'case'
}

function today(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function nowStamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

async function sha256File(filePath: string): Promise<string> {
  return await new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolveHash(hash.digest('hex')))
    stream.on('error', reject)
  })
}

/** Look up a case by folder name under `casesRoot(root)` and bind it to `sessionId`. */
export async function bindCaseByName(
  sessionId: string,
  name: string,
  root?: string,
): Promise<CaseMeta | null> {
  const trimmed = name.trim()
  if (!trimmed) return null
  const base = casesRoot(root)
  const dirPath = assertWithinRoot(base, trimmed)
  if (!existsSync(base)) return null
  const meta = await getCaseMeta(dirPath)
  if (!meta) return null
  bindCase(sessionId, meta)
  return meta
}

export async function getCaseMeta(caseDir: string): Promise<CaseMeta | null> {
  const metaPath = join(caseDir, 'case.json')
  try {
    const parsed = JSON.parse(await readFile(metaPath, 'utf8')) as Partial<CaseMeta>
    if (parsed && typeof parsed === 'object') return normalizeCaseMeta(caseDir, parsed)
  } catch { /* fall back to CASE.md */ }
  try {
    const md = await readFile(join(caseDir, 'CASE.md'), 'utf8')
    return parseCaseMdMeta(caseDir, md)
  } catch {
    return null
  }
}

export async function createCase(opts: {
  goal: string
  samples?: string[]
  name?: string
  scope?: string[]
  root?: string
}): Promise<CaseMeta> {
  const base = casesRoot(opts.root)
  const samples = opts.samples ?? []
  const slug = slugify(opts.name?.trim() || opts.goal || basename(samples[0] ?? ''))
  const baseName = /^\d{4}-\d{2}-\d{2}-/.test(slug) ? slug : `${today()}-${slug}`

  // Atomically reserve a unique case directory so concurrent createCase calls never collide.
  await mkdir(base, { recursive: true })
  let name = ''
  let dir = ''
  let reserved = false
  for (let suffix = 1; suffix <= 1000; suffix++) {
    const candidate = suffix === 1 ? baseName : `${baseName}-${suffix}`
    const candidateDir = assertWithinRoot(base, candidate)
    try {
      await mkdir(candidateDir)
      name = candidate
      dir = candidateDir
      reserved = true
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') continue
      throw error
    }
  }
  if (!reserved) throw new Error('failed to allocate unique case directory')

  for (const sub of ['sample', 'evidence', 'scripts']) {
    await mkdir(join(dir, sub), { recursive: true })
  }

  const now = new Date().toISOString()
  const sampleRecords: Array<{ name: string; sha256: string }> = []
  const sampleLines: string[] = []

  const caseMdInit = [
    `# CASE ${name}`,
    'status: open',
    ...(opts.scope && opts.scope.length > 0 ? [`scope: ${opts.scope.join(', ')}`] : []),
    `goal: ${opts.goal}`,
    '',
    '## timeline',
    `- [${nowStamp()}] BEGIN — created by begin_case`,
    '',
  ].join('\n')
  await writeFileAtomic(join(dir, 'CASE.md'), caseMdInit)

  const usedSampleNames = new Set<string>()
  const sampleDir = join(dir, 'sample')
  for (const samplePath of samples) {
    const absSample = resolve(samplePath)
    if (!existsSync(absSample)) throw new Error(`sample not found: ${samplePath}`)
    const rawName = basename(absSample)
    const ext = extname(rawName)
    const stem = ext ? rawName.slice(0, -ext.length) : rawName
    let archivedName = rawName
    let dest = assertWithinRoot(sampleDir, archivedName)
    for (let i = 2; usedSampleNames.has(archivedName.toLowerCase()) || existsSync(dest); i++) {
      archivedName = `${stem}-${i}${ext}`
      dest = assertWithinRoot(sampleDir, archivedName)
    }
    usedSampleNames.add(archivedName.toLowerCase())
    await copyFile(absSample, dest, fsConstants.COPYFILE_EXCL)
    const sha = await sha256File(dest)
    sampleRecords.push({ name: archivedName, sha256: sha })
    sampleLines.push(`  - sample/${archivedName} sha256:${sha}`)
    await saveEvidence(
      dir,
      'sha256',
      `${sha}  ${archivedName}\nsource: ${absSample}\n`,
      `sample hash: ${archivedName}`,
    )
  }

  if (sampleLines.length > 0) {
    const md = await readFile(join(dir, 'CASE.md'), 'utf8')
    await writeFileAtomic(
      join(dir, 'CASE.md'),
      md.replace(/^goal: .*$/m, (line) => `${line}\nsamples:\n${sampleLines.join('\n')}`),
    )
  }

  const meta: CaseMeta = {
    name,
    dir,
    goal: opts.goal,
    status: 'open',
    ...(opts.scope && opts.scope.length > 0 ? { scope: [...opts.scope] } : {}),
    ...(sampleRecords.length > 0 ? { samples: sampleRecords } : {}),
    createdAt: now,
    updatedAt: now,
  }
  await writeFileAtomic(join(dir, 'case.json'), JSON.stringify(meta, null, 2) + '\n')
  return meta
}

export async function listCasesOnDisk(root?: string): Promise<DiskCaseSummary[]> {
  const base = casesRoot(root)
  if (!existsSync(base)) return []
  try {
    const entries = await readdir(base, { withFileTypes: true })
    const results: DiskCaseSummary[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = join(base, entry.name)
      const meta = await getCaseMeta(dir)
      if (!meta) continue
      const [evMeta, findings] = await Promise.all([
        listEvidenceMeta(dir),
        loadFindings(dir),
      ])
      results.push({
        name: meta.name,
        dir: meta.dir,
        goal: meta.goal,
        status: meta.status,
        evidenceCount: evMeta.length,
        findingCount: findings.length,
        updatedAt: meta.updatedAt,
      })
    }
    results.sort((a, b) => b.name.localeCompare(a.name))
    return results
  } catch {
    return []
  }
}

export async function appendTimeline(caseDir: string, line: string): Promise<void> {
  await appendFile(join(caseDir, 'CASE.md'), `- [${nowStamp()}] ${line}\n`, 'utf8')
}

export async function loadCaseMd(caseDir: string): Promise<string> {
  return await readFile(join(caseDir, 'CASE.md'), 'utf8')
}

// ── Evidence store (full content, atomic/exclusive writes, meta-only dedup) ──

function evidenceOrder(id: string): number {
  const match = /^E-(\d+)$/.exec(id)
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
}

export async function listEvidenceMeta(caseDir: string): Promise<EvidenceMeta[]> {
  const evDir = join(caseDir, 'evidence')
  const files = await readdir(evDir).catch(() => [] as string[])
  const metas: EvidenceMeta[] = []
  const coveredIds = new Set<string>()

  for (const file of files) {
    if (!file.endsWith('.meta.json')) continue
    try {
      const parsed = JSON.parse(await readFile(join(evDir, file), 'utf8')) as Partial<EvidenceMeta> & { tool?: string }
      if (typeof parsed.id === 'string' && typeof parsed.sha256 === 'string') {
        coveredIds.add(parsed.id)
        metas.push({
          id: parsed.id,
          file: typeof parsed.file === 'string' ? parsed.file : file.replace(/\.meta\.json$/, '.txt'),
          label: typeof parsed.label === 'string' ? parsed.label : (typeof parsed.tool === 'string' ? parsed.tool : 'output'),
          summary: typeof parsed.summary === 'string' ? parsed.summary : '',
          sha256: parsed.sha256,
          bytes: typeof parsed.bytes === 'number' ? parsed.bytes : 0,
          ...(typeof parsed.cmd === 'string' && parsed.cmd.trim() !== '' ? { cmd: parsed.cmd.trim() } : {}),
          ts: typeof parsed.ts === 'string' ? parsed.ts : '',
        })
      }
    } catch { /* skip malformed meta */ }
  }

  // Fallback for legacy evidence files written without a .meta.json sidecar
  for (const file of files) {
    if (file.endsWith('.meta.json')) continue
    const match = /^(E-\d+)-(.+)\.txt$/.exec(file)
    if (!match || coveredIds.has(match[1])) continue
    metas.push({
      id: match[1],
      file,
      label: match[2],
      summary: '',
      sha256: '',
      bytes: 0,
      ts: '',
    })
  }

  return metas.sort((a, b) => evidenceOrder(a.id) - evidenceOrder(b.id) || a.id.localeCompare(b.id))
}

/**
 * Save complete raw evidence content into `<caseDir>/evidence/`.
 * Serialized via per-case mutex; deduplicates via `.meta.json` SHA-256 without
 * re-reading `.txt` files; creates new files exclusively with `flag: 'wx'`.
 */
export async function saveEvidence(
  caseDir: string,
  label: string,
  content: string,
  summary: string,
  opts: { cmd?: string } = {},
): Promise<{ id: string; file: string; path: string; sha256: string; bytes: number; dedup?: string }> {
  return await withCaseLock(caseDir, async () => {
    const evDir = join(caseDir, 'evidence')
    await mkdir(evDir, { recursive: true })

    const sha256 = createHash('sha256').update(content, 'utf8').digest('hex')
    const bytes = Buffer.byteLength(content, 'utf8')
    const metas = await listEvidenceMeta(caseDir)

    const dup = metas.find((m) => m.sha256 === sha256 && existsSync(join(evDir, m.file)))
    if (dup) {
      return {
        id: dup.id,
        file: dup.file,
        path: join(evDir, dup.file),
        sha256,
        bytes,
        dedup: dup.id,
      }
    }

    let nextNum = metas.reduce((best, m) => {
      const n = /^E-(\d+)$/.exec(m.id)
      return n ? Math.max(best, Number(n[1])) : best
    }, 0) + 1

    const safeLabel = label.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'output'
    let id = ''
    let file = ''
    let fullPath = ''
    let written = false

    for (let attempts = 0; attempts < 1000; attempts++) {
      id = `E-${String(nextNum).padStart(3, '0')}`
      file = `${id}-${safeLabel}.txt`
      fullPath = assertWithinRoot(evDir, file)
      try {
        await writeFile(fullPath, content, { encoding: 'utf8', flag: 'wx' })
        written = true
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
          nextNum++
          continue
        }
        throw error
      }
    }
    if (!written) throw new Error('failed to allocate unique evidence id')

    const meta: EvidenceMeta = {
      id,
      file,
      label: safeLabel,
      summary: summary.trim().slice(0, 200),
      sha256,
      bytes,
      ...(opts.cmd && opts.cmd.trim() !== '' ? { cmd: opts.cmd.trim() } : {}),
      ts: new Date().toISOString(),
    }
    await writeFileAtomic(join(evDir, `${id}-${safeLabel}.meta.json`), JSON.stringify(meta, null, 2) + '\n')
    await appendTimeline(caseDir, `${safeLabel} → ${id} (${bytes}B) — ${meta.summary || safeLabel}`)
    return { id, file, path: fullPath, sha256, bytes }
  })
}

/** Read an evidence file's UTF-8 content with optional character truncation for preview. */
export async function readEvidenceContent(
  caseDir: string,
  id: string,
  maxChars?: number,
): Promise<{ id: string; file: string; content: string; totalChars: number; truncated: boolean } | null> {
  const cleanId = id.trim().toUpperCase()
  if (!/^E-\d+$/.test(cleanId)) return null
  const evDir = join(caseDir, 'evidence')
  const metas = await listEvidenceMeta(caseDir)
  const hit = metas.find((m) => m.id.toUpperCase() === cleanId)
  if (!hit) return null

  let target: string
  try {
    target = assertWithinRoot(evDir, hit.file)
  } catch {
    return null
  }
  try {
    const raw = await readFile(target, 'utf8')
    const totalChars = raw.length
    const truncated = typeof maxChars === 'number' && maxChars > 0 && totalChars > maxChars
    return {
      id: hit.id,
      file: hit.file,
      content: truncated ? raw.slice(0, maxChars) : raw,
      totalChars,
      truncated,
    }
  } catch {
    return null
  }
}

export async function validateEvidenceIds(
  caseDir: string,
  ids: string[],
): Promise<{ ok: boolean; missing: string[]; known: string[] }> {
  const metas = await listEvidenceMeta(caseDir)
  const known = metas.map((m) => m.id)
  const knownSet = new Set(known)
  const missing = ids.filter((id) => !knownSet.has(id))
  return { ok: missing.length === 0, missing, known }
}

// ── Findings register (clean single source of truth: findings.json) ──────────

function findingsPath(caseDir: string): string {
  return join(caseDir, 'findings.json')
}

function normalizeFinding(raw: Record<string, unknown>, index: number): Finding {
  const now = new Date().toISOString()
  const rawStatus = raw.status
  // Map legacy status values gracefully without losing old cases
  const status: FindingStatus = isFindingStatus(rawStatus)
    ? rawStatus
    : rawStatus === 'rejected' || rawStatus === 'duplicate' || rawStatus === 'wontfix'
      ? 'false_positive'
      : 'candidate'
  const severity: FindingSeverity = isFindingSeverity(raw.severity) ? raw.severity : 'info'
  const repro = typeof raw.reproCmd === 'string'
    ? raw.reproCmd
    : typeof raw.repro === 'string'
      ? raw.repro
      : ''
  return {
    id: typeof raw.id === 'string' && /^F-\d+$/.test(raw.id) ? raw.id : `F-${String(index + 1).padStart(3, '0')}`,
    title: typeof raw.title === 'string' ? raw.title : '',
    severity,
    status,
    detail: typeof raw.detail === 'string' ? raw.detail : '',
    evidenceIds: Array.isArray(raw.evidenceIds) ? raw.evidenceIds.map(String) : [],
    reproCmd: repro,
    ...(typeof raw.target === 'string' && raw.target.trim() !== '' ? { target: raw.target.trim() } : {}),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
  }
}

export async function loadFindings(caseDir: string): Promise<Finding[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(findingsPath(caseDir), 'utf8'))
    if (Array.isArray(parsed)) {
      return parsed.map((entry, idx) =>
        normalizeFinding((entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>, idx),
      )
    }
  } catch { /* no findings yet */ }
  return []
}

/**
 * Create a new finding or update an existing one (when `input.id` is provided).
 * Enforces that every cited `evidenceIds` entry exists in `evidence/`.
 */
export async function upsertFinding(
  caseDir: string,
  input: FindingUpsertInput,
): Promise<{ finding: Finding; created: boolean }> {
  return await withCaseLock(caseDir, async () => {
    const title = input.title.trim()
    const detail = input.detail.trim()
    const reproCmd = input.reproCmd.trim()
    if (!title) throw new Error('finding title is required')
    if (!detail) throw new Error('finding detail is required')
    if (!reproCmd) throw new Error('repro_cmd is required')
    if (!isFindingSeverity(input.severity)) {
      throw new Error(`invalid severity "${String(input.severity)}" (expected: ${FINDING_SEVERITIES.join(' | ')})`)
    }
    const status: FindingStatus = input.status === undefined ? 'candidate' : input.status
    if (!isFindingStatus(status)) {
      throw new Error(`invalid status "${String(status)}" (expected: ${FINDING_STATUSES.join(' | ')})`)
    }

    const evidenceIds = [...new Set(input.evidenceIds.map((id) => id.trim()).filter(Boolean))]
    if (evidenceIds.length === 0) throw new Error('at least one evidence_id is required')
    const check = await validateEvidenceIds(caseDir, evidenceIds)
    if (!check.ok) {
      throw new Error(
        `unknown evidence ids: ${check.missing.join(', ')} (known: ${check.known.join(', ') || 'none'})`,
      )
    }

    const findings = await loadFindings(caseDir)
    const now = new Date().toISOString()

    if (input.id && input.id.trim() !== '') {
      const targetId = input.id.trim().toUpperCase()
      const existing = findings.find((f) => f.id.toUpperCase() === targetId)
      if (!existing) throw new Error(`unknown finding id: ${input.id}`)
      existing.title = title
      existing.severity = input.severity
      existing.status = status
      existing.detail = detail
      existing.evidenceIds = [...new Set([...existing.evidenceIds, ...evidenceIds])]
      existing.reproCmd = reproCmd
      if (input.target !== undefined) {
        if (input.target.trim() !== '') existing.target = input.target.trim()
        else delete existing.target
      }
      existing.updatedAt = now
      await writeFileAtomic(findingsPath(caseDir), JSON.stringify(findings, null, 2) + '\n')
      await appendTimeline(caseDir, `FINDING update ${existing.id} [${existing.severity}/${existing.status}] ${title}`)
      return { finding: existing, created: false }
    }

    const nextNum = findings.reduce((best, f) => {
      const m = /^F-(\d+)$/.exec(f.id)
      return m ? Math.max(best, Number(m[1])) : best
    }, 0) + 1

    const finding: Finding = {
      id: `F-${String(nextNum).padStart(3, '0')}`,
      title,
      severity: input.severity,
      status,
      detail,
      evidenceIds,
      reproCmd,
      ...(input.target && input.target.trim() !== '' ? { target: input.target.trim() } : {}),
      createdAt: now,
      updatedAt: now,
    }
    findings.push(finding)
    await writeFileAtomic(findingsPath(caseDir), JSON.stringify(findings, null, 2) + '\n')
    await appendTimeline(caseDir, `FINDING ${finding.id} [${finding.severity}/${finding.status}] ${title} (${evidenceIds.join(', ')})`)
    return { finding, created: true }
  })
}

export async function updateFindingStatus(
  caseDir: string,
  id: string,
  status: FindingStatus,
): Promise<Finding | null> {
  if (!isFindingStatus(status)) {
    throw new Error(`invalid finding status "${String(status)}" (expected: ${FINDING_STATUSES.join(' | ')})`)
  }
  return await withCaseLock(caseDir, async () => {
    const findings = await loadFindings(caseDir)
    const targetId = id.trim().toUpperCase()
    const finding = findings.find((f) => f.id.toUpperCase() === targetId)
    if (!finding) return null
    finding.status = status
    finding.updatedAt = new Date().toISOString()
    await writeFileAtomic(findingsPath(caseDir), JSON.stringify(findings, null, 2) + '\n')
    await appendTimeline(caseDir, `FINDING ${finding.id} → ${status}`)
    return finding
  })
}

// ── Close & report projection ────────────────────────────────────────────────

export async function closeCase(
  caseDir: string,
  summary: string,
  outcome: CaseOutcome = 'completed',
): Promise<CaseMeta> {
  if (!isCaseOutcome(outcome)) {
    throw new Error(`invalid outcome "${String(outcome)}" (expected: ${CASE_OUTCOMES.join(' | ')})`)
  }
  return await withCaseLock(caseDir, async () => {
    const existing = (await getCaseMeta(caseDir)) ?? normalizeCaseMeta(caseDir, {})
    const now = new Date().toISOString()
    const nextMeta: CaseMeta = {
      ...existing,
      status: outcome,
      summary: summary.trim(),
      updatedAt: now,
    }
    await writeFileAtomic(join(caseDir, 'case.json'), JSON.stringify(nextMeta, null, 2) + '\n')

    const md = await loadCaseMd(caseDir).catch(() => `# CASE ${nextMeta.name}\nstatus: open\ngoal: ${nextMeta.goal}\n\n## timeline\n`)
    let updatedMd = md.replace(/^status:\s*\S+/m, `status: ${outcome}`)
    if (/^summary:/m.test(updatedMd)) {
      updatedMd = updatedMd.replace(/^summary:.*$/m, `summary: ${nextMeta.summary}`)
    } else if (nextMeta.summary) {
      updatedMd = updatedMd.replace(/^goal:.*$/m, (line) => `${line}\nsummary: ${nextMeta.summary}`)
    }
    updatedMd = `${updatedMd.replace(/\n*$/, '\n')}- [${nowStamp()}] END (${outcome}) — ${nextMeta.summary || 'closed'}\n`
    await writeFileAtomic(join(caseDir, 'CASE.md'), updatedMd)

    // Render and write final Markdown report alongside CASE.md
    const report = await renderCaseReport(caseDir)
    await writeFileAtomic(join(caseDir, 'report.md'), report)
    return nextMeta
  })
}

function sortFindings(items: Finding[]): Finding[] {
  return items.slice().sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.id.localeCompare(b.id))
}

/**
 * Fast synchronous case dashboard summary for per-turn prompt injection.
 * Reads only `evidence/*.meta.json` (plus legacy `.txt` filenames) and
 * `findings.json` — never reads raw evidence `.txt` blobs, and returns an
 * empty summary gracefully on any filesystem or parse error.
 */
export function summarizeCaseSync(caseDir: string): CaseQuickSummary {
  const evidenceItems: Array<{ id: string; label: string }> = []
  const coveredIds = new Set<string>()
  const evDir = join(caseDir, 'evidence')

  try {
    const files = readdirSync(evDir)
    for (const file of files) {
      if (!file.endsWith('.meta.json')) continue
      try {
        const parsed = JSON.parse(readFileSync(join(evDir, file), 'utf8')) as Partial<EvidenceMeta> & { tool?: string }
        if (typeof parsed.id === 'string' && parsed.id.trim() !== '') {
          const id = parsed.id.trim()
          coveredIds.add(id)
          const label = typeof parsed.label === 'string' && parsed.label.trim() !== ''
            ? parsed.label.trim()
            : typeof parsed.tool === 'string' && parsed.tool.trim() !== ''
              ? parsed.tool.trim()
              : 'output'
          evidenceItems.push({ id, label })
        }
      } catch { /* skip malformed .meta.json */ }
    }

    for (const file of files) {
      if (file.endsWith('.meta.json')) continue
      const match = /^(E-\d+)-(.+)\.txt$/.exec(file)
      if (!match || coveredIds.has(match[1])) continue
      coveredIds.add(match[1])
      evidenceItems.push({ id: match[1], label: match[2] })
    }
  } catch { /* missing or unreadable evidence dir */ }

  evidenceItems.sort((a, b) => evidenceOrder(a.id) - evidenceOrder(b.id) || a.id.localeCompare(b.id))

  let findings: CaseQuickSummary['findings'] = []
  try {
    const parsed: unknown = JSON.parse(readFileSync(findingsPath(caseDir), 'utf8'))
    if (Array.isArray(parsed)) {
      const normalized = parsed.map((entry, idx) =>
        normalizeFinding((entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>, idx),
      )
      normalized.sort((a, b) => {
        const fpDiff = (a.status === 'false_positive' ? 1 : 0) - (b.status === 'false_positive' ? 1 : 0)
        if (fpDiff !== 0) return fpDiff
        const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
        if (sevDiff !== 0) return sevDiff
        return a.id.localeCompare(b.id)
      })
      findings = normalized.map((f) => ({
        id: f.id,
        severity: f.severity,
        status: f.status,
        title: f.title,
      }))
    }
  } catch { /* missing or unreadable findings.json */ }

  return {
    evidenceCount: evidenceItems.length,
    recentEvidence: evidenceItems.slice(-5),
    findings,
  }
}

export async function renderCaseReport(caseDir: string): Promise<string> {
  const [meta, findings, evidence] = await Promise.all([
    getCaseMeta(caseDir),
    loadFindings(caseDir),
    listEvidenceMeta(caseDir),
  ])
  const caseName = meta?.name ?? basename(caseDir)
  const active = sortFindings(findings.filter((f) => f.status !== 'false_positive'))
  const falsePositives = sortFindings(findings.filter((f) => f.status === 'false_positive'))

  const lines: string[] = [
    `# ${caseName} — Security Analysis Report`,
    '',
    `- **Goal**: ${meta?.goal ?? 'unspecified'}`,
    `- **Status**: ${meta?.status ?? 'open'}`,
    ...(meta?.scope && meta.scope.length > 0 ? [`- **Scope**: ${meta.scope.join(', ')}`] : []),
    ...(meta?.summary ? [`- **Summary**: ${meta.summary}`] : []),
    '',
  ]

  const renderGroup = (heading: string, list: Finding[]): void => {
    lines.push(`## ${heading}`, '')
    if (list.length === 0) {
      lines.push('_None._', '')
      return
    }
    for (const f of list) {
      lines.push(
        `### ${f.id} — ${f.title}`,
        `- **Severity**: ${f.severity}`,
        `- **Status**: ${f.status}`,
        ...(f.target ? [`- **Target**: ${f.target}`] : []),
        `- **Evidence**: ${f.evidenceIds.join(', ')}`,
        `- **Repro**: \`${f.reproCmd}\``,
        '',
        f.detail,
        '',
      )
    }
  }

  renderGroup('Findings', active)
  if (falsePositives.length > 0) renderGroup('False Positives', falsePositives)

  lines.push('## Evidence Index', '')
  if (evidence.length === 0) {
    lines.push('_None._', '')
  } else {
    lines.push('| ID | Label | Bytes | SHA-256 | Command / Summary |', '|---|---|---:|---|---|')
    for (const e of evidence) {
      const desc = (e.cmd ? `\`${e.cmd}\` — ` : '') + (e.summary || e.file)
      lines.push(`| ${e.id} | ${e.label} | ${e.bytes} | \`${e.sha256.slice(0, 12)}\` | ${desc.replace(/\|/g, '\\|')} |`)
    }
    lines.push('')
  }

  return lines.join('\n').replace(/\n+$/, '\n')
}

export async function renderCaseSarif(caseDir: string): Promise<Record<string, unknown>> {
  const [meta, findings] = await Promise.all([
    getCaseMeta(caseDir),
    loadFindings(caseDir),
  ])
  const caseName = meta?.name ?? basename(caseDir)
  const visible = sortFindings(findings.filter((f) => f.status !== 'false_positive'))
  const level = (severity: FindingSeverity): 'error' | 'warning' | 'note' =>
    severity === 'critical' || severity === 'high' ? 'error' : severity === 'medium' ? 'warning' : 'note'

  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [
      {
        tool: {
          driver: {
            name: 'helm-d',
            informationUri: 'https://github.com/RoversCode/helm-d',
            rules: visible.map((f) => ({ id: f.id, name: f.title })),
          },
        },
        results: visible.map((f) => ({
          ruleId: f.id,
          level: level(f.severity),
          message: { text: `${f.title}\n\n${f.detail}` },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.target ?? caseName },
              },
            },
          ],
          fingerprints: { 'helm-d/finding': f.id },
          properties: {
            id: f.id,
            severity: f.severity,
            status: f.status,
            evidenceIds: f.evidenceIds,
            reproCmd: f.reproCmd,
          },
        })),
      },
    ],
  }
}
