// Host-plane entrypoint for @adwmc/helm-d.
// Evaluates preset patch compatibility read-only (never mutates node_modules
// and never overwrites operator settings.json on boot) and registers the
// workbench HTTP API on `webServer`.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { registerHelmdApi } from './api-routes.js'
import { packageRoot } from './seam.js'

export const name = 'helmd-health'
// Cordis 4 treats every object key in `inject` as a required service name (not `{ optional: [...] }`);
// `apply()` attaches to `webServer` conditionally via `ctx.inject(['webServer'], ...)` so non-web
// profiles (TUI/headless) activate cleanly and web profiles register routes as soon as `webServer` mounts.
export const inject: readonly string[] = []

const FINGERPRINT_RE = /^# gen-preset: host=([0-9a-f]{64})/m

const HOST_STANDARD_TAILS: readonly string[][] = [
  ['@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml'],
  ['@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-agent-presets', 'presets', 'standard', 'agent.cordis.yml'],
  ['@deepseek-ai', 'dsh', 'config', 'agent-presets', 'standard', 'agent.cordis.yml'],
]

const HOST_STANDARD_HOISTED_TAIL: readonly string[] = [
  '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml',
]
const HOST_DSH_PKG_TAIL: readonly string[] = ['@deepseek-ai', 'dsh', 'package.json']

const DESKTOP_ASAR_ENTRIES: readonly string[] = [
  'dsh/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml',
  'dsh/node_modules/@deepseek-ai/dsh-agent-presets/presets/standard/agent.cordis.yml',
]

export interface PresetHealthStatus {
  status: 'OK' | 'HOST_UPGRADED' | 'NOT_GENERATED' | 'LEGACY_PRESET' | 'UNKNOWN'
  detail: string
  needsRestart: boolean
  hostFingerprint?: string
  presetFingerprint?: string
  hostPath?: string
  presetPath?: string
}

/**
 * Zero-dependency reader for a single UTF-8 file inside an Electron `app.asar`
 * archive (supports `unpacked` entries beside `<archive>.unpacked`). Returns
 * `null` on any unreadable, missing, or truncated archive.
 */
export function readAsarEntry(archive: string, entry: string): string | null {
  let buf: Buffer
  try { buf = readFileSync(archive) } catch { return null }
  const jsonStart = buf.indexOf('{"files"')
  if (jsonStart < 0) return null

  let depth = 0
  let end = -1
  let inStr = false
  let esc = false
  for (let i = jsonStart; i < buf.length; i++) {
    const c = buf[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === 0x5c) esc = true
      else if (c === 0x22) inStr = false
      continue
    }
    if (c === 0x22) inStr = true
    else if (c === 0x7b) depth++
    else if (c === 0x7d && --depth === 0) { end = i + 1; break }
  }
  if (end < 0) return null

  let header: { files?: Record<string, unknown> }
  try { header = JSON.parse(buf.subarray(jsonStart, end).toString('utf8')) } catch { return null }

  let map: unknown = header.files
  let node: unknown = null
  for (const part of entry.split(/[/\\]/)) {
    if (map === null || typeof map !== 'object') return null
    node = (map as Record<string, unknown>)[part]
    if (node === null || node === undefined || typeof node !== 'object') return null
    map = (node as { files?: unknown }).files
  }
  if (node === null || typeof node !== 'object') return null
  const record = node as { size?: unknown; offset?: unknown; unpacked?: unknown }
  if (typeof record.size !== 'number') return null
  if (record.unpacked === true) {
    try { return readFileSync(join(`${archive}.unpacked`, ...entry.split(/[/\\]/)), 'utf8') } catch { return null }
  }
  const base = (end + 3) & ~3
  const start = base + Number(record.offset)
  if (start + record.size > buf.length) return null
  return buf.subarray(start, start + record.size).toString('utf8')
}

export const extractStandardFromAsar = readAsarEntry

