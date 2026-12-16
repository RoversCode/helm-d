// Subject: the header capsule must declare every React hook before it can
// return early. The preset projection resolves asynchronously, so a capsule
// that returns null while `preset` is undefined and later renders with more
// hooks crashes React with "Rendered more hooks than during the previous
// render" (React error #300) and takes the workbench entry down with it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { repoRoot } from './artifacts.mjs'
import { createReporter } from './reporter.mjs'

const source = readFileSync(join(repoRoot, 'packages', 'helmd', 'client.js'), 'utf8')
const report = createReporter('client-hooks')

const start = source.indexOf('function HelmdPresetCapsuleButton(props)')
const end = source.indexOf('// Keep the official agent-preset label', start)
assert.ok(start >= 0, 'HelmdPresetCapsuleButton must exist')
assert.ok(end > start, 'the capsule boundary must be locatable')
const body = source.slice(start, end)

await report.check('the capsule declares every React hook before its early returns', () => {
  const hooks = [...body.matchAll(/React\.(?:useState|useRef|useEffect|useMemo|useCallback|useLayoutEffect)\s*\(/g)]
  const firstReturn = body.search(/\breturn\s+null\b/)
  assert.ok(hooks.length >= 5, `expected at least five hook calls, found ${hooks.length}`)
  assert.ok(firstReturn > 0, 'the capsule must keep its preset guard')
  for (const hook of hooks) {
    assert.ok(hook.index < firstReturn, `${hook[0]} at offset ${hook.index} must precede the first conditional return at offset ${firstReturn}`)
  }
})

await report.check('useApiData setData invalidates and aborts any in-flight GET (no stale overwrite)', async () => {
  const fetchStart = source.indexOf('function fetchApi(url, init)')
  const hookEnd = source.indexOf('exports.inject =', fetchStart)
  assert.ok(fetchStart >= 0 && hookEnd > fetchStart, 'fetchApi + useApiData slice must be locatable')
  const hookSlice = source.slice(fetchStart, hookEnd)
  assert.match(hookSlice, /\bseqRef\b/, 'useApiData must guard requests with seqRef')
  assert.match(hookSlice, /\babortRef\b/, 'useApiData must track AbortController in abortRef')

  // Behavioral simulation: slow GET returns A while user saves B via setData(B).
  const states = []
  const refs = []
  let effectFn = null
  const pendingFetches = []
  const mockReact = {
    useState(initial) {
      const idx = states.length
      states.push(initial)
      return [states[idx], (v) => { states[idx] = typeof v === 'function' ? v(states[idx]) : v }]
    },
    useRef(initial) {
      const ref = { current: initial }
      refs.push(ref)
      return ref
    },
    useCallback(fn) { return fn },
    useEffect(fn) { effectFn = fn },
  }
  const mockFetch = (url, init) => new Promise((resolve) => {
    pendingFetches.push({ url, signal: init?.signal ?? null, resolve })
  })

  const sandbox = {
    React: mockReact,
    AbortController,
    fetch: mockFetch,
    document: { visibilityState: 'visible' },
    setInterval,
    clearInterval,
  }
  vm.runInNewContext(`${hookSlice}\nthis.__useApiData = useApiData;`, sandbox)

  const api = sandbox.__useApiData('/api/helmd/instructions', [], 0)
  assert.equal(typeof effectFn, 'function')
  const cleanup = effectFn()
  assert.equal(pendingFetches.length, 1)
  const slowReq = pendingFetches[0]
  assert.ok(slowReq.signal, 'in-flight GET must receive AbortController signal')
  assert.equal(slowReq.signal.aborted, false)

  // Save B completes while slow GET for A is still in-flight.
  api.setData({ text: 'instruction-B' })
  assert.equal(slowReq.signal.aborted, true, 'setData must abort in-flight GET immediately')
  assert.deepEqual(states[0], { text: 'instruction-B' })
  assert.equal(states[1], false, 'setData must clear loading')
  assert.equal(states[2], '', 'setData must clear error')

  // Even if the stale GET resolves anyway (ignoring AbortSignal), seqRef must drop it.
  slowReq.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, data: { text: 'stale-A' } }),
  })
  await new Promise((r) => setTimeout(r, 15))
  assert.deepEqual(states[0], { text: 'instruction-B' }, 'stale GET resolution must not overwrite setData')

  cleanup()
})

report.finish()
