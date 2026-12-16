// Per-turn active case context section so the bound case survives context
// compaction and restarts. Uses literalSection (interpolate: false) and
// explicitly withdraws the section with empty text when no case is bound.

import type { Context } from '@deepseek-ai/cordis'
import { agentSessionId, literalSection, registerAssemblyListener, type AssembleContextLike, type AssemblyLike } from './prompt-assembly.js'
import { getBoundCase, summarizeCaseSync, type CaseMeta } from './case.js'

export const CASE_SECTION = 'helm-d:case'

const MAX_FINDINGS_SHOWN = 6
const MAX_FINDING_TITLE_CHARS = 64

function truncateTitle(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  if (clean.length <= MAX_FINDING_TITLE_CHARS) return clean
  return `${clean.slice(0, MAX_FINDING_TITLE_CHARS - 3).trimEnd()}...`
}

export function renderCaseContext(meta: CaseMeta): string {
  const summary = summarizeCaseSync(meta.dir)
  const evidenceDir = `${meta.dir.replace(/[\\/]+$/, '')}/evidence/`

  const evidenceLine = summary.evidenceCount > 0
    ? `Evidence (${summary.evidenceCount}): ${summary.recentEvidence.map((e) => `${e.id}(${e.label})`).join(', ')}`
    : 'Evidence (0): none'

  const shownFindings = summary.findings.slice(0, MAX_FINDINGS_SHOWN)
  const overflowFindings = summary.findings.length > shownFindings.length
    ? `, +${summary.findings.length - shownFindings.length} more`
    : ''
  const findingsLine = summary.findings.length > 0
    ? `Findings (${summary.findings.length}): ${shownFindings.map((f) => `${f.id} [${f.severity}/${f.status}] ${truncateTitle(f.title)}`).join(', ')}${overflowFindings}`
    : 'Findings (0): none'

  return [
    '[helm-d case]',
    `Active case: ${meta.name}`,
    `Goal: ${meta.goal}`,
    `Status: ${meta.status}`,
    `Workspace: ${meta.dir}`,
    ...(meta.scope && meta.scope.length > 0 ? [`Scope: ${meta.scope.join(', ')}`] : []),
    evidenceLine,
    findingsLine,
    `Stay focused on Goal above. Redirect large CLI outputs (>4KB) to ${evidenceDir} and ingest via save_evidence(file=...) to preserve exact bytes and save tokens.`,
    'Tools: case_status(), save_evidence(), record_finding(), end_case().',
  ].join('\n')
}

export function registerCaseContext(ctx: Context): void {
  registerAssemblyListener(ctx, {
    after(assembled: AssemblyLike, context: AssembleContextLike) {
      const sessionId = agentSessionId(context)
      if (!sessionId) return assembled
      const active = getBoundCase(sessionId)
      try {
        return literalSection(assembled, CASE_SECTION, 1000100, active ? renderCaseContext(active) : '')
      } catch {
        return assembled
      }
    },
  })
}
