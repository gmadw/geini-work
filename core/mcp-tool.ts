// MCP 工具结果与请求参数处理的纯函数（平台无关，不依赖 Node 模块）。

const DEFAULT_MCP_STRUCTURED_CHARS = 120_000

export function normalizeRequestOptions(options, defaultTimeout = 30_000) {
  if (typeof options === 'number' && Number.isFinite(options)) return { timeout: options, signal: undefined }
  if (options && typeof options === 'object') {
    const rawTimeout = Number(options.timeout ?? options.timeoutMs)
    return {
      timeout: Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : defaultTimeout,
      signal: options.signal,
    }
  }
  return { timeout: defaultTimeout, signal: undefined }
}

function sameJson(left, right) {
  if (left === right) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameJson(item, right[index]))
  }
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => Object.prototype.hasOwnProperty.call(right, key) && sameJson(left[key], right[key]))
}

// 官方工具常把结构化结果再转成 JSON 文本放在 content 里：文本与 structuredContent 等价时不再重复追加，
// 保留摘要文本 + 不同结构化数据（phase3 的契约）以及空文本的纯结构化结果。
function duplicatesStructuredContent(text, structuredContent) {
  if (!text.trim()) return false
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    // 文本不是 JSON（例如删除结果的中文摘要），必须保留 structuredContent 段。
    return false
  }
  if (sameJson(parsed, structuredContent)) return true
  if (structuredContent === null || typeof structuredContent !== 'object' || Array.isArray(structuredContent)) return false
  const keys = Object.keys(structuredContent)
  return keys.length === 1 && sameJson(parsed, structuredContent[keys[0]])
}

// structuredContent 不能丢：content 只有文本摘要或为空时，结构化字段才是工具真正的数据载荷。
// 有文本但不等价时附在 [structuredContent] 段后；没有文本时直接返回 JSON，保持纯文本工具旧输出逐字不变。
export function formatMcpToolResult(result, { maxStructuredChars = DEFAULT_MCP_STRUCTURED_CHARS }: any = {}) {
  const blocks = Array.isArray(result?.content) ? result.content : []
  const text = blocks
    .map(block => (block?.type === 'text' ? String(block.text ?? '') : `[${block?.type ?? 'unknown'}]`))
    .join('\n')

  let structured = ''
  if (result?.structuredContent !== undefined && !duplicatesStructuredContent(text, result.structuredContent)) {
    let json
    try {
      json = JSON.stringify(result.structuredContent, null, 2)
    } catch {
      json = String(result.structuredContent)
    }
    if (json.length > maxStructuredChars) {
      json = `${json.slice(0, maxStructuredChars)}\n[... structuredContent truncated, total ${json.length} chars ...]`
    }
    structured = `[structuredContent]\n${json}`
  }

  const combined = [text, structured].filter(part => part && part.length > 0).join('\n\n')
  return combined || '(empty result)'
}

// 工具调用超时独立于连接超时（timeout_ms）：未配置时不传 timeout，保留客户端默认 30s。
export function mcpCallTimeoutMs(config: any = {}) {
  const raw = Number(config?.call_timeout_ms ?? config?.callTimeoutMs)
  return Number.isFinite(raw) && raw > 0 ? raw : undefined
}

// MCP 的 readOnlyHint 只是服务端自报提示，外部服务器不能靠它免确认或进只读子代理；
// 只有内置服务器（builtin）或用户在配置里显式声明 trustReadOnlyHint: true 的服务器才采信。
export function mcpTrustsReadOnlyHint(config: any = {}): boolean {
  return config?.trustReadOnlyHint === true || config?.builtin === true
}

export function mcpToolDefinition(client, tool, config: any = {}) {
  const timeout = mcpCallTimeoutMs(config)
  return {
    name: `mcp__${client.name}__${tool.name}`,
    description: `[MCP ${client.name}] ${tool.description ?? ''}`.trim(),
    input_schema: tool.inputSchema ?? { type: 'object', properties: {} },
    readOnly: mcpTrustsReadOnlyHint(config) && tool.annotations?.readOnlyHint === true,
    mcpServer: client.name,
    run: (input, ctx) =>
      client.callTool(tool.name, input, timeout === undefined ? { signal: ctx?.signal } : { timeout, signal: ctx?.signal }),
  }
}
