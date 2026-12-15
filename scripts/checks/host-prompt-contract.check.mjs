// Exercises compiled plugin prompt hooks (case-context, profile, session-log)
// through the installed host's real SystemPrompt assembly, interpolation,
// admission, and Session.append without an LLM or persistent host.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { hostSessionEntry, distDir, distReady, createHostSession, createHostSystemPrompt } from './artifacts.mjs'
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

const home = mkdtempSync(join(tmpdir(), 'helmd-host-contract-'))
const savedEnv = { DSH_HOME: process.env.DSH_HOME, HELMD_CASES_DIR: process.env.HELMD_CASES_DIR }
process.env.DSH_HOME = home
process.env.HELMD_CASES_DIR = home

const built = (name) => import(pathToFileURL(join(distDir, `${name}.js`)))
const cases = await built('case')
const { registerCaseContext, CASE_SECTION } = await built('case-context')
const { registerPersona, switchProfile } = await built('profile')
const report = createReporter('host-prompt-contract')

async function harness(id, events = []) {
  const ctx = new Context()
  const prompt = createHostSystemPrompt(SystemPrompt, ctx, { includeHarnessIdentity: false })
  let state = { sections: [], complete: false, needsRebuild: false }
  prompt.admission = { stateOf: () => state }
  const session = await createHostSession(entry, ctx, 'contract-' + id)
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const agent = { id, session: { id, snapshotEvents: () => events } }
  async function commit() {
    const assembled = await prompt.assemble({ agent, session })
    if (typeof assembled.systemUpdates !== 'function') {
      return { assembled, updates: [], hasAdmission: false }
    }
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
    return { assembled, updates, hasAdmission: true }
  }
  return { ctx, prompt, session, agent, commit, state: () => state }
}

try {
  await report.check('case-context and persona sections are literal, idempotent, and withdraw cleanly in real host', async () => {
    const h = await harness('case-and-persona')
    const meta = await cases.createCase({ goal: 'Inspect literal {{config}} and {{7*7}}', name: 'contract', root: home })
    cases.bindCase(h.agent.id, meta)
    registerPersona(h.ctx)
    registerCaseContext(h.ctx)

    const first = await h.commit()
    for (const name of [CASE_SECTION, 'helm-d:persona']) {
      const s = first.assembled.sections.find((sec) => sec.name === name)
      assert.ok(s?.text.length > 0, name)
      assert.equal(s.interpolate, false, name)
      // dsh >= 0.2.2 retains numeric `order` on all assembled sections for systemUpdates();
      // dsh 0.2.1 sorts by order internally and omits `order` on section() entries, while
      // our literalSection() waterfall helper always preserves `order` on CASE_SECTION.
      if (first.hasAdmission || name === CASE_SECTION) {
        assert.ok(Number.isFinite(s.order), name)
      }
    }
    assert.match(first.assembled.sections.find((s) => s.name === CASE_SECTION).text, /\{\{config\}\}/)
    assert.match(first.assembled.sections.find((s) => s.name === CASE_SECTION).text, /\{\{7\*7\}\}/)

    if (first.hasAdmission) {
      assert.ok(first.updates.length > 0)
      assert.equal((await h.commit()).updates.length, 0, 'same assembly must not append duplicates')
      assert.match(h.state().sections.find((s) => s.name === CASE_SECTION).text, /\{\{config\}\}/)
    } else {
      report.skip('installed host assembly lacks systemUpdates() — admission sub-check skipped')
    }

    switchProfile('stealth')
    const switched = await h.commit()
    assert.match(switched.assembled.sections.find((s) => s.name === 'helm-d:persona').text, /MODE OVERLAY — STEALTH/)
    if (switched.hasAdmission) {
      assert.match(h.state().sections.find((s) => s.name === 'helm-d:persona').text, /MODE OVERLAY — STEALTH/)
    }

    cases.unbindCase(h.agent.id)
    const unbound = await h.commit()
    assert.equal(unbound.assembled.sections.find((s) => s.name === CASE_SECTION)?.text, '', 'unbound case must explicitly withdraw')
    if (unbound.hasAdmission) {
      assert.equal(h.state().sections.find((s) => s.name === CASE_SECTION)?.text, '', 'unbound case must explicitly withdraw')
    }
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(home, { recursive: true, force: true })
}

report.finish()
