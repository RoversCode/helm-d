// Agent-plane entrypoint for @adwmc/helm-d/agent.
// Mounts the plaintext persona, compact active-case context, optional stream
// recovery hook, and all 8 tools (live from Turn 1 — zero bootstrap wall).

import type { Context } from '@deepseek-ai/cordis'
import { registerPersona } from './profile.js'
import { registerCaseContext } from './case-context.js'
import { registerStreamHook } from './llm-stream-hook.js'
import { registerKnowledgeTools } from './router.js'
import { registerCaseTools } from './tools/caseflow.js'
import { registerToolboxTools } from './tools/toolbox.js'

export const name = 'helmd'
export const inject = ['tools', 'systemPrompt']

export function apply(ctx: Context): void {
  registerPersona(ctx)
  registerCaseContext(ctx)
  registerStreamHook(ctx)

  // All 8 tools available immediately from Turn 1:
  //   Knowledge (2): search_references, read_reference
  //   Case      (5): begin_case, case_status, save_evidence, record_finding, end_case
  //   Toolbox   (1): toolbox
  registerKnowledgeTools(ctx)
  registerCaseTools(ctx)
  registerToolboxTools(ctx)
}
