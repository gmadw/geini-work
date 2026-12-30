// 技能候选的纯模型：草稿先排队，人工 accept 时才允许落进 skills/，并且 accept 前还要过 skill-review。
// 拒绝过的候选要等证据翻倍（改进候选的使用次数）才重新入队，否则同一份草稿会反复来问。

export const SKILL_CANDIDATES_VERSION = 1

export function emptySkillCandidates() {
  return { version: SKILL_CANDIDATES_VERSION, updatedAt: '', candidates: [], rejected: [] }
}

function normalizeEvidence(raw) {
  const evidence = raw && typeof raw === 'object' ? raw : {}
  const strings = value => (Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, 5) : [])
  return {
    occurrences: Number(evidence.occurrences) || 0,
    sessions: strings(evidence.sessions),
    turns: strings(evidence.turns),
    rounds: Number(evidence.rounds) || 0,
    calls: Number(evidence.calls) || 0,
    uses: Number(evidence.uses) || 0,
    failed: Number(evidence.failed) || 0,
    firstTs: typeof evidence.firstTs === 'string' ? evidence.firstTs : '',
    lastTs: typeof evidence.lastTs === 'string' ? evidence.lastTs : '',
  }
}

function normalizeSkillCandidate(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.name !== 'string' || !raw.name || typeof raw.body !== 'string' || !raw.body) return null
  return {
    id: raw.id,
    kind: raw.kind === 'improve' ? 'improve' : 'new',
    name: raw.name,
    title: typeof raw.title === 'string' ? raw.title : raw.name,
    description: typeof raw.description === 'string' ? raw.description : '',
    body: raw.body,
    evidence: normalizeEvidence(raw.evidence),
    status: raw.status === 'accepted' || raw.status === 'rejected' ? raw.status : 'pending',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    decidedAt: typeof raw.decidedAt === 'string' ? raw.decidedAt : null,
    note: typeof raw.note === 'string' ? raw.note : '',
    installedFile: typeof raw.installedFile === 'string' ? raw.installedFile : null,
    baseSha256: typeof raw.baseSha256 === 'string' && raw.baseSha256 ? raw.baseSha256 : null,
    proposedSha256: typeof raw.proposedSha256 === 'string' && raw.proposedSha256 ? raw.proposedSha256 : null,
    installedSha256: typeof raw.installedSha256 === 'string' && raw.installedSha256 ? raw.installedSha256 : null,
    patch: raw.patch && typeof raw.patch === 'object' && !Array.isArray(raw.patch) ? raw.patch : null,
    ...(raw.evalReplay && typeof raw.evalReplay === 'object' ? { evalReplay: raw.evalReplay } : {}),
  }
}

export function parseSkillCandidates(text) {
  const state = emptySkillCandidates()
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
    const candidate = normalizeSkillCandidate(raw)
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

export function serializeSkillCandidates(state) {
  const value = state ?? emptySkillCandidates()
  return `${JSON.stringify(
    {
      version: SKILL_CANDIDATES_VERSION,
      updatedAt: value.updatedAt ?? '',
      candidates: value.candidates ?? [],
      rejected: value.rejected ?? [],
    },
    null,
    2,
  )}\n`
}

export function pendingSkillCandidates(state) {
  return (state?.candidates ?? []).filter(item => item.status === 'pending')
}

// 拒绝过的 id：出现次数没翻倍前不再打扰；新建草稿 occurrences 恒为 1，所以拒绝一次就不再提。
export function isSkillSuppressed(state, candidate, { reopenFactor = 2 }: any = {}) {
  const record = (state?.rejected ?? []).find(item => item.id === candidate?.id)
  if (!record) return false
  const occurrences = Number(candidate?.evidence?.occurrences) || 0
  return occurrences < Math.max(1, record.occurrences) * reopenFactor
}

function sameCandidate(left, right) {
  return (
    left.body === right.body &&
    left.description === right.description &&
    left.title === right.title &&
    left.evidence.occurrences === right.evidence.occurrences &&
    left.evidence.uses === right.evidence.uses &&
    left.evidence.failed === right.evidence.failed &&
    left.evidence.rounds === right.evidence.rounds &&
    left.evidence.calls === right.evidence.calls
  )
}

export function mergeSkillCandidates(state, incoming, { now = 0 }: any = {}) {
  const next = {
    version: SKILL_CANDIDATES_VERSION,
    updatedAt: state?.updatedAt ?? '',
    candidates: [...(state?.candidates ?? [])],
    rejected: [...(state?.rejected ?? [])],
  }
  const stamp = now > 0 ? new Date(now).toISOString() : ''
  let added = 0
  let updated = 0
  let suppressed = 0

  for (const draft of incoming ?? []) {
    const candidate = normalizeSkillCandidate(draft)
    if (!candidate) continue
    if (isSkillSuppressed(next, candidate)) {
      suppressed += 1
      continue
    }
    const existing = next.candidates.find(item => item.id === candidate.id)
    if (!existing) {
      next.candidates.push({ ...candidate, status: 'pending', createdAt: stamp, decidedAt: null, note: '', installedFile: null })
      added += 1
      continue
    }
    // 已经 accept 的不再被重新蒸馏覆盖：人的决定优先。
    if (existing.status === 'accepted') continue
    if (existing.status === 'rejected') {
      // 被拒绝后证据翻倍（isSkillSuppressed 已放行）：重新入队，并用新草稿替换旧内容。
      next.candidates[next.candidates.indexOf(existing)] = {
        ...candidate,
        status: 'pending',
        createdAt: stamp,
        decidedAt: null,
        note: '',
        installedFile: null,
      }
      next.rejected = next.rejected.filter(item => item.id !== candidate.id)
      added += 1
      continue
    }
    if (sameCandidate(existing, candidate)) continue
    existing.name = candidate.name
    existing.title = candidate.title
    existing.description = candidate.description
    existing.body = candidate.body
    existing.evidence = candidate.evidence
    existing.baseSha256 = candidate.baseSha256
    existing.proposedSha256 = candidate.proposedSha256
    existing.patch = candidate.patch
    updated += 1
  }

  if (added || updated) next.updatedAt = stamp
  return { state: next, added, updated, suppressed }
}

export function decideSkillCandidate(state, id, decision, { now = 0, note = '' }: any = {}) {
  const next = {
    version: SKILL_CANDIDATES_VERSION,
    updatedAt: state?.updatedAt ?? '',
    candidates: [...(state?.candidates ?? [])],
    rejected: [...(state?.rejected ?? [])],
  }
  const candidate = next.candidates.find(item => item.id === id)
  if (!candidate) {
    throw new Error(`技能候选 "${id}" 不存在：先运行 geini skill review 看当前待审清单`)
  }
  const stamp = now > 0 ? new Date(now).toISOString() : ''
  next.updatedAt = stamp

  if (decision === 'accept') {
    candidate.status = 'accepted'
    candidate.decidedAt = stamp
    candidate.note = note
    next.rejected = next.rejected.filter(item => item.id !== id)
  } else if (decision === 'reject') {
    candidate.status = 'rejected'
    candidate.decidedAt = stamp
    candidate.note = note
    next.rejected = [
      ...next.rejected.filter(item => item.id !== id),
      { id, at: stamp, occurrences: candidate.evidence.occurrences, note },
    ]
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