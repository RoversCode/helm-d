// Subject: plaintext persona profiles (presets/profiles/*.md) & hot switching
// (dist/profile.js): extends inheritance, literal section mounting, zero-restart
// hot swap, persistence, stale-id fallback, unknown-id rejection, and dispose teardown.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { distDir, hostSessionEntry, createHostSystemPrompt } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const profileEntry = join(distDir, 'profile.js')
if (!existsSync(profileEntry)) skip('profile-switch', 'need packages/helmd/dist (run pnpm build)')

const home = mkdtempSync(join(tmpdir(), 'helmd-profile-home-'))
const savedDshHome = process.env.DSH_HOME
process.env.DSH_HOME = home

const profile = await import(pathToFileURL(profileEntry).href)

const sections = new Map()
const disposeCbs = []
const ctx = {
  systemPrompt: {
    section(def) {
      if (sections.has(def.name)) throw new Error(`prompt section "${def.name}" is already registered in this scope`)
      sections.set(def.name, def)
      return () => { sections.delete(def.name) }
    },
    getSectionOrder() { return 0 },
  },
  on(event, cb) {
    if (event === 'dispose' && typeof cb === 'function') disposeCbs.push(cb)
    return () => {}
  },
}

const report = createReporter('profile-switch')
const PERSONA = 'helm-d:persona'
const statePath = join(home, 'storages', 'helmd', 'profile.json')

try {
  await report.check('plaintext catalog carries ds4.1f, stealth, and redteam-max', () => {
    const ids = profile.listProfiles().map((p) => p.id)
    assert.deepEqual(ids.sort(), ['ds4.1f', 'redteam-max', 'stealth'])
  })

  await report.check('mode overlays extend the plaintext core profile instead of replacing it', () => {
    const core = profile.readProfileText('ds4.1f')
    assert.ok(core.includes('helmd online. Analyst active. Awaiting task.'), 'core profile must define activation reply')
    for (const id of ['stealth', 'redteam-max']) {
      const body = profile.readProfileText(id)
      assert.ok(body.startsWith(core.trimEnd()), `${id} must start with the complete core persona`)
      assert.ok(body.length > core.length, `${id} must append overlay instructions`)
    }
    assert.ok(profile.readProfileText('stealth').includes('MODE OVERLAY — STEALTH'))
    assert.ok(profile.readProfileText('redteam-max').includes('MODE OVERLAY — REDTEAM MAX'))
  })

  await report.check('registerPersona mounts helm-d:persona with interpolate: false', () => {
    profile.registerPersona(ctx)
    const sec = sections.get(PERSONA)
    assert.ok(sec, 'helm-d:persona section must be registered')
    assert.equal(sec.interpolate, false)
    assert.equal(sec.text, profile.readProfileText('ds4.1f'))
  })

  await report.check('switchProfile hot-swaps live section in place and persists to disk', () => {
    const res = profile.switchProfile('stealth')
    assert.equal(res.profile, 'stealth')
    assert.equal(res.applied, true)
    assert.equal(sections.size, 1, 'exactly one persona section must remain registered')
    assert.equal(sections.get(PERSONA).text, profile.readProfileText('stealth'))
    assert.ok(!sections.get(PERSONA).text.includes('MODE OVERLAY — REDTEAM MAX'))

    const saved = JSON.parse(readFileSync(statePath, 'utf8'))
    assert.equal(saved.activeId, 'stealth')
    assert.equal(profile.loadProfile(), 'stealth')
  })

  await report.check('switching back to ds4.1f works and unknown id is rejected without mutating live state', () => {
    profile.switchProfile('ds4.1f')
    const before = sections.get(PERSONA).text
    assert.throws(() => profile.switchProfile('ghost'), /unknown profile/i)
    assert.equal(sections.get(PERSONA).text, before)
    assert.equal(profile.loadProfile(), 'ds4.1f')
  })

  await report.check('dispose removes live persona section cleanly', () => {
    for (const cb of disposeCbs) cb()
    assert.equal(sections.size, 0, 'dispose must remove helm-d:persona')
  })

  const hostEntry = hostSessionEntry()
  if (hostEntry !== null) {
    const hostRequire = createRequire(hostEntry)
    let Context, SystemPrompt
    try {
      ;({ Context } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/cordis')).href))
      ;({ SystemPrompt } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-system-prompt')).href))
    } catch {
      Context = null
      SystemPrompt = null
    }
    if (Context !== null && SystemPrompt !== null) {
      const rendered = async (context) => {
        const assembly = await context.systemPrompt.assemble({})
        return assembly.sections.map((section) => section.text).join('\n\n')
      }
      const liveCtx = new Context()
      createHostSystemPrompt(SystemPrompt, liveCtx, { includeHarnessIdentity: false, includeRuntimeContext: false })
      await report.check('real host SystemPrompt reflects hot-switched overlays', async () => {
        profile.registerPersona(liveCtx)
        const base = await rendered(liveCtx)
        assert.ok(base.includes('helmd online'))
        profile.switchProfile('stealth')
        const stealth = await rendered(liveCtx)
        assert.ok(stealth.includes('MODE OVERLAY — STEALTH'))
        profile.switchProfile('redteam-max')
        const redteam = await rendered(liveCtx)
        assert.ok(redteam.includes('MODE OVERLAY — REDTEAM MAX'))
        assert.ok(!redteam.includes('MODE OVERLAY — STEALTH'))
      })
    } else {
      console.log('  SKIP real-host assembly (host cordis/dsh-system-prompt unavailable)')
    }
  } else {
    console.log('  SKIP real-host assembly (no observable global dsh install)')
  }

  await report.check('a stale persisted id falls back to ds4.1f', () => {
    mkdirSync(dirname(statePath), { recursive: true })
    writeFileSync(statePath, JSON.stringify({ activeId: 'ghost' }), 'utf8')
    assert.equal(profile.loadProfile(), 'ds4.1f')
  })
} finally {
  if (savedDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = savedDshHome
  rmSync(home, { recursive: true, force: true })
}

report.finish()
