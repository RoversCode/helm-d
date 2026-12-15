// Exercises compiled plugin prompt hooks (case-context, profile, session-log)
// through the installed host's real SystemPrompt assembly, interpolation,
// admission, and Session.append without an LLM or persistent host.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { hostSessionEntry, distDir, distReady } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const entry = hostSessionEntry()
if (!entry || !distReady()) skip('host-prompt-contract', 'need built plugin and installed dsh')
const hostRequire = createRequire(entry)
let SystemPrompt, Context
try {
  ;({ SystemPrompt } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-system-prompt'))))
  ;({ Context } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/cordis'))))
} catch (error) {
  skip('host-prompt-contract', `host services unavailable: ${error.message}`)
}
if (typeof SystemPrompt.prototype.systemUpdates !== 'function') {
  skip('host-prompt-contract', 'installed host predates section admission')
}

const home = mkdtempSync(join(tmpdir(), 'helmd-host-contract-'))
const savedEnv = { DSH_HOME: process.env.DSH_HOME, HELMD_CASES_DIR: process.env.HELMD_CASES_DIR }
process.env.DSH_HOME = home
process.env.HELMD_CASES_DIR = home

const built = (name) => import(pathToFileURL(join(distDir, `${name}.js`)))
const { Session } = await import(pathToFileURL(entry))
const cases = await built('case')
const { registerCaseContext, CASE_SECTION } = await built('case-context')
const { registerPersona, switchProfile } = await built('profile')
const report = createReporter('host-prompt-contract')

function harness(id, events = []) {
  const ctx = new Context()
  const prompt = new SystemPrompt(ctx, { includeHarnessIdentity: false })
  let state = { sections: [], complete: false, needsRebuild: false }
  prompt.admission = { stateOf: () => state }
  const session = Session.create('contract-' + id)
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const agent = { id, session: { id, snapshotEvents: () => events } }
  async function commit() {
    const assembled = await prompt.assemble({ agent, session })
    const updates = assembled.systemUpdates(false)
    for (const { message, intent } of updates) {
      session.append('system/message', { turn: 1, step: 1, message }, intent)
      const source = message.source
      const effective = new Map((source.reset ? [] : state.sections).map((s) => [s.name, s]))
      for (const s of source.sections ?? []) {
        if (s.state === 'retired') effective.delete(s.name)
        else effective.set(s.name, { name: s.name, order: s.order, text: message.content[s.contentIndex].text })
      }
      state = { sections: [...effective.values()], complete: source.complete === true, needsRebuild: false }
    }
    return { assembled, updates }
  }
  return { ctx, prompt, session, agent, commit, state: () => state }
}

try {
  await report.check('case-context and persona sections are literal, idempotent, and withdraw cleanly in real host', async () => {
    const h = harness('case-and-persona')
    const meta = await cases.createCase({ goal: 'Inspect literal {{config}} and {{7*7}}', name: 'contract', root: home })
    cases.bindCase(h.agent.id, meta)
    registerPersona(h.ctx)
    registerCaseContext(h.ctx)

    const { assembled, updates } = await h.commit()
    for (const name of [CASE_SECTION, 'helm-d:persona']) {
      const s = assembled.sections.find((sec) => sec.name === name)
      assert.ok(s?.text.length > 0, name)
      assert.ok(Number.isFinite(s.order), name)
      assert.equal(s.interpolate, false, name)
    }
    assert.ok(updates.length > 0)
    assert.equal((await h.commit()).updates.length, 0, 'same assembly must not append duplicates')
    assert.match(h.state().sections.find((s) => s.name === CASE_SECTION).text, /\{\{config\}\}/)

    switchProfile('stealth')
    await h.commit()
    assert.match(h.state().sections.find((s) => s.name === 'helm-d:persona').text, /MODE OVERLAY — STEALTH/)

    cases.unbindCase(h.agent.id)
    await h.commit()
    assert.equal(h.state().sections.find((s) => s.name === CASE_SECTION)?.text, '', 'unbound case must explicitly withdraw')
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
