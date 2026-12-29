// 正文工具调用兜底：部分本地/小模型不产出原生 tool_use 块，而是在 text 里输出
// <tool_call>{"name":"...","arguments":{...}}</tool_call> 或工具调用 JSON。
// 这里只做“解析与归一化”：产出标准 tool_use 块后仍走 Agent 正常权限/边界/schema 闸门，绝不绕过执行链。
// 防误判边界：
//   1. 仅当响应没有任何原生 tool_use 块且当前会话确实有可用工具时启用；
//   2. name 必须精确命中当前可用工具名集合（大小写不敏感命中时也映射回注册表规范名）；
//   3. 参数容器必须是 arguments / parameters / input 之一；裸 JSON（无标签、无代码围栏）必须构成完整 JSON 值，
//      或在围栏代码块中出现——普通散文里随手写的 {"name":...} 示例不会被当成工具调用。

import { parseToolArguments } from './providers/tool-args.ts'

const TAGGED_PATTERN = /<tool_call>\s*([\s\S]*?)(?:<\/tool_call>|$)/g
const FENCED_JSON_PATTERN = /```(?:json|tool_call)?\s*([\s\S]*?)```/g

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function extractBalancedObject(text, startIndex) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = startIndex; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(startIndex, i + 1)
    }
  }
  return null
}

function extractAllJsonObjects(text) {
  const out = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue
    const candidate = extractBalancedObject(text, i)
    if (!candidate) continue
    try {
      const parsed = JSON.parse(candidate)
      if (isPlainObject(parsed)) out.push(parsed)
    } catch {
      // 不是完整合法 JSON（例如文字里的花括号），继续向后扫描。
    }
    i += candidate.length - 1
  }
  return out
}

function normalizeCandidate(raw, canonicalByLower, index, { allowUnknownName = false } = {}) {
  if (!isPlainObject(raw)) return null
  const toolNameRaw = raw.name ?? raw.tool_name ?? (typeof raw.tool === 'string' ? raw.tool : undefined)
  if (typeof toolNameRaw !== 'string' || !toolNameRaw.trim()) return null
  // 显式 <tool_call> 标签里的未知名字放行给 runTool 走 missingToolMessage（输出 Levenshtein 建议让模型自纠），
  // 但仍受 runTool 的 allowedTools / 权限 / 沙箱闸门约束；无标签 JSON 只接受已知工具名，避免误执行示例。
  const canonical = canonicalByLower.get(toolNameRaw.trim().toLowerCase()) ?? (allowUnknownName ? toolNameRaw.trim() : null)
  if (!canonical) return null
  const hasArgsKey = 'arguments' in raw || 'parameters' in raw || 'input' in raw || 'args' in raw
  // 裸 tool 字段形式必须显式带参数键；其余三种已经由 hasArgsKey 校验，防把普通 {"name":"Read"} 数据对象当调用。
  if (!hasArgsKey) return null
  const rawArgs = raw.arguments ?? raw.parameters ?? raw.input ?? raw.args
  let input = {}
  let inputError
  if (typeof rawArgs === 'string') {
    const parsed = parseToolArguments(rawArgs)
    input = parsed.input
    if (parsed.input_error) inputError = parsed.input_error
  } else if (isPlainObject(rawArgs)) {
    input = rawArgs
  } else if (rawArgs === undefined || rawArgs === null) {
    input = {}
  } else {
    inputError = `Invalid tool arguments: expected an object for arguments/input, got ${Array.isArray(rawArgs) ? 'array' : typeof rawArgs}`
  }
  return {
    type: 'tool_use',
    id: `text_call_${index}_${Math.random().toString(36).slice(2, 8)}`,
    name: canonical,
    input,
    ...(inputError ? { input_error: inputError } : {}),
  }
}

