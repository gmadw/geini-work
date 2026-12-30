import { EventEmitter } from 'node:events'
import { sseMessages } from './sse.ts'
import { APP_VERSION } from './version.ts'
import { buildMcpResultEnvelope, normalizeRequestOptions } from '../core/mcp-tool.ts'
import { abortReasonError, cancellationReasonText, listAllTools, readJsonRpcFromSse, validRpcResponse } from './mcp-client-shared.ts'

const PROTOCOL_VERSION = '2025-06-18'

export class McpHttpClient extends EventEmitter {
  declare headers: any
  declare capabilities: any
  declare protocolVersion: any

  declare name: any
  declare url: any
  declare sessionId: any
  declare nextId: any
  declare tools: any
  declare serverInfo: any
  declare transport: any
  declare closed: any
  declare listenController: any

  constructor({ name, url, headers = {} }) {
    super()
    this.name = name
    this.url = url
    this.headers = headers
    this.sessionId = null
    this.nextId = 1
    this.tools = []
    this.serverInfo = null
    this.capabilities = {}
    this.protocolVersion = null
    this.transport = 'http'
    this.closed = false
    this.listenController = null
  }

  buildHeaders() {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...this.expandEnv(this.headers),
    }
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId
    if (this.protocolVersion) headers['mcp-protocol-version'] = this.protocolVersion
    return headers
  }

  expandEnv(obj) {
    if (typeof obj !== 'object' || obj === null) return obj
    const out = {}
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.startsWith('{env:') && v.endsWith('}')) {
        const varName = v.slice(5, -1)
        const envValue = process.env[varName]
        if (envValue !== undefined) out[k] = envValue
      } else if (typeof v === 'object' && v !== null) {
        out[k] = this.expandEnv(v)
      } else {
        out[k] = v
      }
    }
    return out
  }

  async post(body, signal) {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(body),
      signal,
    })
    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId) this.sessionId = sessionId

    if (!response.ok) {
      const text = await response.text()
      throw new Error(`${this.name}: HTTP ${response.status} ${text.slice(0, 200)}`)
    }
    return response
  }

  handleServerMessage(message) {
    if (message?.method === 'notifications/tools/list_changed') {
      this.emit('list_changed', { client: this, server: this.name })
      return
    }
    if (message?.method === 'ping' && message.id !== undefined) {
      void this.post({ jsonrpc: '2.0', id: message.id, result: {} }, AbortSignal.timeout(2000))
        .then(response => response.body?.cancel())
        .catch(() => {
          // ping 回包失败无需打断当前会话，主请求仍按自身超时收敛。
        })
    }
  }

  // Streamable HTTP 下取消既发 notifications/cancelled 通知，也中止本地 HTTP/SSE 读取。
  sendCancellation(id, reason) {
    void this.notify('notifications/cancelled', { requestId: id, reason: cancellationReasonText(reason) }, { timeout: 2000 }).catch(() => {
      // 取消通知本身失败不应覆盖原始取消/超时错误。
    })
  }

  async request(method, params, options = {}) {
    const { timeout, signal: externalSignal } = normalizeRequestOptions(options)
    if (externalSignal?.aborted) throw abortReasonError(externalSignal.reason)
    const id = this.nextId++
    const controller = new AbortController()
    const timeoutError = new Error(`${this.name}: ${method} timed out after ${timeout}ms`)
    const timer = setTimeout(() => {
      this.sendCancellation(id, `timeout after ${timeout}ms`)
      controller.abort(timeoutError)
    }, timeout)
    const onAbort = () => {
      const reason = abortReasonError(externalSignal?.reason)
      this.sendCancellation(id, reason.message)
      controller.abort(reason)
    }
    externalSignal?.addEventListener('abort', onAbort, { once: true })
    try {
      const response = await this.post({ jsonrpc: '2.0', id, method, params }, controller.signal)
      const contentType = response.headers.get('content-type') ?? ''
      const payload = contentType.includes('text/event-stream')
        ? await readJsonRpcFromSse(response.body, controller.signal, id, message => this.handleServerMessage(message))
        : await response.json()
      if (!validRpcResponse(payload, id)) throw new Error(`${this.name}: invalid JSON-RPC response to ${method}`)
      if (payload.error) throw new Error(`${this.name}: ${payload.error.message ?? 'RPC error'}`)
      return payload.result
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason ?? error
      throw error
    } finally {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', onAbort)
    }
  }

  async notify(method, params, options = {}) {
    const { timeout } = normalizeRequestOptions(options)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`${this.name}: ${method} timed out`)), timeout)
    try {
      const response = await this.post({ jsonrpc: '2.0', method, params }, controller.signal)
      await response.body?.cancel()
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async start() {
    const init = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'geini', version: APP_VERSION },
    })
    this.serverInfo = init?.serverInfo ?? null
    this.capabilities = init?.capabilities ?? {}
    this.protocolVersion = init?.protocolVersion ?? PROTOCOL_VERSION
    await this.notify('notifications/initialized', {})
    // 仅当服务端在 initialize 声明 tools.listChanged 时才开 GET SSE 流；返回 405 属于规范允许，静默回退。
    if (this.capabilities?.tools?.listChanged === true) {
      void this.startEventStream().catch(() => {
        // 通知长连接受阻时请求-响应通道仍可用，工具列表变更可由显式刷新补齐。
      })
    }
    return this
  }

  async startEventStream() {
    if (this.closed) return
    const controller = new AbortController()
    this.listenController = controller
    try {
      const response = await fetch(this.url, {
        method: 'GET',
        headers: { ...this.buildHeaders(), accept: 'text/event-stream' },
        signal: controller.signal,
      })
      const contentType = response.headers.get('content-type') ?? ''
      if (!response.ok || !response.body || !contentType.includes('text/event-stream')) {
        await response.body?.cancel()
        return
      }
      for await (const { data } of sseMessages(response.body, { signal: controller.signal })) {
        if (controller.signal.aborted || this.closed) break
        try {
          const parsed = JSON.parse(data)
          if (parsed?.method) this.handleServerMessage(parsed)
        } catch {
          // 非 JSON 心跳或注释帧跳过即可。
        }
      }
    } catch {
      // 流被 close() 中止或服务端主动断开都不影响后续 tools/call。
    }
  }

  async listTools() {
    this.tools = await listAllTools(this)
    return this.tools
  }

  async callToolEnvelope(toolName, args, options = {}, { outputSchema }: any = {}): Promise<any> {
    const result: any = await this.request('tools/call', { name: toolName, arguments: args ?? {} }, options)
    return buildMcpResultEnvelope(result, { outputSchema })
  }

  async callTool(toolName, args, options = {}) {
    const env = await this.callToolEnvelope(toolName, args, options)
    if (env.isError) {
      throw new Error(env.content === '(empty result)' ? 'MCP tool returned an error' : env.content)
    }
    return env.content
  }

  close() {
    this.closed = true
    try {
      this.listenController?.abort()
    } catch {
      // 已中止的控制器重复 abort 不会出错；防御性捕获仅兜底环境差异。
    }
    this.listenController = null
    this.sessionId = null
  }
}
