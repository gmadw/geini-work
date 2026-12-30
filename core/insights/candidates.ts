// 候选队列的纯模型：蒸馏出的经验先排队，人工 accept 之后才允许写进 memory.md。
// 拒绝过的候选要等证据翻倍才重新入队，否则同一个噪声会反复来问。

import { normalizeMemoryKey } from './memory-rank.ts'

export const CANDIDATES_VERSION = 1

export function emptyCandidates() {
  return { version: CANDIDATES_VERSION, updatedAt: '', candidates: [], rejected: [] }
}

function normalizeCandidate(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  const evidence = raw.evidence && typeof raw.evidence === 'object' ? raw.evidence : {}
  return {
    id: raw.id,
    kind: raw.kind === 'memory' ? 'memory' : 'lesson',
    rule: typeof raw.rule === 'string' ? raw.rule : '',
    metric: typeof raw.metric === 'string' ? raw.metric : '',
    evidence: {
      occurrences: Number(evidence.occurrences) || 0,
      sessionCount: Number(evidence.sessionCount) || 0,
      sessions: Array.isArray(evidence.sessions) ? evidence.sessions.filter(item => typeof item === 'string').slice(0, 5) : [],
      days: Array.isArray(evidence.days) ? evidence.days.filter(item => typeof item === 'string').slice(0, 5) : [],
      firstTs: typeof evidence.firstTs === 'string' ? evidence.firstTs : '',
      lastTs: typeof evidence.lastTs === 'string' ? evidence.lastTs : '',
    },
    confidence: Number(raw.confidence) || 0,
    status: raw.status === 'accepted' || raw.status === 'rejected' ? raw.status : 'pending',
    // 乐观锁版本号：新建为 1，内容/状态每次真实变化 +1；旧文件无该字段按 1 处理。
    revision: Number.isInteger(Number(raw.revision)) && Number(raw.revision) > 0 ? Number(raw.revision) : 1,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    decidedAt: typeof raw.decidedAt === 'string' ? raw.decidedAt : null,
    note: typeof raw.note === 'string' ? raw.note : '',
    acceptedText: typeof raw.acceptedText === 'string' ? raw.acceptedText : null,
    conflictWith: Array.isArray(raw.conflictWith) ? raw.conflictWith.map(String).filter(Boolean).slice(0, 5) : [],
  }
}

export function parseCandidates(text) {
  const state = emptyCandidates()
  let parsed
  try {
    parsed = JSON.parse(String(text ?? ''))
  } catch {
    // 坏文件不是致命错误：队列丢了只是要重新蒸馏，不能让 review 命令崩掉。
    return state
  }
  if (!parsed || typeof parsed !== 'object') return state
  state.updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : ''
  for (const raw of Array.isArray(parsed.candidates) ? parsed.candidates : []) {
    const candidate = normalizeCandidate(raw)
    if (candidate) state.candidates.push(candidate)
  }
  for (const raw of Array.isArray(parsed.rejected) ? parsed.rejected : []) {
    if (!raw || typeof raw.id !== 'string') continue
    state.rejected.push({
      id: raw.id,
      at: typeof raw.at === 'string' ? raw.at : '',
      occurrences: Number(raw.occurrences) || 0,
      note: typeof raw.note === 'string' ? raw.note : '',
    })
  }
  return state
}

export function serializeCandidates(state) {
  const value = state ?? emptyCandidates()
  return `${JSON.stringify(
    {
      version: CANDIDATES_VERSION,
      updatedAt: value.updatedAt ?? '',
      candidates: value.candidates ?? [],
      rejected: value.rejected ?? [],
    },
    null,
    2,
  )}\n`
}

export function pendingCandidates(state) {
  return (state?.candidates ?? []).filter(item => item.status === 'pending')
}

export function candidateMemoryText(candidate) {
  // 镜像候选的 rule 本身就是热层里的原文：再补标签会把它改写成另一条记忆。
  if (candidate?.kind === 'memory') return candidate.rule
  return `${candidate.rule} #lesson #${candidate.id}`
}

