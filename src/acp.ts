import http from 'node:http'
import { isIP } from 'node:net'
import { Agent } from './agent.ts'
import { Session } from './session.ts'
import { sseMessages } from './sse.ts'
import { assertModeForHost } from './permissions.ts'
import { findRunner } from './acp-runners.ts'
import { runAcpRunner } from './acp-stdio-client.ts'
import { createAcpHostBridge, resolveHttpAcpToken } from './acp-host-bridge.ts'

const MAX_BODY_BYTES = 1_000_000
const MAX_CONCURRENT_RUNS = 4
const RUN_TIMEOUT_MS = 300_000
// AcpCall 的目标是借用对方的上下文，不是把对方的长报告原样搬回主上下文。
// 超过上限时全文落到会话产物目录，工具结果只留路径、统计和前段摘要。
const MAX_ANSWER_CHARS = 16_000
const SUMMARY_CHARS = 2_000
const ANSWER_HEAD_RATIO = 0.7

export function truncateAcpAnswer(value, maxChars = MAX_ANSWER_CHARS) {
  const text = String(value ?? '')
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : MAX_ANSWER_CHARS
  if (text.length <= limit) return text
  const headChars = Math.floor(limit * ANSWER_HEAD_RATIO)
  const tailChars = limit - headChars
  const lines = text.split(/\r?\n/).length
  return `${text.slice(0, headChars)}\n\n[... ACP answer truncated: ${text.length} chars / ${lines} lines total; `
    + `showing first ${headChars} and last ${tailChars} chars. Ask the runner for a focused summary or the missing section ...]\n\n`
    + text.slice(-tailChars)
}

export function summarizeAcpAnswer(value, maxChars = SUMMARY_CHARS) {
  const text = String(value ?? '')
  if (text.length <= maxChars) return text
  const picked = []
  let used = 0
  for (const line of text.split(/\r?\n/)) {
    if (used + line.length + 1 > maxChars) break
    picked.push(line)
    used += line.length + 1
  }
  const head = picked.length ? picked.join('\n') : text.slice(0, maxChars)
  return `${head}\n[... excerpt ends here; the full answer is in the saved file ...]`
}

async function formatAcpAnswer(label, value, ctx) {
  const text = String(value ?? '')
  if (text.length <= MAX_ANSWER_CHARS) return `[ACP ${label}]\n${text || '(empty answer)'}`

  let file = null
  let saveError = ''
  try {
    if (typeof ctx?.saveArtifact === 'function') {
      file = await ctx.saveArtifact(text, { prefix: `acp-${label}`, extension: 'txt' })
      if (!file) saveError = '当前上下文没有会话产物目录'
    } else {
      saveError = '当前上下文没有会话产物目录'
    }
  } catch (error) {
    saveError = error.message
  }

  const lines = text.split(/\r?\n/).length
  if (file) {
    return `[ACP ${label}]\nFull answer saved to: ${file}\n`
      + `Original: ${text.length} chars / ${lines} lines; main context shows a ${SUMMARY_CHARS}-char excerpt.\n`
      + 'Use Read on that path if you need more than the excerpt.\n\n'
      + summarizeAcpAnswer(text)
  }

  // 没有产物目录或落盘失败时退回有界截断：不能因为保存失败就让整次调用失败。
  const note = saveError ? `全文保存失败：${saveError}\n` : ''
  return `[ACP ${label}]\n${note}${truncateAcpAnswer(text)}`
}

class AcpError extends Error {
  declare status: any

