import { sseMessages } from './sse.ts'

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
