// 分块结论的结构化协议与 reduce。
// 自由摘要会把"两块说法不一样"压成一句听起来很确定的话，所以结论必须带证据与置信度进 reduce，
// 冲突、依赖与失败块都显式留痕，不靠模型自己合并。

import { normalizeMemoryKey } from './insights/memory-rank.ts'
import { findConflictingEntries } from './insights/memory-conflict.ts'

export const REDUCE_DEFAULTS = { minOverlap: 0.7, maxEvidence: 5, maxQuote: 200 }

const NEED_ID = /^c\d+$/

// 缺失既不是 0 也不是 1：没写置信度按"不知道"处理，不能假装它很确定或很不可信。
function clampConfidence(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0.5
  return Math.min(1, Math.max(0, number))
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

function normalizeEvidence(list, { maxEvidence = REDUCE_DEFAULTS.maxEvidence, maxQuote = REDUCE_DEFAULTS.maxQuote }: any = {}) {
  if (!Array.isArray(list)) return []
  const items = []
  for (const item of list) {
    const line = Number(item?.line)
    const quote = String(item?.quote ?? '').trim().slice(0, maxQuote)
    if (!Number.isInteger(line) || line < 1 || !quote) continue
    items.push({ line, quote })
    if (items.length >= maxEvidence) break
  }
  return items
}

function normalizeNeeds(list) {
  if (!Array.isArray(list)) return []
  const ids = []
  for (const item of list) {
    const id = String(item ?? '').trim()
    if (NEED_ID.test(id) && !ids.includes(id)) ids.push(id)
  }
  return ids
}

function extractJson(raw) {
  const candidates = [raw]
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) candidates.push(fenced[1])
  const braceStart = raw.indexOf('{')
  const braceEnd = raw.lastIndexOf('}')
  if (braceStart >= 0 && braceEnd > braceStart) candidates.push(raw.slice(braceStart, braceEnd + 1))
  const bracketStart = raw.indexOf('[')
  const bracketEnd = raw.lastIndexOf(']')
  if (bracketStart >= 0 && bracketEnd > bracketStart) candidates.push(raw.slice(bracketStart, bracketEnd + 1))
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      // 子代理常在 JSON 前后带一句话：换下一个候选形状再试。
    }
  }
  return null
}

// 解析失败不抛：坏掉的一块只算这一块失败，不能让整次 reduce 拿不到其他块的结果。
export function parseChunkReport(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { ok: false, error: '子代理没有返回内容', findings: [], notes: '' }
  const json = extractJson(raw)
  if (json === null) return { ok: false, error: '子代理没有返回可解析的 JSON', findings: [], notes: '' }
  const list = Array.isArray(json) ? json : json?.findings
  if (!Array.isArray(list)) return { ok: false, error: 'JSON 里没有 findings 数组', findings: [], notes: '' }
  const findings = []
  for (const item of list) {
    const claim = String(item?.claim ?? '').trim()
    if (!claim) continue
    findings.push({
      claim,
      confidence: clampConfidence(item?.confidence),
      evidence: normalizeEvidence(item?.evidence),
      needs: normalizeNeeds(item?.needs),
    })
  }
  return { ok: true, error: '', findings, notes: String(json?.notes ?? '').trim() }
}

