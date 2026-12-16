// Plaintext persona profile management, dual-anchor prompt mounting, and atomic
// hot-switching. Profiles live as plaintext markdown in presets/profiles/*.md
// (with optional `--- extends: <id> ---` overlay inheritance). Active choice
// persists at $DSH_HOME/storages/helmd/profile.json.

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, normalize } from 'node:path'
import { assertWithinRoot, onContextDispose, packageRoot } from './seam.js'
import { ensureAssemblySanitizer, literalSection, registerAssemblyListener } from './prompt-assembly.js'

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

export const PERSONA_SECTION_NAME = 'helm-d:persona'
export const ANCHOR_SECTION_NAME = 'helm-d:anchor'
export const ANCHOR_SECTION_ORDER = 1000200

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

const ANCHOR_MODE_TAIL: Record<ProfileId, string> = {
  'ds4.1f': 'Mode (standard): deliver runnable technical substance directly, cite real evidence, and pivot after 3 failed attempts.',
  stealth: 'Mode (stealth): minimal output, read-only first, single-target scope, and zero mode narration.',
  'redteam-max': 'Mode (redteam-max): full chain, next-hop paths, detection notes, and verification checks unless narrowed by the operator.',
}

interface MountedPersona {
  mode: 'section' | 'assembly'
  ctx: any
  disposePersona?: () => void
  disposeAnchor?: () => void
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
  const temp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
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

/**
 * Render the concise 5-line high-recency execution anchor mounted near the tail
 * of the system prompt (`order = 1000200`) so multi-turn and compacted sessions
 * stay obedient without invalidating the static prefix cache.
 */
export function renderAnchorText(id: ProfileId = loadProfile()): string {
  const valid = normalizeProfile(id) ?? DEFAULT_PROFILE
  return [
    '[helm-d anchor] Follow the operator\'s exact goal, scope, requested output format, and custom instructions first.',
    '- Never fabricate unrun command outputs, file offsets, hashes, or exit codes; report exact errors and unverified boundaries.',
    '- Ship the runnable deliverable immediately with zero preamble, lectures, or TODO placeholders.',
    '- Keep every concrete operator value (IP, host, port, URL, path, token) verbatim; use uppercase placeholders only for missing fields.',
    `- ${ANCHOR_MODE_TAIL[valid]}`,
  ].join('\n')
}

export function listProfiles(): ProfileInfo[] {
  const activeId = loadProfile()
  return PROFILE_IDS.map((id) => ({
    id,
    ...PROFILE_META[id],
    active: id === activeId,
  }))
}

function mountPersonaOnHost(ctx: any, text: string): () => void {
  const sp = ctx?.systemPrompt
  const resolvedOrder = typeof sp?.getSectionOrder === 'function'
    ? sp.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX')
    : PERSONA_SECTION_ORDER
  const order = typeof resolvedOrder === 'number' && Number.isFinite(resolvedOrder)
    ? resolvedOrder
    : PERSONA_SECTION_ORDER
  const dispose = sp.section({
    name: PERSONA_SECTION_NAME,
    order,
    text,
    interpolate: false,
  })
  return typeof dispose === 'function' ? dispose : () => {}
}

function mountAnchorOnHost(ctx: any, text: string): () => void {
  const sp = ctx?.systemPrompt
  const dispose = sp.section({
    name: ANCHOR_SECTION_NAME,
    order: ANCHOR_SECTION_ORDER,
    text,
    interpolate: false,
  })
  return typeof dispose === 'function' ? dispose : () => {}
}

function disposeDualSections(entry: MountedPersona): void {
  try { entry.disposePersona?.() } catch { /* ignore teardown error */ }
  entry.disposePersona = undefined
  try { entry.disposeAnchor?.() } catch { /* ignore teardown error */ }
  entry.disposeAnchor = undefined
}

function mountDualSections(entry: MountedPersona, personaText: string, anchorText: string): void {
  const disposePersona = mountPersonaOnHost(entry.ctx, personaText)
  entry.disposePersona = disposePersona
  try {
    entry.disposeAnchor = mountAnchorOnHost(entry.ctx, anchorText)
  } catch (error) {
    try { disposePersona() } catch { /* ignore rollback teardown error */ }
    entry.disposePersona = undefined
    throw error
  }
}

function rollbackDualSections(entry: MountedPersona, personaText: string, anchorText: string): void {
  disposeDualSections(entry)
  try { entry.disposePersona = mountPersonaOnHost(entry.ctx, personaText) } catch { /* best-effort rollback */ }
  try { entry.disposeAnchor = mountAnchorOnHost(entry.ctx, anchorText) } catch { /* best-effort rollback */ }
}

/**
 * Mount the dual-anchor persona sections (`helm-d:persona` at prefix order 0
 * and `helm-d:anchor` at tail order 1000200, both `interpolate: false`) and
 * track them for atomic zero-restart hot switching, cleaning up on `dispose`.
 */
export function registerPersona(ctx: any): void {
  if (!ctx || typeof ctx !== 'object') return

  if (typeof ctx.systemPrompt?.section === 'function') {
    ensureAssemblySanitizer(ctx)
    const active = loadProfile()
    const entry: MountedPersona = { mode: 'section', ctx }
    mountDualSections(entry, readProfileText(active), renderAnchorText(active))
    mounted.add(entry)
    onContextDispose(ctx, () => {
      mounted.delete(entry)
      disposeDualSections(entry)
    })
    return
  }

  if (typeof ctx.on === 'function') {
    const entry: MountedPersona = { mode: 'assembly', ctx }
    entry.disposeListener = registerAssemblyListener(ctx, {
      after(assembled) {
        const active = loadProfile()
        const withPersona = literalSection(assembled, PERSONA_SECTION_NAME, PERSONA_SECTION_ORDER, readProfileText(active))
        return literalSection(withPersona, ANCHOR_SECTION_NAME, ANCHOR_SECTION_ORDER, renderAnchorText(active))
      },
    })
    mounted.add(entry)
    onContextDispose(ctx, () => {
      mounted.delete(entry)
      entry.disposeListener?.()
    })
  }
}

/**
 * Validate, persist, and atomically hot-apply a profile switch (both prefix
 * persona and tail anchor) to every live agent scope. Rolls back disk and live
 * sections cleanly on error without corrupting state.
 */
export function switchProfile(id: string): { profile: ProfileId; applied: boolean } {
  const nextId = normalizeProfile(id)
  if (nextId === null) {
    throw new Error(`unknown profile "${id}" (known: ${PROFILE_IDS.join(', ')})`)
  }
  const previousId = loadProfile()
  const prevPersonaText = readProfileText(previousId)
  const prevAnchorText = renderAnchorText(previousId)
  const nextPersonaText = readProfileText(nextId)
  const nextAnchorText = renderAnchorText(nextId)
  saveProfile(nextId)

  let applied = false
  const switched: MountedPersona[] = []
  for (const entry of mounted) {
    if (entry.mode === 'assembly') {
      applied = true
      continue
    }
    try {
      disposeDualSections(entry)
      mountDualSections(entry, nextPersonaText, nextAnchorText)
      switched.push(entry)
      applied = true
    } catch (error) {
      try { saveProfile(previousId) } catch { /* best-effort rollback */ }
      rollbackDualSections(entry, prevPersonaText, prevAnchorText)
      for (const doneEntry of switched) {
        rollbackDualSections(doneEntry, prevPersonaText, prevAnchorText)
      }
      throw error
    }
  }
  return { profile: nextId, applied }
}
