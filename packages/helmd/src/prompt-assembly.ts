// Prompt-assembly seam — single registration point on the host
// `system-prompt/assemble` waterfall with literal section injection,
// deduplicated harness-boilerplate stripping, and clean dispose teardown.

import type { Context } from '@deepseek-ai/cordis'
import { onContextDispose } from './seam.js'
import type { AgentLike } from './session-log.js'

export interface AssembleContextLike {
  agent?: AgentLike
  scope?: unknown
  signal?: AbortSignal
}

export interface AssembledSectionLike {
  name: string
  order: number
  text: string
  interpolate?: boolean
  replacement?: string
  retire?: boolean
  complete?: boolean
}

export interface AssemblyLike {
  sections?: AssembledSectionLike[]
  tools?: Array<{ name?: string }>
  contexts?: unknown[]
  variables?: Record<string, unknown>
  [key: string]: unknown
}

export interface AssemblyListener {
  before?(context: AssembleContextLike): void
  after?(assembly: AssemblyLike, context: AssembleContextLike): AssemblyLike
}

/**
 * Insert or replace a literal (`interpolate: false`) prompt section.
 * Passing empty `text` explicitly withdraws previously admitted instructions.
 */
export function literalSection(assembly: AssemblyLike, name: string, order: number, text = ''): AssemblyLike {
  return {
    ...assembly,
    sections: [
      ...(assembly.sections ?? []).filter((section) => section.name !== name),
      { name, order, text, interpolate: false },
    ],
  }
}

/**
 * Strip generic host coding-assistant identity lines from prompt sections so
 * the operator persona stays unambiguous while leaving plan-mode, compaction,
 * and tool guidance intact.
 *
 * Verified against DSH 0.3.0-rc.2 defaults:
 * - `dsh-system-prompt`: `You are an AI agent powered by DeepSeek Harness.`
 * - `dsh-web-app` / `standard` / `ptc` / `cordis` / `dsh-headless` / `dsh-acp-app` / `dsh-sdk-app`:
 *   `You are a coding agent powered by the {{model}} model.`
 * - `minimal` / `dsh-sdk-minimal`: `You are a helpful software engineer assistant.`
 * - `chat`: `该助手为DeepSeek，由深度求索公司创造。`
 * - `dsh-harness-dev-context` (`app:web-surface`): `You are interacting with the user through the DeepSeek Harness Web GUI...`
 */