function stripCallsFromText(text, calls) {
  let cleaned = text
  for (const raw of calls) {
    // 精确移除对应原始片段，保留模型在工具调用前后的自然语言说明。
    cleaned = cleaned.replace(raw, '')
  }
  return cleaned
    .replace(/<tool_call>\s*(?:<\/tool_call>)?/g, '')
    .replace(/```(?:json|tool_call)?\s*```/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// content 为 Anthropic 风格 block 数组；返回新的 content 数组（不修改原数组）。未命中时原样返回。
export function applyTextToolFallback(content, { tools = [], enabled = true } = {}) {
  if (!enabled || !Array.isArray(content)) return content
  if (content.some(block => block?.type === 'tool_use')) return content
  const knownNames = (tools ?? []).map(tool => String(tool?.name ?? '')).filter(Boolean)
  if (!knownNames.length) return content
  const canonicalByLower = new Map(knownNames.map(name => [name.toLowerCase(), name]))
  const textBlocks = content.filter(block => block?.type === 'text' && typeof block.text === 'string')
  const fullText = textBlocks.map(block => block.text).join('\n')
  if (!fullText.includes('{')) return content

  const found = []
  const rawSpans = []
  const seenFingerprints = new Set()
  const pushCandidate = (raw, rawSpan, allowUnknownName = false) => {
    const block = normalizeCandidate(raw, canonicalByLower, found.length + 1, { allowUnknownName })
    if (!block) return
    const fingerprint = `${block.name}:${JSON.stringify(block.input)}:${block.input_error ?? ''}`
    if (seenFingerprints.has(fingerprint)) return
    seenFingerprints.add(fingerprint)
    found.push(block)
    if (rawSpan) rawSpans.push(rawSpan)
  }

  for (const match of fullText.matchAll(new RegExp(TAGGED_PATTERN.source, 'g'))) {
    const body = match[1].trim()
    if (!body) continue
    let parsedList = []
    try {
      const parsed = JSON.parse(body)
      parsedList = Array.isArray(parsed) ? parsed : [parsed]
    } catch {
      parsedList = extractAllJsonObjects(body)
    }
    for (const item of parsedList) pushCandidate(item, match[0], true)
  }

  for (const match of fullText.matchAll(new RegExp(FENCED_JSON_PATTERN.source, 'g'))) {
    if (match[0].includes('<tool_call>')) continue
    for (const item of extractAllJsonObjects(match[1])) {
      pushCandidate(item, match[0])
    }
  }

  // 裸 JSON：整段正文本身就是一个 JSON 对象时才扫描整段；否则仅接受单独成行的 JSON 对象。
  if (!found.length) {
    const trimmed = fullText.trim()
    if (trimmed.startsWith('{') && extractBalancedObject(trimmed, 0) === trimmed) {
      try {
        pushCandidate(JSON.parse(trimmed), trimmed)
      } catch {
        // 整段并非合法 JSON，退回逐行扫描。
      }
    }
    if (!found.length) {
      for (const line of fullText.split('\n')) {
        const lineTrim = line.trim()
        if (!lineTrim.startsWith('{') || !lineTrim.endsWith('}')) continue
        try {
          const parsed = JSON.parse(lineTrim)
          pushCandidate(parsed, line)
        } catch {
          // 该行不是完整 JSON，忽略。
        }
      }
    }
  }

  if (!found.length) return content
  const remainingBlocks = content.filter(block => block?.type !== 'text')
  const cleanedText = stripCallsFromText(fullText, rawSpans)
  return [...(cleanedText ? [{ type: 'text', text: cleanedText }] : []), ...remainingBlocks, ...found]
}

export function normalizeResponseTextToolCalls(response, { tools = [], enabled = true } = {}) {
  if (!response || !enabled || !Array.isArray(response.content)) return response
  const nextContent = applyTextToolFallback(response.content, { tools, enabled })
  if (nextContent === response.content) return response
  return { ...response, content: nextContent, stop_reason: 'tool_use', stopReason: 'tool_use' }
}