function desktopAsarCandidates(): string[] {
  const out: string[] = []
  const push = (p: string | undefined) => { if (p && p.trim() !== '') out.push(p) }
  const pinned = process.env.DSH_DESKTOP_APP_ASAR?.trim()
  if (pinned) push(resolve(pinned))

  const exeDir = dirname(process.execPath ?? '')
  if (exeDir !== '' && exeDir !== '.') {
    push(join(exeDir, 'resources', 'app.asar'))
    push(join(exeDir, '..', 'Resources', 'app.asar'))
  }
  const resourcesPath = (process as unknown as { resourcesPath?: unknown }).resourcesPath
  if (typeof resourcesPath === 'string' && resourcesPath !== '') push(join(resourcesPath, 'app.asar'))

  const app = 'DeepSeek Harness'
  if (process.env.LOCALAPPDATA) push(join(process.env.LOCALAPPDATA, 'Programs', app, 'resources', 'app.asar'))
  if (process.env.PROGRAMFILES) push(join(process.env.PROGRAMFILES, app, 'resources', 'app.asar'))
  const pf86 = process.env['PROGRAMFILES(X86)']
  if (pf86) push(join(pf86, app, 'resources', 'app.asar'))
  push('/Applications/DeepSeek Harness.app/Contents/Resources/app.asar')
  if (process.env.HOME) push(join(process.env.HOME, 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'app.asar'))
  push('/opt/DeepSeek Harness/resources/app.asar')

  const sep = process.platform === 'win32' ? ';' : ':'
  for (const raw of (process.env.PATH ?? '').split(sep)) {
    const dir = raw.replace(/[\\/]+$/, '')
    if (dir !== '') push(join(dir, '..', '..', '..', 'resources', 'app.asar'))
  }
  return [...new Set(out)]
}

function readHostStandardText(located: string): string {
  const bang = located.indexOf('!')
  if (bang <= 0) return readFileSync(located, 'utf8')
  const archive = located.slice(0, bang)
  const entry = located.slice(bang + 1)
  const text = readAsarEntry(archive, entry)
  if (text === null) throw new Error(`cannot read ${entry} from ${archive}`)
  return text
}

