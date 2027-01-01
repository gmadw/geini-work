import { EventEmitter } from 'node:events'
import { sseMessages } from './sse.ts'
import { APP_VERSION } from './version.ts'
import { buildMcpResultEnvelope, normalizeRequestOptions } from '../core/mcp-tool.ts'
import { MCP_PROTOCOL_VERSION, createMcpServerRequestDispatcher, negotiateMcpProtocolVersion } from '../core/mcp-protocol.ts'
import {
  abortReasonError,
  beginMcpCallContext,
  cancellationReasonText,
  listAllPrompts,
  listAllResourceTemplates,
  listAllResources,
  listAllTools,
  mcpCapabilityError,
  readJsonRpcFromSse,
  resolveMcpElicitation,
  validRpcResponse,
} from './mcp-client-shared.ts'
import { createMcpOAuthManager } from './mcp-oauth.ts'

const PROTOCOL_VERSION = MCP_PROTOCOL_VERSION

export class McpHttpClient extends EventEmitter {
  declare headers: any
  declare capabilities: any
  declare protocolVersion: any

  declare name: any
  declare url: any
  declare sessionId: any
  declare nextId: any
  declare tools: any
  declare resources: any
  declare resourceTemplates: any
  declare prompts: any
  declare serverInfo: any
  declare transport: any
  declare closed: any
  declare listenController: any
  declare roots: any
  declare elicit: any
  declare samplingEnabled: any
  declare activeContexts: any
  declare oauth: any
  declare dispatcher: any
  declare lastElicitationError: any

  constructor({ name, url, headers = {}, roots = null, elicit = null, samplingEnabled = false, oauth = null, oauthStoreDir = null, oauthOnAuthUrl = null }: any = {}) {
    super()
    this.name = name
    this.url = url
    this.headers = headers
    this.sessionId = null
    this.nextId = 1
    this.tools = []
    this.resources = []
    this.resourceTemplates = []
    this.prompts = []
    this.serverInfo = null
    this.capabilities = {}
    this.protocolVersion = null
    this.transport = 'http'
    this.closed = false
    this.listenController = null
    this.roots = roots
    this.elicit = elicit
    this.samplingEnabled = samplingEnabled === true
    this.activeContexts = new Set()
    this.lastElicitationError = ''
    this.oauth = oauth
      ? createMcpOAuthManager({ serverName: name, resourceUrl: url, config: oauth, storeDir: oauthStoreDir, onAuthUrl: oauthOnAuthUrl })
      : null
    this.dispatcher = createMcpServerRequestDispatcher({
      serverName: name,
      getRoots: () => (typeof this.roots === 'function' ? this.roots() : (this.roots ?? [])),
      elicit: request => resolveMcpElicitation(this, request),
      samplingEnabled: this.samplingEnabled,
      onToolsListChanged: () => this.emit('list_changed', { client: this, server: this.name }),
      onResourcesListChanged: () => this.emit('resources_changed', { client: this, server: this.name }),
      onPromptsListChanged: () => this.emit('prompts_changed', { client: this, server: this.name }),
      onResourceUpdated: uri => this.emit('resource_updated', { client: this, server: this.name, uri }),
    })
  }

  beginCallContext(ctx) {
    return beginMcpCallContext(this, ctx)
  }

  buildHeaders(authHeader = null) {
    const headers: any = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...this.expandEnv(this.headers),
    }
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId
    if (this.protocolVersion) headers['mcp-protocol-version'] = this.protocolVersion
    if (authHeader) headers.authorization = authHeader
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

  // 发一轮 JSON-RPC POST；配置了 OAuth 时自动附带 Bearer，401 后按单飞刷新/重新授权并只重试一次。
  async post(body, signal, { allowAuthRetry = true }: any = {}) {
    let authHeader = null
    if (this.oauth) authHeader = await this.oauth.authHeader({ signal })
    let response = await fetch(this.url, {
      method: 'POST',
      headers: this.buildHeaders(authHeader),
      body: JSON.stringify(body),
      signal,
    })
    if (response.status === 401 && this.oauth && allowAuthRetry) {
      const challenge = response.headers.get('www-authenticate') ?? ''
      await response.body?.cancel().catch(() => {})
      const recovered = await this.oauth.recover({ challenge, signal })
      if (recovered) {
        response = await fetch(this.url, {
          method: 'POST',
          headers: this.buildHeaders(recovered),
          body: JSON.stringify(body),
          signal,
        })
      }
    }
    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId) this.sessionId = sessionId