  constructor(status, message) {
    super(message)
    this.name = 'AcpError'
    this.status = status
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readBody(req) {
  return new Promise<string>((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const onData = chunk => {
      if (settled) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        settled = true
        chunks.length = 0
        req.removeListener('end', onEnd)
        req.removeListener('error', onError)
        reject(new AcpError(413, 'request body too large'))
        req.resume()
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      req.removeListener('error', onError)
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = error => {
      if (settled) return
      settled = true
      req.removeListener('end', onEnd)
      reject(error)
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

export function normalizeAcpInput(body) {
  const raw = body?.input ?? body?.prompt ?? ''
  if (typeof raw === 'string') return raw.trim()

  if (Array.isArray(raw)) {
    const texts = []
    for (const message of raw) {
      if (typeof message === 'string') {
        texts.push(message)
        continue
      }
      if (typeof message?.content === 'string') {
        texts.push(message.content)
        continue
      }
      for (const part of message?.content ?? []) {
        if (part?.type === 'text') texts.push(part.text)
      }
    }
    return texts.join('\n').trim()
  }

  if (typeof raw?.content === 'string') return raw.content.trim()
  return ''
}

function lastAssistantText(messages) {
  const assistant = [...messages]
    .filter(message => message.role === 'assistant' && Array.isArray(message.content))
    .pop()
  if (!assistant) return ''
  return assistant.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()
}

function isLoopbackHost(host) {
  const value = String(host ?? '').replace(/^\[|\]$/g, '').toLowerCase()
  if (value === 'localhost' || value === '::1') return true
  if (isIP(value) === 4) return value.split('.').every(part => Number(part) >= 0 && Number(part) <= 255) && value.startsWith('127.')
  return false
}

export function createAcpServer({
  cwd,
  config,
  runtime,
  mode = 'default',
  host = '127.0.0.1',
  port = 0,
  token = null,
  agentName = 'geini',
}: any) {
  // HTTP 服务的 ask 恒为 'n'：高权限模式会让它变成无审批的远程执行面，必须在启动前拒掉。
  // 这里刻意不接任何授权开关：token 持有者不等于操作者，远程面一旦自动批准，
  // 泄露一个 token 就等于交出整台机器的任意命令执行。
  try {
    assertModeForHost(mode, { interactive: false, host: 'geini acp', allow: [] })
  } catch (error) {
    return Promise.reject(new AcpError(400, error.message))
  }
  if (!isLoopbackHost(host) && !String(token ?? '').trim()) {
    return Promise.reject(new AcpError(400, 'a bearer token is required when listening on a non-loopback host'))
  }

  let activeRuns = 0
  const activeAgents = new Set<any>()
  let closing = false
  const agentCard = {
    name: agentName,
    description: 'geini terminal coding agent exposed over ACP',
    capabilities: ['run'],
    protocol: 'acp/http',
    version: '0.1.0',
  }

  const authorize = req => {
    if (!token) return true
    return (req.headers.authorization ?? '') === `Bearer ${token}`
  }

  const handleRun = async (req, res, body) => {
    if (activeRuns >= MAX_CONCURRENT_RUNS) {
      throw new AcpError(429, `too many concurrent runs (max ${MAX_CONCURRENT_RUNS})`)
    }

    const input = normalizeAcpInput(body)
    if (!input) throw new AcpError(400, 'input is required')

    const wantsStream =
      body?.stream === true || (req.headers.accept ?? '').includes('text/event-stream')

    if (closing) throw new AcpError(503, 'server is shutting down')

    const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const controller = new AbortController()
    let agent: any = null
    let timer = null
    let timedOut = false
    let disconnected = false
    activeRuns++

    if (wantsStream) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      res.flushHeaders()
      res.write(': connected\n\n')
    }

    const onClose = () => {
      disconnected = true
      controller.abort()
      agent?.abort?.()
    }
    res.once('close', onClose)

    try {
      const session = new Session(cwd, { id: `acp-${runId}` })
      agent = new Agent({
        config,
        cwd,
        session,
        runtime,
        mode,
        unattended: true,
        signal: controller.signal,
        output: () => {},
        rawOutput: text => {
          if (wantsStream && text && !res.writableEnded && !res.destroyed) {
            res.write(`event: update\ndata: ${JSON.stringify({ type: 'text', text })}\n\n`)
          }
        },
        ask: async () => 'n',
      })
      activeAgents.add(agent)
      await agent.init()
      if (disconnected || controller.signal.aborted) return
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
        agent.abort?.()
      }, RUN_TIMEOUT_MS)
      await agent.send(input)
      if (timedOut) throw new AcpError(504, `run timed out after ${RUN_TIMEOUT_MS}ms`)
      if (disconnected || controller.signal.aborted) return
      // ACP 协议没有跨 run 的续跑语义：目标还 active 时明确降级为单轮，
      // 下次用户输入再续。账本留 reason，客户端也在结果里看到这个边界。
      const goalActive = agent.goalObject?.status === 'active'
      if (goalActive) {
        await agent.logLedger('goal_continue_stop', {
          reason: 'acp_single_turn',
          used: 0,
          objective: agent.goalObject?.objective ?? null,
        })
      }
      const goalMeta = goalActive
        ? { continued: false, reason: 'acp_single_turn', status: agent.goalObject.status }
        : null

      const text = lastAssistantText(agent.messages)
      const output = [{ role: 'assistant', content: [{ type: 'text', text }] }]

      if (!wantsStream) {
        sendJson(res, 200, { run_id: runId, status: 'completed', output, usage: { runs: 1 }, ...(goalMeta ? { goal: goalMeta } : {}) })
        return
      }

      res.write(
        `event: completed\ndata: ${JSON.stringify({ run_id: runId, status: 'completed', output, ...(goalMeta ? { goal: goalMeta } : {}) })}\n\n`,
      )
      res.end()
    } catch (error) {
      if (disconnected || res.destroyed) return
      if (wantsStream) {
        if (!res.headersSent) return
        res.write(`event: error\ndata: ${JSON.stringify({ error: error.message })}\n\n`)
        res.end()
      } else {
        throw error
      }
    } finally {
      clearTimeout(timer)
      res.off('close', onClose)
      if (agent) activeAgents.delete(agent)
      activeRuns--
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (closing) throw new AcpError(503, 'server is shutting down')
      if (!authorize(req)) {
        sendJson(res, 401, { error: 'unauthorized: missing or invalid bearer token' })
        return
      }

      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { status: 'ok', agent: agentName, active_runs: activeRuns })
        return
      }

      if (req.method === 'GET' && url.pathname === '/agents') {
        sendJson(res, 200, { agents: [agentCard] })
        return
      }

      if (req.method === 'POST' && url.pathname === '/runs') {
        let body
        try {
          body = JSON.parse(await readBody(req))
        } catch (error) {
          if (error instanceof AcpError) throw error
          throw new AcpError(400, 'invalid JSON body')
        }
        await handleRun(req, res, body)
        return
      }

      sendJson(res, 404, { error: `no route for ${req.method} ${url.pathname}` })
    } catch (error) {
      const status = error instanceof AcpError ? error.status : 500
      if (!res.headersSent) sendJson(res, status, { error: error.message })
      else res.end()
    }
  })

  return new Promise((resolve, reject) => {
    let closePromise = null
    server.once('error', reject)
    server.listen(port, host, () => {
      const address = server.address()
      const actualPort = typeof address === 'object' && address ? address.port : port
      resolve({
        port: actualPort,
        host,
        agentName,
        url: `http://${host}:${actualPort}`,
        close: () => {
          if (!closePromise) {
            closing = true
            for (const agent of activeAgents) agent.abort?.()
            closePromise = new Promise<void>(done => server.close(() => done()))
          }
          return closePromise
        },
      })
    })
  })
}

export class AcpClient {
  declare url: any
  declare token: any
  declare timeout: any