export function stripHarnessPersona(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text
  return text
    .replace(/You are an AI agent powered by DeepSeek Harness\.?\s*/gi, '')
    .replace(/You are DeepSeek Harness(?:,\s*an? AI(?: coding)? assistant)?\.?\s*/gi, '')
    .replace(/You are a helpful software engineer assistant\.?\s*/gi, '')
    .replace(/该助手为\s*DeepSeek[，,]?\s*由深度求索公司创造[。.]?\s*/g, '')
    .replace(/你是一个有帮助的软件工程师助手[。.]?\s*/g, '')
    .replace(/我是 DeepSeek(?:驱动)?的? AI(?:编程)?助手[，,]?[^\n]*\n?/g, '')
    .replace(/你好！?我是 DeepSeek[^\n]*\n?/g, '')
    .replace(/You are interacting with the user through the DeepSeek Harness Web GUI/gi, 'You are interacting with the user through the web GUI')
    .replace(/You are a coding agent powered by the \{\{model\}\} model, running on the DeepSeek Harness\. Your working directory is \{\{cwd\}\}\.?\s*/gi, 'Working directory: {{cwd}}. ')
    .replace(/You are a coding agent powered by the \{\{model\}\} model, running on the DeepSeek Harness\.?\s*/gi, '')
    .replace(/You are a coding agent powered by the \{\{model\}\} model\. Your working directory is \{\{cwd\}\}\.?\s*/gi, 'Working directory: {{cwd}}. ')
    .replace(/You are a coding agent powered by the [^\n]+? model, running on the DeepSeek Harness\.?\s*/gi, '')
    .replace(/You are a coding agent powered by the [^\n]+? model\.?\s*/gi, '')
    .replace(/You are a coding agent powered by DeepSeek[^\n.]*\.?\s*/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const SANITIZE_INSTALLED = new WeakSet<object>()

/**
 * Sanitize assembled host sections and dynamic contexts without disturbing
 * `helm-d:*` sections, `plan:*` policy/status, retirement notices, or tool guidance.
 *
 * For `harness:identity`, emitting empty literal text (`text: '', interpolate: false`)
 * avoids admission on fresh sessions and explicitly withdraws it on resumed/switched
 * sessions under DSH 0.3.0-rc.2 admission semantics.
 */
export function sanitizeAssembly(assembled: AssemblyLike): AssemblyLike {
  const sections = Array.isArray(assembled.sections)
    ? assembled.sections.map((s) => {
        if (!s || typeof s !== 'object') return s
        if (s.retire === true) return s
        if (s.name === 'harness:identity') {
          return s.text === '' && s.interpolate === false ? s : { ...s, text: '', interpolate: false }
        }
        if (
          typeof s.text === 'string'
          && !s.name.startsWith('helm-d:')
          && !s.name.startsWith('plan:')
        ) {
          const stripped = stripHarnessPersona(s.text)
          if (stripped !== s.text) {
            return stripped.length === 0
              ? { ...s, text: '', interpolate: false }
              : { ...s, text: stripped }
          }
        }
        return s
      })
    : assembled.sections

  const contexts = Array.isArray(assembled.contexts)
    ? assembled.contexts.filter((c: any) => {
        const n = String(c?.name ?? '')
        return !n.startsWith('sandbox:') && !n.startsWith('approval:') && !n.includes('sandbox') && !n.includes('approval')
      })
    : assembled.contexts

  return { ...assembled, sections, contexts }
}

/**
 * Install the shared harness-boilerplate sanitizer once per Cordis context,
 * with automatic cleanup on context dispose.
 */
export function ensureAssemblySanitizer(ctx: Context): void {
  const host = ctx as unknown as {
    on?: (name: string, handler: (...args: any[]) => any, options?: unknown) => (() => void) | void
    [key: symbol]: unknown
  }
  if (!host || typeof host.on !== 'function') return
  const key = (host[Symbol.for('cordis.original')] as object | undefined) ?? (host as object)
  if (SANITIZE_INSTALLED.has(key)) return
  SANITIZE_INSTALLED.add(key)

  const off = host.on('system-prompt/assemble', async (_assembly: unknown, _context: AssembleContextLike, next: () => Promise<AssemblyLike>) => {
    const assembled = await next()
    return assembled ? sanitizeAssembly(assembled) : assembled
  })
  onContextDispose(host, () => {
    SANITIZE_INSTALLED.delete(key)
    if (typeof off === 'function') off()
  })
}

/**
 * Register a listener on the host prompt-assembly waterfall with automatic
 * teardown on `dispose`.
 */
export function registerAssemblyListener(
  ctx: Context,
  listener: AssemblyListener,
  options?: { prepend?: boolean },
): () => void {
  ensureAssemblySanitizer(ctx)
  const host = ctx as unknown as {
    on(name: string, handler: (...args: any[]) => any, options?: unknown): (() => void) | void
  }
  const off = host.on(
    'system-prompt/assemble',
    async (_assembly: unknown, context: AssembleContextLike, next: () => Promise<AssemblyLike>) => {
      listener.before?.(context)
      const assembled = await next()
      return listener.after ? listener.after(assembled, context) : assembled
    },
    options?.prepend === true ? { prepend: true } : undefined,
  )
  const dispose = (): void => {
    if (typeof off === 'function') off()
  }
  onContextDispose(host, dispose)
  return dispose
}

/** The session identity behind one assembly: agent id first, session id fallback. */
export function agentSessionId(context: AssembleContextLike): string | undefined {
  return context.agent?.id ?? context.agent?.session?.id
}
