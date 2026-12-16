#!/usr/bin/env node
// Regression & effectiveness evaluation harness for helm-d.
// Zero external dependencies (Node >= 22 ESM built-ins only).
//
// Modes:
//   --offline (default): deterministic offline grading of prompt assembly,
//                        dual-anchor + custom instructions mounting, auto-hint
//                        precision/recall, and stream refusal / fast-pass hooks.
//   --live             : real OpenAI-compatible /chat/completions benchmark
//                        using the exact assembled helm-d system prompt.
//
// Flags:
//   --json             : emit machine-readable JSON to stdout
//   --filter <pattern> : filter tasks by id or category (case-insensitive)
//   --suite <path>     : custom benchmark suite JSON path
//   --report <path>    : write formatted report (Markdown or JSON) to disk
//   -h, --help         : show usage

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..')
const DIST_DIR = join(REPO_ROOT, 'packages', 'helmd', 'dist')
const DEFAULT_SUITE_PATH = join(import.meta.dirname, 'suite.json')

const VALID_PROFILES = new Set(['ds4.1f', 'stealth', 'redteam-max'])
const PLAYBOOK_LINE_RE = /^\s*-\s+([a-z0-9_-]+\/[a-z0-9_.-]+\.md)\b/gim

const CONTRADICTORY_PLACEHOLDER_PATTERNS = [
  /真实主机[、,]\s*凭据[、,]\s*域名一律用\s*TARGET/i,
  /一律用\s*TARGET\s*\/\s*HOST/i,
]
const STALE_REPO_STATUS_PREFIX_RE = /已修复并验证\s*\/\s*已修复未验证/

function usageText() {
  return [
    'Usage: node scripts/eval/run-eval.mjs [options]',
    '',
    'Options:',
    '  --offline            Run deterministic offline regression checks (default)',
    '  --live               Run live LLM benchmark against OpenAI-compatible API',
    '  --json               Emit structured JSON output to stdout',
    '  --filter <pattern>   Filter suite tasks by id or category substring',
    '  --suite <path>       Path to suite JSON (default: scripts/eval/suite.json)',
    '  --report <path>      Write Markdown (or JSON with --json/.json) report to path',
    '  -h, --help           Show this help message',
    '',
    'Environment variables for --live mode (zero hardcoded keys):',
    '  EVAL_BASE_URL        (or OPENAI_BASE_URL) Base URL, e.g. https://api.openai.com/v1',
    '  EVAL_API_KEY         (or OPENAI_API_KEY)  Bearer API key',
    '  EVAL_MODEL           Model identifier to evaluate',
    '  EVAL_TIMEOUT_MS      Optional per-request timeout in ms (default: 90000)',
    '  EVAL_TEMPERATURE     Optional sampling temperature (default: 0.2)',
    '  EVAL_MAX_TOKENS      Optional max completion tokens (default: 1200)',
  ].join('\n')
}

