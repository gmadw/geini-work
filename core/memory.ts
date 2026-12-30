// 平台无关的记忆内核：解析、序列化、双作用域合并、压缩计划与显式指令抽取。
// 不读文件、不取当前时间：日期和 now 一律由宿主注入，Web 与安卓外壳可以直接复用。

import { isEntryInvalid, normalizeMemoryKey } from './insights/memory-rank.ts'

export { isEntryInvalid }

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

const META_SUFFIX = /\s*<!--\s*geini-meta\s+(\{[\s\S]*?\})\s*-->\s*$/

// 元数据以行尾 HTML 注释追加：旧版 parseMemory 仍能把整行当文本读走，新版本解析出字段后
// 在展示与词法分析里只看到干净的正文。字段非法时按"没有元数据"处理，不能吞掉记忆正文。
// 扩展字段（validFrom / recordedAt / expiredAt / source / sourceRef / trust / supersedes）与未知字段都原样保留，
// 防止新版写入的元数据在旧解析器/压缩重写一圈后丢失。
const META_STRING_FIELDS = ['invalidAt', 'supersededBy', 'validFrom', 'recordedAt', 'expiredAt', 'source', 'sourceRef', 'trust']
const META_STRING_ALIASES = {
  invalid_at: 'invalidAt',
  superseded_by: 'supersededBy',
  valid_from: 'validFrom',
  recorded_at: 'recordedAt',
  expired_at: 'expiredAt',
  source_ref: 'sourceRef',
}
const META_KNOWN_RAW_KEYS = new Set([
  'importance', 'invalidAt', 'invalid_at', 'supersededBy', 'superseded_by',
  'validFrom', 'valid_from', 'recordedAt', 'recorded_at', 'expiredAt', 'expired_at',
  'source', 'sourceRef', 'source_ref', 'trust', 'supersedes',
])

function normalizeSupersedes(value) {
  if (typeof value === 'string' && value.trim()) return [value.trim()]
  if (!Array.isArray(value)) return null
  const list = value.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 20)
  return list.length ? list : null
}

function parseMetaSuffix(body) {
  const match = body.match(META_SUFFIX)
  if (!match) return { text: body, meta: null }
  let raw
  try {
    raw = JSON.parse(match[1])
  } catch {
    return { text: body, meta: null }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { text: body, meta: null }
  const meta: any = {}
  const importance = Number(raw.importance)
  if (Number.isFinite(importance) && importance >= 1 && importance <= 5) meta.importance = importance
  for (const field of META_STRING_FIELDS) {
    const alias = Object.keys(META_STRING_ALIASES).find(key => META_STRING_ALIASES[key] === field)
    const value = raw[field] ?? (alias ? raw[alias] : undefined)
    if (typeof value === 'string' && value.trim()) meta[field] = value.trim()
  }
  const supersedes = normalizeSupersedes(raw.supersedes)
  if (supersedes) meta.supersedes = supersedes
  const extra = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!META_KNOWN_RAW_KEYS.has(key)) extra[key] = value
  }
  if (Object.keys(extra).length) meta.metaExtra = extra
  if (Object.keys(meta).length === 0) return { text: body, meta: null }
  const text = body.slice(0, match.index).trimEnd()
  return { text, meta }
}

function metaSuffix(entry) {
  const importance = Number(entry?.importance)
  const meta: any = {}
  if (Number.isFinite(importance) && importance >= 1 && importance <= 5) meta.importance = importance
  for (const field of META_STRING_FIELDS) {
    const alias = Object.keys(META_STRING_ALIASES).find(key => META_STRING_ALIASES[key] === field)
    const value = entry?.[field] ?? (alias ? entry?.[alias] : undefined)
    if (typeof value === 'string' && value.trim()) meta[field] = value.trim()
  }
  const supersedes = normalizeSupersedes(entry?.supersedes)
  if (supersedes) meta.supersedes = supersedes
  // 调用方把未知元数据直接放在 entry 顶层时也原样写入（内部字段不落盘）。
  const INTERNAL_ENTRY_KEYS = new Set(['date', 'text', 'tags', 'scope', 'lineIndex', 'refs', 'metaExtra'])
  if (entry && typeof entry === 'object') {
    for (const [key, value] of Object.entries(entry)) {
      if (META_KNOWN_RAW_KEYS.has(key) || INTERNAL_ENTRY_KEYS.has(key)) continue
      if (value === undefined) continue
      meta[key] = value
    }
  }
  if (entry?.metaExtra && typeof entry.metaExtra === 'object' && !Array.isArray(entry.metaExtra)) {
    for (const [key, value] of Object.entries(entry.metaExtra)) {
      if (!META_KNOWN_RAW_KEYS.has(key)) meta[key] = value
    }
  }
  if (Object.keys(meta).length === 0) return ''
  const json = JSON.stringify(meta).replace(/-->/g, '--\\u003e')
  return ` <!-- geini-meta ${json} -->`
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
    const { text: clean, meta } = parseMetaSuffix(body)
    if (!clean) continue
    entries.push({ date: match[1] ?? '', text: clean, tags: tagsOf(clean), lineIndex, ...(meta ?? {}) })
  }
  return { lines, entries }
}

