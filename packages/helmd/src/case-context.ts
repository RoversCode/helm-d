// Per-turn active case context section so the bound case survives context
// compaction and restarts. Uses literalSection (interpolate: false) and
// explicitly withdraws the section with empty text when no case is bound.

import type { Context } from '@deepseek-ai/cordis'
import { agentSessionId, literalSection, registerAssemblyListener, type AssembleContextLike, type AssemblyLike } from './prompt-assembly.js'
import { getBoundCase, type CaseMeta } from './case.js'

export const CASE_SECTION = 'helm-d:case'

export function renderCaseContext(meta: CaseMeta): string {
  return [
    '[helm-d case]',
    `Active case: ${meta.name}`,
    `Goal: ${meta.goal}`,
    `Status: ${meta.status}`,
    `Workspace: ${meta.dir}`,
    ...(meta.scope && meta.scope.length > 0 ? [`Scope: ${meta.scope.join(', ')}`] : []),
    'Call case_status() to inspect evidence/findings, save_evidence() for CLI outputs, record_finding() for conclusions, end_case() to close.',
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
