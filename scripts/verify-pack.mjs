#!/usr/bin/env node
// Verify the plaintext package shape of @adwmc/helm-d. No dsh host required.
//
// Usage:
//   node scripts/verify-pack.mjs                       # packs packages/helmd into tmp & verifies
//   node scripts/verify-pack.mjs --tarball <path.tgz>  # verifies an existing tarball
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = join(repoRoot, 'packages', 'helmd')
const argv = process.argv.slice(2)
const tarballArgIndex = argv.indexOf('--tarball')
const tarballArg = tarballArgIndex >= 0 ? argv[tarballArgIndex + 1] : undefined

const REQUIRED_FILES = [
  'package.json',
  'client.js',
  'cordis.patch.yml',
  'preset.generated.patch.yml',
  'presets/preset.yml',
  'presets/profiles/ds4.1f.md',
  'presets/profiles/stealth.md',
  'presets/profiles/redteam-max.md',
  'dist/health.js',
  'dist/health.d.ts',
  'dist/index.js',
  'dist/index.d.ts',
  'dist/custom-instructions.js',
  'dist/custom-instructions.d.ts',
  'dist/runtime-context.js',
  'dist/runtime-context.d.ts',
]

const FORBIDDEN_PREFIXES = [
  '.real/',
  'eval/',
  'node_modules/',
  'scripts/',
  'src/',
  'tests/',
]

const FORBIDDEN_FILES = new Set([
  'presets/persona.txt',
  'presets/bounds.txt',
  'presets/boost.txt',
])

const PERSONA_LEAK_MARKERS = [
  'You are ' + 'luna',
  '## HARD ' + 'BOUNDS',
  '## SLANG ' + 'ROUTING',
]

const SEALED_SECRET_MARKERS = [
  'helm-d/profiles/v1::',
  'PAYLOAD_SECRET',
  'Sealed entry stub',
]

const MIN_REFERENCE_DOCS = 30

function fail(message) {
  console.error(`pack-verify: FAIL — ${message}`)
  process.exitCode = 1
}

function walk(dir, prefix = '') {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...walk(join(dir, entry.name), rel))
    else out.push(rel.replace(/\\/g, '/'))
  }
  return out
}

function readTarball(tgz) {
  const abs = resolve(tgz)
  if (!existsSync(abs)) throw new Error(`tarball not found: ${abs}`)
  const tmp = mkdtempSync(join(tmpdir(), 'helmd-pack-'))
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    rmSync(tmp, { recursive: true, force: true })
  }
  try {
    // Pass a relative archive name: GNU tar on Windows treats `C:\...` as remote host:path.
    execFileSync('tar', ['-xzf', basename(abs), '-C', tmp], { cwd: dirname(abs), stdio: 'pipe' })
    const packageDir = join(tmp, 'package')
    if (!existsSync(join(packageDir, 'package.json'))) {
      throw new Error(`unexpected tarball layout (missing package/package.json): ${basename(abs)}`)
    }
    return {
      files: walk(packageDir),
      read: (rel) => readFileSync(join(packageDir, rel), 'utf8'),
      size: (rel) => statSync(join(packageDir, rel)).size,
      cleanup,
    }
  } catch (error) {
    cleanup()
    throw error
  }
}

