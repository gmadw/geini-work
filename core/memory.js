// 平台无关的记忆内核：解析、序列化、双作用域合并、压缩计划与显式指令抽取。
// 不读文件、不取当前时间：日期和 now 一律由宿主注入，Web 与安卓外壳可以直接复用。

import { normalizeMemoryKey } from './insights/memory-rank.js'

const DAY_MS = 86_400_000
const SCOPE_WORDS = /全局|所有项目|所有工作区|跨项目/i
const GLOBAL_WORD = /\bglobal\b/i

export const MEMORY_SCOPES = ['project', 'global']

export function normalizeScope(value) {
  const scope = String(value ?? '').trim().toLowerCase()
  return MEMORY_SCOPES.includes(scope) ? scope : 'project'
}

export function tagsOf(text) {
  return [...String(text ?? '').matchAll(/#([\w-]+)/g)].map(match => match[1])
}

// 规则与旧 src/memory.js 的 parseMemoryLines 完全一致，保证已有文件解析结果不变。
export function parseMemoryText(text) {
  const lines = String(text ?? '').split('\n')
  const entries = []
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const match = lines[lineIndex].match(/^-\s+(?:\[(\d{4}-\d{2}-\d{2})\]\s*)?(.+)$/)
    if (!match) continue
    const body = match[2].trim()
    if (!body) continue
    entries.push({ date: match[1] ?? '', text: body, tags: tagsOf(body), lineIndex })
  }
  return { lines, entries }
}

// fallbackDate 由调用方注入（src 层传 today()），core 自己不取当前时间。
export function serializeMemoryEntries(entries, { fallbackDate = '' } = {}) {
  const lines = entries.map(entry => {
    const date = entry.date || fallbackDate
    return date ? `- [${date}] ${entry.text}` : `- ${entry.text}`
  })
  return `# Memory\n\n${lines.join('\n')}${lines.length ? '\n' : ''}`
}

export function mergeScopedMemory({ project = [], global = [] } = {}) {
  const entries = []
  const shadowed = []
  const seen = new Map()
  for (const entry of project) {
    const key = normalizeMemoryKey(entry?.text ?? '')
    // 空 key（只有标签之类）没有可比较语义，不能互相去重。
    if (key && !seen.has(key)) seen.set(key, entry)
    entries.push({ ...entry, scope: 'project' })
  }
  for (const entry of global) {
    const key = normalizeMemoryKey(entry?.text ?? '')
    const winner = key ? seen.get(key) : undefined
    if (winner) {
      shadowed.push({ entry: { ...entry, scope: 'global' }, shadowedBy: winner })
      continue
    }
    if (key) seen.set(key, entry)
    entries.push({ ...entry, scope: 'global' })
  }
  return { entries, shadowed }
}

function memoryLine(entry) {
  return `- ${entry?.date ? `[${entry.date}] ` : ''}${entry?.text ?? ''}`
}

function isPinned(entry, pinTag) {
  const tags = entry?.tags ?? tagsOf(entry?.text ?? '')
  return tags.includes(pinTag) || String(entry?.text ?? '').includes(`#${pinTag}`)
}

function dateValue(entry) {
  const time = Date.parse(entry?.date ?? '')
  return Number.isFinite(time) ? time : -Infinity
}

export function planCompaction(
  entries,
  { maxEntries = 200, maxChars = 20000, retentionDays = 180, now = 0, pinTag = 'pin' } = {},
) {
  const drop = []
  const seen = new Set()
  const deduped = []
  for (const entry of entries ?? []) {
    const key = normalizeMemoryKey(entry?.text ?? '')
    if (key && seen.has(key)) {
      drop.push({ entry, reason: 'duplicate' })
      continue
    }
    if (key) seen.add(key)
    deduped.push(entry)
  }

  const current = Number(now) || 0
  const live = []
  for (const entry of deduped) {
    if (current && !isPinned(entry, pinTag)) {
      const time = Date.parse(entry?.date ?? '')
      // 日期缺失或不可解析视为不过期，避免误删手写条目。
      if (Number.isFinite(time) && (current - time) / DAY_MS > retentionDays) {
        drop.push({ entry, reason: 'expired' })
        continue
      }
    }
    live.push(entry)
  }

  const chars = live.reduce((total, entry) => total + memoryLine(entry).length + 1, 0)
  if (live.length <= maxEntries && chars <= maxChars) {
    return { keep: live, drop, archive: coldOf(drop), changed: drop.length > 0 }
  }

  // pin 优先 → 日期新优先 → 原顺序。
  const ordered = live
    .map((entry, position) => ({ entry, position }))
    .sort((left, right) => {
      const pinOrder = Number(isPinned(right.entry, pinTag)) - Number(isPinned(left.entry, pinTag))
      if (pinOrder !== 0) return pinOrder
      const leftDate = dateValue(left.entry)
      const rightDate = dateValue(right.entry)
      if (leftDate !== rightDate) return rightDate > leftDate ? 1 : -1
      return left.position - right.position
    })

  const pins = ordered.filter(item => isPinned(item.entry, pinTag))
  const rest = ordered.filter(item => !isPinned(item.entry, pinTag))
  // 带 #pin 的条目永不丢弃：pin 数超上限时允许 keep 超过 maxEntries。
  const keep = pins.map(item => item.entry)
  let keptChars = keep.reduce((total, entry) => total + memoryLine(entry).length + 1, 0)
  for (const item of rest) {
    const cost = memoryLine(item.entry).length + 1
    if (keep.length >= maxEntries || keptChars + cost > maxChars) {
      drop.push({ entry: item.entry, reason: 'over-cap' })
      continue
    }
    keep.push(item.entry)
    keptChars += cost
  }

  return { keep, drop, archive: coldOf(drop), changed: drop.length > 0 }
}

// 过期与超上限的条目带信息，压缩时应该挪进冷层而不是删掉；重复条目没有新信息，直接丢。
function coldOf(drop) {
  return drop.filter(item => item.reason !== 'duplicate').map(item => item.entry)
}

// 冷层合并：追加新归档、按语义去重，超限时保留日期最新的。
// 冷层不设过期——它存在的意义就是让"被挤出热层的记忆"仍然能被检索到。
export function mergeColdEntries(existing = [], incoming = [], { maxEntries = 1000 } = {}) {
  const merged = []
  const seen = new Set()
  for (const entry of [...existing, ...incoming]) {
    const text = entry?.text ?? ''
    if (!text.trim()) continue
    const key = normalizeMemoryKey(text)
    if (key) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    merged.push({ date: entry?.date ?? '', text, tags: entry?.tags ?? tagsOf(text) })
  }
  if (merged.length <= maxEntries) return { entries: merged, dropped: 0 }

  const ordered = merged
    .map((entry, position) => ({ entry, position }))
    .sort((left, right) => {
      const leftDate = dateValue(left.entry)
      const rightDate = dateValue(right.entry)
      if (leftDate !== rightDate) return rightDate > leftDate ? 1 : -1
      return left.position - right.position
    })
  return { entries: ordered.slice(0, maxEntries).map(item => item.entry), dropped: merged.length - maxEntries }
}

export function needsCompaction(fileText, entries, { maxEntries = 200, maxChars = 20000 } = {}) {
  const list = entries ?? []
  if (list.length > maxEntries) return true
  if (String(fileText ?? '').length > maxChars) return true
  const seen = new Set()
  for (const entry of list) {
    const key = normalizeMemoryKey(entry?.text ?? '')
    if (!key) continue
    if (seen.has(key)) return true
    seen.add(key)
  }
  return false
}

const CN_DIRECTIVE = /^\s*(?:请帮我|请|帮我)?\s*(?:记住|记一下|记下|记着)(?=[\s:：,，])/
const EN_DIRECTIVE = /^\s*(?:please\s+)?(?:keep\s+in\s+mind|remember|note)(?:\s+that)?(?=[\s:：,，])/i
const LEADING_SEPARATORS = /^[\s:：,，]+/

function stripScopePrefix(text) {
  return text
    .replace(/^(?:全局|所有项目|所有工作区|跨项目)\s*[:：,，]?\s*/u, '')
    .replace(/^global\b\s*[:：,，]?\s*/i, '')
    .trim()
}

export function extractMemoryDirective(prompt) {
  const raw = String(prompt ?? '')
  if (!raw.trim() || /[\r\n]/.test(raw)) return null
  const match = raw.match(CN_DIRECTIVE) ?? raw.match(EN_DIRECTIVE)
  if (!match) return null

  const isGlobal = SCOPE_WORDS.test(raw) || GLOBAL_WORD.test(raw)
  let text = raw.slice(match[0].length).replace(LEADING_SEPARATORS, '').trim()
  if (isGlobal) text = stripScopePrefix(text)
  if (!text) return null
  return { text, scope: isGlobal ? 'global' : 'project' }
}
