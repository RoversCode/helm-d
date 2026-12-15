// Fast, read-only local binary probe with a 5-minute TTL cache.
// Scans PATH using Node fs calls (no subprocess spawning, zero command execution,
// rejects 0-byte Windows Store app-execution alias stubs).

import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { TOOL_CATALOG, type ToolCatalogEntry } from './catalog.js'

export interface ProbeResult {
  bin: string
  installed: boolean
  binPath?: string
  checkedAt: string
}

export type ProbedToolEntry = ToolCatalogEntry & {
  installed: boolean
  binPath?: string
}

const TTL_MS = 5 * 60_000
const MAX_ENTRIES = 128
const cache = new Map<string, ProbeResult>()

function isExecutableFile(fullPath: string): boolean {
  try {
    const stat = statSync(fullPath)
    if (!stat.isFile() || stat.size === 0) return false
    if (process.platform !== 'win32') {
      accessSync(fullPath, constants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

function resolveOnPath(bin: string): string | undefined {
  if (bin.includes('/') || bin.includes('\\')) {
    return isExecutableFile(bin) ? bin : undefined
  }
  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const exts = process.platform === 'win32'
    ? ['', ...(process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)]
    : ['']

  for (const dir of pathDirs) {
    for (const ext of exts) {
      const candidate = join(dir, ext && !bin.toLowerCase().endsWith(ext.toLowerCase()) ? `${bin}${ext}` : bin)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return undefined
}

/** Check whether `bin` resolves to an executable file on PATH (never executes it). */
export function probeCommand(bin: string): ProbeResult {
  const name = bin.trim()
  if (name === '') throw new Error('command name is required')
  const hit = cache.get(name)
  if (hit !== undefined && Date.now() - Date.parse(hit.checkedAt) < TTL_MS) {
    return hit
  }
  const binPath = resolveOnPath(name)
  const result: ProbeResult = {
    bin: name,
    installed: binPath !== undefined,
    ...(binPath !== undefined ? { binPath } : {}),
    checkedAt: new Date().toISOString(),
  }
  cache.set(name, result)
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return result
}

/** Annotate catalog entries with local installation status and resolved binary path. */
export function probeCatalog(entries: readonly ToolCatalogEntry[] = TOOL_CATALOG): ProbedToolEntry[] {
  return entries.map((entry) => {
    const probed = probeCommand(entry.bin)
    return {
      ...entry,
      installed: probed.installed,
      ...(probed.binPath !== undefined ? { binPath: probed.binPath } : {}),
    }
  })
}

export function clearProbeCache(): void {
  cache.clear()
}
