// Subject: shared HTTP transport (dist/http.js) — cross-origin redirect
// credential stripping and CONNECT proxy tunneling for HTTP requests.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distDir } from './artifacts.mjs'
import { createReporter, skip } from './reporter.mjs'

const httpEntry = join(distDir, 'http.js')
if (!existsSync(httpEntry)) skip('http-transport', 'need packages/helmd/dist/http.js (run pnpm build)')

const { requestText } = await import(pathToFileURL(httpEntry).href)
const report = createReporter('http-transport')

await report.check('cross-origin redirects strip credentials, same-origin redirects keep them', async () => {
  let forwarded = {}
  const destination = createServer((req, res) => {
    forwarded = { auth: req.headers.authorization, cookie: req.headers.cookie }
    res.end('done')
  })
  const origin = createServer((req, res) => {
    if (req.url === '/within') {
      res.end(req.headers.authorization ?? 'missing')
      return
    }
    res.writeHead(302, {
      location: req.url === '/cross'
        ? `http://127.0.0.1:${destination.address().port}/target`
        : '/within',
    })
    res.end()
  })
  await new Promise((resolve) => destination.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => origin.listen(0, 'localhost', resolve))
  try {
    const url = `http://localhost:${origin.address().port}`
    const init = { method: 'GET', headers: { Authorization: 'test-token', Cookie: 'test-cookie' } }
    assert.equal((await requestText(url + '/same', init)).text, 'test-token')
    assert.equal((await requestText(url + '/cross', init)).status, 200)
    assert.equal(forwarded.auth, undefined)
    assert.equal(forwarded.cookie, undefined)
  } finally {
    await new Promise((resolve) => origin.close(resolve))
    await new Promise((resolve) => destination.close(resolve))
  }
})

await report.check('HTTP through a CONNECT proxy uses an HTTP-compatible agent', async () => {
  const target = createServer((_req, res) => res.end('proxied HTTP'))
  const proxy = createServer()
  proxy.on('connect', (_req, downstream) => {
    const upstream = connect(target.address().port, '127.0.0.1', () => {
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.pipe(downstream)
      downstream.pipe(upstream)
    })
    upstream.on('error', () => downstream.destroy())
  })
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const old = {
    http: process.env.HTTP_PROXY,
    https: process.env.HTTPS_PROXY,
    no: process.env.NO_PROXY,
    lower: process.env.no_proxy,
  }
  process.env.HTTP_PROXY = `http://127.0.0.1:${proxy.address().port}`
  process.env.HTTPS_PROXY = `http://127.0.0.1:${proxy.address().port}`
  process.env.NO_PROXY = ''
  process.env.no_proxy = ''
  try {
    const result = await requestText(`http://example.invalid:${target.address().port}/`, { method: 'GET', headers: {} })
    assert.equal(result.text, 'proxied HTTP')
  } finally {
    for (const [name, value] of [
      ['HTTP_PROXY', old.http],
      ['HTTPS_PROXY', old.https],
      ['NO_PROXY', old.no],
      ['no_proxy', old.lower],
    ]) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await new Promise((resolve) => proxy.close(resolve))
    await new Promise((resolve) => target.close(resolve))
  }
})

await report.check('stalled TLS handshake after proxy CONNECT 200 times out cleanly', async () => {
  const heldSockets = new Set()
  const stallProxy = createServer()
  stallProxy.on('connect', (_req, socket) => {
    heldSockets.add(socket)
    socket.on('close', () => heldSockets.delete(socket))
    socket.on('error', () => {})
    // Reply 200 Connection Established, then intentionally never send TLS ServerHello.
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
  })
  await new Promise((resolve) => stallProxy.listen(0, '127.0.0.1', resolve))
  const old = {
    https: process.env.HTTPS_PROXY,
    no: process.env.NO_PROXY,
    lower: process.env.no_proxy,
  }
  process.env.HTTPS_PROXY = `http://127.0.0.1:${stallProxy.address().port}`
  process.env.NO_PROXY = ''
  process.env.no_proxy = ''
  try {
    const start = Date.now()
    await assert.rejects(
      () => requestText('https://example.invalid/', { method: 'GET', timeoutMs: 250 }),
      /TLS handshake timed out/i,
    )
    const elapsed = Date.now() - start
    assert.ok(elapsed < 3000, `TLS handshake timeout took too long: ${elapsed}ms`)
  } finally {
    for (const [name, value] of [
      ['HTTPS_PROXY', old.https],
      ['NO_PROXY', old.no],
      ['no_proxy', old.lower],
    ]) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    for (const sock of heldSockets) sock.destroy()
    await new Promise((resolve) => stallProxy.close(resolve))
  }
})

report.finish()
