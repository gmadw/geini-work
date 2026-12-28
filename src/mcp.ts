import { createHash } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { McpClient } from './mcp-client.ts'
import { McpHttpClient } from './mcp-http-client.ts'
import { mcpToolDefinition } from '../core/mcp-tool.ts'
import { mcpEnvConfig } from '../core/mcp-env.ts'
import { nodeCommand } from './node-runtime.ts'

export { McpClient } from './mcp-client.ts'
export { McpHttpClient } from './mcp-http-client.ts'
export { mcpToolDefinition, formatMcpToolResult } from '../core/mcp-tool.ts'

const DEFAULT_MCP_CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_MCP_TOOLS_CACHE_TTL_MS = 24 * 60 * 60 * 1000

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
  const catalog: any = {}
  for (const [name, entry] of Object.entries(parsed as Record<string, any>)) {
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

export async function rememberMcpCatalog(name, entry, { file = geiniPath(MCP_CATALOG_FILE) }: any = {}) {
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
const MAX_MCP_CACHE_ENTRIES = 50
const MAX_CACHED_TOOLS = 100

function mcpServerSignature(config: any = {}) {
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
  const cache: any = {}
  for (const [name, entry] of Object.entries(parsed as Record<string, any>)) {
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

// list_changed 后同步更新工具缓存，避免 TTL 内下次开启仍命中旧清单。
export async function refreshMcpToolCache(name, config, tools, { file = geiniPath(MCP_TOOLS_CACHE_FILE), now = Date.now() }: any = {}) {
  return rememberMcpToolsCache(name, { signature: mcpServerSignature(config), tools }, { file, now })
}

export async function rememberMcpToolsCache(name, { signature, tools }, { file = geiniPath(MCP_TOOLS_CACHE_FILE), now = Date.now() }: any = {}) {
  const cache = await loadMcpToolCache(file)
  cache[name] = {
    signature: String(signature ?? ''),
    updatedAt: new Date(now).toISOString(),
    tools: (tools ?? []).map(cacheableTool).filter(tool => tool.name).slice(0, MAX_CACHED_TOOLS),
  }
  const entries = Object.entries(cache as Record<string, any>).sort((a, b) => String(a[1]?.updatedAt ?? '').localeCompare(String(b[1]?.updatedAt ?? '')))
  while (entries.length > MAX_MCP_CACHE_ENTRIES) entries.shift()
  const payload = Object.fromEntries(entries)
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8' })
  await rename(temp, file)
  return payload
}

export function cachedToolsFor(entry, { signature, ttlMs = DEFAULT_MCP_TOOLS_CACHE_TTL_MS, now = Date.now() }: any = {}) {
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
  const merged: any = {}
  for (const layer of layers) {
    for (const [name, config] of Object.entries((layer ?? {}) as Record<string, any>)) {
      if (config === null || config?.disabled === true) {
        delete merged[name]
        continue
      }
      merged[name] = config
    }
  }
  return merged
}

// 项目级内置 MCP：<cwd>/mcp/*.mjs（或 *.mts）一文件一服务器，用当前 node 进程拉起，零依赖、零配置。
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

export async function localServerDescription(config, { cwd = process.cwd() }: any = {}) {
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
export async function enrichMcpServers(servers, { cwd }: any = {}) {
  const next: any = {}
  for (const [name, config] of Object.entries((servers ?? {}) as Record<string, any>)) {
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
    if (!entry.isFile() || !(entry.name.endsWith('.mjs') || entry.name.endsWith('.mts'))) continue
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
      command: nodeCommand(),
      args: [file],
      ...(description ? { description } : {}),
      builtin: true,
    }
  }
  let manifest = {}
  try {
    manifest = parseManifest(await readFile(path.join(dir, PROJECT_MCP_MANIFEST), 'utf8'), `${PROJECT_MCP_DIR}/${PROJECT_MCP_MANIFEST}`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  for (const [name, config] of Object.entries(manifest as Record<string, any>)) {
    if (config === null || config?.disabled === true) {
      delete servers[name]
      continue
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error(`invalid ${PROJECT_MCP_DIR}/${PROJECT_MCP_MANIFEST}: "${name}" must be an object, null or { "disabled": true }`)
    }
    // 清单里的同名条目覆盖自动发现的结果（可以改 args / env，也可以补一个没有同名文件的服务器）。
    // 改了启动目标就不再是本地内置文件，撤掉 builtin 标记（仍可另用 trustReadOnlyHint 显式授权）。
    const merged: any = { ...(servers[name] ?? {}), ...config }
    if (config.command !== undefined || config.args !== undefined || config.url !== undefined || config.type !== undefined) delete merged.builtin
    servers[name] = merged
  }
  return servers
}

function isHttpServer(config) {
  return config?.type === 'http' || config?.type === 'sse' || (!config?.command && Boolean(config?.url))
}

export async function connectServers(servers, { cwd, timeoutMs = DEFAULT_MCP_CONNECT_TIMEOUT_MS, cache = true, cacheFile, cacheTtlMs = DEFAULT_MCP_TOOLS_CACHE_TTL_MS, now = Date.now() }: any = {}) {
  const entries = Object.entries((servers ?? {}) as Record<string, any>)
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
        return { name, client, definitions: listed.map(tool => mcpToolDefinition(client, tool, config)) }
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