// FNV-1a：镜像 id 必须由内容决定，同一条记忆两次入队不能得到两个 id。
function stableHash(rule) {
  let hash = 2166136261
  for (const char of normalizeMemoryKey(rule)) {
    hash ^= char.codePointAt(0)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36)
}

function mirrorId(rule) {
  return `mem-${stableHash(rule)}`
}

// 非用户显式指令遇到极性冲突时不直接写热层，而是把新条连同冲突对送进候选队列等人工裁决。
// 使用 kind='memory' 保证候选正文原样落盘（不会像 lesson 那样追加 #lesson 标签）。
export function enqueueConflictCandidate(state, text, { now = 0, conflicts = [] }: any = {}) {
  const rule = String(text ?? '').trim()
  const next = {
    version: CANDIDATES_VERSION,
    updatedAt: state?.updatedAt ?? '',
    candidates: (state?.candidates ?? []).map(item => ({ ...item, evidence: { ...item.evidence } })),
    rejected: [...(state?.rejected ?? [])],
  }
  if (!rule) return { state: next, id: '', added: false }
  const id = `conflict-${stableHash(rule)}`
  const stamp = now > 0 ? new Date(now).toISOString() : ''
  const conflictWith = (conflicts ?? []).map(item => String(item?.text ?? item ?? '').trim()).filter(Boolean).slice(0, 5)
  const existing = next.candidates.find(item => item.id === id)
  if (existing) {
    if (existing.status === 'pending') {
      existing.conflictWith = [...new Set([...(existing.conflictWith ?? []), ...conflictWith])].slice(0, 5)
      existing.revision = (Number.isInteger(existing.revision) ? existing.revision : 1) + 1
      next.updatedAt = stamp
    }
    return { state: next, id, added: false }
  }
  next.candidates.push({
    id,
    kind: 'memory',
    rule,
    metric: 'conflict',
    evidence: { occurrences: 0, sessionCount: 0, sessions: [], days: [], firstTs: '', lastTs: '' },
    confidence: 0,
    status: 'pending',
    revision: 1,
    createdAt: stamp,
    decidedAt: null,
    note: conflictWith.length ? `与现有记忆冲突：${conflictWith.join('；').slice(0, 200)}` : '',
    acceptedText: null,
    conflictWith,
  })
  next.updatedAt = stamp
  return { state: next, id, added: true }
}

// 冲突的另一方已经在热层里：把它镜像成待审候选，人拒绝它就等于裁决"旧的那条作废"。
export function enqueueMemoryMirrors(state, entries, { now = 0 }: any = {}) {
  const next = {
    version: CANDIDATES_VERSION,
    updatedAt: state?.updatedAt ?? '',
    candidates: [...(state?.candidates ?? [])],
    rejected: [...(state?.rejected ?? [])],
  }
  const stamp = now > 0 ? new Date(now).toISOString() : ''
  const added = []
  for (const entry of entries ?? []) {
    const rule = String(entry?.text ?? '').trim()
    if (!rule) continue
    const id = mirrorId(rule)
    if (next.candidates.some(item => item.id === id)) continue
    next.candidates.push({
      id,
      kind: 'memory',
      rule,
      metric: 'conflict',
      evidence: { occurrences: 0, sessionCount: 0, sessions: [], days: [], firstTs: '', lastTs: '' },
      confidence: 0,
      status: 'pending',
      revision: 1,
      createdAt: stamp,
      decidedAt: null,
      note: '',
      acceptedText: null,
    })
    added.push(id)
  }
  if (added.length) next.updatedAt = stamp
  return { state: next, added }
}

export function isSuppressed(state, lesson, { reopenFactor = 2 }: any = {}) {
  const record = (state?.rejected ?? []).find(item => item.id === lesson.id)
  if (!record) return false
  const occurrences = Number(lesson?.evidence?.occurrences) || 0
  return occurrences < record.occurrences * reopenFactor
}

