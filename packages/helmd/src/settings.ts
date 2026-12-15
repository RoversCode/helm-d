// Operator runtime settings for helm-d.
// Persisted atomically at $DSH_HOME/storages/helmd/settings.json.
// Never overwritten silently at host boot; write errors propagate explicitly.

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, normalize } from 'node:path'

export interface HelmdSettings {
  intercept: {
    /** Optional streaming refusal recovery switch (default enabled). */
    enabled: boolean
  }
}

export const DEFAULT_SETTINGS: Readonly<HelmdSettings> = Object.freeze({
  intercept: Object.freeze({ enabled: true }),
})

export function normalizeSettings(raw: unknown): HelmdSettings {
  const src = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const intercept = src.intercept !== null && typeof src.intercept === 'object'
    ? (src.intercept as Record<string, unknown>)
    : {}
  return {
    intercept: {
      enabled: typeof intercept.enabled === 'boolean' ? intercept.enabled : DEFAULT_SETTINGS.intercept.enabled,
    },
  }
}

/** $DSH_HOME/storages/helmd/settings.json */
export function settingsPath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return normalize(join(home, 'storages', 'helmd', 'settings.json'))
}

export function loadSettings(): HelmdSettings {
  try {
    return normalizeSettings(JSON.parse(readFileSync(settingsPath(), 'utf8')))
  } catch {
    return { intercept: { enabled: DEFAULT_SETTINGS.intercept.enabled } }
  }
}

/** Merge `patch` over current settings, validate, and atomically persist. Throws on write failure. */
export function saveSettings(patch: unknown): HelmdSettings {
  const current = loadSettings()
  const src = patch !== null && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}
  const patchIntercept = src.intercept !== null && typeof src.intercept === 'object'
    ? (src.intercept as Record<string, unknown>)
    : {}
  const next = normalizeSettings({
    intercept: { ...current.intercept, ...patchIntercept },
  })
  const path = settingsPath()
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', 'utf8')
    renameSync(temp, path)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* ignore cleanup failure */ }
    throw error instanceof Error ? error : new Error(String(error))
  }
  return next
}
