// 内置 MCP 服务器的共享骨架：stdio 上的 JSON-RPC 2.0，零依赖。
// 约定：stdout 只写协议帧，日志一律走 stderr；工具抛错时回 isError 文本，让模型能读到原因并自己改。

const PROTOCOL_VERSION = '2025-06-18'
const MAX_TEXT = 200_000

function send(message) {
  // stdout 已关闭（父进程退出）时静默忽略，避免 EPIPE 把服务器进程打崩。
  process.stdout.write(`${JSON.stringify(message)}\n`, () => {})
}

function result(id, value) {
  send({ jsonrpc: '2.0', id, result: value })
}

function fail(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

export function text(value) {
  return { content: [{ type: 'text', text: truncate(String(value)) }] }
}

export function truncate(value, max = MAX_TEXT) {
  const raw = String(value)
  if (raw.length <= max) return raw
  return `${raw.slice(0, max)}\n… [truncated ${raw.length - max} chars]`
}

export function defineTool({ name, description, inputSchema, readOnly = true, run }) {
  return { name, description, inputSchema, readOnly, run }
}

export function listTools(tools) {
  return tools.map(tool => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
    // geini 用 readOnlyHint 决定是否需要权限确认：内置服务器全部只读。
    annotations: { readOnlyHint: tool.readOnly !== false },
  }))
}

async function dispatch(message, { name, version, tools }) {
  const { id, method, params } = message
  // 通知（无 id）不需要响应。
  if (id === undefined) return

  switch (method) {
    case 'initialize':
      return result(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name, version },
      })
    case 'ping':
      return result(id, {})
    case 'tools/list':
      return result(id, { tools: listTools(tools) })
    case 'tools/call': {
      const tool = tools.find(item => item.name === params?.name)
      if (!tool) return fail(id, -32602, `unknown tool: ${params?.name}`)
      try {
        const out = await tool.run(params?.arguments ?? {})
        return result(id, out && typeof out === 'object' && Array.isArray(out.content) ? out : text(out))
      } catch (error) {
        // 工具失败是业务结果而不是协议错误：回 isError，模型能读到原因并重试。
        return result(id, { content: [{ type: 'text', text: truncate(error.message) }], isError: true })
      }
    }
    default:
      return fail(id, -32601, `method not found: ${method}`)
  }
}

export function startServer({ name, version = '0.1.0', tools }) {
  const names = new Set()
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`${name}: duplicate tool "${tool.name}"`)
    names.add(tool.name)
  }

  let buffer = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        // 无法解析的行拿不到 id，回不了错；直接丢弃，父进程会靠超时发现。
        continue
      }
      if (!message || message.jsonrpc !== '2.0') continue
      dispatch(message, { name, version, tools }).catch(error => {
        if (message.id !== undefined) fail(message.id, -32603, error.message)
      })
    }
  })
  process.stdin.on('end', () => process.exit(0))
  process.stdin.on('error', () => process.exit(0))
  process.stdin.resume()
}
