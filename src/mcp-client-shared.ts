import { realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { sseMessages } from './sse.ts'
import { parseElicitationAnswer, renderElicitationPrompt } from '../core/mcp-protocol.ts'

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
