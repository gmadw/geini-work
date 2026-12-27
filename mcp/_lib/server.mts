// 内置 MCP 服务器的共享骨架：stdio 上的 JSON-RPC 2.0，零依赖。
// 约定：stdout 只写协议帧，日志一律走 stderr；工具抛错时回 isError 文本，让模型能读到原因并自己改。

const PROTOCOL_VERSION = '2025-06-18'
const MAX_TEXT = 200_000
const RESOURCE_NOT_FOUND = -32002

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

export function defineTool({ name, title, description, inputSchema, outputSchema, readOnly = true, annotations, run }: any) {
  return { name, title, description, inputSchema, outputSchema, readOnly, annotations, run }
}

export function defineResource({ uri, name, title, description, mimeType = 'text/plain', subscribable = false, read }: any) {
  return { uri, name: name ?? uri, title, description, mimeType, subscribable: subscribable === true, read }
}

export function listTools(tools) {
  return tools.map(tool => ({
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description,
    inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
    // 只读工具标 readOnlyHint:true；但 geini 只在内置服务器（builtin）或显式配置 trustReadOnlyHint 时采信它来决定免确认与只读并行。
    annotations: { readOnlyHint: tool.readOnly !== false, ...(tool.annotations ?? {}) },
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
  }))
}

export function listResources(resources) {
  return resources.map(resource => ({
    uri: resource.uri,
    name: resource.name ?? resource.uri,
    ...(resource.title ? { title: resource.title } : {}),
    ...(resource.description ? { description: resource.description } : {}),
    mimeType: resource.mimeType ?? 'text/plain',
  }))
}

function capabilitiesFor(resources, supportsSubscribe) {
  const capabilities: any = { tools: {} }
  if (resources.length > 0) {
    capabilities.resources = supportsSubscribe ? { subscribe: true } : {}
  }
  return capabilities
}

function resourceUri(params, method) {
  const uri = params?.uri
  if (typeof uri !== 'string' || !uri) return { error: `${method} requires a uri` }
  return { uri }
}

async function dispatch(message, server) {
  const { id, method, params } = message
  // 通知（无 id）不需要响应。
  if (id === undefined) return
  const { name, version, tools, resources, resourceMap, supportsSubscribe, subscriptions, notifyResourceUpdated } = server

  switch (method) {
    case 'initialize':
      return result(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: capabilitiesFor(resources, supportsSubscribe),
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
        // 第二个参数给工具在资源内容变化时通知订阅者；不关心通知的工具忽略即可。
        const out = await tool.run(params?.arguments ?? {}, { notifyResourceUpdated })
        return result(id, out && typeof out === 'object' && Array.isArray(out.content) ? out : text(out))
      } catch (error) {
        // 工具失败是业务结果而不是协议错误：回 isError，模型能读到原因并重试。
        return result(id, { content: [{ type: 'text', text: truncate(error.message) }], isError: true })
      }
    }
    case 'resources/list':
      if (!resources.length) return fail(id, -32601, `method not found: ${method}`)
      return result(id, { resources: listResources(resources) })
    case 'resources/read': {
      if (!resources.length) return fail(id, -32601, `method not found: ${method}`)
      const { uri, error } = resourceUri(params, method)
      if (error) return fail(id, -32602, error)
      const resource = resourceMap.get(uri)
      if (!resource) return fail(id, RESOURCE_NOT_FOUND, `resource not found: ${uri}`)
      // 资源读取不截断：JSON 图谱被截断后就无法解析，完整性优先。
      const value = await resource.read()
      const body = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
      return result(id, { contents: [{ uri, mimeType: resource.mimeType ?? 'text/plain', text: body }] })
    }
    case 'resources/subscribe': {
      if (!supportsSubscribe) return fail(id, -32601, `method not found: ${method}`)
      const { uri, error } = resourceUri(params, method)
      if (error) return fail(id, -32602, error)
      const resource = resourceMap.get(uri)
      if (!resource) return fail(id, RESOURCE_NOT_FOUND, `resource not found: ${uri}`)
      if (!resource.subscribable) return fail(id, -32602, `resource is not subscribable: ${uri}`)
      subscriptions.add(uri)
      return result(id, {})
    }
    case 'resources/unsubscribe': {
      if (!supportsSubscribe) return fail(id, -32601, `method not found: ${method}`)
      const { uri, error } = resourceUri(params, method)
      if (error) return fail(id, -32602, error)
      if (!resourceMap.has(uri)) return fail(id, RESOURCE_NOT_FOUND, `resource not found: ${uri}`)
      subscriptions.delete(uri)
      return result(id, {})
    }
    default:
      return fail(id, -32601, `method not found: ${method}`)
  }
}

export function startServer({ name, version = '0.1.0', tools, resources = [] }) {
  const names = new Set()
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`${name}: duplicate tool "${tool.name}"`)
    names.add(tool.name)
  }
  const resourceMap = new Map()
  for (const resource of resources) {
    if (!resource?.uri || typeof resource.read !== 'function') {
      throw new Error(`${name}: resource must have uri and read()`)
    }
    if (resourceMap.has(resource.uri)) throw new Error(`${name}: duplicate resource "${resource.uri}"`)
    resourceMap.set(resource.uri, resource)
  }
  const supportsSubscribe = resources.some(resource => resource.subscribable === true)
  const subscriptions = new Set()
  // 只有被订阅的 URI 才收到更新通知；没人订阅时 no-op，调用方不用自己判断。
  const notifyResourceUpdated = uri => {
    if (!subscriptions.has(uri)) return false
    send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri } })
    return true
  }
  const server = { name, version, tools, resources, resourceMap, supportsSubscribe, subscriptions, notifyResourceUpdated }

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
      dispatch(message, server).catch(error => {
        if (message.id !== undefined) fail(message.id, -32603, error.message)
      })
    }
  })
  process.stdin.on('end', () => process.exit(0))
  process.stdin.on('error', () => process.exit(0))
  process.stdin.resume()
}