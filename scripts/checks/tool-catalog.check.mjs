// Subject: the streamlined 8-tool Turn-1 catalog registered by dist/index.js.
// Verifies exact tool names, no duplicates, valid tool definitions, and complete
// absence of retired/ceremonial tools and commands.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { pluginEntry } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const entry = pluginEntry()
if (entry === null) skip('tool-catalog', 'need packages/helmd/dist (run pnpm build)')
const report = createReporter('tool-catalog')

const defs = []
const commands = []
const ctx = new Proxy({}, {
  get(target, prop) {
    if (prop === 'tools') {
      target.tools ??= { register: (def) => { if (def) defs.push(def) } }
      return target.tools
    }
    if (prop === 'commands') {
      target.commands ??= { register: (def) => { if (def?.name) commands.push(def.name) } }
      return target.commands
    }
    if (prop === 'on') return () => () => {}
    if (prop === 'get') return () => undefined
    if (prop === 'inject') return (_deps, cb) => cb(ctx)
    if (typeof prop === 'string') return target[prop]
    return undefined
  },
  set() { return true },
})

const { apply } = await import(pathToFileURL(entry).href)
apply(ctx)

const EXPECTED_TOOLS = [
  'search_references',
  'read_reference',
  'begin_case',
  'case_status',
  'save_evidence',
  'record_finding',
  'end_case',
  'toolbox',
]

const RETIRED_TOOLS = [
  'route_task',
  'skill_catalog',
  'analysis_mode',
  'record_hypothesis',
  'update_hypothesis',
  'tool_recommend',
  'update_finding',
  'apk_fingerprint',
  'bot_analyze',
  'detect_packer',
  'protection_route',
  'scan_strings',
  'xor_bruteforce',
  'encoding_detect',
  'pcap_parse',
  'state_machine',
  'parse_har',
  'ioc_extract',
  'yara_gen',
  'llm_sim',
  'triage_artifact',
  'hash_artifact',
  'recon_passive',
  'recon_ports',
  'recon_http',
  'recon_crawl',
  'recon_import',
  'run_poc',
  'mine_candidates',
  'oob_start',
  'oob_poll',
  'oob_stop',
  'native_reference',
  'web_reference',
  'protocol_reference',
  'malware_reference',
  'ai_reference',
  'evidence_reference',
  'team_create',
  'team_dispatch',
  'team_status',
  'team_report',
  'team_steer',
]

const names = defs.map((d) => d.name)

await report.check('exactly the 8 core tools are registered from Turn 1 with no duplicates', () => {
  assert.equal(new Set(names).size, names.length, `duplicate tool registration: ${names.join(', ')}`)
  assert.deepEqual([...names].sort(), [...EXPECTED_TOOLS].sort())
})

await report.check('every registered tool has a non-empty description and executable handler', () => {
  for (const def of defs) {
    assert.equal(typeof def.description, 'string', `${def.name} missing description`)
    assert.ok(def.description.trim().length > 10, `${def.name} description too short`)
    assert.equal(typeof def.execute, 'function', `${def.name} missing execute`)
  }
})

await report.check('retired tools and obsolete /hcot command are absent', () => {
  for (const retired of RETIRED_TOOLS) {
    assert.equal(names.includes(retired), false, `retired tool still registered: ${retired}`)
  }
  assert.equal(commands.includes('hcot'), false, 'obsolete /hcot command must not register')
})

report.finish()
