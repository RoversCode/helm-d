#!/usr/bin/env node
// Cross-platform release packager for @adwmc/helm-d (macOS / Linux / Windows).
// Stages publishable files into an isolated temp directory (never mutating
// packages/helmd/dist/), packs into dist-tgz/, creates stable aliases, and
// prints SHA-256 checksums.
//
// Usage:
//   node scripts/pack.mjs
//   node scripts/pack.mjs --skip-build
//   node scripts/pack.mjs --refresh-preset   # regenerate packages/helmd/preset.generated.patch.yml from local dsh host
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = join(repoRoot, 'packages', 'helmd')
const outDir = join(repoRoot, 'dist-tgz')
const argv = new Set(process.argv.slice(2))
const skipBuild = argv.has('--skip-build')
const refreshPreset = argv.has('--refresh-preset')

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

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function copyTreeFiltered(srcDir, dstDir, filter) {
  mkdirSync(dstDir, { recursive: true })
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name)
    const dstPath = join(dstDir, entry.name)
    if (entry.isDirectory()) {
      copyTreeFiltered(srcPath, dstPath, filter)
    } else if (filter(srcPath, entry.name)) {
      copyFileSync(srcPath, dstPath)
    }
  }
}

function maybeRefreshPreset() {
  if (!refreshPreset) return
  const out = execFileSync(process.execPath, [join(repoRoot, 'scripts', 'gen-preset.mjs')], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  process.stdout.write(out)
}

function main() {
  maybeRefreshPreset()

  if (!skipBuild) {
    console.log('building @adwmc/helm-d...')
    runNpm(['run', 'build'], pkgDir)
  }

  for (const required of ['dist/health.js', 'dist/index.js', 'client.js', 'cordis.patch.yml', 'preset.generated.patch.yml']) {
    if (!existsSync(join(pkgDir, required))) {
      throw new Error(`missing required build artifact: packages/helmd/${required} (run pnpm build first)`)
    }
  }

  const stage = mkdtempSync(join(tmpdir(), 'helmd-stage-'))
  try {
    // Stage ONLY clean plaintext release files — never touch packages/helmd/dist/.
    for (const rel of ['package.json', 'client.js', 'cordis.patch.yml', 'preset.generated.patch.yml']) {
      copyFileSync(join(pkgDir, rel), join(stage, rel))
    }
    mkdirSync(join(stage, 'presets'), { recursive: true })
    copyFileSync(join(pkgDir, 'presets', 'preset.yml'), join(stage, 'presets', 'preset.yml'))
    cpSync(join(pkgDir, 'presets', 'profiles'), join(stage, 'presets', 'profiles'), {
      recursive: true,
      filter: (src) => statSync(src).isDirectory() || src.endsWith('.md'),
    })
    copyTreeFiltered(join(pkgDir, 'dist'), join(stage, 'dist'), (_p, name) =>
      (name.endsWith('.js') || name.endsWith('.d.ts')) && !name.endsWith('.map'),
    )
    copyTreeFiltered(join(pkgDir, 'references'), join(stage, 'references'), (_p, name) => name.endsWith('.md'))

    rmSync(outDir, { recursive: true, force: true })
    mkdirSync(outDir, { recursive: true })

    const raw = runNpm(['pack', '--json', '--pack-destination', outDir], stage)
    const parsed = JSON.parse(raw)
    const info = Array.isArray(parsed) ? parsed[0] : parsed
    if (!info || typeof info.filename !== 'string') {
      throw new Error('npm pack --json returned no filename')
    }

    const versionedPath = join(outDir, info.filename)
    const aliases = ['helm-d.tgz', 'helmd.tgz']
    for (const alias of aliases) {
      copyFileSync(versionedPath, join(outDir, alias))
    }

    const sha = sha256File(versionedPath)
    console.log('--- packed ---')
    for (const name of [info.filename, ...aliases]) {
      const full = join(outDir, name)
      console.log(`${name}  ${statSync(full).size} bytes  sha256=${sha}`)
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

main()