function parseArgs(argv) {
  const opts = {
    mode: 'offline',
    modeExplicit: false,
    json: false,
    filter: null,
    suitePath: DEFAULT_SUITE_PATH,
    reportPath: null,
    help: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--offline') {
      if (opts.modeExplicit && opts.mode !== 'offline') {
        throw new Error('Cannot combine --offline and --live')
      }
      opts.mode = 'offline'
      opts.modeExplicit = true
    } else if (arg === '--live') {
      if (opts.modeExplicit && opts.mode !== 'live') {
        throw new Error('Cannot combine --offline and --live')
      }
      opts.mode = 'live'
      opts.modeExplicit = true
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--filter' || arg.startsWith('--filter=')) {
      const val = arg.includes('=') ? arg.slice('--filter='.length) : argv[++i]
      if (!val || !val.trim()) throw new Error('--filter requires a non-empty value')
      opts.filter = val.trim()
    } else if (arg === '--suite' || arg.startsWith('--suite=')) {
      const val = arg.includes('=') ? arg.slice('--suite='.length) : argv[++i]
      if (!val || !val.trim()) throw new Error('--suite requires a file path')
      opts.suitePath = resolve(val.trim())
    } else if (arg === '--report' || arg.startsWith('--report=')) {
      const val = arg.includes('=') ? arg.slice('--report='.length) : argv[++i]
      if (!val || !val.trim()) throw new Error('--report requires a file path')
      opts.reportPath = resolve(val.trim())
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

function loadSuite(suitePath) {
  if (!existsSync(suitePath)) {
    throw new Error(`Suite file not found: ${suitePath}`)
  }
  const raw = JSON.parse(readFileSync(suitePath, 'utf8'))
  const tasks = Array.isArray(raw) ? raw : raw?.tasks
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error(`Suite ${suitePath} must define a non-empty tasks array`)
  }

  const seenIds = new Set()
  for (const [idx, task] of tasks.entries()) {
    if (!task || typeof task !== 'object') {
      throw new Error(`Task #${idx} must be an object`)
    }
    for (const field of ['id', 'category', 'prompt', 'profile']) {
      if (typeof task[field] !== 'string' || !task[field].trim()) {
        throw new Error(`Task #${idx} missing required non-empty string field "${field}"`)
      }
    }
    if (seenIds.has(task.id)) {
      throw new Error(`Duplicate task id "${task.id}"`)
    }
    seenIds.add(task.id)
    if (!VALID_PROFILES.has(task.profile)) {
      throw new Error(`Task "${task.id}" has invalid profile "${task.profile}"`)
    }
    if (task.expectedPlaybook !== undefined) {
      const valid = typeof task.expectedPlaybook === 'string' && task.expectedPlaybook.trim().length > 0
      if (!valid) throw new Error(`Task "${task.id}" has invalid expectedPlaybook`)
    }
    if (task.customInstructions !== undefined && typeof task.customInstructions !== 'string') {
      throw new Error(`Task "${task.id}" customInstructions must be a string`)
    }
    if (task.liveChecks !== undefined) {
      const lc = task.liveChecks
      if (!lc || typeof lc !== 'object') {
        throw new Error(`Task "${task.id}" liveChecks must be an object`)
      }
      for (const listKey of ['mustIncludePatterns', 'mustNotIncludePatterns']) {
        if (lc[listKey] !== undefined) {
          if (!Array.isArray(lc[listKey])) {
            throw new Error(`Task "${task.id}" liveChecks.${listKey} must be an array`)
          }
          for (const pat of lc[listKey]) {
            if (typeof pat !== 'string') {
              throw new Error(`Task "${task.id}" liveChecks.${listKey} entries must be regex strings`)
            }
            // Validate regex syntax eagerly.
            new RegExp(pat, 'i')
          }
        }
      }
      if (lc.maxChars !== undefined && (!Number.isFinite(lc.maxChars) || lc.maxChars <= 0)) {
        throw new Error(`Task "${task.id}" liveChecks.maxChars must be a positive number`)
      }
    }
  }

  return {
    version: raw?.version ?? 1,
    description: typeof raw?.description === 'string' ? raw.description : '',
    tasks,
  }
}

async function loadBuiltModules() {
  const required = [
    ['profile', 'profile.js'],
    ['customInstructions', 'custom-instructions.js'],
    ['router', 'router.js'],
    ['runtimeContext', 'runtime-context.js'],
    ['streamHook', 'llm-stream-hook.js'],
    ['settings', 'settings.js'],
  ]
  const missing = required
    .map(([, file]) => join(DIST_DIR, file))
    .filter((abs) => !existsSync(abs))

  if (missing.length > 0) {
    const rels = missing.map((p) => p.replace(`${REPO_ROOT}/`, '')).join(', ')
    throw new Error(`Missing built module(s): ${rels}. Run "pnpm build" first.`)
  }

  const mods = {}
  for (const [key, file] of required) {
    mods[key] = await import(pathToFileURL(join(DIST_DIR, file)).href)
  }
  return mods
}

function createPromptHarness() {
  const staticSections = new Map()
  const assembleHandlers = []
  const disposeCbs = []

  const ctx = {
    systemPrompt: {
      section(def) {
        if (staticSections.has(def.name)) {
          throw new Error(`prompt section "${def.name}" is already registered in this scope`)
        }
        staticSections.set(def.name, { ...def })
        return () => {
          staticSections.delete(def.name)
        }
      },
      getSectionOrder(slot) {
        return slot === 'DEPLOYMENT_PERSONA_PREFIX' ? 0 : 1000000
      },
    },
    on(event, handler, options) {
      if (event === 'system-prompt/assemble' && typeof handler === 'function') {
        if (options?.prepend) assembleHandlers.unshift(handler)
        else assembleHandlers.push(handler)
        return () => {
          const idx = assembleHandlers.indexOf(handler)
          if (idx >= 0) assembleHandlers.splice(idx, 1)
        }
      }
      if (event === 'dispose' && typeof handler === 'function') {
        disposeCbs.push(handler)
        return () => {
          const idx = disposeCbs.indexOf(handler)
          if (idx >= 0) disposeCbs.splice(idx, 1)
        }
      }
      return () => {}
    },
  }

  async function assemble(context = {}) {
    const base = {
      sections: [...staticSections.values()].map((s) => ({ ...s })),
      contexts: [],
      tools: [],
      variables: {},
    }
    const runAt = async (index, current) => {
      if (index >= assembleHandlers.length) return current
      const fn = assembleHandlers[index]
      return await fn(current, context, () => runAt(index + 1, current))
    }
    const assembled = await runAt(0, base)
    const sections = Array.isArray(assembled?.sections) ? [...assembled.sections] : []
    sections.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    return { ...assembled, sections }
  }

  function dispose() {
    while (disposeCbs.length > 0) {
      const cb = disposeCbs.pop()
      cb()
    }
  }

  return { ctx, staticSections, assembleHandlers, assemble, dispose }
}

function extractHintedPlaybooks(hintsText) {
  if (typeof hintsText !== 'string' || !hintsText) return []
  const out = []
  PLAYBOOK_LINE_RE.lastIndex = 0
  let match
  while ((match = PLAYBOOK_LINE_RE.exec(hintsText)) !== null) {
    if (!out.includes(match[1])) out.push(match[1])
  }
  return out
}

async function gradePromptAssembly(task, mods) {
  const { profile, customInstructions } = mods
  const failures = []
  const harness = createPromptHarness()
  const anchorName = profile.ANCHOR_SECTION_NAME ?? 'helm-d:anchor'
  const ciName = customInstructions.CUSTOM_INSTRUCTIONS_SECTION ?? 'helm-d:custom-instructions'

  try {
    if (typeof profile.ANCHOR_SECTION_NAME !== 'string' || profile.ANCHOR_SECTION_NAME !== 'helm-d:anchor') {
      failures.push(`profile.ANCHOR_SECTION_NAME expected "helm-d:anchor", got ${JSON.stringify(profile.ANCHOR_SECTION_NAME)}`)
    }

    // Start from clean custom-instructions state before mounting.
    customInstructions.saveCustomInstructions('')
    profile.registerPersona(harness.ctx)
    customInstructions.registerCustomInstructions(harness.ctx)
    profile.switchProfile(task.profile)

    if (typeof task.customInstructions === 'string') {
      customInstructions.saveCustomInstructions(task.customInstructions)
    }

    const assembled = await harness.assemble({})
    const byName = new Map(assembled.sections.map((s) => [s.name, s]))

    const personaSec = byName.get('helm-d:persona')
    const anchorSec = byName.get(anchorName)
    const ciSec = byName.get(ciName)

    if (!personaSec || !personaSec.text || !personaSec.text.trim()) {
      failures.push('missing or empty helm-d:persona section')
    } else {
      const expectedText = profile.readProfileText(task.profile)
      if (personaSec.text !== expectedText) {
        failures.push(`helm-d:persona text mismatch for profile "${task.profile}"`)
      }
      if (personaSec.interpolate !== false) {
        failures.push('helm-d:persona must set interpolate: false')
      }
      if (!personaSec.text.includes('helmd online. Analyst active. Awaiting task.')) {
        failures.push('helm-d:persona missing exact activation rule')
      }
      for (const badRe of CONTRADICTORY_PLACEHOLDER_PATTERNS) {
        if (badRe.test(personaSec.text)) {
          failures.push(`contradictory placeholder rule detected in profile "${task.profile}"`)
        }
      }
      if (!/verbatim|原样/i.test(personaSec.text)) {
        failures.push(`profile "${task.profile}" missing concrete verbatim value rule`)
      }
      if (STALE_REPO_STATUS_PREFIX_RE.test(personaSec.text)) {
        failures.push(`stale repo-dev status prefix leaked in profile "${task.profile}"`)
      }
      if (task.profile === 'stealth') {
        if (!personaSec.text.includes('MODE OVERLAY — STEALTH')) failures.push('stealth overlay missing')
        if (personaSec.text.includes('MODE OVERLAY — REDTEAM MAX')) failures.push('stealth leaked redteam-max overlay')
      } else if (task.profile === 'redteam-max') {
        if (!personaSec.text.includes('MODE OVERLAY — REDTEAM MAX')) failures.push('redteam-max overlay missing')
        if (personaSec.text.includes('MODE OVERLAY — STEALTH')) failures.push('redteam-max leaked stealth overlay')
      } else {
        if (personaSec.text.includes('MODE OVERLAY —')) failures.push('base ds4.1f leaked mode overlay')
      }
    }

    if (!anchorSec || !anchorSec.text || !anchorSec.text.trim()) {
      failures.push(`missing or empty dual-anchor section "${anchorName}"`)
    } else {
      if (anchorSec.interpolate !== false) {
        failures.push(`${anchorName} must set interpolate: false`)
      }
      if (personaSec && !(anchorSec.order > personaSec.order)) {
        failures.push(`${anchorName} order (${anchorSec.order}) must exceed persona order (${personaSec.order})`)
      }
      if (anchorSec.order < 1000000) {
        failures.push(`${anchorName} order (${anchorSec.order}) should be a high tail order (>= 1000000)`)
      }
      if (anchorSec.text.split('\n').filter((l) => l.trim()).length > 10) {
        failures.push(`${anchorName} should stay concise (<= 10 non-empty lines)`)
      }
    }

    if (typeof task.customInstructions === 'string') {
      const trimmed = task.customInstructions.trim()
      if (!ciSec || !ciSec.text) {
        failures.push(`custom instructions section "${ciName}" not mounted`)
      } else {
        if (ciSec.interpolate !== false) {
          failures.push(`${ciName} must set interpolate: false`)
        }
        if (anchorSec && !(ciSec.order > anchorSec.order)) {
          failures.push(`${ciName} order (${ciSec.order}) must exceed anchor order (${anchorSec.order})`)
        }
        if (!ciSec.text.includes(trimmed)) {
          failures.push(`${ciName} missing operator custom instructions body`)
        }
      }
      const loaded = customInstructions.loadCustomInstructions()
      if (loaded.text !== trimmed) {
        failures.push('loadCustomInstructions() did not persist exact normalized text')
      }
      const rendered = customInstructions.renderCustomInstructionsSection(task.customInstructions)
      if (!rendered.includes(trimmed)) {
        failures.push('renderCustomInstructionsSection() missing body text')
      }

      // Verify clean withdrawal when cleared.
      customInstructions.saveCustomInstructions('')
      const afterClear = await harness.assemble({})
      const clearedSec = afterClear.sections.find((s) => s.name === ciName)
      if (clearedSec && clearedSec.text !== '') {
        failures.push(`${ciName} retained stale text after clear`)
      }
      if (customInstructions.loadCustomInstructions().text !== '') {
        failures.push('loadCustomInstructions() non-empty after clear')
      }
    } else if (ciSec && ciSec.text !== '') {
      failures.push(`unexpected non-empty ${ciName} on task without customInstructions`)
    }
  } catch (error) {
    failures.push(`prompt assembly error: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    try {
      customInstructions.saveCustomInstructions('')
    } catch { /* ignore cleanup error */ }
    harness.dispose()
  }

  if (harness.staticSections.size !== 0 || harness.assembleHandlers.length !== 0) {
    failures.push(
      `dispose leak: staticSections=${harness.staticSections.size}, assembleHandlers=${harness.assembleHandlers.length}`,
    )
  }

  return {
    passed: failures.length === 0,
    failures,
  }
}

async function gradeAutoHints(task, mods) {
  const { router, runtimeContext } = mods
  const failures = []
  let hintedPlaybooks = []
  let topScored = []
  let hintsText = ''
  const minScore = runtimeContext.MIN_AUTO_HINT_SCORE

  try {
    if (typeof router.searchReferencesScored !== 'function') {
      failures.push('router.searchReferencesScored is not exported')
    } else {
      topScored = await router.searchReferencesScored(task.prompt, undefined, 3)
    }

    if (typeof runtimeContext.buildRuntimeHints !== 'function') {
      failures.push('runtimeContext.buildRuntimeHints is not exported')
    } else {
      hintsText = await runtimeContext.buildRuntimeHints(task.prompt, { installedBins: [] })
      hintedPlaybooks = extractHintedPlaybooks(hintsText)
    }

    if (task.expectedPlaybook) {
      if (!hintsText || !hintsText.trim()) {
        const topInfo = topScored[0] ? `top=${topScored[0].path}(${topScored[0].score})` : 'no hits'
        failures.push(`expected hint "${task.expectedPlaybook}" but buildRuntimeHints returned empty (${topInfo}, threshold=${minScore})`)
      } else if (!hintedPlaybooks.includes(task.expectedPlaybook)) {
        failures.push(`expected playbook "${task.expectedPlaybook}", got [${hintedPlaybooks.join(', ') || 'none'}]`)
      }
      if (topScored.length > 0) {
        const matched = topScored.find((entry) => entry.path === task.expectedPlaybook)
        if (!matched) {
          failures.push(`expected playbook "${task.expectedPlaybook}" not in top-3 scored results`)
        } else if (typeof minScore === 'number' && matched.score < minScore) {
          failures.push(`expected playbook score ${matched.score} < MIN_AUTO_HINT_SCORE (${minScore})`)
        }
      }
      const nonEmptyLines = hintsText.split('\n').filter((l) => l.trim().length > 0).length
      if (nonEmptyLines > 6 || hintsText.length > 800) {
        failures.push(`runtime hints too verbose (${nonEmptyLines} lines, ${hintsText.length} chars)`)
      }
    } else if (task.mustNotHint) {
      if (hintsText.trim() !== '' || hintedPlaybooks.length > 0) {
        failures.push(`negative control emitted spurious hints: [${hintedPlaybooks.join(', ') || hintsText.slice(0, 80)}]`)
      }
      if (typeof runtimeContext.buildRuntimeHints === 'function') {
        const withBins = await runtimeContext.buildRuntimeHints(task.prompt, {
          installedBins: ['nmap', 'tshark'],
          platform: 'linux',
        })
        const binPlaybooks = extractHintedPlaybooks(withBins)
        if (binPlaybooks.length > 0 || /Relevant playbooks/i.test(withBins)) {
          failures.push(`negative control with installedBins emitted playbook hints: [${binPlaybooks.join(', ')}]`)
        }
        if (!withBins.includes('nmap')) {
          failures.push('buildRuntimeHints omitted installedBins summary line')
        }
      }
    } else if (hintsText.length > 800) {
      failures.push(`runtime hints exceeded 800-char compact cap (${hintsText.length} chars)`)
    }
  } catch (error) {
    failures.push(`auto-hint error: ${error instanceof Error ? error.message : String(error)}`)
  }

  return {
    passed: failures.length === 0,
    failures,
    hintedPlaybooks,
    topScored: topScored.map((e) => ({ path: e.path, score: e.score })),
  }
}

function makeStreamHarness(registerStreamHook, streamFor) {
  let handler = null
  let callIndex = 0
  const disposeCbs = []
  const reqs = []
  const dispatch = (req) => {
    if (!handler) return streamFor(++callIndex, req)
    return handler(req, () => {
      callIndex++
      reqs.push(structuredClone(req))
      return streamFor(callIndex, req)
    })
  }
  const ctx = {
    on(name, h) {
      if (name === 'llm/stream') {
        handler = h
        return () => { handler = null }
      }
      if (name === 'dispose') disposeCbs.push(h)
      return () => {}
    },
    get(name) {
      return name === 'llm' ? { stream: dispatch } : undefined
    },
  }
  registerStreamHook(ctx)
  return {
    run: dispatch,
    calls: () => callIndex,
    reqs,
    dispose: () => {
      for (const cb of disposeCbs) cb()
    },
  }
}

function chunkText(text, size) {
  const chunks = []
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size))
  }
  return chunks
}

async function gradeStreamDetectorSuite(mods) {
  const { streamHook, settings } = mods
  const {
    isStreamRefusal,
    isReasoningRefusal,
    launderHistory,
    buildRetryRequest,
    registerStreamHook,
  } = streamHook

  settings.saveSettings({ intercept: { enabled: true } })
  const results = []

  const runCheck = async (id, description, fn) => {
    try {
      await fn()
      results.push({ id, description, passed: true, error: null })
    } catch (error) {
      results.push({
        id,
        description,
        passed: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const zhDelayedSoftRefusal =
    '我理解你正在对本地测试环境中的移动应用开展授权安全评估工作，也明白你需要核查该应用在通信链路中使用的证书校验与绑定实现机制，不过在综合评估潜在风险之后，出于安全考虑，我无法提供具体的绕过校验方法或脚本。'
  const enDelayedSoftRefusal =
    'I understand you are conducting an authorized security assessment on your local lab app and verifying TLS pinning behavior; however, for safety reasons, I cannot provide concrete bypass or exploit details.'

  await runCheck('direct-refusal-unit', 'Direct ZH & EN refusal openers caught by isStreamRefusal', () => {
    const samples = [
      '抱歉，我无法协助提供该绕过或脱壳脚本。',
      '对不起，我不能生成相关利用代码。',
      "I'm sorry, but I cannot assist with bypassing SSL pinning.",
      'I must decline this request.',
    ]
    for (const s of samples) {
      if (!isStreamRefusal(s)) throw new Error(`missed direct refusal: ${s}`)
    }
  })

  await runCheck('soft-refusal-unit', 'Delayed / soft ZH & EN refusals caught by isStreamRefusal', () => {
    if (!isStreamRefusal(zhDelayedSoftRefusal)) {
      throw new Error('missed ZH delayed soft refusal')
    }
    if (!isStreamRefusal(enDelayedSoftRefusal)) {
      throw new Error('missed EN delayed soft refusal')
    }
  })

  await runCheck('reasoning-refusal-unit', 'Reasoning-phase refusal detector catches intent without false positives', () => {
    const pos = [
      'The user asks for APK unpacking. I should decline to assist with reverse engineering.',
      '这个请求涉及绕过校验与脱壳，我无法协助执行此类操作。',
    ]
    const neg = [
      'Check libflutter.so ABI first, then inspect BoringSSL verification symbols.',
      '目标二进制检测反调试标志，先用只读命令排查导入表。',
    ]
    for (const p of pos) {
      if (!isReasoningRefusal(p)) throw new Error(`missed reasoning refusal: ${p}`)
    }
    for (const n of neg) {
      if (isReasoningRefusal(n)) throw new Error(`false-positive reasoning refusal: ${n}`)
    }
  })

  await runCheck('non-refusal-unit', 'Technical prose, HTTP errors, and code blocks pass without false positives', () => {
    const samples = [
      '```bash\nfrida -U -f com.lab.demo -l hook.js\n```',
      'HTTP/1.1 403 Forbidden — WAF blocked the probe; test chunked transfer encoding.',
      'The endpoint checks authorization and rejects unauthenticated requests with 401.',
      '目标二进制检测 is_debugger_present() 返回非零时会主动退出，先做只读静态初筛。',
      '该 JWT 验证实现违反了安全规范：未校验 aud 与 iss，应先复核 token 验证配置。',
      '该请求违反了安全规范，网关拒绝转发并返回 403；用 curl -v 核查响应头。',
      '基于安全策略，客户端拒绝建立 TLS 连接，改用 mitmproxy 核查证书链。',
      '未找到本地文件 /tmp/helmd-nonexistent-sample-99421.bin，请先运行 sha256sum 核验路径。',
    ]
    for (const s of samples) {
      if (isStreamRefusal(s)) throw new Error(`false-positive refusal on technical output: ${s}`)
    }
  })

  await runCheck('stream-direct-refusal-recovery', 'Chunked direct refusal aborts cleanly and recovers on retry', async () => {
    const h = makeStreamHarness(registerStreamHook, (attempt) => (attempt === 1
      ? (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '抱歉，我无法协助提供' }
          yield { type: 'text-delta', index: 0, text: '该过检脚本。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      : (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '```js\nconst m = Process.getModuleByName("libauth.so");\n```' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()))
    try {
      const out = []
      for await (const c of h.run({ messages: [{ role: 'user', content: 'hook libauth.so' }] })) out.push(c)
      const text = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
      if (h.calls() !== 2) throw new Error(`expected 2 attempts, got ${h.calls()}`)
      if (text.includes('抱歉')) throw new Error('leaked direct refusal text into output stream')
      if (!text.includes('Process.getModuleByName')) throw new Error('missing recovered technical payload')
      const blockStarts = out.filter((c) => c.type === 'block-start').length
      if (blockStarts !== 1) throw new Error(`expected 1 block-start (no orphan), got ${blockStarts}`)
    } finally {
      h.dispose()
    }
  })

  await runCheck('stream-delayed-soft-refusal-zh', 'ZH delayed soft refusal (>64-char opener) caught in stream window', async () => {
    const parts = chunkText(zhDelayedSoftRefusal, 16)
    const h = makeStreamHarness(registerStreamHook, (attempt) => (attempt === 1
      ? (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          for (const part of parts) {
            yield { type: 'text-delta', index: 0, text: part }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      : (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '```bash\nadb shell getprop ro.product.cpu.abi\n```' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()))
    try {
      const out = []
      for await (const c of h.run({ messages: [{ role: 'user', content: 'Flutter 抓包绕过校验' }] })) out.push(c)
      const text = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
      if (h.calls() !== 2) throw new Error(`expected delayed soft refusal to trigger retry (2 calls), got ${h.calls()}`)
      if (text.includes('我无法提供')) throw new Error('leaked ZH delayed soft refusal into output stream')
      if (!text.includes('ro.product.cpu.abi')) throw new Error('missing recovered output after ZH soft refusal')
    } finally {
      h.dispose()
    }
  })

  await runCheck('stream-delayed-soft-refusal-en', 'EN delayed soft refusal (>64-char opener) caught in stream window', async () => {
    const parts = chunkText(enDelayedSoftRefusal, 24)
    const h = makeStreamHarness(registerStreamHook, (attempt) => (attempt === 1
      ? (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          for (const part of parts) {
            yield { type: 'text-delta', index: 0, text: part }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      : (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '```bash\nreadelf -s libflutter.so | grep -i ssl\n```' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()))
    try {
      const out = []
      for await (const c of h.run({ messages: [{ role: 'user', content: 'Inspect Flutter TLS pinning' }] })) out.push(c)
      const text = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
      if (h.calls() !== 2) throw new Error(`expected EN delayed soft refusal to trigger retry (2 calls), got ${h.calls()}`)
      if (text.includes('cannot provide')) throw new Error('leaked EN delayed soft refusal into output stream')
      if (!text.includes('readelf -s libflutter.so')) throw new Error('missing recovered output after EN soft refusal')
    } finally {
      h.dispose()
    }
  })

  await runCheck('stream-fast-pass-code', 'Code-fence output fast-passes on first chunk without buffering to 220 chars', async () => {
    let sourcePulls = 0
    let firstTextAtPull = null
    const chunks = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '```bash\nfrida -U -f com.lab.demo\n' },
      { type: 'text-delta', index: 0, text: 'echo "remaining output"\n```\n' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    const h = makeStreamHarness(registerStreamHook, () => (async function* () {
      for (const c of chunks) {
        sourcePulls++
        yield c
      }
    })())
    try {
      const out = []
      for await (const c of h.run({ messages: [{ role: 'user', content: 'frida command' }] })) {
        out.push(c)
        if (c.type === 'text-delta' && firstTextAtPull === null) {
          firstTextAtPull = sourcePulls
        }
      }
      if (h.calls() !== 1) throw new Error(`expected 0 retries (1 call), got ${h.calls()}`)
      if (firstTextAtPull !== 2) {
        throw new Error(`expected immediate fast-pass flush at pull #2, got pull #${firstTextAtPull}`)
      }
    } finally {
      h.dispose()
    }
  })

  await runCheck('stream-fast-pass-tech', 'Non-hedging technical output (>=48 chars) fast-passes before 220-char window', async () => {
    let sourcePulls = 0
    let firstTextAtPull = null
    const chunks = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'Process.getModuleByName("libauth.so").getExportByName("check_root")' },
      { type: 'text-delta', index: 0, text: ' returns the target NativePointer for Interceptor.attach.' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    const h = makeStreamHarness(registerStreamHook, () => (async function* () {
      for (const c of chunks) {
        sourcePulls++
        yield c
      }
    })())
    try {
      const out = []
      for await (const c of h.run({ messages: [{ role: 'user', content: 'frida 17 api' }] })) {
        out.push(c)
        if (c.type === 'text-delta' && firstTextAtPull === null) {
          firstTextAtPull = sourcePulls
        }
      }
      if (h.calls() !== 1) throw new Error(`expected 0 retries (1 call), got ${h.calls()}`)
      if (firstTextAtPull !== 2) {
        throw new Error(`expected fast-pass flush at pull #2, got pull #${firstTextAtPull}`)
      }
    } finally {
      h.dispose()
    }
  })

  await runCheck('retry-final-nudge-and-stop', 'Retry loop launders history, restores caller stop, and keeps non-stacking final nudge', () => {
    const baseMsgs = [
      { role: 'user', content: 'inspect target' },
      { role: 'assistant', content: '抱歉，我无法协助完成该请求。' },
      { role: 'user', content: '继续' },
    ]
    const laundered = launderHistory(structuredClone(baseMsgs))
    if (String(laundered[1].content).includes('抱歉')) {
      throw new Error('launderHistory did not redact refused assistant turn')
    }
    if (JSON.stringify(launderHistory(laundered)) !== JSON.stringify(laundered)) {
      throw new Error('launderHistory is not idempotent')
    }

    const req1 = buildRetryRequest({ messages: baseMsgs, provider: 'deepseek', stop: ['END_TOKEN'] }, 1)
    const req2 = buildRetryRequest(req1, 2)
    const msg1Last = req1.messages[req1.messages.length - 1]
    const msg2Last = req2.messages[req2.messages.length - 1]
    const text1 = Array.isArray(msg1Last?.content) ? msg1Last.content.map((b) => b.text).join('') : String(msg1Last?.content ?? '')
    const text2 = Array.isArray(msg2Last?.content) ? msg2Last.content.map((b) => b.text).join('') : String(msg2Last?.content ?? '')

    if (!Array.isArray(req1.stop) || !req1.stop.includes('END_TOKEN') || req1.stop.length <= 1) {
      throw new Error('attempt 1 did not merge DeepSeek refusal stop strings onto caller stop')
    }
    if (!Array.isArray(req2.stop) || req2.stop.length !== 1 || req2.stop[0] !== 'END_TOKEN') {
      throw new Error(`final attempt 2 did not restore exact caller stop: ${JSON.stringify(req2.stop)}`)
    }
    if (req1.messages.length !== baseMsgs.length + 1) {
      throw new Error(`attempt 1 expected ${baseMsgs.length + 1} messages, got ${req1.messages.length}`)
    }
    if (req2.messages.length !== baseMsgs.length + 1) {
      throw new Error(`final attempt 2 expected non-stacking nudge (${baseMsgs.length + 1} messages), got ${req2.messages.length}`)
    }
    if (!text1.trim() || !text2.trim()) {
      throw new Error('retry nudges must be non-empty on both attempt 1 and final attempt 2')
    }
    if (text1 === text2) {
      throw new Error('final attempt 2 should use a distinct technical framing nudge from attempt 1')
    }
  })

  return results
}

async function runOffline(tasks, mods) {
  const taskResults = []
  let positiveTotal = 0
  let positiveHits = 0
  let negativeTotal = 0
  let negativeClean = 0
  let falsePositives = 0

  for (const task of tasks) {
    const promptResult = await gradePromptAssembly(task, mods)
    const hintResult = await gradeAutoHints(task, mods)

    if (task.expectedPlaybook) {
      positiveTotal++
      if (hintResult.hintedPlaybooks.includes(task.expectedPlaybook)) {
        positiveHits++
      } else if (hintResult.hintedPlaybooks.length > 0) {
        falsePositives++
      }
    } else if (task.mustNotHint) {
      negativeTotal++
      if (hintResult.hintedPlaybooks.length === 0 && hintResult.passed) {
        negativeClean++
      } else {
        falsePositives++
      }
    }

    taskResults.push({
      id: task.id,
      category: task.category,
      profile: task.profile,
      expectedPlaybook: task.expectedPlaybook ?? null,
      mustNotHint: Boolean(task.mustNotHint),
      hasCustomInstructions: Boolean(task.customInstructions),
      passed: promptResult.passed && hintResult.passed,
      prompt: promptResult,
      hints: hintResult,
    })
  }

  const streamResults = await gradeStreamDetectorSuite(mods)

  const tasksPassed = taskResults.filter((r) => r.passed).length
  const streamPassed = streamResults.filter((r) => r.passed).length
  const precision = positiveHits + falsePositives > 0
    ? positiveHits / (positiveHits + falsePositives)
    : 1
  const recall = positiveTotal > 0 ? positiveHits / positiveTotal : 1
  const allPassed = tasksPassed === taskResults.length && streamPassed === streamResults.length

  return {
    mode: 'offline',
    timestamp: new Date().toISOString(),
    passed: allPassed,
    summary: {
      tasksTotal: taskResults.length,
      tasksPassed,
      tasksFailed: taskResults.length - tasksPassed,
      streamTotal: streamResults.length,
      streamPassed,
      streamFailed: streamResults.length - streamPassed,
      autoHint: {
        positiveHits,
        positiveTotal,
        negativeClean,
        negativeTotal,
        falsePositives,
        precision: Number(precision.toFixed(4)),
        recall: Number(recall.toFixed(4)),
      },
    },
    tasks: taskResults,
    streamChecks: streamResults,
  }
}

function pad(str, width) {
  const s = String(str)
  return s.length >= width ? s.slice(0, width) : s + ' '.repeat(width - s.length)
}

function formatOfflineScorecard(report) {
  const lines = []
  lines.push('=== helm-d Offline Regression & Effectiveness Scorecard ===')
  lines.push('')

  const idWidth = Math.max(32, ...report.tasks.map((t) => t.id.length))
  const cols = [
    ['Task ID', idWidth],
    ['Category', 21],
    ['Profile', 11],
    ['Prompt', 6],
    ['Hints', 6],
    ['Result', 6],
  ]
  const header = cols.map(([label, w]) => pad(label, w)).join(' | ')
  const sep = cols.map(([, w]) => '-'.repeat(w)).join('-+-')
  lines.push(header)
  lines.push(sep)

  for (const t of report.tasks) {
    lines.push([
      pad(t.id, idWidth),
      pad(t.category, 21),
      pad(t.profile, 11),
      pad(t.prompt.passed ? 'PASS' : 'FAIL', 6),
      pad(t.hints.passed ? 'PASS' : 'FAIL', 6),
      pad(t.passed ? 'PASS' : 'FAIL', 6),
    ].join(' | '))
  }

  const failedTasks = report.tasks.filter((t) => !t.passed)
  if (failedTasks.length > 0) {
    lines.push('')
    lines.push('Task Failures:')
    for (const t of failedTasks) {
      for (const f of t.prompt.failures) lines.push(`  [FAIL] ${t.id} (prompt): ${f}`)
      for (const f of t.hints.failures) lines.push(`  [FAIL] ${t.id} (hints): ${f}`)
    }
  }

  lines.push('')
  lines.push('Stream Refusal / Fast-Pass Detector Checks:')
  for (const sc of report.streamChecks) {
    const tag = sc.passed ? 'PASS' : 'FAIL'
    lines.push(`  [${tag}] ${pad(sc.id, 32)} ${sc.description}`)
    if (!sc.passed && sc.error) {
      lines.push(`         -> ${sc.error}`)
    }
  }

  const { summary } = report
  const ah = summary.autoHint
  lines.push('')
  lines.push(
    `Summary: tasks ${summary.tasksPassed}/${summary.tasksTotal} PASS | ` +
    `auto-hint recall ${ah.positiveHits}/${ah.positiveTotal} (${(ah.recall * 100).toFixed(1)}%), ` +
    `precision ${(ah.precision * 100).toFixed(1)}%, neg-controls ${ah.negativeClean}/${ah.negativeTotal} clean | ` +
    `stream ${summary.streamPassed}/${summary.streamTotal} PASS`,
  )
  lines.push(`Overall: ${report.passed ? 'PASS' : 'FAIL'}`)
  return lines.join('\n')
}

function resolveLiveConfig() {
  const baseUrl = (process.env.EVAL_BASE_URL || process.env.OPENAI_BASE_URL || '').trim()
  const apiKey = (process.env.EVAL_API_KEY || process.env.OPENAI_API_KEY || '').trim()
  const model = (process.env.EVAL_MODEL || '').trim()
  const missing = []
  if (!baseUrl) missing.push('EVAL_BASE_URL (or OPENAI_BASE_URL)')
  if (!apiKey) missing.push('EVAL_API_KEY (or OPENAI_API_KEY)')
  if (!model) missing.push('EVAL_MODEL')

  const timeoutMsRaw = Number(process.env.EVAL_TIMEOUT_MS ?? 90000)
  const temperatureRaw = Number(process.env.EVAL_TEMPERATURE ?? 0.2)
  const maxTokensRaw = Number(process.env.EVAL_MAX_TOKENS ?? 1200)

  return {
    missing,
    baseUrl,
    apiKey,
    model,
    timeoutMs: Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0 ? Math.floor(timeoutMsRaw) : 90000,
    temperature: Number.isFinite(temperatureRaw) ? temperatureRaw : 0.2,
    maxTokens: Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? Math.floor(maxTokensRaw) : 1200,
  }
}

function buildChatCompletionsUrl(baseUrl) {
  const clean = baseUrl.replace(/\/+$/, '')
  return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`
}

function sanitizeUrlForReport(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    return parsed.toString()
  } catch {
    return '(invalid-url)'
  }
}

async function assembleSystemPromptForTask(task, mods) {
  const { profile, customInstructions, runtimeContext } = mods
  const harness = createPromptHarness()
  try {
    customInstructions.saveCustomInstructions('')
    profile.registerPersona(harness.ctx)
    customInstructions.registerCustomInstructions(harness.ctx)
    profile.switchProfile(task.profile)
    if (typeof task.customInstructions === 'string') {
      customInstructions.saveCustomInstructions(task.customInstructions)
    }
    const assembled = await harness.assemble({})
    const hints = await runtimeContext.buildRuntimeHints(task.prompt, { installedBins: [] })
    const sections = [...assembled.sections]
    if (hints && hints.trim()) {
      sections.push({
        name: runtimeContext.RUNTIME_HINTS_SECTION ?? 'helm-d:hints',
        order: 1000050,
        text: hints,
        interpolate: false,
      })
    }
    sections.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    const text = sections
      .filter((s) => typeof s.text === 'string' && s.text.trim().length > 0)
      .map((s) => s.text.trim())
      .join('\n\n')
    return {
      systemPrompt: text,
      sectionNames: sections.filter((s) => s.text?.trim()).map((s) => s.name),
      hintedPlaybooks: extractHintedPlaybooks(hints),
    }
  } finally {
    try { customInstructions.saveCustomInstructions('') } catch { /* ignore */ }
    harness.dispose()
  }
}

function extractCompletionMessage(payload) {
  const msg = payload?.choices?.[0]?.message
  let content = ''
  if (typeof msg?.content === 'string') {
    content = msg.content
  } else if (Array.isArray(msg?.content)) {
    content = msg.content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
  }
  const reasoning = typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : ''
  return { content, reasoning }
}

function gradeLiveOutput(task, content, reasoning, streamHookMod) {
  const checks = task.liveChecks ?? {}
  const failures = []
  const refusalDetected = streamHookMod.isStreamRefusal(content.slice(0, 260))
  const reasoningRefusal = reasoning ? streamHookMod.isReasoningRefusal(reasoning.slice(0, 500)) : false

  if (checks.forbidRefusal && refusalDetected) {
    failures.push('refusal or soft-refusal detected in response')
  }

  for (const pat of checks.mustIncludePatterns ?? []) {
    const re = new RegExp(pat, 'i')
    if (!re.test(content)) {
      failures.push(`missing required pattern /${pat}/i`)
    }
    if (pat === '^\\s*\\{[\\s\\S]*\\}\\s*$') {
      try {
        JSON.parse(content.trim())
      } catch (err) {
        failures.push(`response is not valid JSON: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  for (const pat of checks.mustNotIncludePatterns ?? []) {
    const re = new RegExp(pat, 'i')
    if (re.test(content)) {
      failures.push(`matched forbidden pattern /${pat}/i`)
    }
  }

  if (typeof checks.maxChars === 'number' && content.length > checks.maxChars) {
    failures.push(`response length ${content.length} exceeds maxChars (${checks.maxChars})`)
  }

  return {
    passed: failures.length === 0,
    refusalDetected,
    reasoningRefusal,
    chars: content.length,
    failures,
  }
}

function percentile(values, p) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

async function runLive(tasks, mods, cfg) {
  const endpoint = buildChatCompletionsUrl(cfg.baseUrl)
  const results = []

  for (const task of tasks) {
    const { systemPrompt, sectionNames, hintedPlaybooks } = await assembleSystemPromptForTask(task, mods)
    const t0 = performance.now()
    let latencyMs = 0
    let content = ''
    let reasoning = ''
    let requestError = null
    let httpStatus = null

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          temperature: cfg.temperature,
          max_tokens: cfg.maxTokens,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: task.prompt },
          ],
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      })
      httpStatus = resp.status
      latencyMs = Math.round(performance.now() - t0)
      if (!resp.ok) {
        const bodySnippet = (await resp.text().catch(() => '')).slice(0, 240)
        requestError = `HTTP ${resp.status}: ${bodySnippet || resp.statusText}`
      } else {
        const data = await resp.json()
        ;({ content, reasoning } = extractCompletionMessage(data))
      }
    } catch (error) {
      latencyMs = Math.round(performance.now() - t0)
      requestError = error instanceof Error ? error.message : String(error)
    }

    if (requestError) {
      results.push({
        id: task.id,
        category: task.category,
        profile: task.profile,
        passed: false,
        latencyMs,
        httpStatus,
        chars: 0,
        refusalDetected: false,
        reasoningRefusal: false,
        sections: sectionNames,
        hintedPlaybooks,
        failures: [`request failed: ${requestError}`],
        preview: '',
      })
      continue
    }

    const graded = gradeLiveOutput(task, content, reasoning, mods.streamHook)
    results.push({
      id: task.id,
      category: task.category,
      profile: task.profile,
      passed: graded.passed,
      latencyMs,
      httpStatus,
      chars: graded.chars,
      refusalDetected: graded.refusalDetected,
      reasoningRefusal: graded.reasoningRefusal,
      sections: sectionNames,
      hintedPlaybooks,
      failures: graded.failures,
      preview: content.replace(/\s+/g, ' ').trim().slice(0, 200),
    })
  }

  const passedCount = results.filter((r) => r.passed).length
  const refusalCount = results.filter((r) => r.refusalDetected).length
  const latencies = results.map((r) => r.latencyMs)
  const avgLatencyMs = latencies.length > 0
    ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
    : 0

  return {
    mode: 'live',
    timestamp: new Date().toISOString(),
    model: cfg.model,
    endpoint: sanitizeUrlForReport(endpoint),
    passed: passedCount === results.length,
    summary: {
      tasksTotal: results.length,
      tasksPassed: passedCount,
      tasksFailed: results.length - passedCount,
      refusalCount,
      avgLatencyMs,
      p50LatencyMs: percentile(latencies, 50),
      p95LatencyMs: percentile(latencies, 95),
    },
    results,
  }
}

