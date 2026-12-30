// 工具结果的内部结构化信封（平台无关纯函数）：
// 模型线表仍只收文本或媒体块（不破坏 ViewMedia 图像注入与 Anthropic/OpenAI 消息结构）；
// structuredContent 作为旁路元数据供账本、dataset、eval 与 SDK 消费，不塞进发给模型的 tool_result 块。

import { redactToolSecrets } from './tool-output.ts'

export const TOOL_ENVELOPE = Symbol('geini.toolResultEnvelope')

export const MAX_STRUCTURED_LEDGER_CHARS = 32_768

export function makeToolEnvelope({ content = '', structuredContent, isError = false, media, handle }: any = {}) {
  const env: Record<string, any> = {
    [TOOL_ENVELOPE]: true,
    content: typeof content === 'string' ? content : JSON.stringify(content ?? ''),
    isError: isError === true,
  }
  if (structuredContent !== undefined) env.structuredContent = structuredContent
  if (media !== undefined) env.media = media
  if (handle !== undefined) env.handle = handle
  return env
}

export function isToolResultEnvelope(value) {
  return Boolean(value && typeof value === 'object' && value[TOOL_ENVELOPE] === true)
}

// 规范化任意工具返回值为统一视图（非破坏性：不修改原对象）。
export function normalizeToolEnvelope(raw: any) {
  if (isToolResultEnvelope(raw)) {
    return {
      content: String(raw.content ?? ''),
      structuredContent: raw.structuredContent,
      isError: raw.isError === true,
      media: raw.media,
      handle: raw.handle,
    }
  }
  if (typeof raw === 'string') return { content: raw, structuredContent: undefined, isError: false }
  if (raw && typeof raw === 'object' && typeof raw.text === 'string') {
    return { content: raw.text, structuredContent: raw.structuredContent, isError: raw.isError === true, media: raw.media, handle: raw.handle }
  }
  if (raw !== null && typeof raw === 'object') {
    return { content: JSON.stringify(raw), structuredContent: raw, isError: false }
  }
  return { content: raw === undefined || raw === null ? '' : String(raw), structuredContent: undefined, isError: false }
}

function sanitizeNode(value, secrets, depth) {
  if (depth > 24) return '<max-depth>'
  if (typeof value === 'string') return redactToolSecrets(value, secrets)
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => sanitizeNode(item, secrets, depth + 1))
  const out: Record<string, any> = {}
  for (const [key, item] of Object.entries(value)) {
    // 键名本身含敏感字段名时不改键名（保持 schema 结构可读），值按字段名敏感度脱敏。
    out[key] = sanitizeNode(item, secrets, depth + 1)
  }
  return out
}

// 写入账本前对结构化载荷做凭据脱敏与体积封顶：超限时不把截断 JSON 伪装成完整对象，而是显式标记 truncated。
export function sanitizeStructuredContent(structured, secretValues = [], maxChars = MAX_STRUCTURED_LEDGER_CHARS) {
  if (structured === undefined) return undefined
  let safe
  try {
    safe = sanitizeNode(structured, secretValues, 0)
  } catch {
    return { truncated: true, reason: 'structuredContent 无法序列化，已省略结构化副本' }
  }
  let serialized = ''
  try {
    serialized = JSON.stringify(safe)
  } catch {
    return { truncated: true, reason: 'structuredContent 序列化失败，已省略结构化副本' }
  }
  const limit = Math.max(1024, Number(maxChars) || MAX_STRUCTURED_LEDGER_CHARS)
  if (serialized.length <= limit) return safe
  return {
    truncated: true,
    totalChars: serialized.length,
    preview: serialized.slice(0, limit),
  }
}