export function reduceReports(reports, { chunks = [], minOverlap = REDUCE_DEFAULTS.minOverlap }: any = {}) {
  const list = Array.isArray(reports) ? reports : []
  const groups = new Map()
  for (const report of list) {
    const id = String(report?.id ?? '')
    for (const finding of report?.findings ?? []) {
      const key = normalizeMemoryKey(finding.claim)
      if (!key) continue
      const group = groups.get(key) ?? {
        key,
        claim: finding.claim,
        support: [],
        stated: [],
        evidence: [],
        needs: new Set(),
      }
      if (id && !group.support.includes(id)) group.support.push(id)
      group.stated.push(clampConfidence(finding.confidence))
      for (const item of finding.evidence ?? []) {
        const seen = `${item.line}:${item.quote}`
        if (!group.evidence.some(entry => `${entry.line}:${entry.quote}` === seen)) group.evidence.push(item)
      }
      for (const need of finding.needs ?? []) group.needs.add(need)
      groups.set(key, group)
    }
  }

  const entries = [...groups.values()]
  const conflicts = []
  const contested = new Set()
  const seenPairs = new Set()
  for (const group of entries) {
    const others = entries.filter(item => item.key !== group.key).map(item => ({ text: item.claim }))
    for (const hit of findConflictingEntries(group.claim, others, { minOverlap })) {
      const otherKey = normalizeMemoryKey(hit.text)
      const pair = [group.key, otherKey].sort().join('|')
      if (seenPairs.has(pair)) continue
      seenPairs.add(pair)
      conflicts.push({ a: group.key, b: otherKey, overlap: hit.overlap })
      contested.add(group.key)
      contested.add(otherKey)
    }
  }

  const findings = entries
    .map(group => {
      const stated = group.stated.reduce((sum, value) => sum + value, 0) / group.stated.length
      const substantiated = group.evidence.length > 0
      const isContested = contested.has(group.key)
      // 校准只做三件事：没有证据的降权，多块独立支持的加权，被冲突压住的减半。
      // 每一项都留在 factors 里，事后能解释这个分数怎么来的。
      let score = stated * (substantiated ? 1 : 0.5)
      if (group.support.length > 1) score = Math.min(1, score + 0.15 * (group.support.length - 1))
      if (isContested) score *= 0.5
      return {
        key: group.key,
        claim: group.claim,
        confidence: round3(score),
        support: group.support,
        evidence: group.evidence,
        needs: [...group.needs],
        contested: isContested,
        factors: { stated: round3(stated), substantiated, support: group.support.length, contested: isContested },
      }
    })
    .sort(
      (left, right) =>
        right.confidence - left.confidence ||
        right.support.length - left.support.length ||
        left.key.localeCompare(right.key),
    )

  const available = new Set(list.filter(report => report?.ok).map(report => String(report?.id ?? '')))
  const unresolved = []
  for (const finding of findings) {
    const missing = finding.needs.filter(id => !available.has(id))
    if (missing.length) unresolved.push({ key: finding.key, claim: finding.claim, needs: missing })
  }

  return {
    findings,
    conflicts,
    unresolved,
    coverage: {
      planned: chunks.length || list.length,
      mapped: list.length,
      ok: list.filter(report => report?.ok).map(report => String(report?.id ?? '')),
      failed: list
        .filter(report => !report?.ok)
        .map(report => ({ id: String(report?.id ?? '?'), error: String(report?.error ?? '未知错误') })),
    },
  }
}

export function renderDigest(result, { file = '', question = '', maxFindings = 40 }: any = {}) {
  const { findings = [], conflicts = [], unresolved = [], coverage = {} } = result ?? {}
  const failed = coverage.failed ?? []
  const lines = [
    `[digest] ${file}${question ? ` · 问题：${question}` : ''}`,
    `覆盖：${(coverage.ok ?? []).length}/${coverage.planned ?? 0} 块成功${failed.length ? `，${failed.length} 块失败` : ''}`,
  ]

  if (findings.length === 0) {
    lines.push('', '没有可汇总的结论。')
  } else {
    lines.push('', '## 结论（按校准后的置信度）')
    findings.slice(0, maxFindings).forEach((finding, index) => {
      const refs = finding.evidence.map(item => `L${item.line}`).join(', ')
      const flags = [
        finding.support.length === 1 ? '单一来源' : `${finding.support.length} 块支持`,
        finding.contested ? '有冲突' : '',
        refs ? `证据 ${refs}` : '无证据',
      ].filter(Boolean)
      lines.push(`${index + 1}. [${finding.confidence}] ${finding.claim}（${flags.join(' · ')}）`)
      lines.push(`   来源：${finding.support.join(', ') || '(未知)'}`)
      for (const item of finding.evidence.slice(0, 2)) lines.push(`   L${item.line}: ${item.quote}`)
    })
    if (findings.length > maxFindings) lines.push(`… 还有 ${findings.length - maxFindings} 条结论未列出`)
  }

  if (conflicts.length > 0) {
    lines.push('', '## 冲突（不要自行裁决，按证据判断）')
    for (const conflict of conflicts) {
      lines.push(`- ${conflict.a} ↔ ${conflict.b}（主题重叠 ${conflict.overlap}）`)
    }
  }

  if (unresolved.length > 0) {
    lines.push('', '## 未覆盖的依赖（这些结论需要没参与本次 map 的分块）')
    for (const item of unresolved) lines.push(`- ${item.claim} → 需要 ${item.needs.join(', ')}`)
  }

  if (failed.length > 0) {
    lines.push('', '## 失败块（这一部分内容没有被消化）')
    for (const item of failed) lines.push(`- ${item.id}：${item.error}`)
  }

  return lines.join('\n')
}