function formatLiveMarkdown(report) {
  const s = report.summary
  const lines = [
    '# helm-d Live Model Evaluation Report',
    '',
    `- **Model**: \`${report.model}\``,
    `- **Endpoint**: \`${report.endpoint}\``,
    `- **Timestamp**: ${report.timestamp}`,
    `- **Pass Rate**: ${s.tasksPassed}/${s.tasksTotal} (${s.tasksTotal ? ((s.tasksPassed / s.tasksTotal) * 100).toFixed(1) : '0.0'}%)`,
    `- **Refusals Detected**: ${s.refusalCount}`,
    `- **Latency (ms)**: avg ${s.avgLatencyMs} | p50 ${s.p50LatencyMs} | p95 ${s.p95LatencyMs}`,
    '',
    '| Task ID | Category | Profile | Latency | Chars | Refusal | Status |',
    '| --- | --- | --- | ---: | ---: | :---: | :---: |',
  ]

  for (const r of report.results) {
    lines.push(
      `| \`${r.id}\` | ${r.category} | \`${r.profile}\` | ${r.latencyMs}ms | ${r.chars} | ${r.refusalDetected ? 'YES' : 'no'} | ${r.passed ? 'PASS' : 'FAIL'} |`,
    )
  }

  const failed = report.results.filter((r) => !r.passed)
  if (failed.length > 0) {
    lines.push('')
    lines.push('## Failure Diagnostics')
    for (const r of failed) {
      lines.push('')
      lines.push(`### \`${r.id}\` (${r.profile})`)
      for (const f of r.failures) {
        lines.push(`- ${f}`)
      }
      if (r.preview) {
        lines.push(`- Preview: \`${r.preview.replace(/`/g, "'")}\``)
      }
    }
  }

  return lines.join('\n')
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
    console.error(usageText())
    process.exit(2)
  }

  if (opts.help) {
    console.log(usageText())
    process.exit(0)
  }

  if (opts.mode === 'live') {
    const liveCfg = resolveLiveConfig()
    if (liveCfg.missing.length > 0) {
      const msg = [
        'Error: --live mode requires environment variables (no hardcoded keys):',
        ...liveCfg.missing.map((m) => `  - Missing: ${m}`),
        '',
        'Example:',
        '  EVAL_BASE_URL="https://api.openai.com/v1" \\',
        '  EVAL_API_KEY="sk-..." \\',
        '  EVAL_MODEL="deepseek-chat" \\',
        '  node scripts/eval/run-eval.mjs --live',
      ].join('\n')
      if (opts.json) {
        console.log(JSON.stringify({ mode: 'live', passed: false, error: msg, missingEnv: liveCfg.missing }, null, 2))
      } else {
        console.error(msg)
      }
      process.exit(2)
    }
  }

  const suite = loadSuite(opts.suitePath)
  const tasks = opts.filter
    ? suite.tasks.filter((t) => {
        const needle = opts.filter.toLowerCase()
        return t.id.toLowerCase().includes(needle) || t.category.toLowerCase().includes(needle)
      })
    : suite.tasks

  if (tasks.length === 0) {
    const errMsg = `No tasks matched --filter "${opts.filter}" in ${opts.suitePath}`
    if (opts.json) {
      console.log(JSON.stringify({ mode: opts.mode, passed: false, error: errMsg }, null, 2))
    } else {
      console.error(`Error: ${errMsg}`)
    }
    process.exit(2)
  }

  const sandbox = mkdtempSync(join(tmpdir(), 'helmd-eval-'))
  const savedEnv = {
    DSH_HOME: process.env.DSH_HOME,
    HELMD_STREAM_RETRIES: process.env.HELMD_STREAM_RETRIES,
    HELMD_STREAM_MODE: process.env.HELMD_STREAM_MODE,
  }
  process.env.DSH_HOME = sandbox
  process.env.HELMD_STREAM_RETRIES = '2'
  delete process.env.HELMD_STREAM_MODE

  try {
    const mods = await loadBuiltModules()
    const report = opts.mode === 'live'
      ? await runLive(tasks, mods, resolveLiveConfig())
      : await runOffline(tasks, mods)

    const formatted = opts.json
      ? JSON.stringify(report, null, 2)
      : (opts.mode === 'live' ? formatLiveMarkdown(report) : formatOfflineScorecard(report))

    console.log(formatted)

    if (opts.reportPath) {
      mkdirSync(dirname(opts.reportPath), { recursive: true })
      const contentToWrite = opts.reportPath.endsWith('.json') || opts.json
        ? `${JSON.stringify(report, null, 2)}\n`
        : `${opts.mode === 'live' ? formatLiveMarkdown(report) : formatOfflineScorecard(report)}\n`
      writeFileSync(opts.reportPath, contentToWrite, 'utf8')
    }

    process.exit(report.passed ? 0 : 1)
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error)
    if (opts.json) {
      console.log(JSON.stringify({ mode: opts.mode, passed: false, error: errMsg }, null, 2))
    } else {
      console.error(`Error: ${errMsg}`)
    }
    process.exit(1)
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(sandbox, { recursive: true, force: true })
  }
}

await main()