    if (!response.ok) {
      const text = await response.text()
      const hint = response.status === 401 && this.oauth ? '（OAuth 令牌无效或未获授权：请重新运行以完成授权）' : ''
      throw new Error(`${this.name}: HTTP ${response.status} ${text.slice(0, 200)}${hint}`)
    }
    return response
  }

  // 服务器请求的响应：规范允许通过 POST 发回；不等结果，失败由主请求的超时收敛兜底。
  sendServerResponse(payload) {
    if (this.closed) return
    void this.post(payload, AbortSignal.timeout(5000), { allowAuthRetry: false })
      .then(response => response.body?.cancel())
      .catch(() => {
        // 回包失败（连接断开/会话失效）：不阻塞当前流程，主请求会按自己的超时结束。
      })
  }

  // 通知与带 id 的服务器请求统一走协议内核分发器：带 id 必有响应（result 或 JSON-RPC error），
  // HTTP SSE 端不再静默忽略 elicitation/create、roots/list 等请求。
  handleServerMessage(message) {
    if (!message || typeof message !== 'object' || message.method === undefined) return
    void this.dispatcher.handle(message, payload => this.sendServerResponse(payload)).catch(() => {
      // 分发器内部回包异常不应打断 SSE 消费循环。
    })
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
      if (payload?.method && payload.id !== undefined) {
        // 非 SSE 响应体里夹杂的服务器请求：先应答，再视为无效响应（它本来就不是本次请求的结果）。
        this.handleServerMessage(payload)
      }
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
    // 版本协商：服务端返回不支持的版本时握手即失败，不带未知协议语义继续跑。
    this.protocolVersion = negotiateMcpProtocolVersion(init?.protocolVersion)
    await this.notify('notifications/initialized', {})
    // 当服务端声明 tools/resources/prompts 任一 listChanged 时才开 GET SSE 流；返回 405 属于规范允许，静默回退。
    const wantsStream = this.capabilities?.tools?.listChanged === true
      || this.capabilities?.resources?.listChanged === true
      || this.capabilities?.prompts?.listChanged === true
    if (wantsStream) {
      void this.startEventStream().catch(() => {
        // 通知长连接受阻时请求-响应通道仍可用，目录变更可由显式刷新补齐。
      })
    }
    return this
  }

  async startEventStream() {
    if (this.closed) return
    const controller = new AbortController()
    this.listenController = controller
    try {
      let authHeader = null
      if (this.oauth) authHeader = await this.oauth.authHeader({ signal: controller.signal })
      const response = await fetch(this.url, {
        method: 'GET',
        headers: { ...this.buildHeaders(authHeader), accept: 'text/event-stream' },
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
          if (parsed?.method !== undefined) this.handleServerMessage(parsed)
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

  async listResources() {
    const missing = mcpCapabilityError(this, 'resources', 'resources')
    if (missing) throw missing
    this.resources = await listAllResources(this)
    this.resourceTemplates = await listAllResourceTemplates(this).catch(() => [])
    return this.resources
  }

  async readResource(uri, options = {}) {
    const missing = mcpCapabilityError(this, 'resources', 'resources')
    if (missing) throw missing
    const target = typeof uri === 'string' ? uri.trim() : ''
    if (!target) throw new Error(`${this.name}: readResource 需要 uri`)
    return await this.request('resources/read', { uri: target }, options)
  }

  async listPrompts() {
    const missing = mcpCapabilityError(this, 'prompts', 'prompts')
    if (missing) throw missing
    this.prompts = await listAllPrompts(this)
    return this.prompts
  }

  async getPrompt(promptName, args = {}, options = {}) {
    const missing = mcpCapabilityError(this, 'prompts', 'prompts')
    if (missing) throw missing
    const name = typeof promptName === 'string' ? promptName.trim() : ''
    if (!name) throw new Error(`${this.name}: getPrompt 需要 prompt 名称`)
    const cleanArgs: Record<string, string> = {}
    for (const [key, value] of Object.entries(args ?? {})) {
      if (typeof value === 'string') cleanArgs[key] = value
    }
    return await this.request('prompts/get', { name, arguments: cleanArgs }, options)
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
