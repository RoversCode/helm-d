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

await report.check('stripHarnessPersona and agentSessionId handle standard shapes cleanly', () => {
  const stripped = stripHarnessPersona('You are DeepSeek Harness, an AI coding assistant.\nKeep this technical line.')
  assert.ok(stripped.includes('Keep this technical line.'))
  assert.equal(agentSessionId({ agent: { id: 'agent-1', session: { id: 'sess-1' } } }), 'agent-1')
  assert.equal(agentSessionId({ agent: { session: { id: 'sess-only' } } }), 'sess-only')
  assert.equal(agentSessionId({}), undefined)
})

report.finish()