function locateHostStandard(): string | null {
  const env = process.env.DSH_HOST_STANDARD_YML?.trim()
  if (env && existsSync(env)) return env
  for (const archive of desktopAsarCandidates()) {
    for (const entry of DESKTOP_ASAR_ENTRIES) {
      if (readAsarEntry(archive, entry) !== null) return `${archive}!${entry}`
    }
  }
  const bases: string[] = []
  const installDir = process.env.DSH_INSTALL_DIR?.trim()
  if (installDir) {
    const abs = resolve(installDir)
    bases.push(join(abs, 'node_modules'), abs)
  }
  if (process.env.DSH_NODE_MODULES?.trim()) {
    bases.push(resolve(process.env.DSH_NODE_MODULES.trim()))
  }
  // When running inside the live `dsh` process, walk up from the entrypoint
  // (`process.argv[1]`) to locate the owning node_modules (nested or hoisted).
  const entryArg = process.argv[1]?.trim()
  if (entryArg) {
    let cur = dirname(resolve(entryArg))
    try { cur = dirname(realpathSync(resolve(entryArg))) } catch { /* keep unresolved */ }
    for (let i = 0; i < 8; i++) {
      if (existsSync(join(cur, ...HOST_DSH_PKG_TAIL))) bases.push(cur)
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }
  if (process.env.APPDATA) bases.push(join(process.env.APPDATA, 'npm', 'node_modules'))
  bases.push('/usr/local/lib/node_modules', '/usr/lib/node_modules')
  const sep = process.platform === 'win32' ? ';' : ':'
  for (const raw of (process.env.PATH ?? '').split(sep)) {
    const dir = raw.replace(/[\\/]+$/, '')
    if (dir !== '') {
      bases.push(
        join(dir, 'node_modules'),
        join(dir, 'lib', 'node_modules'),
        join(dir, '..', 'lib', 'node_modules'),
        join(dir, '..', 'node_modules'),
      )
    }
  }
  const seenBases = new Set<string>()
  for (const base of bases) {
    if (!base) continue
    const norm = process.platform === 'win32' ? base.toLowerCase() : base
    if (seenBases.has(norm)) continue
    seenBases.add(norm)
    for (const tail of HOST_STANDARD_TAILS) {
      const candidate = join(base, ...tail)
      if (existsSync(candidate)) return candidate
    }
    if (existsSync(join(base, ...HOST_DSH_PKG_TAIL))) {
      const hoisted = join(base, ...HOST_STANDARD_HOISTED_TAIL)
      if (existsSync(hoisted)) return hoisted
    }
  }
  return null
}

function presetPatchPath(): string {
  const env = process.env.HELMD_PRESET_PATCH?.trim()
  if (env) return resolve(env)
  try {
    return fileURLToPath(new URL('../preset.generated.patch.yml', import.meta.url))
  } catch {
    return join(packageRoot(import.meta.url), 'preset.generated.patch.yml')
  }
}

function packageVersion(): string {
  try {
    const pkgPath = join(packageRoot(import.meta.url), 'package.json')
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown }
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

/** Read-only check comparing `preset.generated.patch.yml` against the installed dsh standard. */
export function evaluatePresetHealth(): PresetHealthStatus {
  const presetPath = presetPatchPath()
  if (!existsSync(presetPath)) {
    return {
      status: 'NOT_GENERATED',
      detail: `preset.generated.patch.yml not found (${presetPath}); regenerate via node scripts/gen-preset.mjs and restart dsh.`,
      needsRestart: true,
      presetPath,
    }
  }

  let presetText = ''
  try {
    presetText = readFileSync(presetPath, 'utf8')
  } catch {
    return { status: 'UNKNOWN', detail: `unable to read ${presetPath}`, needsRestart: false, presetPath }
  }

  const fpMatch = FINGERPRINT_RE.exec(presetText)
  if (!fpMatch) {
    return {
      status: 'LEGACY_PRESET',
      detail: 'preset.generated.patch.yml has no gen-preset fingerprint header; regenerate and restart dsh.',
      needsRestart: true,
      presetPath,
    }
  }

  const presetFp = fpMatch[1]
  const hostPath = locateHostStandard()
  if (!hostPath) {
    return {
      status: 'OK',
      detail: `preset patch loaded (${presetFp.slice(0, 12)}); installed host standard not probed.`,
      needsRestart: false,
      presetFingerprint: presetFp.slice(0, 12),
      presetPath,
    }
  }

  try {
    const hostText = readHostStandardText(hostPath).replace(/\r\n/g, '\n')
    const hostHash = createHash('sha256').update(hostText, 'utf8').digest('hex')
    if (hostHash !== presetFp) {
      return {
        status: 'HOST_UPGRADED',
        detail: `dsh host upgraded (${presetFp.slice(0, 12)} → ${hostHash.slice(0, 12)}); update helm-d or regenerate preset patch and restart dsh.`,
        needsRestart: true,
        hostFingerprint: hostHash.slice(0, 12),
        presetFingerprint: presetFp.slice(0, 12),
        hostPath,
        presetPath,
      }
    }
    return {
      status: 'OK',
      detail: `preset patch matches installed dsh standard (${hostHash.slice(0, 12)}).`,
      needsRestart: false,
      hostFingerprint: hostHash.slice(0, 12),
      presetFingerprint: presetFp.slice(0, 12),
      hostPath,
      presetPath,
    }
  } catch {
    return {
      status: 'UNKNOWN',
      detail: `host standard at ${hostPath} is unreadable.`,
      needsRestart: false,
      presetFingerprint: presetFp.slice(0, 12),
      hostPath,
      presetPath,
    }
  }
}

export function apply(ctx: Context): void {
  const version = packageVersion()
  const mount = (webCtx: Context): void => {
    try {
      const health = evaluatePresetHealth()
      registerHelmdApi(webCtx, {
        version,
        getHealthStatus: () => ({
          status: health.status,
          detail: health.detail,
          needsRestart: health.needsRestart,
        }),
      })
    } catch (error) {
      console.error(`[helmd-health] API route registration failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (typeof (ctx as any).inject === 'function') {
    ;(ctx as any).inject(['webServer'], mount)
  } else if ((ctx as any).webServer) {
    mount(ctx)
  }
}
