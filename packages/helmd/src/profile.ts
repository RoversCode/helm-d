// Plaintext persona profile management, hot-switching, and prompt mounting.
// Profiles live as plaintext markdown in presets/profiles/*.md (with optional
// `--- extends: <id> ---` overlay inheritance). Active choice persists at
// $DSH_HOME/storages/helmd/profile.json.

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, normalize } from 'node:path'
import { assertWithinRoot, packageRoot } from './seam.js'
import { literalSection, registerAssemblyListener } from './prompt-assembly.js'

export type ProfileId = 'ds4.1f' | 'stealth' | 'redteam-max'

export interface ProfileInfo {
  id: ProfileId
  label: string
  tagline: string
  description: string
  active: boolean
}

export const PROFILE_IDS: readonly ProfileId[] = ['ds4.1f', 'stealth', 'redteam-max'] as const
export const DEFAULT_PROFILE: ProfileId = 'ds4.1f'

const PERSONA_SECTION_NAME = 'helm-d:persona'
const PERSONA_SECTION_ORDER = 0

const PROFILE_META: Record<ProfileId, { label: string; tagline: string; description: string }> = {
  'ds4.1f': {
    label: '标准分析 (ds4.1f)',
    tagline: '默认均衡 · 证据驱动',
    description: '完整安全工程与逆向取证工作流，直接交付可执行命令、代码与带 E 编号的结论。',
  },
  stealth: {
    label: '轻量隐匿 (stealth)',
    tagline: '最小输出 · 只读优先',
    description: '单目标收敛、精简输出与只读优先侦察，适合低噪声排查与定点验证。',
  },
  'redteam-max': {
    label: '红队全链路 (redteam-max)',
    tagline: '全链路交付 · 攻防双栏',
    description: '覆盖完整链路、下一跳分析、检测点对照与可复现验证闭环。',
  },
}

interface MountedPersona {
  mode: 'section' | 'assembly'
  ctx: any
  disposeSection?: () => void
  disposeListener?: () => void
}

const mounted = new Set<MountedPersona>()

function statePath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return normalize(join(home, 'storages', 'helmd', 'profile.json'))
}

function profilesDir(): string {
  return join(packageRoot(import.meta.url), 'presets', 'profiles')
}

export function normalizeProfile(raw: unknown): ProfileId | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return (PROFILE_IDS as readonly string[]).includes(trimmed) ? (trimmed as ProfileId) : null
}

/** Load persisted active profile id; falls back to DEFAULT_PROFILE if absent or stale. */
export function loadProfile(): ProfileId {
  try {
    const parsed = JSON.parse(readFileSync(statePath(), 'utf8')) as { activeId?: unknown; profile?: unknown }
    return normalizeProfile(parsed.activeId ?? parsed.profile) ?? DEFAULT_PROFILE
  } catch {
    return DEFAULT_PROFILE
  }
}

/** Atomically persist the active profile id. Throws on invalid id or write failure. */
export function saveProfile(id: ProfileId): void {
  const valid = normalizeProfile(id)
  if (valid === null) {
    throw new Error(`unknown profile "${String(id)}" (known: ${PROFILE_IDS.join(', ')})`)
  }
  const path = statePath()
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify({ activeId: valid }, null, 2) + '\n', 'utf8')
    renameSync(temp, path)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* ignore cleanup failure */ }
    throw error instanceof Error ? error : new Error(String(error))
  }
}

function splitFrontmatter(text: string): { extendsId?: string; body: string } {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return { body: normalized }
  const end = normalized.indexOf('\n---\n', 4)
  if (end < 0) return { body: normalized }
  let extendsId: string | undefined
  for (const line of normalized.slice(4, end).split('\n')) {
    const match = /^extends\s*:\s*(.+)$/.exec(line.trim())
    if (match) extendsId = match[1].trim()
  }
  return { extendsId, body: normalized.slice(end + 5) }
}

/**
 * Read a plaintext profile markdown file from `presets/profiles/<id>.md`,
 * resolving any `--- extends: <base> ---` inheritance chain cleanly.
 */
