// MCP prompts 的纯逻辑：目录/取回结果规范化、命令行参数解析与缺失必填参数校验。
// prompts 只作为用户显式选择的模板进入输入框，绝不自动拼进系统提示或工具结果。

export const MCP_PROMPT_LIMITS = Object.freeze({
  maxListItems: 200,
  maxArguments: 20,
  maxMessages: 50,
  maxTextChars: 64 * 1024,
  maxNameChars: 128,
})

export function normalizeMcpPromptListResult(result, { serverName = 'mcp', maxItems = MCP_PROMPT_LIMITS.maxListItems } = {}) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.prompts)) {
    throw new Error(`${serverName}: invalid prompts/list response`)
  }
  if (result.nextCursor !== undefined && result.nextCursor !== null && typeof result.nextCursor !== 'string') {
    throw new Error(`${serverName}: invalid prompts/list cursor`)
  }
  const prompts = []
  for (const item of result.prompts) {
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name.trim()) {
      throw new Error(`${serverName}: invalid prompt definition`)
    }
    if (prompts.length >= maxItems) throw new Error(`${serverName}: prompts 数量超过上限 ${maxItems}`)
    const rawArgs = Array.isArray(item.arguments) ? item.arguments : []
    if (rawArgs.length > MCP_PROMPT_LIMITS.maxArguments) {
      throw new Error(`${serverName}: prompt ${item.name} 参数过多（上限 ${MCP_PROMPT_LIMITS.maxArguments}）`)
    }
    const args = []
    for (const arg of rawArgs) {
      if (!arg || typeof arg !== 'object' || typeof arg.name !== 'string' || !arg.name.trim()) {
        throw new Error(`${serverName}: invalid prompt argument in ${item.name}`)
      }
      args.push({
        name: arg.name.trim().slice(0, MCP_PROMPT_LIMITS.maxNameChars),
        description: String(arg.description ?? '').slice(0, 300),
        required: arg.required === true,
      })
    }
    prompts.push({
      name: item.name.trim().slice(0, MCP_PROMPT_LIMITS.maxNameChars),
      description: String(item.description ?? '').slice(0, 500),
      arguments: args,
    })
  }
  return { prompts, nextCursor: typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined }
}

// 只接受文本消息：图片/音频等非文本块一律拒绝，避免宿主把二进制内容塞进对话或触发额外解析。
export function normalizeMcpPromptGetResult(result, { serverName = 'mcp', promptName = '' } = {}) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.messages)) {
    throw new Error(`${serverName}: invalid prompts/get response`)
  }
  if (result.messages.length > MCP_PROMPT_LIMITS.maxMessages) {
    throw new Error(`${serverName}: prompt ${promptName} 消息过多（上限 ${MCP_PROMPT_LIMITS.maxMessages}）`)
  }
  let total = 0
  const messages = []
  for (const item of result.messages) {
    if (!item || typeof item !== 'object') throw new Error(`${serverName}: invalid prompt message`)
    const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : ''
    if (!role) throw new Error(`${serverName}: prompt ${promptName} 含不支持的角色 "${String(item.role)}"`)
    const content = item.content
    let text = ''
    if (typeof content === 'string') text = content
    else if (content && typeof content === 'object' && content.type === 'text' && typeof content.text === 'string') text = content.text
    else throw new Error(`${serverName}: prompt ${promptName} 含非文本内容（只支持 text）`)
    total += text.length
    if (total > MCP_PROMPT_LIMITS.maxTextChars) {
      throw new Error(`${serverName}: prompt ${promptName} 文本超长（上限 ${MCP_PROMPT_LIMITS.maxTextChars} 字符）`)
    }
    messages.push({ role, text })
  }
  return {
    description: String(result.description ?? '').slice(0, 500),
    messages,
  }
}

// 解析 `key=value` 参数（支持单/双引号包住含空格的值，以及反斜杠转义引号）；不执行 shell 展开。
export function parseMcpPromptArgTokens(tokens = []) {
  const args: Record<string, string> = {}
  const errors = []
  for (const token of tokens) {
    const text = String(token ?? '')
    const at = text.indexOf('=')
    if (at <= 0) {
      errors.push(`参数「${text}」需要写成 key=value`)
      continue
    }
    const key = text.slice(0, at).trim()
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key)) {
      errors.push(`参数名「${key}」不合法（字母、数字、点、横线或下划线）`)
      continue
    }
    let value = text.slice(at + 1)
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      const quote = value[0]
      value = value.slice(1, -1).replace(new RegExp(`\\\\${quote}`, 'g'), quote).replace(/\\\\/g, '\\')
    }
    args[key] = value
  }
  return errors.length ? { ok: false, errors, args: {} } : { ok: true, args }
}

// 支持带引号的整条命令拆分：/mcp-prompt server:name key="a b" 不被空格拆坏。
export function splitMcpPromptCommandLine(text) {
  const tokens = []
  let current = ''
  let quote = ''
  let escaped = false
  for (const char of String(text ?? '').trim()) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === '\\' && quote) {
      current += char
      escaped = true
      continue
    }
    if (quote) {
      current += char
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (quote) return { ok: false, error: '参数里的引号没有闭合', tokens: [] }
  if (current) tokens.push(current)
  return { ok: true, tokens }
}

export function resolveMcpPromptArguments(definitionArgs = [], provided = {}) {
  const known = new Map((definitionArgs ?? []).map(arg => [arg.name, arg]))
  for (const key of Object.keys(provided ?? {})) {
    if (!known.has(key)) {
      const names = [...known.keys()].join(', ') || '(无参数)'
      return { ok: false, error: `未知参数 "${key}"（可用参数：${names}）` }
    }
  }
  const args: Record<string, string> = {}
  for (const arg of definitionArgs ?? []) {
    const value = provided?.[arg.name]
    if (value === undefined || value === '') {
      if (arg.required) {
        const hint = arg.description ? `：${arg.description}` : ''
        return { ok: false, error: `缺少必填参数 ${arg.name}${hint}` }
      }
      continue
    }
    const text = String(value)
    if (text.length > 4000) return { ok: false, error: `参数 ${arg.name} 过长（上限 4000 字符）` }
    args[arg.name] = text
  }
  return { ok: true, args }
}

// 把 prompts/get 的文本消息渲染成可直接放进输入框的草稿：全部是 user 消息时只输出正文，
// 混合角色时标注角色，避免把 assistant 示例误当作用户自己的话。
export function formatMcpPromptDraft({ serverName, promptName, messages, arguments: args = {} }) {
  const list = Array.isArray(messages) ? messages : []
  const body = list.every(item => item.role === 'user')
    ? list.map(item => item.text).join('\n\n')
    : list.map(item => `[${item.role}]\n${item.text}`).join('\n\n')
  const argEntries = Object.entries(args ?? {})
  const argLine = argEntries.length ? ` (${argEntries.map(([k, v]) => `${k}=${String(v).slice(0, 80)}`).join(', ')})` : ''
  return `[MCP prompt ${serverName}:${promptName}]${argLine}\n${body}`
}
