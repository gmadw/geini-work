
// 遗忘墓碑：用户删掉的记忆，换个说法也不该再回来。
// 只按语义比较（规范化后的 key 与词重叠），不判断"用户是不是一时手滑"——那需要人，工具不给默认。
// 纯逻辑：不读文件、不取当前时间。

import { normalizeMemoryKey, tokenize } from './memory-rank.ts'

export const MAX_TOMBSTONES = 500
// 同一件事换 20% 的措辞仍然算"换个说法"：再高会漏，再低会误伤同类但不同的偏好。
export const FORGOTTEN_SIMILARITY = 0.8

function similarity(left, right) {
  const a = tokenize(left)
  const b = tokenize(right)
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  const union = new Set([...a, ...b]).size
  return union === 0 ? 0 : shared / union
}

export function parseForgotten(text) {
  const entries = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = line.match(/^-\s+(?:\[(\d{4}-\d{2}-\d{2})\]\s*)?(.+)$/)
    if (!match) continue
    const body = match[2].trim()
    if (!body) continue
    entries.push({ date: match[1] ?? '', text: body, key: normalizeMemoryKey(body) })
  }
  return entries
}

export function serializeForgotten(entries) {
  const lines = (entries ?? []).map(entry => `- ${entry.date ? `[${entry.date}] ` : ''}${entry.text}`)
  return `# Forgotten\n\n${lines.join('\n')}${lines.length ? '\n' : ''}`
}

// 命中返回那条墓碑（调用方要告诉用户"哪一天删过"），没命中返回 null。
export function findTombstone(text, entriesChain, { threshold = FORGOTTEN_SIMILARITY }: any = {}) {
  const key = normalizeMemoryKey(text)
  if (!key) return null
  for (const entry of entriesChain ?? []) {
    if (entry.key === key) return entry
    if (similarity(entry.text, text) >= threshold) return entry
  }
  return null
}

export function addTombstone(entries, text, { date = '', max = MAX_TOMBSTONES }: any = {}) {
  const body = String(text ?? '').trim()
  if (!body) return { entries: entries ?? [], added: false }
  const existing = findTombstone(body, entries)
  if (existing) return { entries: entries ?? [], added: false, entry: existing }
  const next = [{ date, text: body, key: normalizeMemoryKey(body) }, ...(entries ?? [])]
  return { entries: next.slice(0, max), added: true }
}

export function removeTombstone(entries, index) {
  const list = [...(entries ?? [])]
  const position = Number(index)
  if (!Number.isInteger(position) || position < 1 || position > list.length) {
    return { entries: list, removed: null }
  }
  const [removed] = list.splice(position - 1, 1)
  return { entries: list, removed }
}
