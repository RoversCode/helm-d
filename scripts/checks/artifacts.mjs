// Artifacts under test for the host-seam checks: the installed host `dsh-session`
// package plus helm-d's built output. One responsibility: locate and load them, or
// report their absence so a check can skip instead of guessing.
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const repoRoot = join(import.meta.dirname, '..', '..')
export const distDir = join(repoRoot, 'packages', 'helmd', 'dist')

const SESSION_NESTED_TAIL = ['@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-session', 'lib', 'index.js']
const SESSION_HOISTED_TAIL = ['@deepseek-ai', 'dsh-session', 'lib', 'index.js']
const DSH_PKG_TAIL = ['@deepseek-ai', 'dsh', 'package.json']

/**
 * Candidate `<prefix>/node_modules` roots that may hold an installed `@deepseek-ai/dsh`.
 *
 * Supports explicit overrides (`DSH_INSTALL_DIR`, `DSH_NODE_MODULES`), global
 * npm roots, and PATH-derived prefixes (including `<bin>/..` for Unix `bin/dsh`
 * and `<prefix>/node_modules/.bin`).
 */
export function candidateNodeModules() {
  const roots = []
  const installDir = process.env.DSH_INSTALL_DIR?.trim()
  if (installDir) {
    const abs = resolve(installDir)
    roots.push(join(abs, 'node_modules'), abs)
  }
  if (process.env.DSH_NODE_MODULES?.trim()) {
    roots.push(resolve(process.env.DSH_NODE_MODULES.trim()))
  }
  if (process.env.APPDATA) roots.push(join(process.env.APPDATA, 'npm', 'node_modules'))
  roots.push('/usr/local/lib/node_modules', '/usr/lib/node_modules')

  const sep = process.platform === 'win32' ? ';' : ':'
  for (const raw of (process.env.PATH ?? '').split(sep)) {
    const dir = raw.replace(/[\\/]+$/, '')
    if (dir === '') continue
    roots.push(
      join(dir, 'node_modules'),
      join(dir, 'lib', 'node_modules'),
      join(dir, '..', 'lib', 'node_modules'),
      join(dir, '..', 'node_modules'),
      dirname(dir),
    )
    // Follow a `dsh` executable symlink on PATH back to its owning node_modules.
    const binName = process.platform === 'win32' ? 'dsh.cmd' : 'dsh'
    const binPath = join(dir, binName)
    if (existsSync(binPath)) {
      try {
        const real = realpathSync(binPath)
        for (const anc of ancestors(real)) {
          if (existsSync(join(anc, ...DSH_PKG_TAIL))) roots.push(anc)
        }
      } catch { /* ignore broken symlink */ }
    }
  }

  return roots.filter((root) => typeof root === 'string' && root !== '')
}

/** Installed host `dsh-session` entry, or null when no `@deepseek-ai/dsh` host is observable. */
export function hostSessionEntry() {
  const seen = new Set()
  for (const root of candidateNodeModules()) {
    const key = root.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const nested = join(root, ...SESSION_NESTED_TAIL)
    if (existsSync(nested)) {
      try { return realpathSync(nested) } catch { return nested }
    }
    // Hoisted npm layout (e.g. `npm install --prefix <dir> @deepseek-ai/dsh`):
    // only accept a root that actually contains `@deepseek-ai/dsh`.
    if (existsSync(join(root, ...DSH_PKG_TAIL))) {
      const hoisted = join(root, ...SESSION_HOISTED_TAIL)
      if (existsSync(hoisted)) {
        try { return realpathSync(hoisted) } catch { return hoisted }
      }
    }
  }
  return null
}

/**
 * Construct a real host `SystemPrompt` instance compatible across both dsh 0.2.x
 * (plain string `personaPrefix`/`personaSuffix`) and dsh 0.3.x (`Volatile<string>`
 * fields materialized by `SystemPrompt.Config(...)`).
 */
