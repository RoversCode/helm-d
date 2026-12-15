// Subject: Workbench CSS tokens. Every `--dsw-*` design token consumed by
// packages/helmd/client.js must be defined by the host stylesheet contract
// (fixtures/dsh-ui-tokens.json, plus installed host CSS when present).
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoRoot } from './artifacts.mjs'
import { createReporter } from './reporter.mjs'

const report = createReporter('ui-tokens')
const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(repoRoot, 'packages', 'helmd', 'client.js')
const client = readFileSync(clientPath, 'utf8')
const used = [...new Set([...client.matchAll(/var\((--dsw-[a-z0-9-]+)/g)].map((match) => match[1]))]
const definedOf = (css) => new Set([...css.matchAll(/(--dsw-[a-z0-9-]+)\s*:/g)].map((match) => match[1]))

const candidates = [
  join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets'),
  join('/usr/local/lib/node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets'),
]
const themeClient = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-theme', 'lib', 'client.js')
const assets = candidates.find((dir) => existsSync(dir))
const cssFiles = assets === undefined ? [] : readdirSync(assets).filter((name) => name.endsWith('.css'))
const installedCss = [
  ...cssFiles.map((name) => readFileSync(join(assets, name), 'utf8')),
  ...(existsSync(themeClient) ? [readFileSync(themeClient, 'utf8')] : []),
].join('\n')

if (installedCss !== '') {
  await report.check('every --dsw token used by client.js is defined by the installed host CSS', () => {
    assert.ok(used.length > 0, 'expected the workbench to use host tokens')
    const missing = used.filter((token) => !definedOf(installedCss).has(token))
    assert.deepEqual(missing, [], `undefined design tokens: ${missing.join(', ')}`)
  })
} else {
  console.log('  note: no installed host web frontend assets — installed-host layer skipped')
}

const contract = JSON.parse(readFileSync(join(here, 'fixtures', 'dsh-ui-tokens.json'), 'utf8'))
const allowed = new Set(contract.tokens ?? [])

await report.check(`every --dsw token used by client.js is in dsh-ui-tokens.json (${allowed.size} tokens)`, () => {
  assert.ok(allowed.size > 100, `dsh-ui-tokens.json looks truncated (${allowed.size} tokens)`)
  assert.ok(used.length > 0, 'expected client.js to reference host --dsw-* tokens')
  const missing = used.filter((token) => !allowed.has(token))
  assert.deepEqual(missing, [], `undefined design tokens: ${missing.join(', ')}`)
})

report.finish()
