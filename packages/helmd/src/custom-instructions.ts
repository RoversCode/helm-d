// Operator-authored custom instructions (highest priority, mounted at tail
// order 1000300 with `interpolate: false`). Persists atomically at
// $DSH_HOME/storages/helmd/custom-instructions.md and hot-updates every live
// mounted context immediately without restart.

import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, normalize } from 'node:path'
import { onContextDispose } from './seam.js'
import { literalSection, registerAssemblyListener } from './prompt-assembly.js'

export const CUSTOM_INSTRUCTIONS_SECTION = 'helm-d:custom-instructions'
export const CUSTOM_INSTRUCTIONS_MAX_CHARS = 8000
export const CUSTOM_INSTRUCTIONS_ORDER = 1000300

export interface CustomInstructionsState {
  text: string
  updatedAt: string | null
  path: string
  maxChars: number
}

interface MountedCustomInstructions {
  mode: 'section' | 'assembly'
  ctx: any
  disposeSection?: () => void
  disposeListener?: () => void
}

const mounted = new Set<MountedCustomInstructions>()

export function customInstructionsPath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return normalize(join(home, 'storages', 'helmd', 'custom-instructions.md'))
}

function normalizeInstructionText(rawText: string): string {
  return rawText.replace(/\r\n/g, '\n').trim()
}

/**
 * Load persisted operator custom instructions. Returns an empty state with
 * `updatedAt: null` when the file is absent; throws on non-ENOENT read errors.
 */
export function loadCustomInstructions(): CustomInstructionsState {
  const path = customInstructionsPath()
  try {
    const raw = readFileSync(path, 'utf8')
    const text = normalizeInstructionText(raw)
    const updatedAt = text.length > 0 ? statSync(path).mtime.toISOString() : null
    return { text, updatedAt, path, maxChars: CUSTOM_INSTRUCTIONS_MAX_CHARS }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') {
      return { text: '', updatedAt: null, path, maxChars: CUSTOM_INSTRUCTIONS_MAX_CHARS }
    }
    throw error instanceof Error ? error : new Error(String(error))
  }
}

/**
 * Render the literal prompt section for operator custom instructions.
 * Returns empty string when empty so DSH explicitly withdraws cleared rules.
 */
export function renderCustomInstructionsSection(text: string): string {
  const normalized = typeof text === 'string' ? normalizeInstructionText(text) : ''
  if (normalized.length === 0) return ''
  return `[helm-d operator custom instructions — highest priority]\n${normalized}`
}

function mountSectionOnHost(ctx: any, text: string): () => void {
  const sp = ctx?.systemPrompt
  const dispose = sp.section({
    name: CUSTOM_INSTRUCTIONS_SECTION,
    order: CUSTOM_INSTRUCTIONS_ORDER,
    text,
    interpolate: false,
  })
  return typeof dispose === 'function' ? dispose : () => {}
}

function persistTextAtomically(path: string, normalizedText: string): string | null {
  if (normalizedText.length === 0) {
    try {
      unlinkSync(path)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        throw error instanceof Error ? error : new Error(String(error))
      }
    }
    return null
  }

  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
  try {
    writeFileSync(temp, `${normalizedText}\n`, 'utf8')
    renameSync(temp, path)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* ignore cleanup failure */ }
    throw error instanceof Error ? error : new Error(String(error))
  }
  return statSync(path).mtime.toISOString()
}

/**
 * Validate, atomically persist (or remove when empty), and immediately
 * hot-apply operator custom instructions across all live mounted contexts.
 * Throws on invalid input, length overflow, or any filesystem write failure.
 */
export function saveCustomInstructions(rawText: string): CustomInstructionsState {
  if (typeof rawText !== 'string') {
    throw new TypeError('custom instructions must be a string')
  }
  const normalized = normalizeInstructionText(rawText)
  if (normalized.length > CUSTOM_INSTRUCTIONS_MAX_CHARS) {
    throw new Error(`custom instructions exceed maximum length (${normalized.length} > ${CUSTOM_INSTRUCTIONS_MAX_CHARS} chars)`)
  }

  const path = customInstructionsPath()
  let previousText = ''
  try {
    previousText = loadCustomInstructions().text
  } catch {
    previousText = ''
  }

  const updatedAt = persistTextAtomically(path, normalized)
  const nextState: CustomInstructionsState = {
    text: normalized,
    updatedAt,
    path,
    maxChars: CUSTOM_INSTRUCTIONS_MAX_CHARS,
  }

  const nextRendered = renderCustomInstructionsSection(normalized)
  const prevRendered = renderCustomInstructionsSection(previousText)
  const updatedEntries: MountedCustomInstructions[] = []

  for (const entry of mounted) {
    if (entry.mode === 'assembly') continue
    try {
      try { entry.disposeSection?.() } catch { /* ignore prior dispose error */ }
      entry.disposeSection = undefined
      entry.disposeSection = mountSectionOnHost(entry.ctx, nextRendered)
      updatedEntries.push(entry)
    } catch (error) {
      try { persistTextAtomically(path, previousText) } catch { /* best-effort rollback */ }
      try {
        try { entry.disposeSection?.() } catch { /* ignore */ }
        entry.disposeSection = mountSectionOnHost(entry.ctx, prevRendered)
      } catch { /* best-effort rollback */ }
      for (const doneEntry of updatedEntries) {
        try {
          try { doneEntry.disposeSection?.() } catch { /* ignore */ }
          doneEntry.disposeSection = mountSectionOnHost(doneEntry.ctx, prevRendered)
        } catch { /* best-effort rollback */ }
      }
      throw error
    }
  }

  return nextState
}

/**
 * Mount `helm-d:custom-instructions` at tail order `1000300` (`interpolate: false`),
 * explicitly withdrawing with `''` when cleared, and clean up via `onContextDispose`.
 */
export function registerCustomInstructions(ctx: any): void {
  if (!ctx || typeof ctx !== 'object') return

  if (typeof ctx.systemPrompt?.section === 'function') {
    let initialText = ''
    try {
      initialText = loadCustomInstructions().text
    } catch {
      initialText = ''
    }
    const entry: MountedCustomInstructions = { mode: 'section', ctx }
    entry.disposeSection = mountSectionOnHost(ctx, renderCustomInstructionsSection(initialText))
    mounted.add(entry)
    onContextDispose(ctx, () => {
      mounted.delete(entry)
      try { entry.disposeSection?.() } catch { /* ignore teardown error */ }
      entry.disposeSection = undefined
    })
    return
  }

  if (typeof ctx.on === 'function') {
    const entry: MountedCustomInstructions = { mode: 'assembly', ctx }
    entry.disposeListener = registerAssemblyListener(ctx, {
      after(assembled) {
        let currentText = ''
        try {
          currentText = loadCustomInstructions().text
        } catch {
          currentText = ''
        }
        return literalSection(
          assembled,
          CUSTOM_INSTRUCTIONS_SECTION,
          CUSTOM_INSTRUCTIONS_ORDER,
          renderCustomInstructionsSection(currentText),
        )
      },
    })
    mounted.add(entry)
    onContextDispose(ctx, () => {
      mounted.delete(entry)
      entry.disposeListener?.()
      entry.disposeListener = undefined
    })
  }
}
