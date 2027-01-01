import { realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { sseMessages } from './sse.ts'
import { parseElicitationAnswer, renderElicitationPrompt } from '../core/mcp-protocol.ts'
import { MCP_RESOURCE_LIMITS, normalizeMcpResourceListResult, normalizeMcpResourceTemplateListResult } from '../core/mcp-resources.ts'
import { normalizeMcpPromptListResult } from '../core/mcp-prompts.ts'

// MCP roots/list 只暴露当前会话授权的工作区根（realpath 去符号链接），不泄露宿主其它路径或 ~/.geini。
export function mcpRootsFor(cwd) {
  if (!cwd) return []
  try {
    const real = realpathSync(path.resolve(cwd))
    return [{ uri: pathToFileURL(real).href, name: path.basename(real) || 'workspace' }]
  } catch {
    return []
  }
}

// 服务器配置里的 OAuth 开关：oauth: true / oauth: {...} / auth: { type: 'oauth' }，其他情况保持旧行为。
export function mcpOAuthConfig(config) {
  if (config?.oauth === true) return {}
  if (config?.oauth && typeof config.oauth === 'object' && !Array.isArray(config.oauth)) return config.oauth
  if (config?.auth && typeof config.auth === 'object' && config.auth.type === 'oauth') return config.auth
  return null
}

// 记录一次 MCP 工具调用期间的宿主上下文（供 elicitation/create 等人机在环请求使用）。
// 同一个客户端可能被并行只读调用共享：用栈式集合，elicitation 取最近一次活跃调用上下文。
export function beginMcpCallContext(client, ctx) {
  if (!client || !ctx || typeof ctx !== 'object') return () => {}
  if (!(client.activeContexts instanceof Set)) client.activeContexts = new Set()
  const entry = { ctx }
  client.activeContexts.add(entry)
  return () => {
    client.activeContexts.delete(entry)
  }
}

export function pickMcpCallContext(client) {
  const entries = client?.activeContexts ? [...client.activeContexts] : []
  return entries.length ? entries[entries.length - 1].ctx : null
}

// 宿主对 elicitation/create 的统一处理：
// - 显式注入的 elicit 函数优先（测试/宿主自定义）；
// - 无活跃调用上下文、无人值守或没有权限询问通道 → decline；
// - 交互宿主经权限询问卡片展示（显式标注外部文案不可信），回答按 schema 解析校验。
export async function resolveMcpElicitation(client, request) {
  const ctx = pickMcpCallContext(client)
  if (typeof client?.elicit === 'function') return client.elicit(request, ctx)
  if (!ctx) return { action: 'decline' }
  if (ctx.unattended === true) return { action: 'decline' }
  if (typeof ctx.requestPermission !== 'function') return { action: 'decline' }
  const question = renderElicitationPrompt(request, { serverName: client.name })
  const answer = await ctx.requestPermission({
    toolName: `McpElicitation:${client.name}`,
    input: { server: client.name, fields: (request.fields ?? []).map(field => field.name) },
    allowAlways: false,
    question,
  })
  const parsed = parseElicitationAnswer(answer, request.fields)
  client.lastElicitationError = parsed.action === 'accept' ? '' : (parsed.error || '')
  return parsed.action === 'accept' ? parsed : { action: parsed.action }
}

export function validRpcResponse(payload, id) {
  return payload?.jsonrpc === '2.0' && payload.method === undefined && payload.id === id &&
    (payload.result !== undefined) !== (payload.error !== undefined)
}

export async function listAllTools(client) {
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

// 分页列资源：上限封顶防止恶意服务器用无限 cursor 拖死客户端；重复 URI 直接判协议错误。
export async function listAllResources(client, { maxItems = MCP_RESOURCE_LIMITS.maxListItems } = {}) {
  const resources = []
  const seen = new Set()
  let cursor
  let pages = 0
  do {
    if (++pages > 100) throw new Error(`${client.name}: resources/list pagination too deep`)
    const result = await client.request('resources/list', cursor ? { cursor } : {})
    const page = normalizeMcpResourceListResult(result, { serverName: client.name, maxItems })
    for (const resource of page.resources) {
      if (seen.has(resource.uri)) throw new Error(`${client.name}: duplicate resource "${resource.uri}"`)
      if (resources.length >= maxItems) throw new Error(`${client.name}: 资源数量超过上限 ${maxItems}`)
      seen.add(resource.uri)
      resources.push(resource)
    }
    cursor = page.nextCursor
  } while (cursor)
  return resources
}

export async function listAllResourceTemplates(client, { maxItems = MCP_RESOURCE_LIMITS.maxListItems } = {}) {
  const templates = []
  let cursor
  let pages = 0
  do {
    if (++pages > 100) throw new Error(`${client.name}: resources/templates/list pagination too deep`)
    const result = await client.request('resources/templates/list', cursor ? { cursor } : {})
    const page = normalizeMcpResourceTemplateListResult(result, { serverName: client.name, maxItems })
    templates.push(...page.resourceTemplates)
    if (templates.length > maxItems) throw new Error(`${client.name}: 资源模板数量超过上限 ${maxItems}`)
    cursor = page.nextCursor
  } while (cursor)
  return templates
}

export async function listAllPrompts(client, { maxItems = 200 }: any = {}) {
  const prompts = []
  const seen = new Set()
  let cursor
  let pages = 0
  do {
    if (++pages > 100) throw new Error(`${client.name}: prompts/list pagination too deep`)
    const result = await client.request('prompts/list', cursor ? { cursor } : {})
    const page = normalizeMcpPromptListResult(result, { serverName: client.name, maxItems })
    for (const prompt of page.prompts) {
      if (seen.has(prompt.name)) throw new Error(`${client.name}: duplicate prompt "${prompt.name}"`)
      if (prompts.length >= maxItems) throw new Error(`${client.name}: prompts 数量超过上限 ${maxItems}`)
      seen.add(prompt.name)
      prompts.push(prompt)
    }
    cursor = page.nextCursor
  } while (cursor)
  return prompts
}

// 对进程/stdout/事件名保持与两个客户端一致：服务器未声明对应能力时直接报可读错误，不盲发方法。
export function mcpCapabilityError(client, capability, label) {
  const caps = client?.capabilities ?? {}
  if (!caps[capability] || typeof caps[capability] !== 'object' || Array.isArray(caps[capability])) {
    return new Error(`${client.name}: 服务器未声明 ${label} 能力（initialize capabilities 缺少 ${capability}）`)
  }
  return null
}

export async function readJsonRpcFromSse(body, signal, id, onServerMessage = null) {
  for await (const { data } of sseMessages(body, { signal })) {
    let parsed
    try {
      parsed = JSON.parse(data)
    } catch {
      continue
    }
    if (onServerMessage && parsed?.method) onServerMessage(parsed)
    if (validRpcResponse(parsed, id)) return parsed
  }
  return null
}

export function abortReasonError(reason) {
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const message = reason?.message ? String(reason.message) : String(reason ?? 'Operation cancelled')
  const error = new Error(message || 'Operation cancelled')
  error.name = 'AbortError'
  return error
}

export function cancellationReasonText(reason) {
  const raw = reason?.message ?? reason ?? 'cancelled'
  return String(raw).replace(/\s+/g, ' ').slice(0, 120) || 'cancelled'
}