export function createHostSystemPrompt(SystemPrompt, ctx, options = {}) {
  const config = typeof SystemPrompt.Config === 'function'
    ? SystemPrompt.Config(options)
    : options
  return new SystemPrompt(ctx, config)
}

/**
 * Construct a real host detached `Session` compatible across both dsh <= 0.2.3-alpha.3
 * (`dsh-session`'s `Session.create`) and dsh >= 0.2.3-alpha.4 / 0.3.x (split
 * `dsh-session-store` + `dsh-session-data` `ArraySessionData` + `Session.fromData`).
 */
export async function createHostSession(entry, ctx, id) {
  const sessionMod = await import(pathToFileURL(entry).href)
  if (typeof sessionMod.Session?.create === 'function') {
    const sid = typeof sessionMod.SessionId === 'function' ? sessionMod.SessionId(id) : id
    return sessionMod.Session.create(sid, [], undefined, 0)
  }
  const hostRequire = createRequire(entry)
  const storeMod = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-session-store')).href)
  const dataMod = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-session-data')).href)
  const sid = typeof sessionMod.SessionId === 'function' ? sessionMod.SessionId(id) : id
  class MemorySessionData extends dataMod.SessionDataService {
    createData(header, opts) {
      return new dataMod.ArraySessionData(
        sessionMod.checkSessionLog(header.id, header, opts?.seed ?? [], undefined, 'snapshot'),
        this,
      )
    }
  }
  const service = ctx.get?.('sessionData') ?? new MemorySessionData(ctx)
  const data = await service.create(sid)
  return storeMod.Session.fromData(data, { mode: 'create' })
}

/** Host `standard` preset tails, newest host generation first. */
const HOST_STANDARD_TAILS = [
  // dsh >= 0.1.7: `standard` is a web-app preset patch, not an agent.cordis.yml
  ['@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml'],
  ['@deepseek-ai', 'dsh-agent-presets', 'presets', 'standard', 'agent.cordis.yml'],
  ['dsh-agent-presets', 'presets', 'standard', 'agent.cordis.yml'],
  ['config', 'agent-presets', 'standard', 'agent.cordis.yml'],
]

/** Every ancestor directory of a file, nearest first. */
function ancestors(file) {
  const out = []
  let dir = dirname(file)
  for (;;) {
    out.push(dir)
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return out
}

/**
 * The host's shipped `standard` agent preset, or null when it cannot be located.
 *
 * Probed by walking `dsh-session`'s ancestors instead of counting `../..` levels:
 * npm hoists differently per host version and install method (0.1.7 keeps
 * `dsh-web-app` inside `@deepseek-ai/dsh/node_modules`), and a fixed depth
 * silently reported "no host" on the layout it wasn't written for.
 */
export function hostStandardEntry() {
  const override = process.env.DSH_HOST_STANDARD_YML
  if (override && existsSync(override)) return override
  const entry = hostSessionEntry()
  if (entry === null) return null
  const dirs = ancestors(entry)
  for (const tail of HOST_STANDARD_TAILS) {
    for (const dir of dirs) {
      const candidate = join(dir, ...tail)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

/** helm-d's built composition root, or null when the build is missing. */
export function pluginEntry() {
  const entry = join(distDir, 'index.js')
  return existsSync(entry) ? entry : null
}

/** Whether every core built module a check may import is present. */
export function distReady() {
  return ['session-log.js', 'prompt-assembly.js', 'router.js', 'health.js', 'index.js']
    .every((name) => existsSync(join(distDir, name)))
}

/**
 * Load the host session package and helm-d's built modules.
 * @returns the handles, or null when either artifact is unavailable.
 */
export async function loadArtifacts() {
  const entry = hostSessionEntry()
  if (entry === null || !distReady()) return null
  const built = (name) => import(pathToFileURL(join(distDir, name)).href)
  return {
    hostEntry: entry,
    distDir,
    host: await import(pathToFileURL(entry).href),
    log: await built('session-log.js'),
    assembly: await built('prompt-assembly.js'),
    router: await built('router.js'),
    health: await built('health.js'),
  }
}
