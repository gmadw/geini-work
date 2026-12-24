import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import readline from 'node:readline'
import path from 'node:path'
import { createBoundedOutput, terminateProcessTree } from './process-utils.js'
import { sseMessages } from './sse.js'
import { geiniPath } from './config.js'
import { buildMcpChildEnv, mcpEnvConfig } from '../core/mcp-env.js'

const PROTOCOL_VERSION = '2025-06-18'

export class McpClient {
  constructor({ name, command, args = [], env = {}, cwd, inheritEnv = false, envAllowlist = [] }) {
    this.name = name
    this.command = command
    this.args = args
    this.envConfig = { env, inheritEnv: inheritEnv === true, envAllowlist: Array.isArray(envAllowlist) ? envAllowlist : [] }
    this.cwd = cwd
    this.child = null
    this.pending = new Map()
    this.nextId = 1
    this.rl = null
    this.stderr = createBoundedOutput()
    this.tools = []
    this.serverInfo = null
    this.transport = 'stdio'
  }

  async start() {
    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: buildMcpChildEnv(process.env, this.envConfig, process.platform),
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

    const init = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'geini', version: '0.1.0' },
    })
    this.serverInfo = init?.serverInfo ?? null
    this.protocolVersion = init?.protocolVersion ?? PROTOCOL_VERSION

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
    if (message.id === undefined) return
    if (message.jsonrpc !== '2.0' || message.method !== undefined ||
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

  request(method, params, timeout = 30_000) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${this.name}: ${method} timed out after ${timeout}ms`))
      }, timeout)
      this.pending.set(id, {
        resolve: value => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: error => {
          clearTimeout(timer)
          reject(error)
        },
      })
      try {
        this.send({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  async listTools() {
    this.tools = await listAllTools(this)
    return this.tools
  }

  async callTool(toolName, args) {
    const result = await this.request('tools/call', { name: toolName, arguments: args ?? {} })
    if (result?.isError) {
      const text = (result.content ?? [])
        .filter(b => b.type === 'text')
        .map(b => b.text)
        .join('\n')
      throw new Error(text || 'MCP tool returned an error')
    }
    const text = (result?.content ?? [])
      .map(block => {
        if (block.type === 'text') return block.text
        return `[${block.type}]`
      })
      .join('\n')
    return text || '(empty result)'
  }

  close() {
    try {
      this.rl?.close()
    } catch {
    }
    try {
      terminateProcessTree(this.child)
    } catch {
    }
    for (const [, entry] of this.pending) entry.reject(new Error(`${this.name}: client closed`))
    this.pending.clear()
  }
}

async function readJsonRpcFromSse(body, signal, id) {
  for await (const { data } of sseMessages(body, { signal })) {
    try {
      const parsed = JSON.parse(data)
      if (validResponse(parsed, id)) return parsed
    } catch {
    }
  }
  return null
}

function validResponse(payload, id) {
  return payload?.jsonrpc === '2.0' && payload.method === undefined && payload.id === id &&
    (payload.result !== undefined) !== (payload.error !== undefined)
}

export class McpHttpClient {
  constructor({ name, url, headers = {} }) {
    this.name = name
    this.url = url
    this.headers = headers
    this.sessionId = null
    this.nextId = 1
    this.tools = []
    this.serverInfo = null
    this.transport = 'http'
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

  async request(method, params, timeout = 30_000) {
    const id = this.nextId++
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`${this.name}: ${method} timed out after ${timeout}ms`)), timeout)
    try {
      const response = await this.post({ jsonrpc: '2.0', id, method, params }, controller.signal)
      const contentType = response.headers.get('content-type') ?? ''
      const payload = contentType.includes('text/event-stream')
        ? await readJsonRpcFromSse(response.body, controller.signal, id)
        : await response.json()
      if (!validResponse(payload, id)) throw new Error(`${this.name}: invalid JSON-RPC response to ${method}`)
      if (payload.error) throw new Error(`${this.name}: ${payload.error.message ?? 'RPC error'}`)
      return payload.result
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async notify(method, params) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`${this.name}: ${method} timed out`)), 30_000)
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
      clientInfo: { name: 'geini', version: '0.1.0' },
    })
    this.serverInfo = init?.serverInfo ?? null
    this.protocolVersion = init?.protocolVersion ?? PROTOCOL_VERSION
    await this.notify('notifications/initialized', {})
    return this
  }

  async listTools() {
    this.tools = await listAllTools(this)
    return this.tools
  }

  async callTool(toolName, args) {
    const result = await this.request('tools/call', { name: toolName, arguments: args ?? {} })
    if (result?.isError) {
      const text = (result.content ?? [])
        .filter(b => b.type === 'text')
        .map(b => b.text)
        .join('\n')
      throw new Error(text || 'MCP tool returned an error')
    }
    return (result?.content ?? [])
      .map(block => (block.type === 'text' ? block.text : `[${block.type}]`))
      .join('\n') || '(empty result)'
  }

  close() {
    this.sessionId = null
  }
}

async function listAllTools(client) {
  const tools = []
  const names = new Set()
  let cursor
  do {
    const result = await client.request('tools/list', cursor ? { cursor } : {})
    if (!Array.isArray(result?.tools)) throw new Error(`${client.name}: invalid tools/list response`)
    for (const tool of result.tools) {
      if (!tool || typeof tool.name !== 'string' || !tool.name) {
        throw new Error(`${client.name}: invalid tool definition`)
      }
      if (names.has(tool.name)) throw new Error(`${client.name}: duplicate tool "${tool.name}"`)
      names.add(tool.name)
      tools.push(tool)
    }
    cursor = result.nextCursor ?? undefined
    if (cursor !== undefined && typeof cursor !== 'string') throw new Error(`${client.name}: invalid tools/list cursor`)
  } while (cursor)
  return tools
}

export function mcpToolDefinition(client, tool) {
  return {
    name: `mcp__${client.name}__${tool.name}`,
    description: `[MCP ${client.name}] ${tool.description ?? ''}`.trim(),
    input_schema: tool.inputSchema ?? { type: 'object', properties: {} },
    readOnly: tool.annotations?.readOnlyHint === true,
    run: async input => client.callTool(tool.name, input),
  }
}

export async function loadMcpConfig() {
  const file = geiniPath('mcp.json')
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
  const parsed = JSON.parse(raw)
  if (!parsed?.mcpServers || typeof parsed.mcpServers !== 'object' || Array.isArray(parsed.mcpServers)) {
    throw new Error('invalid MCP config: expected an mcpServers object')
  }
  return parsed.mcpServers
}

// 连接成功后的服务器画像缓存：外部 MCP 没写 description 时，下一次 list 至少能给出
// 上次握手拿到的标题与工具名，不必为了看一眼描述重新 spawn 整个服务器。
const MCP_CATALOG_FILE = 'mcp-catalog.json'

export async function loadMcpCatalog(file = geiniPath(MCP_CATALOG_FILE)) {
  let parsed
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    // 缺失或损坏都当空缓存：它只是列表增强，不能影响启动。
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const catalog = {}
  for (const [name, entry] of Object.entries(parsed)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    catalog[name] = {
      description: typeof entry.description === 'string' ? entry.description.slice(0, 240) : '',
      tools: Array.isArray(entry.tools)
        ? entry.tools.filter(tool => typeof tool === 'string').slice(0, 50)
        : [],
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
    }
  }
  return catalog
}

export async function rememberMcpCatalog(name, entry, { file = geiniPath(MCP_CATALOG_FILE) } = {}) {
  const catalog = await loadMcpCatalog(file)
  catalog[name] = {
    description: String(entry?.description ?? '').slice(0, 240),
    tools: (entry?.tools ?? []).filter(tool => typeof tool === 'string').slice(0, 50),
    updatedAt: new Date().toISOString(),
  }
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(temp, `${JSON.stringify(catalog, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  await rename(temp, file)
  return catalog
}

// 工具清单缓存：同一份服务器配置（命令/参数/URL/headers/env 的哈希）在 TTL 内命中时，
// 连接仍拉起进程/会话，但跳过 tools/list 往返。写入失败只当没有缓存，不影响开启。
const MCP_TOOLS_CACHE_FILE = 'mcp-tools-cache.json'
const DEFAULT_MCP_CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_MCP_TOOLS_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_MCP_CACHE_ENTRIES = 50
const MAX_CACHED_TOOLS = 100

function mcpServerSignature(config = {}) {
  const payload = JSON.stringify({
    transport: isHttpServer(config) ? 'http' : 'stdio',
    url: String(config.url ?? ''),
    command: String(config.command ?? ''),
    args: Array.isArray(config.args) ? config.args.map(item => String(item ?? '')) : [],
    headers: config.headers && typeof config.headers === 'object' ? config.headers : {},
    ...mcpEnvConfig(config),
  })
  return createHash('sha256').update(payload).digest('hex')
}

function cacheableTool(tool) {
  return {
    name: String(tool?.name ?? '').trim(),
    description: typeof tool?.description === 'string' ? tool.description : '',
    inputSchema:
      tool?.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
        ? tool.inputSchema
        : { type: 'object', properties: {} },
    readOnly: tool?.annotations?.readOnlyHint === true,
  }
}

export async function loadMcpToolCache(file = geiniPath(MCP_TOOLS_CACHE_FILE)) {
  let parsed
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    // 缺失或损坏都当空缓存：它只影响连接速度，不能影响启动。
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const cache = {}
  for (const [name, entry] of Object.entries(parsed)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    if (typeof entry.signature !== 'string' || !Array.isArray(entry.tools)) continue
    const tools = []
    for (const tool of entry.tools.slice(0, MAX_CACHED_TOOLS)) {
      if (!tool || typeof tool !== 'object' || typeof tool.name !== 'string' || !tool.name.trim()) continue
      tools.push(cacheableTool(tool))
    }
    cache[name] = {
      signature: entry.signature,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
      tools,
    }
  }
  return cache
}

export async function rememberMcpToolsCache(name, { signature, tools }, { file = geiniPath(MCP_TOOLS_CACHE_FILE), now = Date.now() } = {}) {
  const cache = await loadMcpToolCache(file)
  cache[name] = {
    signature: String(signature ?? ''),
    updatedAt: new Date(now).toISOString(),
    tools: (tools ?? []).map(cacheableTool).filter(tool => tool.name).slice(0, MAX_CACHED_TOOLS),
  }
  const entries = Object.entries(cache).sort((a, b) => String(a[1]?.updatedAt ?? '').localeCompare(String(b[1]?.updatedAt ?? '')))
  while (entries.length > MAX_MCP_CACHE_ENTRIES) entries.shift()
  const payload = Object.fromEntries(entries)
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8' })
  await rename(temp, file)
  return payload
}

export function cachedToolsFor(entry, { signature, ttlMs = DEFAULT_MCP_TOOLS_CACHE_TTL_MS, now = Date.now() } = {}) {
  if (!entry || entry.signature !== signature || !Array.isArray(entry.tools)) return null
  if (ttlMs > 0) {
    const updated = Date.parse(entry.updatedAt || '')
    if (!Number.isFinite(updated) || now - updated > ttlMs) return null
  }
  return entry.tools
}

// 分层合并：越靠后的层优先级越高。null 或 { "disabled": true } 是墓碑，
// 会把前面层里的同名服务器删掉——这样用户级配置可以屏蔽项目内置服务器，反之不行。
export function mergeMcpServers(...layers) {
  const merged = {}
  for (const layer of layers) {
    for (const [name, config] of Object.entries(layer ?? {})) {
      if (config === null || config?.disabled === true) {
        delete merged[name]
        continue
      }
      merged[name] = config
    }
  }
  return merged
}

// 项目级内置 MCP：<cwd>/mcp/*.mjs 一文件一服务器，用当前 node 进程拉起，零依赖、零配置。
// 只做目录级发现（读文件名 + 可选 mcp/mcp.json），不 spawn 任何进程，启动成本与技能目录一致。
const PROJECT_MCP_DIR = 'mcp'
const PROJECT_MCP_MANIFEST = 'mcp.json'
const SERVER_NAME = /^[a-z0-9][a-z0-9-]*$/

// 项目内置服务器的第一行注释就是它的用途说明；只读文件头，不 spawn 进程。
const NOISY_COMMENT = /^(?:!|coding[:=]|SPDX-|Copyright|This file is part of|See LICENSE|eslint-|@ts-|[\w@./-]+\.(?:mjs|cjs|js|ts|py)$)/i

export function firstCommentLine(text, marker = '//') {
  const pattern = marker === '#' ? /^\s*#\s*(.+?)\s*$/ : /^\s*\/\/\s*(.+?)\s*$/
  for (const line of String(text ?? '').split(/\r?\n/).slice(0, 12)) {
    const match = line.match(pattern)
    if (!match) continue
    const value = match[1].replace(/^[-=*#\s]+/, '').trim()
    if (value && !NOISY_COMMENT.test(value)) return value
  }
  return ''
}

// Python 服务器通常用模块 docstring 说明用途；首行注释多是 shebang/编码/许可证。
export function firstDocstringLine(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  for (let index = 0; index < lines.length && index < 60; index += 1) {
    const line = lines[index].trim()
    if (!line) continue
    if (line.startsWith('#!') || line.startsWith('#')) continue
    const match = line.match(/^(?:"""|''')/)
    if (!match) return ''
    const rest = line.slice(3).replace(/(?:"""|''')$/, '').trim()
    if (rest) return rest
    for (let next = index + 1; next < lines.length; next += 1) {
      const value = lines[next].trim()
      if (!value) continue
      if (/^(?:"""|''')/.test(value)) return ''
      return value
    }
    return ''
  }
  return ''
}

const LOCAL_SCRIPT = /\.(?:mjs|cjs|js|ts|py)$/i

export async function localServerDescription(config, { cwd = process.cwd() } = {}) {
  if (typeof config?.description === 'string' && config.description.trim()) return config.description.trim()
  const args = Array.isArray(config?.args) ? config.args : []
  for (const arg of args) {
    if (typeof arg !== 'string' || !LOCAL_SCRIPT.test(arg)) continue
    const file = path.isAbsolute(arg) ? arg : path.resolve(cwd, arg)
    try {
      const text = await readFileHead(file)
      const line = arg.toLowerCase().endsWith('.py')
        ? firstDocstringLine(text) || firstCommentLine(text, '#')
        : firstCommentLine(text)
      if (line) return line
    } catch {
      // 本地脚本不存在或读不到：跳过，不影响服务器本身。
    }
  }
  return ''
}

// 用户级 mcp.json 常用 `node <script>` / `python <script>` 指向本地文件；
// 给这些条目补上脚本头部说明，避免覆盖内置服务器后描述又变空。
export async function enrichMcpServers(servers, { cwd } = {}) {
  const next = {}
  for (const [name, config] of Object.entries(servers ?? {})) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      next[name] = config
      continue
    }
    if (typeof config.description === 'string' && config.description.trim()) {
      next[name] = config
      continue
    }
    const description = await localServerDescription(config, { cwd })
    next[name] = description ? { ...config, description } : config
  }
  return next
}

async function readFileHead(file, bytes = 4096) {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

function parseManifest(raw, file) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`invalid ${file}: ${error.message}`)
  }
  if (!parsed?.mcpServers || typeof parsed.mcpServers !== 'object' || Array.isArray(parsed.mcpServers)) {
    throw new Error(`invalid ${file}: expected an mcpServers object`)
  }
  return parsed.mcpServers
}

