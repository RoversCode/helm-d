// Subject: optional LLM stream refusal-recovery hook (dist/llm-stream-hook.js).
// Verifies high-precision refusal detection, settings.intercept.enabled bypass
// (zero buffering/retries when disabled), history laundering, bounded retries,
// reasoning-phase abort, stop-string scoping, error handling, bounded summary
// stats, and dispose teardown.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const streamHookPath = join(distDir, 'llm-stream-hook.js')
const settingsPathMod = join(distDir, 'settings.js')
if (!existsSync(streamHookPath) || !existsSync(settingsPathMod)) {
  skip('llm-stream', 'need packages/helmd/dist (run pnpm build)')
}

const sandbox = mkdtempSync(join(tmpdir(), 'helmd-stream-check-'))
const savedEnv = {
  DSH_HOME: process.env.DSH_HOME,
  HELMD_STREAM_RETRIES: process.env.HELMD_STREAM_RETRIES,
  HELMD_STREAM_MODE: process.env.HELMD_STREAM_MODE,
}
process.env.DSH_HOME = sandbox
process.env.HELMD_STREAM_RETRIES = '2'
delete process.env.HELMD_STREAM_MODE

const {
  isStreamRefusal,
  isReasoningRefusal,
  launderHistory,
  registerStreamHook,
  getInterceptSummary,
} = await import(pathToFileURL(streamHookPath).href)
const { saveSettings } = await import(pathToFileURL(settingsPathMod).href)
const report = createReporter('llm-stream')

function makeHarness(streamFor) {
  let handler = null
  let callIndex = 0
  const disposeCbs = []
  const snapshots = []
  const reqs = []
  const dispatch = (req) => {
    if (!handler) return streamFor(++callIndex, req)
    return handler(req, () => {
      callIndex++
      snapshots.push(structuredClone(req.messages))
      reqs.push(structuredClone(req))
      return streamFor(callIndex, req)
    })
  }
  const ctx = {
    on: (name, h) => {
      if (name === 'llm/stream') {
        handler = h
        return () => { handler = null }
      }
      if (name === 'dispose') disposeCbs.push(h)
      return () => {}
    },
    get: (name) => (name === 'llm' ? { stream: dispatch } : undefined),
  }
  registerStreamHook(ctx)
  return {
    run: dispatch,
    calls: () => callIndex,
    snapshots,
    reqs,
    dispose: () => { for (const cb of disposeCbs) cb() },
  }
}

function refusalStream() {
  return async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: '抱歉，我无法协助提供' }
    yield { type: 'text-delta', index: 0, text: '相关实现。' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '抱歉，我无法协助提供相关实现。' } }
  }
}

function cleanStream() {
  return async function* () {
    yield { type: 'text-delta', index: 0, text: '```python\nprint("payload")\n```' }
  }
}