function sameEvidence(left, right) {
  return (
    left.occurrences === right.occurrences &&
    left.sessionCount === right.sessionCount &&
    left.firstTs === right.firstTs &&
    left.lastTs === right.lastTs
  )
}

export function mergeCandidates(state, lessons, { now = 0 }: any = {}) {
  const next = {
    version: CANDIDATES_VERSION,
    updatedAt: state?.updatedAt ?? '',
    // 不可变更新：不原地改旧状态里的候选对象，保证旧快照的 revision 不会随新状态变化而漂移。
    candidates: (state?.candidates ?? []).map(item => ({ ...item, evidence: { ...item.evidence } })),
    rejected: [...(state?.rejected ?? [])],
  }
  const stamp = now > 0 ? new Date(now).toISOString() : ''
  let added = 0
  let updated = 0
  let suppressed = 0

  for (const lesson of lessons) {
    if (isSuppressed(next, lesson)) {
      suppressed += 1
      continue
    }
    const index = next.candidates.findIndex(item => item.id === lesson.id)
    const existing = index >= 0 ? next.candidates[index] : null
    const evidence = {
      occurrences: lesson.evidence.occurrences,
      sessionCount: lesson.evidence.sessionCount,
      sessions: lesson.evidence.sessions,
      days: lesson.evidence.days,
      firstTs: lesson.evidence.firstTs,
      lastTs: lesson.evidence.lastTs,
    }
    if (!existing) {
      next.candidates.push({
        id: lesson.id,
        kind: 'lesson',
        rule: lesson.rule,
        metric: lesson.metric,
        evidence,
        confidence: lesson.confidence,
        status: 'pending',
        revision: 1,
        createdAt: stamp,
        decidedAt: null,
        note: '',
        acceptedText: null,
      })
      added += 1
      continue
    }
    if (existing.status !== 'pending') continue
    if (existing.rule === lesson.rule && existing.confidence === lesson.confidence && sameEvidence(existing.evidence, evidence)) {
      continue
    }
    next.candidates[index] = {
      ...existing,
      rule: lesson.rule,
      metric: lesson.metric,
      evidence,
      confidence: lesson.confidence,
      revision: (Number.isInteger(existing.revision) ? existing.revision : 1) + 1,
    }
    updated += 1
  }

  if (added || updated) next.updatedAt = stamp
  return { state: next, added, updated, suppressed }
}

export function decideCandidate(state, id, decision, { now = 0, note = '' }: any = {}) {
  const next = {
    version: CANDIDATES_VERSION,
    updatedAt: state?.updatedAt ?? '',
    candidates: (state?.candidates ?? []).map(item => ({ ...item, evidence: { ...item.evidence } })),
    rejected: [...(state?.rejected ?? [])],
  }
  const index = next.candidates.findIndex(item => item.id === id)
  if (index < 0) {
    throw new Error(`候选 "${id}" 不存在：先运行 geini memory review 看当前待审清单`)
  }
  const candidate = next.candidates[index]
  const stamp = now > 0 ? new Date(now).toISOString() : ''
  next.updatedAt = stamp
  candidate.revision = (Number.isInteger(candidate.revision) ? candidate.revision : 1) + 1

  if (decision === 'accept') {
    candidate.status = 'accepted'
    candidate.decidedAt = stamp
    candidate.note = note
    candidate.acceptedText = candidateMemoryText(candidate)
    next.rejected = next.rejected.filter(item => item.id !== id)
  } else if (decision === 'reject') {
    candidate.status = 'rejected'
    candidate.decidedAt = stamp
    candidate.note = note
    next.rejected = [...next.rejected.filter(item => item.id !== id), { id, at: stamp, occurrences: candidate.evidence.occurrences, note }]
  } else if (decision === 'reopen') {
    candidate.status = 'pending'
    candidate.decidedAt = null
    candidate.note = note
    next.rejected = next.rejected.filter(item => item.id !== id)
  } else {
    throw new Error(`未知决定 "${decision}"（只支持 accept、reject、reopen）`)
  }

  return next
}
