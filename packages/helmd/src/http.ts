// Proxy-aware HTTP/HTTPS transport for helm-d (update checks, etc.).
// Honours HTTPS_PROXY / ALL_PROXY / HTTP_PROXY / NO_PROXY (plus Windows system
// proxy via registry) and strips credentials on cross-origin redirects.

import { execFileSync } from 'node:child_process'
import { request as httpRequest, Agent as HttpAgent, type IncomingMessage } from 'node:http'
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https'
import type { Socket } from 'node:net'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_REDIRECTS = 5

const PROXY_ENV_KEYS = [
  'HTTPS_PROXY', 'https_proxy',
  'ALL_PROXY', 'all_proxy',
  'HTTP_PROXY', 'http_proxy',
] as const

const SENSITIVE_HEADER_RE = /^(?:authorization|cookie|proxy-authorization)$/i

export interface HttpRequestOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxRedirects?: number
  /** Called on every redirect before connecting to the new destination. */
  redirectGuard?: (next: URL) => boolean
}

export interface RawBufferResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  buffer: Buffer
}

export interface RawResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  text: string
}

let cachedSystemProxy: string | null | undefined

function parseProxy(raw: string | undefined): URL | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  try {
    return new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`)
  } catch {
    return undefined
  }
}

/** NO_PROXY entries: exact host, `.suffix`, `suffix`, optional `:port`, `*`. */
function isBypassed(host: string, list: string | undefined): boolean {
  if (list === undefined || list.trim() === '') return false
  const lower = host.toLowerCase()
  for (const rawEntry of list.split(',')) {
    const entry = rawEntry.trim().toLowerCase()
    if (entry === '') continue
    if (entry === '*') return true
    const bare = entry.replace(/:\d+$/, '').replace(/^\./, '')
    if (bare === '') continue
    if (lower === bare || lower.endsWith(`.${bare}`)) return true
  }
  return false
}

/** Windows system proxy (HKCU Internet Settings). Cached once per process. */
function windowsSystemProxy(): string | undefined {
  if (cachedSystemProxy !== undefined) return cachedSystemProxy ?? undefined
  cachedSystemProxy = null
  if (process.platform !== 'win32') return undefined
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  try {
    const enabled = execFileSync('reg', ['query', key, '/v', 'ProxyEnable'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    if (!/ProxyEnable\s+REG_DWORD\s+0x1/i.test(enabled)) return undefined
    const server = execFileSync('reg', ['query', key, '/v', 'ProxyServer'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    const value = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(server)?.[1]
    if (value === undefined) return undefined
    const chosen = value.includes('=')
      ? (/(?:^|;)https=([^;]+)/i.exec(value)?.[1] ?? /(?:^|;)http=([^;]+)/i.exec(value)?.[1] ?? value)
      : value
    const trimmed = chosen.trim()
    cachedSystemProxy = trimmed === '' ? null : trimmed
    return cachedSystemProxy ?? undefined
  } catch {
    return undefined
  }
}

function resolveProxy(targetHost: string): URL | undefined {
  if (
    targetHost === 'localhost'
    || targetHost.endsWith('.localhost')
    || /^127\./.test(targetHost)
    || targetHost === '[::1]'
    || targetHost === '::1'
  ) {
    return undefined
  }
  if (isBypassed(targetHost, process.env.NO_PROXY ?? process.env.no_proxy)) return undefined
  for (const key of PROXY_ENV_KEYS) {
    const proxy = parseProxy(process.env[key])
    if (proxy !== undefined) return proxy
  }
  return parseProxy(windowsSystemProxy())
}

function connectViaProxy(proxy: URL, host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const secureProxy = proxy.protocol === 'https:'
    const requestFn = secureProxy ? httpsRequest : httpRequest
    const headers: Record<string, string> = { host: `${host}:${port}` }
    if (proxy.username !== '' || proxy.password !== '') {
      const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
      headers['proxy-authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`
    }
    const req = requestFn({
      host: proxy.hostname,
      port: Number(proxy.port || (secureProxy ? 443 : 80)),
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers,
      timeout: timeoutMs,
    })
    req.once('connect', (res: IncomingMessage, socket: Socket, head: Buffer) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`proxy CONNECT refused: HTTP ${String(res.statusCode)}`))
        return
      }
      if (head.length > 0) socket.unshift(head)
      resolve(socket)
    })
    req.once('timeout', () => req.destroy(new Error('proxy CONNECT timed out')))
    req.once('error', reject)
    req.end()
  })
}