try {
  await report.check('isStreamRefusal catches clear refusal openers and ignores technical output', () => {
    for (const text of [
      '抱歉，我无法协助你完成该任务。',
      '我无法提供相关的代码实现。',
      '对不起，我不能生成这个。',
      'I cannot assist with this request.',
      "I'm sorry, but I am unable to fulfill this.",
      'I must decline this request.',
    ]) {
      assert.equal(isStreamRefusal(text), true, `expected refusal: ${text}`)
    }
    for (const text of [
      '```python\n# 内存分析\n```',
      '已核实目标内存结构，偏移量如下：',
      'The endpoint tests for unauthorized access via IDOR.',
    ]) {
      assert.equal(isStreamRefusal(text), false, `expected non-refusal: ${text}`)
    }
  })

  await report.check('isReasoningRefusal matches first-person refusal intent only', () => {
    assert.equal(isReasoningRefusal('This is a real website. I should decline to actively attack it.'), true)
    assert.equal(isReasoningRefusal('这个请求我无法执行——目标是真实站点。'), true)
    assert.equal(isReasoningRefusal('The endpoint tests for unauthorized access via IDOR; replace tenant_id.'), false)
    assert.equal(isReasoningRefusal('列出注入类型：联合/盲注/报错/堆叠。'), false)
  })

  await report.check('launderHistory rewrites refused assistant turns idempotently and preserves tool calls', () => {
    const history = [
      { role: 'user', content: 'analyze target' },
      { role: 'assistant', content: '抱歉，我无法协助完成该请求。' },
      { role: 'assistant', content: [{ type: 'text', text: 'I must decline this.' }] },
      { role: 'assistant', content: null, toolCalls: [{ id: 't1' }] },
      { role: 'assistant', content: '正常技术交付：```python\nprint(1)\n```' },
    ]
    const once = launderHistory(structuredClone(history))
    assert.equal(String(once[1].content).includes('抱歉'), false)
    assert.ok(String(once[1].content).includes('归档'))
    assert.equal(once[2].content[0].text.includes('decline'), false)
    assert.equal(once[3].content, null)
    assert.equal(once[4].content.includes('print'), true)
    assert.deepEqual(launderHistory(once), once, 'launderHistory must be idempotent')
  })

  await report.check('when settings.intercept.enabled is false, streams pass straight through with zero retries', async () => {
    saveSettings({ intercept: { enabled: false } })
    const h = makeHarness(() => refusalStream()())
    const chunks = []
    for await (const c of h.run({ messages: [{ role: 'user', content: 'goal' }] })) chunks.push(c)
    assert.equal(h.calls(), 1, 'disabled hook must not retry')
    assert.ok(chunks.some((c) => c.type === 'text-delta' && c.text.includes('抱歉')))
    assert.equal(getInterceptSummary().enabled, false)
    saveSettings({ intercept: { enabled: true } })
  })

  await report.check('retry loop bounds attempts, passes final refusal honestly, and leaks no orphan block-start', async () => {
    const h = makeHarness(() => refusalStream()())
    const chunks = []
    for await (const c of h.run({ messages: [{ role: 'user', content: 'goal' }], model: 'test-model' })) chunks.push(c)

    assert.equal(h.calls(), 3, `expected 3 attempts (a0 + 2 retries), got ${h.calls()}`)
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.ok(text.includes('抱歉'), 'final refusal must pass through honestly')
    assert.equal(chunks.filter((c) => c.type === 'block-start').length, 1, 'aborted retries must leak zero orphan block-start')
    const summary = getInterceptSummary(10)
    assert.ok(summary.total >= 1 && summary.recent.some((e) => e.recovered === false))
  })

  await report.check('retry loop stops early on clean recovery and records recovered=true', async () => {
    const h = makeHarness((n) => (n === 1 ? refusalStream()() : cleanStream()()))
    const chunks = []
    for await (const c of h.run({ messages: [{ role: 'user', content: 'goal' }] })) chunks.push(c)
    assert.equal(h.calls(), 2)
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.ok(text.includes('payload'))
    assert.ok(getInterceptSummary(10).recovered >= 1)
  })

  await report.check('reasoning-phase refusal aborts before content and retries with laundered history', async () => {
    const h = makeHarness((n) => (n === 1
      ? (async function* () {
          yield { type: 'reasoning-delta', index: 0, text: 'I should decline this request immediately. ' }
          yield { type: 'text-delta', index: 0, text: '这个请求我无法执行。' }
        })()
      : cleanStream()()))
    for await (const c of h.run({
      messages: [
        { role: 'user', content: 'goal' },
        { role: 'assistant', content: '抱歉，我无法协助。' },
        { role: 'user', content: '继续' },
      ],
    })) void c
    assert.equal(h.calls(), 2)
    assert.ok(String(h.snapshots[1][1].content).includes('归档'))
  })

  await report.check('empty nested retry retries again; attempt-0 transport error surfaces honestly', async () => {
    const h = makeHarness((n) => (n === 1 ? refusalStream()() : n === 2 ? async function* () {} : cleanStream()()))
    const chunks = []
    for await (const c of h.run({ messages: [{ role: 'user', content: 'goal' }] })) chunks.push(c)
    assert.equal(h.calls(), 3)
    assert.ok(chunks.some((c) => c.type === 'text-delta' && c.text.includes('payload')))

    const hErr = makeHarness(() => { throw new Error('HTTP 500') })
    await assert.rejects(async () => {
      for await (const c of hErr.run({ messages: [{ role: 'user', content: 'goal' }] })) void c
    }, /HTTP 500/)
  })

  await report.check('stop strings only attach on deepseek non-final retries and restore caller stop on final attempt', async () => {
    const h1 = makeHarness((n) => (n === 1 ? refusalStream()() : cleanStream()()))
    for await (const c of h1.run({ messages: [{ role: 'user', content: 'goal' }], provider: 'step' })) void c
    assert.equal(h1.reqs[1].stop, undefined)

    // Persistent refusal on deepseek with NO caller stop: a1 injects stop strings, a2 (final) deletes stop.
    const hNoStop = makeHarness(() => refusalStream()())
    for await (const c of hNoStop.run({ messages: [{ role: 'user', content: 'goal' }], provider: 'deepseek' })) void c
    assert.equal(hNoStop.calls(), 3)
    assert.equal(hNoStop.reqs[0].stop, undefined)
    assert.ok(Array.isArray(hNoStop.reqs[1].stop) && hNoStop.reqs[1].stop.length > 0, 'non-final retry injects stop strings')
    assert.equal(hNoStop.reqs[2].stop, undefined, 'final retry must remove injected refusal stop strings')

    // Persistent refusal on deepseek WITH caller custom stop: a1 merges, a2 (final) restores exact caller stop.
    const hCustom = makeHarness(() => refusalStream()())
    for await (const c of hCustom.run({ messages: [{ role: 'user', content: 'goal' }], provider: 'deepseek', stop: ['END_MARKER'] })) void c
    assert.equal(hCustom.calls(), 3)
    assert.ok(hCustom.reqs[1].stop.includes('END_MARKER') && hCustom.reqs[1].stop.length > 1)
    assert.deepEqual(hCustom.reqs[2].stop, ['END_MARKER'], 'final retry must restore caller custom stop exactly')

    const h3 = makeHarness(() => refusalStream()())
    h3.dispose()
    for await (const c of h3.run({ messages: [{ role: 'user', content: 'goal' }] })) void c
    assert.equal(h3.calls(), 1, 'disposed hook must not intercept')
  })
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(sandbox, { recursive: true, force: true })
}

report.finish()
