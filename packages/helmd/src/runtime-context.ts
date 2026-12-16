// Zero-gate runtime context section (`helm-d:hints`, order 1000050, literal).
// Surfaces a compact summary of locally installed security CLIs (warmed once
// in the background with a 5-min TTL) plus 1-2 high-confidence playbook hints
// for the current user turn — strictly silent on generic non-security chat and
// explicitly withdrawn with empty text when nothing applies.

import { literalSection, registerAssemblyListener, type AssembleContextLike, type AssemblyLike } from './prompt-assembly.js'
import { searchReferencesScored, searchReferencesScoredSync, warmReferenceIndex, type ScoredRefEntry } from './router.js'
import { onContextDispose } from './seam.js'
import { openUserTurn, sessionEvents } from './session-log.js'
import { TOOL_CATALOG } from './toolbox/catalog.js'
import { probeCatalog } from './toolbox/health.js'

export const RUNTIME_HINTS_SECTION = 'helm-d:hints'
export const MIN_AUTO_HINT_SCORE = 100

const RUNTIME_HINTS_ORDER = 1000050
const CLI_PROBE_TTL_MS = 5 * 60_000
const MAX_CLI_BINS = 24
const MAX_SUMMARY_CHARS = 110
const SECOND_HINT_MIN_RATIO = 0.3

let cachedInstalledBins: string[] | null = null
let cachedAt = 0
let probeTimer: ReturnType<typeof setTimeout> | null = null
let activeContexts = 0

function isCacheFresh(now: number): boolean {
  return cachedInstalledBins !== null && now - cachedAt < CLI_PROBE_TTL_MS
}

function scheduleCliWarmup(): void {
  if (isCacheFresh(Date.now()) || probeTimer !== null) return
  probeTimer = setTimeout(() => {
    probeTimer = null
    try {
      const probed = probeCatalog(TOOL_CATALOG)
      cachedInstalledBins = probed.filter((entry) => entry.installed).map((entry) => entry.bin)
      cachedAt = Date.now()
    } catch {
      // Never fail host runtime if PATH probing hits an unexpected OS error.
    }
  }, 0)
  probeTimer.unref?.()
}

function extractHintQuery(userText: string): string {
  const trimmed = typeof userText === 'string' ? userText.trim() : ''
  if (!trimmed) return ''
  if (trimmed.length <= 600) return trimmed
  return `${trimmed.slice(0, 400)}\n${trimmed.slice(-200)}`
}

function selectHintPlaybooks(hits: readonly ScoredRefEntry[]): ScoredRefEntry[] {
  const first = hits[0]
  if (!first || first.score < MIN_AUTO_HINT_SCORE) return []
  const selected: ScoredRefEntry[] = [first]
  const second = hits[1]
  if (
    second
    && second.score >= MIN_AUTO_HINT_SCORE
    && second.score >= Math.round(first.score * SECOND_HINT_MIN_RATIO)
  ) {
    selected.push(second)
  }
  return selected
}

function truncateSummary(summary: string): string {
  const clean = summary.replace(/\s+/g, ' ').trim()
  if (clean.length <= MAX_SUMMARY_CHARS) return clean
  return `${clean.slice(0, MAX_SUMMARY_CHARS - 3).trimEnd()}...`
}

function formatRuntimeHints(
  playbooks: readonly ScoredRefEntry[],
  installedBins: readonly string[],
  platform: string,
): string {
  const uniqueBins = [...new Set(installedBins.map((b) => b.trim()).filter(Boolean))]
  if (uniqueBins.length === 0 && playbooks.length === 0) return ''

  const lines: string[] = ['[helm-d context]']

  if (uniqueBins.length > 0) {
    const shown = uniqueBins.slice(0, MAX_CLI_BINS)
    const overflow = uniqueBins.length > shown.length ? `, +${uniqueBins.length - shown.length} more` : ''
    lines.push(`Installed CLIs (${platform}): ${shown.join(', ')}${overflow}`)
  }

  if (playbooks.length > 0) {
    lines.push('Relevant playbooks (call read_reference if needed):')
    for (const pb of playbooks) {
      const desc = truncateSummary(pb.summary || pb.title)
      lines.push(`- ${pb.path} — ${desc}`)
    }
  }

  return lines.join('\n')
}

export async function buildRuntimeHints(
  userText: string,
  opts?: { installedBins?: string[]; rootDir?: string; platform?: string },
): Promise<string> {
  const query = extractHintQuery(userText)
  const hits = query
    ? await searchReferencesScored(query, undefined, 2, opts?.rootDir)
    : []
  const playbooks = selectHintPlaybooks(hits)
  const installedBins = opts?.installedBins ?? []
  const platform = opts?.platform ?? process.platform
  return formatRuntimeHints(playbooks, installedBins, platform)
}

export function registerRuntimeContext(ctx: any): void {
  if (!ctx || typeof ctx !== 'object' || typeof ctx.on !== 'function') return

  activeContexts++
  scheduleCliWarmup()
  void warmReferenceIndex().catch(() => {})

  const disposeListener = registerAssemblyListener(ctx, {
    after(assembled: AssemblyLike, context: AssembleContextLike) {
      if (!isCacheFresh(Date.now())) {
        scheduleCliWarmup()
      }
      const installedBins = cachedInstalledBins ?? []
      const turn = openUserTurn(sessionEvents(context.agent, 'runtime-context'))
      const query = extractHintQuery(turn?.text ?? '')
      let playbooks: ScoredRefEntry[] = []
      if (query) {
        try {
          playbooks = selectHintPlaybooks(searchReferencesScoredSync(query, undefined, 2))
        } catch {
          playbooks = []
        }
      }
      const text = formatRuntimeHints(playbooks, installedBins, process.platform)
      try {
        return literalSection(assembled, RUNTIME_HINTS_SECTION, RUNTIME_HINTS_ORDER, text)
      } catch {
        return assembled
      }
    },
  })

  onContextDispose(ctx, () => {
    disposeListener()
    activeContexts = Math.max(0, activeContexts - 1)
    if (activeContexts === 0 && probeTimer !== null) {
      clearTimeout(probeTimer)
      probeTimer = null
    }
  })
}
