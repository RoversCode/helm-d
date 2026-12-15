// On-demand release update check (GitHub Releases → npm registry fallback)
// using zero-dependency SemVer 2.0.0 comparison so dev/newer builds never
// falsely report an update.

import { requestText } from './http.js'

const REPO = 'ADWMC/helm-d'
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`
const CACHE_TTL_MS = 10 * 60_000

export interface UpdateInfo {
  current: string
  latest: string | null
  updateAvailable: boolean
  releaseUrl: string
  releaseNotes: string[]
  checkedAt: string
  error?: string
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

const cache = new Map<string, { at: number; info: UpdateInfo }>()

export function normalizeVersion(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/^v/i, '') : ''
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw).split('+')[0] ?? ''
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').filter(Boolean) : [],
  }
}

/**
 * SemVer 2.0.0 ordering: returns true strictly when `latest > current`.
 * Invalid or identical versions return false (never false-positive on dev builds).
 */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest)
  const b = parseSemver(current)
  if (a === null || b === null) return false

  if (a.major !== b.major) return a.major > b.major
  if (a.minor !== b.minor) return a.minor > b.minor
  if (a.patch !== b.patch) return a.patch > b.patch

  // Release without prerelease outranks prerelease on identical major.minor.patch.
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return false
  if (a.prerelease.length === 0) return true
  if (b.prerelease.length === 0) return false

  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i++) {
    const ai = a.prerelease[i]
    const bi = b.prerelease[i]
    if (ai === undefined) return false
    if (bi === undefined) return true
    if (ai === bi) continue
    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) return Number(ai) > Number(bi)
    if (aNum !== bNum) return !aNum // numeric identifiers have lower precedence than non-numeric
    return ai > bi
  }
  return false
}

/** Extract up to 6 concise release-note lines from a GitHub release body. */
export function parseReleaseNotes(body: unknown): string[] {
  if (typeof body !== 'string') return []
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const bullets = lines
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').slice(0, 180))
  const source = bullets.length > 0
    ? bullets
    : lines.filter((line) => !line.startsWith('#')).map((line) => line.slice(0, 180))
  return source.slice(0, 6)
}

async function latestFromGithub(): Promise<{ version: string; url: string; notes: string[] }> {
  const response = await requestText(`https://api.github.com/repos/${REPO}/releases/latest`, {
    method: 'GET',
    headers: { accept: 'application/vnd.github+json' },
  })
  if (response.status !== 200) throw new Error(`GitHub HTTP ${String(response.status)}`)
  const data = JSON.parse(response.text) as { tag_name?: unknown; html_url?: unknown; body?: unknown }
  const version = normalizeVersion(data.tag_name)
  if (version === '') throw new Error('GitHub release carries no tag_name')
  return {
    version,
    url: typeof data.html_url === 'string' && data.html_url ? data.html_url : RELEASES_URL,
    notes: parseReleaseNotes(data.body),
  }
}

async function latestFromNpm(): Promise<string> {
  const response = await requestText('https://registry.npmjs.org/@adwmc/helm-d/latest', {
    method: 'GET',
    headers: { accept: 'application/json' },
  })
  if (response.status !== 200) throw new Error(`npm HTTP ${String(response.status)}`)
  const data = JSON.parse(response.text) as { version?: unknown }
  const version = normalizeVersion(data.version)
  if (version === '') throw new Error('npm registry carries no version')
  return version
}

/**
 * Compare `currentVersion` against the latest GitHub release (fallback: npm).
 * Cached for 10 minutes unless `force` is true. Network failures populate `error`
 * rather than throwing.
 */
export async function checkForUpdate(currentVersion: string, force = false): Promise<UpdateInfo> {
  const current = normalizeVersion(currentVersion) || '0.0.0'
  if (!force) {
    const hit = cache.get(current)
    if (hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS) {
      return hit.info
    }
  }
  const base: UpdateInfo = {
    current,
    latest: null,
    updateAvailable: false,
    releaseUrl: RELEASES_URL,
    releaseNotes: [],
    checkedAt: new Date().toISOString(),
  }
  try {
    const gh = await latestFromGithub()
    const info: UpdateInfo = {
      ...base,
      latest: gh.version,
      updateAvailable: isNewerVersion(gh.version, current),
      releaseUrl: gh.url,
      releaseNotes: gh.notes,
    }
    cache.set(current, { at: Date.now(), info })
    return info
  } catch (githubError) {
    try {
      const npmVersion = await latestFromNpm()
      const info: UpdateInfo = {
        ...base,
        latest: npmVersion,
        updateAvailable: isNewerVersion(npmVersion, current),
      }
      cache.set(current, { at: Date.now(), info })
      return info
    } catch (npmError) {
      const ghMsg = githubError instanceof Error ? githubError.message : String(githubError)
      const npmMsg = npmError instanceof Error ? npmError.message : String(npmError)
      return { ...base, error: `github: ${ghMsg}; npm: ${npmMsg}` }
    }
  }
}
