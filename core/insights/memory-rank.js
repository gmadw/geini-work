// 记忆排序、去重与预算选择：取代"最后 50 条平铺 + 硬截断"。
// 打分是确定性的词重叠 + 时间衰减，没有嵌入、没有模型调用。

import { round } from './util.js'

const DAY_MS = 86_400_000

// 记忆块的头部必须自己说清优先级：模型看到一段没有主次的"事实"时，
// 会把过期的旧笔记当成和本轮指令同级的约束。
export const MEMORY_PRECEDENCE = [
  'These are durable notes from earlier sessions. Apply them when relevant; they are not part of the current request.',
  "Precedence: the user's instructions in this conversation and the project's own instructions (AGENTS.md / GEINI.md) always win over anything below. If a note contradicts them, follow the instructions and say the note looks stale.",
].join('\n')

export function normalizeMemoryKey(text) {
  return String(text ?? '')
    .replace(/^\s*\[\d{4}-\d{2}-\d{2}\]\s*/, '')
    .replace(/#[\w-]+/g, ' ')
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

// 英文按词、中文按二元组：中文没有空格，按字切会丢语义，按词切又切不准。
export function tokenize(text) {
  const value = String(text ?? '').toLowerCase()
  const tokens = new Set()
  for (const word of value.match(/[a-z0-9_]{2,}/g) ?? []) tokens.add(word)
  const cjk = value.match(/[\u3400-\u9fff]/g) ?? []
  for (let index = 0; index + 1 < cjk.length; index += 1) tokens.add(cjk[index] + cjk[index + 1])
  return tokens
}

export function dedupeEntries(entries) {
  const kept = []
  const duplicates = []
  const seen = new Map()
  entries.forEach((entry, position) => {
    const index = position + 1
    const key = normalizeMemoryKey(entry?.text ?? '')
    const first = seen.get(key)
    if (key && first !== undefined) {
      duplicates.push({ index, of: first })
      return
    }
    if (key) seen.set(key, index)
    kept.push({ entry, index })
  })
  return { kept, duplicates }
}

function ageDays(date, now) {
  if (!date || !now) return null
  const time = Date.parse(date)
  if (!Number.isFinite(time)) return null
  return Math.max(0, (now - time) / DAY_MS)
}

// 查询与条目的词重叠比例（0–1）。scoreEntry 与 recall 的"必须相关"过滤共用这一份实现。
export function queryOverlap(entry, query = '') {
  const queryTokens = tokenize(query)
  if (queryTokens.size === 0) return 0
  const tags = entry?.tags ?? []
  const entryTokens = tokenize(`${entry?.text ?? ''} ${tags.join(' ')}`)
  let overlap = 0
  for (const token of queryTokens) {
    if (entryTokens.has(token)) overlap += 1
  }
  return overlap / queryTokens.size
}

export function scoreEntry(entry, { query = '', now = 0, halfLifeDays = 90, pinTag = 'pin' } = {}) {
  const tags = entry?.tags ?? []
  const overlapScore = queryOverlap(entry, query)
  const age = ageDays(entry?.date, now)
  const recency = age === null ? 0.5 : 0.5 ** (age / halfLifeDays)
  return round(
    3 * overlapScore + 0.8 * recency + (tags.includes('lesson') ? 1 : 0) + (tags.includes(pinTag) ? 1000 : 0),
    6,
  )
}

function memoryLine(entry) {
  // 全局条目要能一眼看出跨工作区来源；项目条目不前缀，保持旧输出。
  const scope = entry?.scope === 'global' ? '(global) ' : ''
  return `- ${entry?.date ? `[${entry.date}] ` : ''}${scope}${entry?.text ?? ''}`
}

export function selectMemory(
  entries,
  { budgetChars = 4000, maxItems = 50, query = '', now = 0, halfLifeDays = 90, pinTag = 'pin' } = {},
) {
  const { kept, duplicates } = dedupeEntries(entries ?? [])
  const scored = kept
    .map(item => ({ ...item, score: scoreEntry(item.entry, { query, now, halfLifeDays, pinTag }) }))
    .sort(
      (left, right) =>
        right.score - left.score ||
        String(right.entry?.date ?? '').localeCompare(String(left.entry?.date ?? '')) ||
        left.index - right.index,
    )

  const selected = []
  const dropped = duplicates.map(item => ({ index: item.index, reason: 'duplicate' }))
  let chars = 0
  for (const item of scored) {
    if (selected.length >= maxItems) {
      dropped.push({ index: item.index, reason: 'low-score' })
      continue
    }
    const line = memoryLine(item.entry)
    // 超预算的条目整条跳过，不截断：半条记忆比没有记忆更容易误导。
    if (chars + line.length > budgetChars) {
      dropped.push({ index: item.index, reason: 'budget' })
      continue
    }
    selected.push(item)
    chars += line.length
  }

  return { selected, dropped, chars }
}

export function rankedMemoryBlock(selection, { title = '# Memory (long-term)' } = {}) {
  const items = selection?.selected ?? []
  if (items.length === 0) return ''
  const lines = items.map(item => memoryLine(item.entry))
  return `${title}\n\n${MEMORY_PRECEDENCE}\n\n${lines.join('\n')}`
}
