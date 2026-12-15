// Subject: session-log seam (dist/session-log.js) — reading snapshotEvents() /
// legacy events, extracting plain text, and resolving openUserTurn() across
// committed user messages and inbox-spliced messages. Runs core tests offline
// and adds real-host dsh-session checks when dsh is installed.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { distDir, hostSessionEntry, createHostSession } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'
import { event } from './session-event-fixture.mjs'

const entry = join(distDir, 'session-log.js')
if (!existsSync(entry)) skip('session-log', 'need packages/helmd/dist (run pnpm build)')

const {
  USER_MESSAGE,
  ASSISTANT_MESSAGE,
  TOOL_CALL,
  sessionEvents,
  eventText,
  openUserTurn,
} = await import(pathToFileURL(entry).href)
const report = createReporter('session-log')

await report.check('sessionEvents reads snapshotEvents(), falls back to legacy events, and warns once when unreadable', () => {
  const modern = { id: 'm', session: { snapshotEvents: () => [event(TOOL_CALL, { name: 'bash' })] } }
  assert.equal(sessionEvents(modern, 'session-log-check').length, 1)

  const legacy = { id: 'l', session: { events: [event(TOOL_CALL, { name: 'pwsh' })] } }
  assert.equal(sessionEvents(legacy, 'session-log-check').length, 1)

  const warnings = []
  const realWarn = console.warn
  console.warn = (msg) => warnings.push(String(msg))
  try {
    assert.deepEqual(sessionEvents({ session: { id: 'none' } }, 'session-log-check'), [])
    assert.deepEqual(sessionEvents({ session: { id: 'none' } }, 'session-log-check'), [])
  } finally {
    console.warn = realWarn
  }
  assert.equal(warnings.length, 1)
})

await report.check('eventText handles string and content-block messages', () => {
  const user = event(USER_MESSAGE, { message: { content: '分析这个样本' } })
  const assistant = event(ASSISTANT_MESSAGE, { message: { content: [{ type: 'text', text: '结论如下' }] } })
  assert.equal(eventText(user), '分析这个样本')
  assert.equal(eventText(assistant), '结论如下')
})

await report.check('openUserTurn tracks committed and inbox-spliced inputs while ignoring runtime-context and canceled turns', () => {
  const userMsg = (text) => ({ id: text, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const events = [
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [userMsg('Actual task')] } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { type: 'user/message', data: { message: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'Synthetic snapshot' }] } } },
  ]
  assert.equal(openUserTurn(events)?.text, 'Actual task')

  events.push({ type: 'assistant/message', data: { message: { content: 'done' } } })
  assert.equal(openUserTurn(events), undefined)

  events.push(
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [userMsg('Canceled task')] } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' } },
  )
  assert.equal(openUserTurn(events), undefined)

  events.push(event(USER_MESSAGE, { message: { content: 'Fresh task' } }))
  assert.equal(openUserTurn(events)?.text, 'Fresh task')
})

const hostEntry = hostSessionEntry()
if (hostEntry !== null) {
  const hostRequire = createRequire(hostEntry)
  const { Context } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/cordis')).href)
  const session = await createHostSession(hostEntry, new Context(), 'session-probe-seam')
  await report.check('real host Session exposes snapshotEvents() and sessionEvents() reads it', () => {
    assert.equal(typeof session.snapshotEvents, 'function')
    assert.equal(session.events, undefined)
    const evs = sessionEvents({ id: 'probe', session }, 'session-log-host')
    assert.equal(evs.length, session.snapshotEvents().length)
  })
} else {
  console.log('  SKIP real-host dsh-session check (no installed global dsh)')
}

report.finish()