function resolveNpmCli() {
  const candidates = []
  const envExec = process.env.npm_execpath?.trim()
  if (envExec && /npm-cli\.(?:c?js|mjs)$/i.test(basename(envExec))) {
    candidates.push(envExec)
  }
  const nodeDirs = new Set([dirname(process.execPath)])
  try { nodeDirs.add(dirname(realpathSync(process.execPath))) } catch { /* ignore */ }
  for (const dir of nodeDirs) {
    candidates.push(
      join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(dir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    )
  }
  const sep = process.platform === 'win32' ? ';' : ':'
  for (const raw of (process.env.PATH ?? '').split(sep)) {
    const dir = raw.replace(/[\\/]+$/, '')
    if (!dir) continue
    candidates.push(
      join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(dir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    )
  }
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
}

function runNpm(args, cwd) {
  const npmCli = resolveNpmCli()
  if (npmCli !== null) {
    return execFileSync(process.execPath, [npmCli, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    })
  }
  if (process.platform === 'win32') {
    throw new Error('unable to locate npm-cli.js next to Node or on PATH')
  }
  return execFileSync('npm', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  })
}

function packLocal() {
  const tmp = mkdtempSync(join(tmpdir(), 'helmd-pack-'))
  try {
    const stdout = runNpm(['pack', '--json', '--pack-destination', tmp], pkgDir)
    const info = JSON.parse(stdout)[0]
    if (!info || typeof info.filename !== 'string') throw new Error('npm pack --json returned no filename')
    return readTarball(join(tmp, info.filename))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

function verify(pkg, source) {
  const got = new Set(pkg.files)

  const missing = REQUIRED_FILES.filter((f) => !got.has(f))
  if (missing.length > 0) fail(`${source}: missing required files: ${missing.join(', ')}`)

  for (const file of got) {
    if (FORBIDDEN_PREFIXES.some((prefix) => file.startsWith(prefix))) {
      fail(`${source}: forbidden path ${file}`)
    }
    if (FORBIDDEN_FILES.has(file) || file.endsWith('.dat') || file.endsWith('.map')) {
      fail(`${source}: forbidden file ${file}`)
    }
  }

  const refDocs = [...got].filter((f) => f.startsWith('references/') && f.endsWith('.md'))
  if (refDocs.length < MIN_REFERENCE_DOCS) {
    fail(`${source}: expected at least ${MIN_REFERENCE_DOCS} references/**/*.md files, found ${refDocs.length}`)
  }

  for (const rel of [
    'dist/health.js',
    'dist/index.js',
    'dist/custom-instructions.js',
    'dist/runtime-context.js',
    'client.js',
    'cordis.patch.yml',
    'preset.generated.patch.yml',
  ]) {
    if (got.has(rel) && pkg.size(rel) === 0) fail(`${source}: ${rel} is empty`)
  }

  for (const rel of got) {
    if (!rel.startsWith('dist/') || !rel.endsWith('.js')) continue
    const text = pkg.read(rel)
    for (const marker of SEALED_SECRET_MARKERS) {
      if (text.includes(marker)) {
        fail(`${source}: ${rel} contains disallowed sealing artifact/secret marker ("${marker}")`)
      }
    }
  }

  if (got.has('preset.generated.patch.yml')) {
    const preset = pkg.read('preset.generated.patch.yml')
    if (!/^# gen-preset: host=[0-9a-f]{64}/m.test(preset)) {
      fail(`${source}: preset.generated.patch.yml has no host fingerprint header`)
    }
    for (const marker of PERSONA_LEAK_MARKERS) {
      if (preset.includes(marker)) fail(`${source}: persona text leaked into preset patch ("${marker}")`)
    }
  }

  if (process.exitCode === 1) return
  const distJs = [...got].filter((f) => f.startsWith('dist/') && f.endsWith('.js')).length
  console.log(`pack-verify: PASS — ${source}: ${got.size} files (${distJs} dist JS, ${refDocs.length} reference docs), clean plaintext package`)
}

function main() {
  if (tarballArg !== undefined) {
    if (tarballArg === '') {
      fail('--tarball requires a path')
      return
    }
    const pkg = readTarball(tarballArg)
    try {
      verify(pkg, tarballArg)
    } finally {
      pkg.cleanup()
    }
    return
  }

  if (!existsSync(join(pkgDir, 'dist', 'health.js')) || !existsSync(join(pkgDir, 'dist', 'index.js'))) {
    fail('packages/helmd/dist/ is missing (run pnpm build first)')
    return
  }

  const pkg = packLocal()
  try {
    verify(pkg, 'npm pack')
  } finally {
    pkg.cleanup()
  }
}

main()
