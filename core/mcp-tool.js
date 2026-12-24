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

// structuredContent 不能丢：content 只有文本摘要或为空时，结构化字段才是工具真正的数据载荷。
// 有文本时附在 [structuredContent] 段后；没有文本时直接返回 JSON，保持纯文本工具旧输出逐字不变。
export function formatMcpToolResult(result, { maxStructuredChars = DEFAULT_MCP_STRUCTURED_CHARS } = {}) {
  const blocks = Array.isArray(result?.content) ? result.content : []
  const text = blocks
    .map(block => (block?.type === 'text' ? String(block.text ?? '') : `[${block?.type ?? 'unknown'}]`))
    .join('\n')

  let structured = ''
  if (result?.structuredContent !== undefined) {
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

export function mcpToolDefinition(client, tool) {
  return {
    name: `mcp__${client.name}__${tool.name}`,
    description: `[MCP ${client.name}] ${tool.description ?? ''}`.trim(),
    input_schema: tool.inputSchema ?? { type: 'object', properties: {} },
    readOnly: tool.annotations?.readOnlyHint === true,
    mcpServer: client.name,
    run: (input, ctx) => client.callTool(tool.name, input, { signal: ctx?.signal }),
  }
}