export async function loadProjectMcpServers(cwd = process.cwd()) {
  const dir = path.join(cwd, PROJECT_MCP_DIR)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return {}
    throw error
  }

  const servers = {}
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue
    // 下划线与点开头的文件是共享库或草稿，不当作服务器。
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue
    const name = entry.name.slice(0, -4)
    if (!SERVER_NAME.test(name)) continue
    const file = path.join(dir, entry.name)
    let description = ''
    try {
      description = firstCommentLine(await readFileHead(file))
    } catch {
      // 文件读不到不影响目录级发现，只是少了描述。
    }
    servers[name] = {
      command: process.execPath,
      args: [file],
      ...(description ? { description } : {}),
    }
  }

  let manifest = {}
  try {
    manifest = parseManifest(await readFile(path.join(dir, PROJECT_MCP_MANIFEST), 'utf8'), `${PROJECT_MCP_DIR}/${PROJECT_MCP_MANIFEST}`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  for (const [name, config] of Object.entries(manifest)) {
    if (config === null || config?.disabled === true) {
      delete servers[name]
      continue
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error(`invalid ${PROJECT_MCP_DIR}/${PROJECT_MCP_MANIFEST}: "${name}" must be an object, null or { "disabled": true }`)
    }
    // 清单里的同名条目覆盖自动发现的结果（可以改 args / env，也可以补一个没有同名文件的服务器）。
    servers[name] = { ...(servers[name] ?? {}), ...config }
  }

  return servers
}

function isHttpServer(config) {
  return config?.type === 'http' || config?.type === 'sse' || (!config?.command && Boolean(config?.url))
}

export async function connectServers(servers, { cwd, timeoutMs = DEFAULT_MCP_CONNECT_TIMEOUT_MS, cache = true, cacheFile, cacheTtlMs = DEFAULT_MCP_TOOLS_CACHE_TTL_MS, now = Date.now() } = {}) {
  const entries = Object.entries(servers ?? {})
  const toolCache = cache ? await loadMcpToolCache(cacheFile) : {}

  const started = await Promise.all(
    entries.map(async ([name, config]) => {
      if (!config || (!config.command && !config.url)) {
        return { name, error: 'missing command or url' }
      }

      const client = isHttpServer(config)
        ? new McpHttpClient({ name, url: config.url, headers: config.headers ?? {} })
        : new McpClient({ name, command: config.command, args: config.args ?? [], cwd, ...mcpEnvConfig(config) })

      const signature = mcpServerSignature(config)
      const cached = cache ? cachedToolsFor(toolCache[name], { signature, ttlMs: cacheTtlMs, now }) : null
      const limit = Number(config.timeout_ms ?? config.timeoutMs) > 0 ? Number(config.timeout_ms ?? config.timeoutMs) : Number(timeoutMs) || 0
      let timer = null
      const connect = (async () => {
        await client.start()
        if (Array.isArray(cached)) {
          // 缓存命中：跳过 tools/list 往返，仍拉起进程/会话保证 callTool 可用。
          client.tools = cached.map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: { readOnlyHint: tool.readOnly === true },
          }))
          return client.tools
        }
        return await client.listTools()
      })()
      void connect.catch(() => {
        // 超时先返回时 connect 仍可能稍后失败：这里挂空处理避免未捕获拒绝。
      })
      try {
        const listed = await (limit > 0
          ? Promise.race([
              connect,
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${name}: 连接超时（超过 ${limit}ms）`)), limit)
              }),
            ])
          : connect)
        if (!Array.isArray(cached) && cache) {
          try {
            await rememberMcpToolsCache(name, { signature, tools: listed }, { file: cacheFile, now })
          } catch {
            // 工具缓存写失败只影响下次连接速度，不能影响本次开启。
          }
        }
        return { name, client, definitions: listed.map(tool => mcpToolDefinition(client, tool)) }
      } catch (error) {
        try {
          await client.close()
        } catch {
        }
        return { name, error: error.message }
      } finally {
        if (timer) clearTimeout(timer)
      }
    }),
  )

  const clients = []
  const tools = []
  const errors = []
  const toolNames = new Set()

  for (const result of started) {
    if (result.error) {
      errors.push({ name: result.name, error: result.error })
      continue
    }

    const localNames = new Set()
    let duplicate = null
    for (const definition of result.definitions) {
      if (toolNames.has(definition.name) || localNames.has(definition.name)) {
        duplicate = definition.name
        break
      }
      localNames.add(definition.name)
    }
    if (duplicate) {
      errors.push({ name: result.name, error: `duplicate MCP tool "${duplicate}"` })
      try {
        await result.client.close()
      } catch {
      }
      continue
    }

    for (const name of localNames) toolNames.add(name)
    tools.push(...result.definitions)
    clients.push(result.client)
  }

  return { clients, tools, errors }
}