export function readProfileText(id: ProfileId = loadProfile(), seen = new Set<string>()): string {
  const valid = normalizeProfile(id)
  if (valid === null) {
    throw new Error(`unknown profile "${String(id)}" (known: ${PROFILE_IDS.join(', ')})`)
  }
  if (seen.has(valid)) {
    throw new Error(`circular profile extends chain at "${valid}"`)
  }
  const dir = profilesDir()
  const filePath = assertWithinRoot(dir, `${valid}.md`)
  const raw = readFileSync(filePath, 'utf8')
  const { extendsId, body } = splitFrontmatter(raw)
  if (extendsId === undefined) return body.trim()
  const baseId = normalizeProfile(extendsId)
  if (baseId === null) {
    throw new Error(`profile "${valid}" extends unknown profile "${extendsId}"`)
  }
  const nextSeen = new Set(seen)
  nextSeen.add(valid)
  return `${readProfileText(baseId, nextSeen)}\n\n${body.trim()}`
}

export function listProfiles(): ProfileInfo[] {
  const activeId = loadProfile()
  return PROFILE_IDS.map((id) => ({
    id,
    ...PROFILE_META[id],
    active: id === activeId,
  }))
}

function mountSectionOnHost(ctx: any, text: string): () => void {
  const sp = ctx?.systemPrompt
  const order = typeof sp?.getSectionOrder === 'function'
    ? sp.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX')
    : PERSONA_SECTION_ORDER
  const dispose = sp.section({
    name: PERSONA_SECTION_NAME,
    order,
    text,
    interpolate: false,
  })
  return typeof dispose === 'function' ? dispose : () => {}
}

/**
 * Mount the `helm-d:persona` prompt section (`interpolate: false`) and track it
 * for zero-restart hot switching, cleaning up automatically on `dispose`.
 */
export function registerPersona(ctx: any): void {
  if (!ctx || typeof ctx !== 'object') return

  if (typeof ctx.systemPrompt?.section === 'function') {
    const entry: MountedPersona = { mode: 'section', ctx }
    entry.disposeSection = mountSectionOnHost(ctx, readProfileText(loadProfile()))
    mounted.add(entry)
    if (typeof ctx.on === 'function') {
      ctx.on('dispose', () => {
        mounted.delete(entry)
        try { entry.disposeSection?.() } catch { /* ignore teardown error */ }
      })
    }
    return
  }

  if (typeof ctx.on === 'function') {
    const entry: MountedPersona = { mode: 'assembly', ctx }
    entry.disposeListener = registerAssemblyListener(ctx, {
      after(assembled) {
        return literalSection(assembled, PERSONA_SECTION_NAME, PERSONA_SECTION_ORDER, readProfileText(loadProfile()))
      },
    })
    mounted.add(entry)
    ctx.on('dispose', () => {
      mounted.delete(entry)
      entry.disposeListener?.()
    })
  }
}

/**
 * Validate, persist, and hot-apply a profile switch to every live agent scope.
 * Throws on unknown profile id or persistence failure without corrupting live state.
 */
export function switchProfile(id: string): { profile: ProfileId; applied: boolean } {
  const nextId = normalizeProfile(id)
  if (nextId === null) {
    throw new Error(`unknown profile "${id}" (known: ${PROFILE_IDS.join(', ')})`)
  }
  const previousId = loadProfile()
  const nextText = readProfileText(nextId)
  saveProfile(nextId)

  let applied = false
  for (const entry of mounted) {
    if (entry.mode === 'assembly') {
      applied = true
      continue
    }
    try {
      entry.disposeSection?.()
      entry.disposeSection = mountSectionOnHost(entry.ctx, nextText)
      applied = true
    } catch (error) {
      try { saveProfile(previousId) } catch { /* best-effort rollback */ }
      try { entry.disposeSection = mountSectionOnHost(entry.ctx, readProfileText(previousId)) } catch { /* ignore */ }
      throw error
    }
  }
  return { profile: nextId, applied }
}
