// Host & filesystem safety seam for helm-d.
// Owns package root discovery, symlink-safe path containment, safe text reads,
// and optional Cordis service lookup without triggering inject proxy errors.

import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Walk up from `fromMetaUrl` (defaulting to this module) until a directory
 * containing `package.json` is found.
 */
export function packageRoot(fromMetaUrl?: string): string {
  let dir = dirname(fileURLToPath(fromMetaUrl ?? import.meta.url))
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dir
}

/**
 * Resolve the real canonical path of an absolute path, failing closed on
 * broken/dangling symlinks while supporting non-existent leaf targets by
 * resolving the deepest existing ancestor.
 */
function resolveRealFailClosed(absPath: string): string {
  const tail: string[] = []
  let cur = resolve(absPath)
  while (true) {
    let exists = false
    try {
      lstatSync(cur)
      exists = true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw new Error('path out of scope')
      }
    }
    if (exists) {
      try {
        const real = realpathSync(cur)
        return tail.length > 0 ? join(real, ...tail.reverse()) : real
      } catch {
        // Dangling or unreadable symlink: fail closed.
        throw new Error('path out of scope')
      }
    }
    const parent = dirname(cur)
    if (parent === cur) return absPath
    tail.push(basename(cur))
    cur = parent
  }
}

function isContained(rootPath: string, candidatePath: string): boolean {
  const a = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath
  const b = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath
  const prefix = a.endsWith(sep) ? a : a + sep
  return b === a || b.startsWith(prefix)
}

/**
 * Enforce that `target` stays within `root` (symlink fail-closed).
 * Accepts relative or absolute `target` and returns the canonical resolved path.
 */
export function assertWithinRoot(root: string, target: string): string {
  const rootAbs = resolve(root)
  const targetAbs = resolve(rootAbs, target)
  const realRoot = resolveRealFailClosed(rootAbs)
  const realTarget = resolveRealFailClosed(targetAbs)
  if (!isContained(realRoot, realTarget)) {
    throw new Error('path out of scope')
  }
  return realTarget
}

/**
 * Safely read a UTF-8 text file relative to `root`.
 * Throws if `relPath` escapes `root`; returns `null` if the file does not exist.
 */
export async function readTextSeam(root: string, relPath: string): Promise<string | null> {
  const target = assertWithinRoot(root, relPath)
  try {
    return await readFile(target, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR') return null
    throw error
  }
}

/**
 * Safely look up an optional service from a Cordis context without triggering
 * the "cannot get property <name> without inject" proxy error.
 */
export function safeService<T = any>(ctx: any, name: string): T | null {
  if (!ctx || typeof ctx !== 'object') return null
  const lookup = (target: any): T | null => {
    try {
      if (typeof target?.get === 'function') {
        const s = target.get(name)
        if (s != null) return s as T
      }
    } catch { /* ignore proxy/inject errors */ }
    try {
      if (typeof target?.reflect?.get === 'function') {
        const s = target.reflect.get(name, false)
        if (s != null) return s as T
      }
    } catch { /* ignore reflect errors */ }
    return null
  }
  return lookup(ctx) ?? (ctx.root && ctx.root !== ctx ? lookup(ctx.root) : null)
}

/**
 * Register a teardown callback on either a real Cordis 4 context (`ctx.effect`)
 * or a lightweight test double that only implements `ctx.on('dispose', cb)`.
 */
export function onContextDispose(ctx: unknown, cleanup: () => void): void {
  let ran = false
  const runOnce = (): void => {
    if (ran) return
    ran = true
    cleanup()
  }
  const host = ctx as {
    effect?: (fn: () => () => void) => unknown
    on?: (event: string, cb: () => void) => unknown
  } | null | undefined
  if (typeof host?.effect === 'function') {
    host.effect(() => runOnce)
  } else if (typeof host?.on === 'function') {
    host.on('dispose', runOnce)
  }
}