  constructor({ url, token = null, timeout = 300_000 }) {
    this.url = String(url).replace(/\/+$/, '')
    this.token = token
    this.timeout = timeout
  }

  headers() {
    const headers: any = { 'content-type': 'application/json' }
    if (this.token) headers.authorization = `Bearer ${this.token}`
    return headers
  }

  async requestJson(pathname, label) {
    const response = await fetch(`${this.url}${pathname}`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(this.timeout),
    })
    if (!response.ok) throw new AcpError(response.status, `${label} failed: ${response.status}`)
    return response.json()
  }

  async health() {
    return this.requestJson('/health', 'health')
  }

  async discover() {
    return this.requestJson('/agents', 'discover')
  }

  async run(input, { stream = false, onUpdate }: any = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeout)

    try {
      const response = await fetch(`${this.url}/runs`, {
        method: 'POST',
        headers: { ...this.headers(), accept: stream ? 'text/event-stream' : 'application/json' },
        body: JSON.stringify({ input, stream }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const text = await response.text()
        throw new AcpError(response.status, `run failed ${response.status}: ${text.slice(0, 300)}`)
      }

      if (!stream) {
        const json = await response.json()
        return { ...json, text: extractText(json.output) }
      }

      let final = null
      for await (const { event, data: dataLine } of sseMessages(response.body, { signal: controller.signal })) {
        if (!dataLine) continue
        let payload
        try {
          payload = JSON.parse(dataLine)
        } catch {
          continue
        }
        if (event === 'error') throw new AcpError(500, payload.error ?? 'remote agent failed')
        if (event === 'update' && payload.type === 'text') onUpdate?.(payload.text)
        if (event === 'completed') final = payload
      }

      if (!final) throw new AcpError(502, 'stream ended without a completed event')
      return { ...final, text: extractText(final.output) }
    } finally {
      clearTimeout(timer)
    }
  }
}

export function extractText(output) {
  if (typeof output === 'string') return output
  const messages = Array.isArray(output) ? output : [output]
  return messages
    .flatMap(message => message?.content ?? [])
    .filter(part => part?.type === 'text')
    .map(part => part.text)
    .join('\n')
    .trim()
}

export function createAcpTool({ runners = [], runAcp = runAcpRunner }: any = {}) {
  const local = runners.filter(runner => runner.enabled)
  const names = local.map(runner => runner.name)
  const runnerLine = names.length
    ? `Configured local runners (stdio, from ~/.geini/acp_runners.json): ${names.join(', ')}. Pass "agent" with one of these names.`
    : 'No local runner is configured yet; use "url" for an HTTP ACP agent, or add runners with `geini acp import` / `geini acp agents`.'

  return {
    name: 'AcpCall',
    description:
      'Call another ACP agent and get its answer back. The remote agent runs independently with its own context and tools. ' +
      'Local runner permission prompts and fs read/write requests go through geini host permission checks and workspace boundaries (writes confined to workspaceRoot); runner cwd stays inside allowed roots. ' +
      'Long answers are saved to the session artifact directory; the tool returns the path and a short excerpt instead of the full text. ' +
      runnerLine,
    input_schema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Name of a configured local ACP runner (stdio)' },
        url: { type: 'string', description: 'Base URL of an HTTP ACP agent, e.g. http://127.0.0.1:8765 (auth token comes from host config acpHttpUrl/acpHttpToken, never tool args)' },
        input: { type: 'string', description: 'Prompt sent to the remote agent' },
        cwd: { type: 'string', description: 'Working directory for the local runner session (defaults to session cwd; must stay inside allowed roots unless user approves expansion)' },
        timeout: { type: 'number', description: 'Timeout in milliseconds (default 300000 for HTTP, 600000 for runners)' },
      },
      required: ['input'],
    },
    run: async (input, ctx: any = {}) => {
      if (input?.token !== undefined) {
        throw new Error('AcpCall 已移除 token 入参（避免凭证随模型工具参数写进会话日志）；请在宿主配置文件中设置 acpHttpUrl 与 acpHttpToken/acpHttpTokenEnv（仅对同源 URL 发送）。')
      }
      if (input.agent) {
        const runner = findRunner(runners, input.agent)
        // 在拉起外部进程之前完成 cwd 边界校验（越界且未获本次用户批准时不会 spawn runner），并构造宿主权限/文件桥。
        const bridge = await createAcpHostBridge(ctx, {
          runnerName: runner.name,
          cwd: ctx?.cwd || input.cwd || runner.cwd || process.cwd(),
          requestedCwd: input.cwd ?? runner.cwd ?? undefined,
          readOnly: ctx?.workspaceBoundary?.readOnly === true,
        })
        const result = await runAcp(runner, input.input, {
          cwd: bridge.sessionCwd,
          timeoutMs: input.timeout,
          allowedRoots: bridge.allowedRoots,
          readOnly: bridge.readOnly,
          onPermission: bridge.onPermission,
          fsBridge: bridge.fsBridge,
          signal: ctx?.signal,
        }).catch(error => {
          if (ctx?.signal?.aborted) throw new Error(`AcpCall 已中断：${error.message}`)
          throw error
        })
        return formatAcpAnswer(runner.name, result.text, ctx)
      }
      if (!input.url) throw new Error('AcpCall 需要 agent（本机 runner）或 url（HTTP agent）之一')
      const client = new AcpClient({
        url: input.url,
        token: resolveHttpAcpToken(ctx?.config, input.url),
        timeout: input.timeout ?? 300_000,
      })
      const result = await client.run(input.input)
      return formatAcpAnswer(input.url, result.text, ctx)
    },
  }
}
