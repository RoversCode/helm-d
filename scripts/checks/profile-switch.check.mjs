// Subject: plaintext persona profiles (presets/profiles/*.md), dual-anchor
// mounting & hot switching (dist/profile.js), plus operator custom instructions
// (dist/custom-instructions.js): extends inheritance, conflict-free overlays,
// dual literal sections, rollback, persistence, explicit withdrawal, and dispose.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { distDir, hostSessionEntry, createHostSystemPrompt } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const profileEntry = join(distDir, 'profile.js')
const ciEntry = join(distDir, 'custom-instructions.js')
if (!existsSync(profileEntry) || !existsSync(ciEntry)) skip('profile-switch', 'need packages/helmd/dist (run pnpm build)')

const home = mkdtempSync(join(tmpdir(), 'helmd-profile-home-'))
const savedDshHome = process.env.DSH_HOME
process.env.DSH_HOME = home

const profile = await import(pathToFileURL(profileEntry).href)
const ci = await import(pathToFileURL(ciEntry).href)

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
const PERSONA = profile.PERSONA_SECTION_NAME ?? 'helm-d:persona'
const ANCHOR = profile.ANCHOR_SECTION_NAME ?? 'helm-d:anchor'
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
    // Conflict-free placeholder & general-analysis persona checks across all profiles.
    for (const id of ['ds4.1f', 'stealth', 'redteam-max']) {
      const body = profile.readProfileText(id)
      assert.equal(/真实主机[、,]\s*凭据[、,]\s*域名一律用\s*TARGET/i.test(body), false, `${id} must not override concrete operator values with placeholders`)
      assert.equal(/已修复并验证\s*\/\s*已修复未验证/.test(body), false, `${id} must not leak repo-dev status prefix rule`)
      assert.match(body, /verbatim|原样/i, `${id} must preserve concrete operator values verbatim`)
    }
  })

  await report.check('registerPersona mounts dual-anchor sections (helm-d:persona + helm-d:anchor) with interpolate: false', () => {
    assert.equal(profile.ANCHOR_SECTION_NAME, 'helm-d:anchor')
    assert.equal(profile.ANCHOR_SECTION_ORDER, 1000200)
    profile.registerPersona(ctx)
    assert.equal(sections.size, 2, 'dual-anchor mount must register persona and anchor sections')
    const sec = sections.get(PERSONA)
    const anchor = sections.get(ANCHOR)
    assert.ok(sec, 'helm-d:persona section must be registered')
    assert.equal(sec.interpolate, false)
    assert.equal(sec.order, 0)
    assert.equal(sec.text, profile.readProfileText('ds4.1f'))
    assert.ok(anchor, 'helm-d:anchor section must be registered')
    assert.equal(anchor.interpolate, false)
    assert.equal(anchor.order, 1000200)
    assert.equal(anchor.text, profile.renderAnchorText('ds4.1f'))
  })

  await report.check('switchProfile hot-swaps both persona and anchor in place and persists to disk', () => {
    const res = profile.switchProfile('stealth')
    assert.equal(res.profile, 'stealth')
    assert.equal(res.applied, true)
    assert.equal(sections.size, 2, 'exactly persona and anchor sections must remain registered')
    assert.equal(sections.get(PERSONA).text, profile.readProfileText('stealth'))
    assert.equal(sections.get(ANCHOR).text, profile.renderAnchorText('stealth'))
    assert.match(sections.get(ANCHOR).text, /stealth/i)
    assert.ok(!sections.get(PERSONA).text.includes('MODE OVERLAY — REDTEAM MAX'))

    const saved = JSON.parse(readFileSync(statePath, 'utf8'))
    assert.equal(saved.activeId, 'stealth')
    assert.equal(profile.loadProfile(), 'stealth')
  })

  await report.check('switching rolls back atomically on mount failure and rejects unknown id cleanly', () => {
    profile.switchProfile('ds4.1f')
    const beforePersona = sections.get(PERSONA).text
    const beforeAnchor = sections.get(ANCHOR).text
    assert.throws(() => profile.switchProfile('ghost'), /unknown profile/i)
    assert.equal(sections.get(PERSONA).text, beforePersona)
    assert.equal(sections.get(ANCHOR).text, beforeAnchor)
    assert.equal(profile.loadProfile(), 'ds4.1f')

    // Register a second context whose anchor re-mount fails on switch -> must roll back both disk and first ctx.
    const flakySections = new Map()
    const flakyDispose = []
    let failAnchor = false
    const flakyCtx = {
      systemPrompt: {
        section(def) {
          if (failAnchor && def.name === ANCHOR) throw new Error('injected anchor mount failure')
          if (flakySections.has(def.name)) throw new Error(`duplicate ${def.name}`)
          flakySections.set(def.name, def)
          return () => { flakySections.delete(def.name) }
        },
        getSectionOrder() { return 0 },
      },
      on(event, cb) {
        if (event === 'dispose' && typeof cb === 'function') flakyDispose.push(cb)
        return () => {}
      },
    }
    profile.registerPersona(flakyCtx)
    try {
      failAnchor = true
      assert.throws(() => profile.switchProfile('redteam-max'), /injected anchor mount failure/)
      failAnchor = false
      assert.equal(profile.loadProfile(), 'ds4.1f', 'disk state must roll back on switch failure')
      assert.equal(sections.get(PERSONA).text, beforePersona, 'primary ctx persona must roll back')
      assert.equal(sections.get(ANCHOR).text, beforeAnchor, 'primary ctx anchor must roll back')
    } finally {
      failAnchor = false
      for (const cb of flakyDispose) cb()
    }
  })

  await report.check('dispose removes both persona and anchor sections cleanly', () => {
    for (const cb of disposeCbs) cb()
    assert.equal(sections.size, 0, 'dispose must remove both helm-d:persona and helm-d:anchor')
  })

  await report.check('custom-instructions persists, hot-updates at order 1000300, withdraws cleanly, throws on write failure, and disposes', () => {
    assert.equal(ci.CUSTOM_INSTRUCTIONS_SECTION, 'helm-d:custom-instructions')
    assert.equal(ci.CUSTOM_INSTRUCTIONS_MAX_CHARS, 8000)
    assert.equal(ci.CUSTOM_INSTRUCTIONS_ORDER, 1000300)
    assert.equal(ci.loadCustomInstructions().text, '')
    assert.equal(ci.loadCustomInstructions().updatedAt, null)

    const ciSections = new Map()
    const ciDispose = []
    const ciCtx = {
      systemPrompt: {
        section(def) {
          if (ciSections.has(def.name)) throw new Error(`duplicate ${def.name}`)
          ciSections.set(def.name, def)
          return () => { ciSections.delete(def.name) }
        },
      },
      on(event, cb) {
        if (event === 'dispose' && typeof cb === 'function') ciDispose.push(cb)
        return () => {}
      },
    }

    ci.registerCustomInstructions(ciCtx)
    try {
      const initialSec = ciSections.get(ci.CUSTOM_INSTRUCTIONS_SECTION)
      assert.ok(initialSec)
      assert.equal(initialSec.order, 1000300)
      assert.equal(initialSec.interpolate, false)
      assert.equal(initialSec.text, '')

      const saved = ci.saveCustomInstructions('  line 1\r\nline 2  ')
      assert.equal(saved.text, 'line 1\nline 2')
      assert.equal(typeof saved.updatedAt, 'string')
      assert.equal(ci.loadCustomInstructions().text, 'line 1\nline 2')
      const liveSec = ciSections.get(ci.CUSTOM_INSTRUCTIONS_SECTION)
      assert.equal(liveSec.text, ci.renderCustomInstructionsSection('line 1\nline 2'))
      assert.ok(liveSec.text.includes('line 1\nline 2'))

      assert.throws(() => ci.saveCustomInstructions(123), TypeError)
      assert.throws(() => ci.saveCustomInstructions('a'.repeat(8001)), /8000/)
      assert.equal(ci.loadCustomInstructions().text, 'line 1\nline 2', 'invalid save must not corrupt state')

      const cleared = ci.saveCustomInstructions('   ')
      assert.equal(cleared.text, '')
      assert.equal(cleared.updatedAt, null)
      assert.equal(existsSync(ci.customInstructionsPath()), false, 'clearing must remove disk file')
      assert.equal(ciSections.get(ci.CUSTOM_INSTRUCTIONS_SECTION)?.text, '', 'clearing must explicitly withdraw with empty text')

      // Must throw on fs write failure (never silent catch).
      const blocker = join(home, 'ci-write-blocker')
      writeFileSync(blocker, 'block')
      process.env.DSH_HOME = blocker
      try {
        assert.throws(() => ci.saveCustomInstructions('must fail'))
      } finally {
        process.env.DSH_HOME = home
      }
    } finally {
      for (const cb of ciDispose) cb()
    }
    assert.equal(ciSections.size, 0, 'dispose must remove helm-d:custom-instructions')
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
