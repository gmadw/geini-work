// 记忆冲突检测：纯确定性，没有嵌入也没有模型调用。
// 只抓"同一主题、极性相反"这一类——能抓到的冲突进候选队列由人裁决，
// 抓不到的照常写入；宁可漏判，也不要用启发式替人删记忆。

import { normalizeMemoryKey, tokenize } from './memory-rank.ts'

const CN_NEGATION = /(?:不要|禁止|不用|无需|切勿|不得|不能|不许|不再|别)/
const EN_NEGATION = /\b(?:never|not|don'?t|do not|avoid|no longer|must not|should ?not|shouldn'?t|cannot|can'?t)\b/i

export const CONFLICT_DEFAULTS = { minOverlap: 0.7 }

export function polarity(text) {
  const value = String(text ?? '')
  return CN_NEGATION.test(value) || EN_NEGATION.test(value) ? 'negated' : 'affirmative'
}

// 主题相似度按较小一侧归一：短句被长句包含也算同一主题，
// 否则"不要用 npm"和"用 npm"这种最典型的冲突会被长度差稀释掉。
export function subjectOverlap(left, right) {
  const a = tokenize(left)
  const b = tokenize(right)
  if (a.size === 0 || b.size === 0) return { overlap: 0, shared: 0 }
  let shared = 0
  for (const token of a) {
    if (b.has(token)) shared += 1
  }
  return { overlap: shared / Math.min(a.size, b.size), shared }
}

export function findConflictingEntries(
  text,
  entries,
  { minOverlap = CONFLICT_DEFAULTS.minOverlap } = {},
) {
  if (!normalizeMemoryKey(text)) return []
  const mine = polarity(text)
  return (entries ?? [])
    .map(entry => ({ entry, ...subjectOverlap(text, entry?.text ?? '') }))
    .filter(item => item.overlap >= minOverlap && polarity(item.entry?.text ?? '') !== mine)
    .map(item => ({ ...item.entry, overlap: item.overlap }))
}
