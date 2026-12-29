// 小模型 ACI 基本功：工具名模糊纠错、未知工具引导、内置工具精简表档。
// 纯函数，平台无关；不修改注册表中的完整工具定义（精简只作用于下发给模型的线表）。

export const COMPACT_FULL_TOOL_NAMES = new Set([
  'Read',
  'Write',
  'Edit',
  'Bash',
  'Glob',
  'Grep',
  'TodoWrite',
  'ToolSearch',
])

export function levenshteinDistance(left, right, maxDistance = 3) {
  const a = String(left ?? '')
  const b = String(right ?? '')
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
      row.push(value)
      if (value < rowMin) rowMin = value
    }
    if (rowMin > maxDistance) return maxDistance + 1
    prev = row
  }
  return prev[b.length]
}

export function suggestToolNames(name, availableNames, { limit = 3 } = {}) {
  const target = String(name ?? '').trim()
  if (!target) return []
  const lowerTarget = target.toLowerCase()
  const maxDist = Math.max(1, Math.min(3, Math.floor(target.length * 0.34)))
  const candidates = []
  const seen = new Set()
  for (const raw of availableNames ?? []) {
    const candidate = String(raw ?? '')
    if (!candidate || seen.has(candidate)) continue
    seen.add(candidate)
    const lowerCandidate = candidate.toLowerCase()
    if (lowerCandidate === lowerTarget) {
      candidates.push({ name: candidate, distance: 0 })
      continue
    }
    const distance = levenshteinDistance(lowerTarget, lowerCandidate, maxDist)
    if (distance <= maxDist) {
      // 前缀一致（如 ReadF、BashX）优先于中段编辑，长名差一个后缀字母也不会被无关短名挤掉。
      const prefixBonus = lowerCandidate.startsWith(lowerTarget.slice(0, Math.max(3, lowerTarget.length - 1))) ? -0.25 : 0
      candidates.push({ name: candidate, distance, score: distance + prefixBonus })
    }
  }
  candidates.sort((left, right) => (left.score ?? left.distance) - (right.score ?? right.distance) || left.distance - right.distance || left.name.length - right.name.length)
  return candidates.slice(0, limit).map(item => item.name)
}

export function formatUnknownToolError(name, availableNames = []) {
  const suggestions = suggestToolNames(name, availableNames)
  if (!suggestions.length) return `Unknown tool: ${name}`
  return `Unknown tool: ${name}. Did you mean ${suggestions.map(item => `"${item}"`).join(', ')}?`
}

// 与 Agent.missingToolMessage 原实现逐字节兼容（mcp__ 分支含开启引导）+ 非 mcp 分支 Levenshtein 建议。
export function buildMissingToolMessage(name, agent, availableNames = null) {
  const names = Array.isArray(availableNames)
    ? availableNames
    : typeof agent?.availableTools === 'function'
      ? agent.availableTools().map(tool => tool.name)
      : []
  const text = String(name ?? '')
  if (!text.startsWith('mcp__')) return formatUnknownToolError(text, names)
  const [, server = '', ...rest] = text.split('__')
  const tool = rest.join('__')
  const registry = agent?.runtime?.extensions
  const known = registry?.mcpCatalog ? [...registry.mcpCatalog.keys()] : []
  const header = `工具 ${text} 不在当前会话的工具列表里`
  if (!server) return `${header}；先用 Extensions 工具（action: "list"）确认可用的 MCP 服务器。`
  if (registry?.enabledMcp?.has(server)) {
    const tools = (registry.enabledMcp.get(server)?.tools ?? []).map(item => item.name)
    return `${header}：MCP 服务器「${server}」已开启，但没有「${tool}」这个工具。已开启的工具：${tools.join(', ') || '(none)'}。`
  }
  if (known.includes(server)) {
    return `${header}：MCP 服务器「${server}」当前是关闭状态（技能与 MCP 默认关闭）。`
      + `先调用 Extensions 工具（action: "enable", type: "mcp", name: "${server}"），成功后再重试 ${text}；`
      + '不要为此改用 Bash 重写实现。'
  }
  return `${header}：当前会话没有声明名为「${server}」的 MCP 服务器。`
    + `已声明：${known.join(', ') || '(none)'}。先用 Extensions 工具（action: "list"）查看可用清单。`
}

function stripLongText(value, maxChars) {
  if (typeof value !== 'string') return undefined
  const firstLine = value.trim().split('\n')[0]
  return firstLine.length > maxChars ? `${firstLine.slice(0, maxChars)}…` : firstLine
}

function compactPropertySchema(schema, depth = 0) {
  if (!schema || typeof schema !== 'object') return { type: 'string' }
  const out: Record<string, any> = {}
  if (schema.type) out.type = schema.type
  if (Array.isArray(schema.enum)) out.enum = schema.enum.slice(0, 16)
  const desc = stripLongText(schema.description, 60)
  if (desc) out.description = desc
  if (schema.items) out.items = depth < 2 ? compactPropertySchema(schema.items, depth + 1) : { type: schema.items.type ?? 'object' }
  if (depth < 2 && schema.properties && typeof schema.properties === 'object') {
    const req = Array.isArray(schema.required) ? schema.required : []
    const props: Record<string, any> = {}
    for (const key of req) if (schema.properties[key]) props[key] = compactPropertySchema(schema.properties[key], depth + 1)
    out.properties = props
    out.required = req.filter(key => schema.properties[key])
  }
  return out
}

export function compactBuiltinToolForm(tool) {
  const schema = tool?.input_schema ?? { type: 'object', properties: {} }
  const required = Array.isArray(schema.required) ? schema.required : []
  const props = schema.properties ?? {}
  const keptProps = {}
  for (const key of required) {
    if (props[key]) keptProps[key] = compactPropertySchema(props[key])
  }
  const short = stripLongText(tool.description, 100) ?? ''
  return {
    name: tool.name,
    description: `${short}（精简参数表：仅列必填参数；可选参数用 ToolSearch(names=["${tool.name}"]) 查看后传入）`,
    input_schema: {
      type: 'object',
      properties: keptProps,
      ...(required.length ? { required } : {}),
      additionalProperties: true,
    },
    readOnly: tool.readOnly,
  }
}

// 与 src/tools.ts 的 toolIndexForm 默认行为保持一致：mcp__ 永远索引形态；
// compactBuiltins=true 时非核心内置工具也精简（核心高频工具保留完整 schema 避免多一跳 ToolSearch）。
export function indexToolForm(tool, { compactBuiltins = false } = {}) {
  if (!tool) return tool
  if (tool.name.startsWith('mcp__')) {
    const short = String(tool.description ?? '').split('\n')[0].slice(0, 120)
    return {
      name: tool.name,
      description: `${short}（完整参数用 ToolSearch 按工具名取回）`,
      input_schema: { type: 'object', properties: {}, additionalProperties: true },
      readOnly: tool.readOnly,
    }
  }
  if (compactBuiltins && !COMPACT_FULL_TOOL_NAMES.has(tool.name)) return compactBuiltinToolForm(tool)
  return tool
}
