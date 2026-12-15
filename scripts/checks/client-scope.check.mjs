// Subject: helm-d's browser surfaces must not leak into sessions running a
// different agent preset, and the retired Star Gate overlay must stay absent.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from './artifacts.mjs'
import { createReporter } from './reporter.mjs'

const source = readFileSync(join(repoRoot, 'packages', 'helmd', 'client.js'), 'utf8')
const report = createReporter('client-scope')

await report.check('the header capsule does not shadow the official agent-preset seat', () => {
  assert.ok(!/id:\s*"agent-preset"/.test(source), 'the official header label must keep its seat')
  assert.match(source, /id:\s*"helm-d:workbench"/, 'the workbench capsule needs its own id')
})

await report.check('star gate overlay and OAuth nag panel are completely absent', () => {
  assert.ok(!/name:\s*"shell\.overlay"/.test(source), 'no global shell.overlay registration')
  assert.ok(!/HelmdGatePanel|\/api\/helmd\/gate/.test(source), 'retired star-gate UI/routes must not appear')
})

await report.check('non-helmd sessions get no capsule and no global guide entry', () => {
  assert.match(source, /if \(preset !== "helmd"\) return null/, 'non-helmd must return null')
  assert.ok(!/guide:\s*\[/.test(source), 'the workbench tab must not be advertised globally')
})

report.finish()