// 有效条目：失效标记落盘后仍留在文件里（历史血缘），但冲突检测、注入与列表只认有效条目。
export function activeEntries(entries, now = Date.now()) {
  return (entries ?? []).filter(entry => !isEntryInvalid(entry, now))
}

// 过去为真：被作废的条目连同 invalidAt / supersededBy 一起留下，按作废时间倒序（无时间的排最后）。
export function invalidatedEntries(entries) {
  return (entries ?? [])
    .filter(entry => {
      const supersededBy = entry?.supersededBy ?? entry?.superseded_by
      const invalidAt = entry?.invalidAt ?? entry?.invalid_at
      return (typeof supersededBy === 'string' && supersededBy.trim() !== '') ||
        (typeof invalidAt === 'string' && invalidAt.trim() !== '')
    })
    .sort((left, right) => String(right?.invalidAt ?? '').localeCompare(String(left?.invalidAt ?? '')))
}

// 写侧血缘：裁决作废不删行，只给原条目补上失效元数据（invalidAt 必写，supersededBy 有取代者时才写）。
// expiredAt（系统发生作废的时刻）只在显式传入时写入，旧单时间调用保持逐字节兼容。
export function invalidateMemoryEntry(entry, { supersededBy = '', invalidAt = '', expiredAt = '' }: any = {}) {
  const next: any = { ...entry }
  const stamp = String(invalidAt ?? '').trim()
  const by = String(supersededBy ?? '').trim()
  const expired = String(expiredAt ?? '').trim()
  if (stamp) next.invalidAt = stamp
  if (by) next.supersededBy = by
  if (expired) next.expiredAt = expired
  return next
}

export function renderMemoryEntryLine(entry, { fallbackDate = '' }: any = {}) {
  const date = entry.date || fallbackDate
  const line = `${entry.text}${metaSuffix(entry)}`
  return date ? `- [${date}] ${line}` : `- ${line}`
}

// fallbackDate 由调用方注入（src 层传 today()），core 自己不取当前时间。
export function serializeMemoryEntries(entries, { fallbackDate = '' }: any = {}) {
  const lines = entries.map(entry => renderMemoryEntryLine(entry, { fallbackDate }))
  return `# Memory\n\n${lines.join('\n')}${lines.length ? '\n' : ''}`
}

export function mergeScopedMemory({ project = [], global = [] }: any = {}) {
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
export function mergeColdEntries(existing = [], incoming = [], { maxEntries = 1000 }: any = {}) {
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
    const next: any = { date: entry?.date ?? '', text, tags: entry?.tags ?? tagsOf(text) }
    for (const field of ['importance', ...META_STRING_FIELDS]) {
      const value = entry?.[field]
      if (field === 'importance') {
        if (Number.isFinite(Number(value)) && Number(value) >= 1 && Number(value) <= 5) next.importance = Number(value)
      } else if (typeof value === 'string' && value.trim()) next[field] = value.trim()
    }
    const supersedes = normalizeSupersedes(entry?.supersedes)
    if (supersedes) next.supersedes = supersedes
    if (entry?.metaExtra && typeof entry.metaExtra === 'object' && !Array.isArray(entry.metaExtra)) next.metaExtra = { ...entry.metaExtra }
    merged.push(next)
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

export function needsCompaction(fileText, entries, { maxEntries = 200, maxChars = 20000 }: any = {}) {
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

// 双时间轴查询（纯函数）：business 按 validFrom..invalidAt（事实业务有效区间），
// system 按 recordedAt..expiredAt（系统何时记下、何时标作废）。缺省字段视为不设边界。
export function memoryEntriesAt(entries, { at, axis = 'business', now = Date.now() }: any = {}) {
  const atMs = Date.parse(String(at ?? ''))
  if (!Number.isFinite(atMs)) throw new Error(`--at 需要合法的 ISO 时间（收到 "${at ?? ''}"）`)
  const wantSystem = axis === 'system' || axis === 'recorded'
  return (entries ?? []).filter(entry => {
    if (wantSystem) {
      const recorded = Date.parse(String(entry.recordedAt ?? entry.recorded_at ?? ''))
      const expired = Date.parse(String(entry.expiredAt ?? entry.expired_at ?? ''))
      if (Number.isFinite(recorded) && atMs < recorded) return false
      if (Number.isFinite(expired) && atMs >= expired) return false
      const fallbackDate = Date.parse(`${entry.date}T00:00:00.000Z`)
      if (!Number.isFinite(recorded) && Number.isFinite(fallbackDate) && atMs < fallbackDate) return false
      return true
    }
    const validFrom = Date.parse(String(entry.validFrom ?? entry.valid_from ?? ''))
    const invalidAt = Date.parse(String(entry.invalidAt ?? entry.invalid_at ?? ''))
    if (Number.isFinite(validFrom) && atMs < validFrom) return false
    if (Number.isFinite(invalidAt) && atMs >= invalidAt) return false
    void now
    return true
  })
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
