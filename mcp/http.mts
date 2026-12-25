// 网络探测：request / port-check / dns。
// 面向调试本机与局域网服务（dev server、摄像头推流、容器端口），因此允许访问内网地址；
// 但只接受 http/https、强制超时与字节上限，且永远只读（不写请求体以外的任何东西）。

import net from 'node:net'
import { lookup, resolve } from 'node:dns/promises'
import { startServer, defineTool, text } from './_lib/server.mts'
import { APP_VERSION } from '../src/version.ts'
import { requireString, optionalString, optionalInt } from './_lib/args.mts'

const MAX_BYTES = 512 * 1024
const MAX_TIMEOUT = 60_000
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

function assertHttpUrl(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`URL 无效：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`仅支持 http/https，收到 ${url.protocol}`)
  }
  return url
}

async function readLimited(response, maxBytes) {
  const reader = response.body?.getReader()
  if (!reader) return { text: '', truncated: false, bytes: 0 }
  const chunks = []
  let total = 0
  let truncated = false
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, Math.max(0, maxBytes - total)))
      total = maxBytes
      truncated = true
      await reader.cancel().catch(() => {})
      break
    }
    chunks.push(value)
    total += value.byteLength
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(merged), truncated, bytes: total }
}

const tools = [
  defineTool({
    name: 'request',
    description:
      '发一个 HTTP 请求并返回状态码、关键响应头与正文（带字节上限）。用于验证接口、查看本机服务是否起来。注意：允许访问内网/本机地址。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'http/https URL' },
        method: { type: 'string', description: 'GET（默认）/ HEAD / POST / PUT / PATCH / DELETE / OPTIONS' },
        headers: { type: 'object', description: '请求头键值对' },
        body: { type: 'string', description: '请求体（POST/PUT/PATCH 时使用）' },
        timeoutMs: { type: 'integer', description: '超时毫秒，默认 15000，最大 60000' },
        maxBytes: { type: 'integer', description: '正文读取上限，默认 512KB' },
        json: { type: 'boolean', description: '把响应按 JSON 美化输出' },
      },
      required: ['url'],
    },
    run: async args => {
      const url = assertHttpUrl(requireString(args, 'url'))
      const method = (optionalString(args, 'method', 'GET') || 'GET').toUpperCase()
      if (!METHODS.has(method)) throw new Error(`不支持的 method：${method}`)
      const timeoutMs = optionalInt(args, 'timeoutMs', 15_000, { min: 100, max: MAX_TIMEOUT })
      const maxBytes = optionalInt(args, 'maxBytes', MAX_BYTES, { min: 1, max: MAX_BYTES })
      const headers = args?.headers && typeof args.headers === 'object' && !Array.isArray(args.headers) ? args.headers : {}
      const body = optionalString(args, 'body')

      const started = Date.now()
      let response
      try {
        response = await fetch(url, {
          method,
          headers,
          ...(body && method !== 'GET' && method !== 'HEAD' ? { body } : {}),
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
          throw new Error(`请求超时（${timeoutMs}ms）：${url.href}`)
        }
        throw new Error(`请求失败：${url.href} — ${error.message}`)
      }
      const elapsed = Date.now() - started
      const payload = await readLimited(response, maxBytes)
      const contentType = response.headers.get('content-type') ?? ''
      let shown = payload.text
      if (args?.json === true || (contentType.includes('json') && payload.text.trim().startsWith('{'))) {
        try {
          shown = JSON.stringify(JSON.parse(payload.text), null, 2)
        } catch {
          // 不是合法 JSON 就按原文返回，不因为美化失败而丢掉响应。
        }
      }
      const headerLines = [...response.headers.entries()]
        .filter(([key]) => ['content-type', 'content-length', 'location', 'server', 'set-cookie', 'www-authenticate'].includes(key))
        .map(([key, value]) => `${key}: ${value}`)
      const out = [
        `${method} ${url.href}`,
        `status: ${response.status} ${response.statusText}`,
        `elapsed: ${elapsed}ms`,
        `bytes: ${payload.bytes}${payload.truncated ? ' (truncated)' : ''}`,
        ...headerLines,
        '',
        shown,
      ]
      return text(out.join('\n'))
    },
  }),

  defineTool({
    name: 'port-check',
    description: 'TCP 连通性探测：目标端口是否在监听。排查「服务没起来 / 防火墙拦了」时先跑这个。',
    inputSchema: {
      type: 'object',
      properties: {
        host: { type: 'string', description: '主机名或 IP，默认 127.0.0.1' },
        port: { type: 'integer', description: '端口号 1–65535' },
        timeoutMs: { type: 'integer', description: '超时毫秒，默认 3000，最大 30000' },
      },
      required: ['port'],
    },
    run: async args => {
      const host = optionalString(args, 'host', '127.0.0.1') || '127.0.0.1'
      const port = optionalInt(args, 'port', 0, { min: 1, max: 65535 })
      const timeoutMs = optionalInt(args, 'timeoutMs', 3000, { min: 100, max: 30_000 })
      const started = Date.now()
      const outcome = await new Promise<any>(resolveOnce => {
        const socket = net.connect({ host, port })
        const done = (state, detail) => {
          socket.destroy()
          resolveOnce({ state, detail })
        }
        socket.setTimeout(timeoutMs)
        socket.once('connect', () => done('open', ''))
        socket.once('timeout', () => done('timeout', `${timeoutMs}ms 无响应`))
        socket.once('error', error => done('closed', (error as any).code ?? error.message))
      })
      const elapsed = Date.now() - started
      const verdict = outcome.state === 'open' ? 'OPEN' : 'CLOSED'
      return text(`${host}:${port}  ${verdict}  (${elapsed}ms)${outcome.detail ? `  ${outcome.detail}` : ''}`)
    },
  }),

  defineTool({
    name: 'dns',
    description: '域名解析：返回 A/AAAA（或指定记录类型）。排查「域名解析失败 / 解析到内网」时使用。',
    inputSchema: {
      type: 'object',
      properties: {
        host: { type: 'string', description: '域名' },
        type: { type: 'string', description: '记录类型：A（默认）/ AAAA / MX / TXT / CNAME / NS' },
      },
      required: ['host'],
    },
    run: async args => {
      const host = requireString(args, 'host', { max: 255 })
      const type = (optionalString(args, 'type', 'A') || 'A').toUpperCase()
      if (type === 'A' || type === 'AAAA') {
        const rows = await lookup(host, { all: true, family: type === 'AAAA' ? 6 : 4 }).catch(error => {
          throw new Error(`解析 ${host} 失败：${error.code ?? error.message}`)
        })
        return text(rows.map(row => `${row.address}  (IPv${row.family})`).join('\n') || '(no records)')
      }
      const rows: any = await resolve(host, type).catch(error => {
        throw new Error(`解析 ${host} ${type} 失败：${error.code ?? error.message}`)
      })
      return text(rows.map(row => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n') || '(no records)')
    },
  }),
]

startServer({ name: 'geini-http', version: APP_VERSION || '0.0.0', tools })
