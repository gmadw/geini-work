import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { createBoundedOutput, terminateProcessTree } from './process-utils.ts'
import { APP_VERSION } from './version.ts'
import { buildMcpChildEnv } from '../core/mcp-env.ts'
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
  resolveMcpElicitation,
} from './mcp-client-shared.ts'

const PROTOCOL_VERSION = MCP_PROTOCOL_VERSION

export class McpClient extends EventEmitter {
  declare env: any
  declare cwd: any
  declare capabilities: any
  declare protocolVersion: any

  declare name: any
  declare command: any
  declare args: any
  declare inheritEnv: any
  declare envAllowlist: any
  declare child: any
  declare pending: any
  declare nextId: any
  declare rl: any
  declare stderr: any
  declare tools: any
  declare resources: any
  declare resourceTemplates: any
  declare prompts: any
  declare serverInfo: any
  declare transport: any
  declare closed: any
  declare roots: any
  declare elicit: any
  declare samplingEnabled: any
  declare activeContexts: any
  declare lastElicitationError: any
  declare dispatcher: any

  constructor({ name, command, args = [], env = {}, cwd = undefined, inheritEnv = false, envAllowlist = [], roots = null, elicit = null, samplingEnabled = false }) {
    super()
    this.name = name
    this.command = command
    this.args = args
    this.env = env
    this.inheritEnv = inheritEnv === true
    this.envAllowlist = Array.isArray(envAllowlist) ? envAllowlist : []
    this.cwd = cwd
    this.roots = roots
    this.elicit = elicit
    this.samplingEnabled = samplingEnabled === true
    this.activeContexts = new Set()
    this.lastElicitationError = ''
    this.child = null
    this.pending = new Map()
    this.nextId = 1
    this.rl = null
    this.stderr = createBoundedOutput()
    this.tools = []
    this.resources = []
    this.resourceTemplates = []
    this.prompts = []
    this.serverInfo = null
    this.capabilities = {}
    this.protocolVersion = PROTOCOL_VERSION
    this.transport = 'stdio'
    this.closed = false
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

  async start() {
    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: buildMcpChildEnv(
        process.env,
        { env: this.env, inheritEnv: this.inheritEnv, envAllowlist: this.envAllowlist },
        process.platform,
      ),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })

    const stopped = error => {
      for (const [, entry] of this.pending) entry.reject(error)
      this.pending.clear()
    }
    this.child.on('error', error => stopped(error))
    this.child.on('exit', (code, signal) => stopped(new Error(`${this.name}: server exited (${code ?? signal})`)))
    this.child.on('close', (code, signal) => stopped(new Error(`${this.name}: server closed (${code ?? signal})`)))
    this.child.stdin.on('error', error => stopped(error))
    this.child.stderr.on('data', d => this.stderr.add(d))

    this.rl = readline.createInterface({ input: this.child.stdout })
    this.rl.on('line', line => this.handleLine(line))

    const init: any = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'geini', version: APP_VERSION },
    })
    this.serverInfo = init?.serverInfo ?? null
    this.capabilities = init?.capabilities ?? {}
    // 版本协商：服务端返回不兼容版本时握手即失败，不带着未知协议语义继续跑。
    this.protocolVersion = negotiateMcpProtocolVersion(init?.protocolVersion)

    this.notify('notifications/initialized', {})
    return this
  }

  handleLine(line) {
    const text = line.trim()
    if (!text) return
    let message
    try {
      message = JSON.parse(text)
    } catch {
      return
    }
    // 服务端主动发来的通知（如 tools/list_changed）与 ping 请求不能被当成响应丢掉。
    if (message?.method !== undefined) {
      this.handleServerMessage(message)
      return
    }
    if (message.id === undefined) return
    if (message.jsonrpc !== '2.0' ||
        !['string', 'number'].includes(typeof message.id) ||
        (typeof message.id === 'number' && !Number.isInteger(message.id)) ||
        (message.result === undefined) === (message.error === undefined)) return
    const entry = this.pending.get(message.id)
    if (!entry) return
    this.pending.delete(message.id)
    if (message.error) {
      entry.reject(new Error(`${this.name}: ${message.error.message ?? 'RPC error'}`))
    } else {
      entry.resolve(message.result)
    }
  }

  handleServerMessage(message) {
    // 通知（含 tools/list_changed）与带 id 的服务器请求都走同一份分发器：
    // 带 id 的请求一定有响应（result 或 JSON-RPC error），不会静默丢弃。
    void this.dispatcher.handle(message, payload => this.send(payload)).catch(() => {
      // 回包阶段连接中断：由主请求超时/退出清理兜底。
    })
  }

  send(message) {
    if (!this.child || this.child.killed || this.child.exitCode !== null || this.child.signalCode !== null) {
      throw new Error(`${this.name}: server not running`)
    }
    const stdin = this.child.stdin
    if (!stdin || stdin.destroyed || stdin.writableEnded || !stdin.writable) {
      throw new Error(`${this.name}: server stdin is not writable`)
    }
    stdin.write(JSON.stringify(message) + '\n')
  }

  notify(method, params) {
    this.send({ jsonrpc: '2.0', method, params })
  }

  // 尽力向服务端发送 notifications/cancelled，让支持取消的服务端回收已启动的后台工作。
  sendCancellation(id, reason) {
    try {
      this.notify('notifications/cancelled', { requestId: id, reason: cancellationReasonText(reason) })
    } catch {
      // 进程已退出或 stdin 已关闭时取消通知发不出去属于正常收尾，忽略即可。
    }
  }

  request(method, params, options = {}) {
    const { timeout, signal } = normalizeRequestOptions(options)
    if (signal?.aborted) return Promise.reject(abortReasonError(signal.reason))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        cleanup()
        this.sendCancellation(id, `timeout after ${timeout}ms`)
        reject(new Error(`${this.name}: ${method} timed out after ${timeout}ms`))
      }, timeout)
      const onAbort = () => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        cleanup()
        const error = abortReasonError(signal?.reason)
        this.sendCancellation(id, error.message)
        reject(error)
      }
      this.pending.set(id, {
        resolve: value => {
          cleanup()
          resolve(value)
        },
        reject: error => {
          cleanup()
          reject(error)
        },
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        this.send({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        this.pending.delete(id)
        cleanup()
        reject(error)
      }
    })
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
      this.rl?.close()
    } catch {
      // readline 已关闭或流损坏时忽略，继续清理子进程。
    }
    try {
      terminateProcessTree(this.child)
    } catch {
      // 子进程已经退出时终止失败可以忽略。
    }
    for (const [, entry] of this.pending) entry.reject(new Error(`${this.name}: client closed`))
    this.pending.clear()
  }
}
