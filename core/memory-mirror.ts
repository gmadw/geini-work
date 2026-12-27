// 平台无关的记忆镜像内核：把 geini 记忆条目和常见会话格式整理成 MCP
// server-memory 认识的 entity/relation 结构，并负责合并与 JSONL 序列化。
// 不读文件、不访问进程环境；路径解析与 IO 在 src/memory-mirror.ts。

import { activeEntries, parseMemoryText } from './memory.ts'

// 工具调用与工具结果只留空：它们在长会话里占绝大多数，写进图里会挤掉真正的结论。
export const TOOL_BLOCKS = new Set(['tool_use', 'tool_result', 'function_call', 'function_call_output'])
export const SKIP_ROLES = new Set(['tool', 'system', 'developer'])
const MESSAGE_ROLES = new Set(['user', 'assistant', 'human', 'ai', 'model'])

export function clip(text, limit) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

// 会话长起来后中段信息密度最低：留开头（任务是什么）和结尾（结论是什么）。
export function sample(list, max) {
  const limit = Math.max(1, Math.floor(Number(max) || 1))
  if (list.length <= limit) return list
  const head = Math.max(1, Math.floor(limit / 3))
  const tail = limit - head
  return [
    ...list.slice(0, head),
    `… 省略 ${list.length - limit} 条 …`,
    ...(tail > 0 ? list.slice(-tail) : []),
  ]
}

export function nameOnce(entities) {
  const used = new Map()
  return entities.map(entity => {
    const base = clip(entity.name, 100) || '(untitled)'
    const count = (used.get(base) ?? 0) + 1
    used.set(base, count)
    return { ...entity, name: count === 1 ? base : `${base} (${count})` }
  })
}

// 复用 core/memory 的解析：日期、#tag 与行尾 geini-meta 元数据的规则只保留一份。
export function parseMemoryEntries(text, { now = Date.now() } = {}) {
  // 失效条目只用于 history 溯源，不能作为有效事实写进知识图谱供检索。
  return activeEntries(parseMemoryText(text).entries, now).map(({ date, text: body, tags }) => ({ date, text: body, tags }))
}

function blockText(block) {
  if (!block) return ''
  if (typeof block === 'string') return block
  if (TOOL_BLOCKS.has(block.type)) return ''
  if (typeof block.text === 'string') return block.text
  if (block.content !== undefined) return blockText(block.content)
  return ''
}

function contentText(content) {
  if (content === undefined || content === null) return ''
  const raw =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map(blockText).filter(Boolean).join('\n')
        : typeof content.text === 'string'
          ? content.text
          : ''
  // 注入型上下文（system-reminder / user_info）不是用户真正说的话，剥掉再判断是否为空。
  return raw.replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, '').trim()
}

// 时间戳有的给 ISO 字符串，有的给毫秒数字（workbuddy 就是 1796140448942），统一成 ISO。
function stamp(value) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value === 'number' || (typeof value === 'string' && /^\d{11,}$/.test(value))) {
    const time = new Date(Number(value))
    return Number.isNaN(time.getTime()) ? String(value) : time.toISOString()
  }
  return String(value)
}

// 兼容几种常见会话格式，而不是只认 geini 自己的：
//   geini       {ts, type:'message', message:{role, content}}
//   Claude Code {type:'user'|'assistant', message:{role, content}}
//   Codex       {type:'response_item', payload:{type:'message', role, content}}
//   OpenAI      {role, content}
export function messageOf(event) {
  if (!event || typeof event !== 'object') return null
  const holder =
    (event.message && typeof event.message === 'object' && event.message) ||
    (event.payload?.message && typeof event.payload.message === 'object' && event.payload.message) ||
    (event.payload && typeof event.payload === 'object' && event.payload) ||
    event
  const role = String(holder.role ?? event.role ?? event.type ?? '').toLowerCase()
  if (!role || SKIP_ROLES.has(role) || !MESSAGE_ROLES.has(role)) return null
  const text = contentText(holder.content ?? holder.text ?? event.content ?? event.text)
  if (!text) return null
  const label = role === 'human' ? 'user' : role === 'ai' || role === 'model' ? 'assistant' : role
  return { role: label, text }
}

export function sessionIdOf(file) {
  const base = String(file ?? '').split(/[\\/]/).pop() || ''
  return base.replace(/\.jsonl$/i, '') || 'session'
}

export function sessionEntityFromText(raw, file, { maxObs = 40 }: any = {}) {
  const id = sessionIdOf(file)
  const messages = []
  let first = ''
  let last = ''
  for (const line of String(raw ?? '').split('\n')) {
    if (!line.trim()) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      // 有些会话文件是纯文本行或半截 JSON：跳过，不让整份导出失败。
      continue
    }
    const message = messageOf(event)
    if (!message) continue
    const ts = stamp(event.ts ?? event.timestamp ?? event.time ?? '')
    if (!first && ts) first = ts
    if (ts) last = ts
    messages.push(`${message.role}: ${clip(message.text, 600)}`)
  }
  const observations = [
    `session file: ${file}`,
    `session id: ${id}`,
    `messages: ${messages.length}${first ? ` (${first} → ${last})` : ''}`,
    ...sample(messages, maxObs),
  ]
  return { name: `session:${id}`, entityType: 'session', observations }
}

export function parseGraphText(raw) {
  const entities = []
  const relations = []
  for (const line of String(raw ?? '').split('\n')) {
    if (!line.trim()) continue
    let item
    try {
      item = JSON.parse(line)
    } catch {
      // 已有文件里的坏行：跳过，不让整次导出失败。
      continue
    }
    if (item?.type === 'entity' && item.name) {
      entities.push({
        name: item.name,
        entityType: item.entityType ?? 'entity',
        observations: Array.isArray(item.observations) ? item.observations : [],
      })
    } else if (item?.type === 'relation' && item.from && item.to) {
      relations.push({ from: item.from, to: item.to, relationType: item.relationType ?? 'related to' })
    }
  }
  return { entities, relations }
}

export function mergeGraph(base, extra) {
  const entities = [...base.entities]
  const names = new Set(entities.map(entity => entity.name))
  for (const entity of extra.entities) {
    if (names.has(entity.name)) continue
    names.add(entity.name)
    entities.push(entity)
  }
  const relations = [...base.relations]
  const keys = new Set(relations.map(relation => `${relation.from}\u0000${relation.to}\u0000${relation.relationType}`))
  for (const relation of extra.relations) {
    const key = `${relation.from}\u0000${relation.to}\u0000${relation.relationType}`
    if (keys.has(key)) continue
    keys.add(key)
    relations.push(relation)
  }
  return { entities, relations }
}

export function serializeGraph(graph) {
  const lines = []
  for (const entity of graph.entities) {
    lines.push(JSON.stringify({ type: 'entity', name: entity.name, entityType: entity.entityType, observations: entity.observations }))
  }
  for (const relation of graph.relations) {
    lines.push(JSON.stringify({ type: 'relation', from: relation.from, to: relation.to, relationType: relation.relationType }))
  }
  return lines.length ? `${lines.join('\n')}\n` : ''
}
