// MCP OAuth 的基础安全设施：令牌落盘（~/.geini/auth/mcp-oauth，目录 0700 文件 0600）、
// PKCE/state 生成、SSRF 安全 fetch（https 强制、私网/链路本地/云元数据阻断、DNS 解析校验、重定向逐跳重校验）。

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { lookup } from 'node:dns/promises'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { MCP_OAUTH_REDIRECT_PATH, classifyHost, validateOAuthEndpointUrl } from '../core/mcp-oauth.ts'

export const MAX_OAUTH_REDIRECTS = 3
export const OAUTH_REFRESH_SKEW_MS = 60_000
export const DEFAULT_OAUTH_AUTH_TIMEOUT_MS = 5 * 60_000

export class McpOAuthError extends Error {
  declare code: string
  declare needsReauth: boolean

  constructor(message, { code = 'oauth_error', needsReauth = false }: any = {}) {
    super(message)
    this.name = 'McpOAuthError'
    this.code = code
    this.needsReauth = needsReauth === true
  }
}

function safeName(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 40) || 'server'
}

export function mcpOAuthTokenFilePath(serverName, resourceUrl, storeDir = null) {
  const hash = createHash('sha256').update(`${serverName}\n${resourceUrl}`).digest('hex').slice(0, 16)
  return path.join(storeDir ?? geiniPath('auth', 'mcp-oauth'), `${safeName(serverName)}-${hash}.json`)
}

export async function readMcpOAuthToken(file) {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || typeof raw.accessToken !== 'string') return null
    return raw
  } catch {
    // 缺失或损坏的令牌缓存当作未授权处理，重新走一次授权即可恢复。
    return null
  }
}

export async function writeMcpOAuthToken(file, record) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, file)
  try {
    await chmod(file, 0o600)
  } catch {
    // Windows 上 chmod 语义有限；写入时 mode: 0o600 已尽量收紧。
  }
}

export function base64url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function createPkcePair() {
  const verifier = base64url(randomBytes(48))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

export function timingSafeStringEqual(left, right) {
  const a = Buffer.from(String(left ?? ''))
  const b = Buffer.from(String(right ?? ''))
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function isIpLiteral(host) {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')
}

export function stripTrailingSlash(value) {
  return String(value ?? '').replace(/\/+$/, '')
}

// 外部响应驱动的 OAuth URL：静态校验（https/回环/私网阻断）后再做 DNS 解析校验，防域名解析到内网。
export async function assertSafeOAuthUrl(raw, { base = '', dnsCheck = true }: any = {}) {
  const checked = validateOAuthEndpointUrl(raw, { base })
  if (!checked.ok) throw new McpOAuthError(checked.error, { code: 'ssrf_blocked' })
  const url = checked.url
  if (dnsCheck) {
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (classifyHost(host) === 'public' && !isIpLiteral(host)) {
      let addresses = []
      try {
        addresses = await lookup(host, { all: true })
      } catch {
        // 解析失败交给真实 fetch 报网络错误；这里不能误放行已知私网地址。
        addresses = []
      }
      for (const entry of addresses) {
        const kind = classifyHost(entry.address)
        if (kind === 'private' || kind === 'loopback') {
          throw new McpOAuthError(`SSRF guard 拒绝解析到内网/回环地址的主机：${host} → ${entry.address}`, { code: 'ssrf_blocked' })
        }
      }
    }
  }
  return url
}

export async function safeOAuthFetch(url, init: any = {}, { maxRedirects = MAX_OAUTH_REDIRECTS, dnsCheck = true, fetchImpl = null }: any = {}) {
  const doFetch = fetchImpl ?? fetch
  let current = await assertSafeOAuthUrl(String(url), { dnsCheck })
  let options = { ...init }
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await doFetch(current, { ...options, redirect: 'manual' })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (!location) throw new McpOAuthError(`OAuth 端点重定向缺少 Location（HTTP ${response.status}）`)
      if (hop === maxRedirects) throw new McpOAuthError(`OAuth 端点重定向次数超过 ${maxRedirects}`)
      // 逐跳重新校验，不能让第一跳合法、第二跳跳到元数据地址。
      current = await assertSafeOAuthUrl(location, { base: current.href, dnsCheck })
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && options.method === 'POST')) {
        options = { ...options, method: 'GET', body: undefined }
      }
      continue
    }
    return response
  }
  throw new McpOAuthError(`OAuth 端点重定向次数超过 ${maxRedirects}`)
}

export async function readOAuthJsonBody(response) {
  const text = await response.text().catch(() => '')
  try {
    return { json: JSON.parse(text), text }
  } catch {
    return { json: null, text }
  }
}

export function oauthErrorText(body, fallback = '') {
  const err = body?.json?.error
  const desc = body?.json?.error_description
  if (err || desc) return `${err || 'error'}${desc ? `: ${desc}` : ''}`
  return fallback
}

// 127.0.0.1 随机端口回环回调：只接受 GET /callback、Host 必须是本机回环、state 常数时间校验、超时/取消即收尾。
export async function startOAuthCallbackServer({ redirectPort = 0, timeoutMs = DEFAULT_OAUTH_AUTH_TIMEOUT_MS, signal = null }: any = {}) {
  const state = randomBytes(24).toString('base64url')
  let server: any = null
  let timer: any = null
  let done = false
  let settle: any = null
  const resultPromise = new Promise(resolve => { settle = resolve })
  const finish = result => {
    if (done) return
    done = true
    if (timer) clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)
    try {
      server?.close()
    } catch {
      // 回调服务可能尚未开始监听或已经关闭。
    }
    settle(result)
  }
  const onAbort = () => finish({ error: '授权已取消', code: 'cancelled' })
  let port = 0
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    if (req.method !== 'GET' || url.pathname !== MCP_OAUTH_REDIRECT_PATH) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    const host = String(req.headers.host ?? '').toLowerCase()
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('invalid host')
      return
    }
    const gotState = url.searchParams.get('state') ?? ''
    if (!timingSafeStringEqual(gotState, state)) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<h1>授权失败</h1><p>state 不匹配。</p>')
      finish({ error: '回调 state 不匹配，可能不是本次授权请求', code: 'state_mismatch' })
      return
    }
    const error = url.searchParams.get('error')
    if (error) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<h1>授权未完成</h1><p>可以关闭此页面。</p>')
      finish({ error: url.searchParams.get('error_description') || error, code: error })
      return
    }
    const code = url.searchParams.get('code')
    if (!code) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('missing code')
      finish({ error: '授权回调缺少 code', code: 'invalid_callback' })
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<h1>授权已完成</h1><p>可以关闭此页面并回到 geini。</p>')
    finish({ code, iss: url.searchParams.get('iss') ?? '' })
  })
  if (signal?.aborted) {
    finish({ error: '授权已取消', code: 'cancelled' })
    return { state, port: 0, redirectUri: '', wait: () => resultPromise, close: async () => {} }
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(Number(redirectPort) || 0, '127.0.0.1', () => resolve(null))
  })
  port = Number(server.address()?.port ?? 0)
  timer = setTimeout(() => finish({ error: `授权超过 ${Math.round(timeoutMs / 1000)}s 未完成`, code: 'timeout' }), timeoutMs)
  timer.unref?.()
  signal?.addEventListener?.('abort', onAbort, { once: true })
  return {
    state,
    port,
    redirectUri: `http://127.0.0.1:${port}${MCP_OAUTH_REDIRECT_PATH}`,
    wait: () => resultPromise,
    close: () => new Promise(resolve => {
      try {
        server.close(() => resolve(null))
      } catch {
        resolve(null)
      }
    }),
  }
}