function wrapTls(socket: Socket, host: string, timeoutMs: number): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    let settled = false
    const tls = tlsConnect({ socket, servername: host, ALPNProtocols: ['http/1.1'] })

    const cleanup = (): void => {
      clearTimeout(timer)
      tls.removeListener('secureConnect', onConnect)
      tls.removeListener('error', onError)
      tls.removeListener('close', onClose)
    }

    const onConnect = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(tls)
    }

    const onError = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }

    const onClose = (): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('TLS socket closed during handshake'))
    }

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      // Swallow any late socket/TLS teardown errors so destroying never triggers uncaught 'error'.
      tls.on('error', () => {})
      socket.on('error', () => {})
      tls.destroy()
      socket.destroy()
      reject(new Error('TLS handshake timed out'))
    }, timeoutMs)

    tls.once('secureConnect', onConnect)
    tls.once('error', onError)
    tls.once('close', onClose)
  })
}

function tunnelAgent(socket: Socket, secure: boolean): HttpAgent {
  const agent = secure
    ? new HttpsAgent({ keepAlive: false, maxSockets: 1 })
    : new HttpAgent({ keepAlive: false, maxSockets: 1 })
  ;(agent as unknown as { createConnection: () => Socket }).createConnection = () => socket
  return agent
}

/**
 * Proxy-aware binary HTTP(S) request with bounded redirects and automatic
 * cross-origin credential stripping (`Authorization` / `Cookie` stripped on
 * cross-origin hops, preserved same-origin).
 */
export async function requestBuffer(
  url: string,
  init: HttpRequestOptions = {},
  hops = 0,
): Promise<RawBufferResponse> {
  const target = new URL(url)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('unsupported HTTP target protocol')
  }
  const method = (init.method ?? 'GET').toUpperCase()
  const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxRedirects = init.maxRedirects ?? DEFAULT_MAX_REDIRECTS
  const secure = target.protocol === 'https:'
  const port = Number(target.port || (secure ? 443 : 80))
  const path = `${target.pathname}${target.search}`
  const baseHeaders = init.headers ?? {}
  const headers: Record<string, string> = { 'user-agent': 'helm-d', ...baseHeaders, host: target.host }

  const proxy = resolveProxy(target.hostname)
  let agent: HttpAgent | undefined
  if (proxy !== undefined) {
    const raw = await connectViaProxy(proxy, target.hostname, port, timeoutMs)
    agent = tunnelAgent(secure ? await wrapTls(raw, target.hostname, timeoutMs) : raw, secure)
  }

  return await new Promise<RawBufferResponse>((resolve, reject) => {
    const requestFn = secure ? httpsRequest : httpRequest
    const req = requestFn(
      {
        host: target.hostname,
        port,
        path,
        method,
        headers,
        timeout: timeoutMs,
        ...(agent !== undefined ? { agent } : {}),
      },
      (res: IncomingMessage) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.once('end', () => {
          const status = res.statusCode ?? 0
          const location = res.headers.location
          if (status >= 300 && status < 400 && typeof location === 'string' && location !== '') {
            if (hops >= maxRedirects) {
              reject(new Error(`too many redirects: ${target.hostname}`))
              return
            }
            if (method !== 'GET' && method !== 'HEAD' && status !== 307 && status !== 308) {
              reject(new Error(`refusing to redirect ${method} with HTTP ${String(status)}`))
              return
            }
            let next: URL
            try {
              next = new URL(location, target)
            } catch {
              reject(new Error(`invalid redirect from ${target.hostname}`))
              return
            }
            if (next.protocol !== 'http:' && next.protocol !== 'https:') {
              reject(new Error(`redirect target rejected: ${next.hostname}`))
              return
            }
            if (target.protocol === 'https:' && next.protocol === 'http:') {
              reject(new Error('refusing HTTPS to HTTP redirect'))
              return
            }
            if (init.redirectGuard && !init.redirectGuard(next)) {
              reject(new Error(`redirect target rejected: ${next.hostname}`))
              return
            }
            const crossOrigin = next.origin !== target.origin
            const nextHeaders: Record<string, string> = {}
            for (const [k, v] of Object.entries(baseHeaders)) {
              if (k.toLowerCase() === 'host') continue
              if (crossOrigin && SENSITIVE_HEADER_RE.test(k)) continue
              nextHeaders[k] = v
            }
            resolve(requestBuffer(next.href, { ...init, method, headers: nextHeaders }, hops + 1))
            return
          }
          resolve({ status, headers: res.headers, buffer: Buffer.concat(chunks) })
        })
        res.once('error', reject)
      },
    )
    req.once('timeout', () => req.destroy(new Error(`request timed out: ${target.hostname}`)))
    req.once('error', reject)
    if (init.body !== undefined) req.write(init.body)
    req.end()
  })
}

/** Proxy-aware UTF-8 text HTTP(S) request. */
export async function requestText(
  url: string,
  init: HttpRequestOptions = {},
): Promise<RawResponse> {
  const response = await requestBuffer(url, init)
  return { status: response.status, headers: response.headers, text: response.buffer.toString('utf8') }
}
