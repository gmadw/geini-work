
// 期望计数：同一条用户期望出现几次，就直接决定它该不该被当成长期偏好。
// 出现一次只是观察，出现多次才是模式；反对次数用来提示"这条可能和现状冲突"。
// 纯逻辑：键仍是 normalizeMemoryKey，计数落在旁路文件里，不改 memory.md 的行格式。

import { normalizeMemoryKey } from './memory-rank.ts'

export const EVIDENCE_VERSION = 1

export function emptyEvidence() {
  return { version: EVIDENCE_VERSION, entries: {} }
}

function normalizeEntry(raw) {
  const support = Math.max(0, Math.floor(Number(raw?.support) || 0))
  const oppose = Math.max(0, Math.floor(Number(raw?.oppose) || 0))
  return {
    support,
    oppose,
    text: String(raw?.text ?? ''),
    firstSeen: String(raw?.firstSeen ?? ''),
    lastSeen: String(raw?.lastSeen ?? ''),
  }
}

export function parseEvidence(text) {
  try {
    const parsed = JSON.parse(String(text ?? ''))
    const entries = {}
    for (const [key, value] of Object.entries(parsed?.entries ?? {})) {
      if (key) entries[key] = normalizeEntry(value)
    }
    return { version: EVIDENCE_VERSION, entries }
  } catch {
    // 计数是旁路：文件坏了就当没有计数，绝不让它影响记忆本身。
    return emptyEvidence()
  }
}

export function serializeEvidence(state) {
  return `${JSON.stringify({ version: EVIDENCE_VERSION, entries: state?.entries ?? {} }, null, 2)}\n`
}

function stamp(now) {
  return now > 0 ? new Date(now).toISOString() : ''
}

export function bumpEvidence(state, text, { now = 0, kind = 'support' }: any = {}) {
  const key = normalizeMemoryKey(text)
  if (!key) return { state: state ?? emptyEvidence(), entry: null }
  const next = { version: EVIDENCE_VERSION, entries: { ...(state?.entries ?? {}) } }
  const current = next.entries[key] ? normalizeEntry(next.entries[key]) : normalizeEntry({ text })
  const when = stamp(now)
  const entry = {
    ...current,
    text: String(text ?? current.text),
    support: kind === 'support' ? current.support + 1 : current.support,
    oppose: kind === 'oppose' ? current.oppose + 1 : current.oppose,
    firstSeen: current.firstSeen || when,
    lastSeen: when || current.lastSeen,
  }
  next.entries[key] = entry
  return { state: next, entry }
}

export function evidenceFor(state, text) {
  const key = normalizeMemoryKey(text)
  if (!key) return null
  const found = state?.entries?.[key]
  return found ? normalizeEntry(found) : null
}

// 列表用：只有被反复写下或明确被判过反对的条目才值得显示次数。
export function evidenceLabel(entry) {
  if (!entry) return ''
  if (entry.oppose > 0) return `（支持 ${entry.support} / 反对 ${entry.oppose}）`
  if (entry.support > 1) return `（已出现 ${entry.support} 次）`
  return ''
}
