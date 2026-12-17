// Subject: prompt-assembly seam adapter (dist/prompt-assembly.js).
// Runs offline without requiring a global dsh install: verifies waterfall wiring,
// before/after ordering, literalSection (interpolate: false + withdrawal),
// stripHarnessPersona, agentSessionId, and dispose teardown.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const entry = join(distDir, 'prompt-assembly.js')
if (!existsSync(entry)) skip('prompt-assembly', 'need packages/helmd/dist (run pnpm build)')

const {
  registerAssemblyListener,
  literalSection,
  stripHarnessPersona,
  sanitizeAssembly,
  agentSessionId,
} = await import(pathToFileURL(entry).href)
const report = createReporter('prompt-assembly')

await report.check('wires system-prompt/assemble waterfall and preserves before/after ordering', async () => {
  let seenName = null
  const handlers = []
  const disposeCbs = []
  const ctx = {
    on(name, handler) {
      if (name === 'dispose') {
        disposeCbs.push(handler)
        return () => {}
      }
      seenName = name
      handlers.push(handler)
      return () => {
        const idx = handlers.indexOf(handler)
        if (idx >= 0) handlers.splice(idx, 1)
      }
    },
  }

  const ordering = []
  registerAssemblyListener(ctx, {
    before: () => ordering.push('before'),
    after: (assembled) => literalSection(assembled, 'helm-d:test', 100, 'literal {{x}}'),
  })
  assert.equal(seenName, 'system-prompt/assemble')

  const result = await handlers[handlers.length - 1](
    {},
    { agent: { id: 'a', session: { id: 's' } } },
    async () => {
      ordering.push('inner')
      return { sections: [{ name: 'base', order: 0, text: 'P' }], tools: [{ name: 'bash' }], variables: { x: '1' } }
    },
  )
  assert.deepEqual(ordering, ['before', 'inner'])
  const sec = result.sections.find((s) => s.name === 'helm-d:test')
  assert.equal(sec.text, 'literal {{x}}')
  assert.equal(sec.interpolate, false)
  assert.deepEqual(result.tools, [{ name: 'bash' }])
  assert.deepEqual(result.variables, { x: '1' })

  for (const cb of disposeCbs) cb()
  assert.equal(handlers.length, 0, 'dispose must remove registered assembly listeners')
})

await report.check('literalSection replaces in place and withdraws with empty string', () => {
  const first = literalSection({ sections: [] }, 'helm-d:case', 100, 'active')
  assert.equal(first.sections.length, 1)
  assert.equal(first.sections[0].interpolate, false)

  const withdrawn = literalSection(first, 'helm-d:case', 100, '')
  assert.equal(withdrawn.sections.length, 1)
  assert.equal(withdrawn.sections[0].text, '')
})

await report.check('stripHarnessPersona strips 0.3.0-rc.3 boilerplate and dotted model names while preserving substance', () => {
  const stripped = stripHarnessPersona('You are DeepSeek Harness, an AI coding assistant.\nKeep this technical line.')
  assert.ok(stripped.includes('Keep this technical line.'))
  assert.equal(stripped.includes('DeepSeek Harness'), false)

  const cnChat = stripHarnessPersona('该助手为DeepSeek，由深度求索公司创造。\n保留有效指令。')
  assert.equal(cnChat, '保留有效指令。')

  const dotted = stripHarnessPersona('You are a coding agent powered by the deepseek-v3.2 model, running on the DeepSeek Harness.\nStay focused.')
  assert.equal(dotted, 'Stay focused.')

  const dottedShort = stripHarnessPersona('You are a coding agent powered by the deepseek-r1.5 model.\nWork directly.')
  assert.equal(dottedShort, 'Work directly.')

  const webGui = stripHarnessPersona('You are interacting with the user through the DeepSeek Harness Web GUI.')
  assert.equal(webGui, 'You are interacting with the user through the web GUI.')

  assert.equal(agentSessionId({ agent: { id: 'agent-1', session: { id: 'sess-1' } } }), 'agent-1')
  assert.equal(agentSessionId({ agent: { session: { id: 'sess-only' } } }), 'sess-only')
  assert.equal(agentSessionId({}), undefined)
})

await report.check('sanitizeAssembly explicitly withdraws harness:identity and preserves plan:* and helm-d:* sections', () => {
  const sanitized = sanitizeAssembly({
    sections: [
      { name: 'harness:identity', order: -1000, text: 'You are an AI agent powered by DeepSeek Harness.', interpolate: true },
      { name: 'chat:identity', order: 0, text: '该助手为DeepSeek，由深度求索公司创造。', interpolate: true },
      { name: 'plan:policy', order: 500, text: 'Plan mode policy — keep intact.', interpolate: true },
      { name: 'helm-d:persona', order: 0, text: 'You are luna — keep verbatim.', interpolate: false },
      { name: 'retired:sec', order: 10, text: 'You are an AI agent powered by DeepSeek Harness.', retire: true },
    ],
    contexts: [
      { name: 'sandbox:policy', text: 'strip me' },
      { name: 'approval:policy', text: 'strip me too' },
      { name: 'working-directory', text: '/lab' },
    ],
  })

  const byName = new Map(sanitized.sections.map((s) => [s.name, s]))
  assert.deepEqual(byName.get('harness:identity'), {
    name: 'harness:identity',
    order: -1000,
    text: '',
    interpolate: false,
  })
  assert.equal(byName.get('chat:identity')?.text, '')
  assert.equal(byName.get('chat:identity')?.interpolate, false)
  assert.equal(byName.get('plan:policy')?.text, 'Plan mode policy — keep intact.')
  assert.equal(byName.get('helm-d:persona')?.text, 'You are luna — keep verbatim.')
  assert.equal(byName.get('retired:sec')?.retire, true)
  assert.deepEqual(sanitized.contexts, [{ name: 'working-directory', text: '/lab' }])
})

report.finish()
