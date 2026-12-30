// 记忆写入侧的共享冲突判定（纯函数，不读文件、不取时钟）：
// `Memory add`、CLI `memory add`、自动记忆钩子与候选队列 review 共用同一套重复/墓碑判定谓词，
// 调用方负责在跨进程事务临界区内把最新读到的条目传进来，消除“锁外检查、锁内追加”的 TOCTOU。

import { isEntryInvalid } from '../memory.ts'
import { validateMemoryText } from './guards.ts'
import { normalizeMemoryKey } from './memory-rank.ts'
import { findTombstone } from './tombstone.ts'

export function findActiveDuplicate(entries, text, now = Date.now()) {
  const key = normalizeMemoryKey(text)
  if (!key) return null
  const list = Array.isArray(entries) ? entries : []
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i]
    if (!isEntryInvalid(entry, now) && normalizeMemoryKey(entry.text) === key) {
      return { index: i + 1, entry }
    }
  }
  return null
}

export function resolveMemoryScope(scope, { allowed = ['project', 'global'] } = {}) {
  const normalized = String(scope ?? 'project').trim().toLowerCase()
  if (!allowed.includes(normalized)) {
    throw new Error(`scope "${scope}" 不支持：add/list/remove 只接受 ${allowed.join(' 或 ')}`)
  }
  return normalized
}

// 返回结构化判定结果，文案由各调用面（工具/钩子/CLI）按既有格式拼装，保持各自用户可见口径不变。
export function evaluateMemoryAddCandidate({
  text,
  projectEntries = [],
  globalEntries = [],
  tombstones = [],
  scope = 'project',
  now = Date.now(),
  checkForgotten = true,
  checkDuplicate = true,
}: any = {}) {
  const resolvedScope = resolveMemoryScope(scope)
  const check = validateMemoryText(text)
  if (!check.ok) return { ok: false, kind: 'invalid', check, scope: resolvedScope }

  const tombstone = checkForgotten ? findTombstone(check.text, tombstones) : null
  if (tombstone) {
    return { ok: false, kind: 'forgotten', text: check.text, scope: resolvedScope, tombstone }
  }
  if (!checkDuplicate) {
    return { ok: true, kind: 'ok', text: check.text, scope: resolvedScope }
  }

  const otherScope = resolvedScope === 'global' ? 'project' : 'global'
  const targetEntries = resolvedScope === 'global' ? globalEntries : projectEntries
  const otherEntries = resolvedScope === 'global' ? projectEntries : globalEntries
  const localDup = findActiveDuplicate(targetEntries, check.text, now)
  if (localDup) {
    return { ok: false, kind: 'duplicate', text: check.text, scope: resolvedScope, duplicateScope: resolvedScope, index: localDup.index }
  }
  const crossDup = findActiveDuplicate(otherEntries, check.text, now)
  if (crossDup) {
    return { ok: false, kind: 'duplicate', text: check.text, scope: resolvedScope, duplicateScope: otherScope, index: crossDup.index }
  }
  return { ok: true, kind: 'ok', text: check.text, scope: resolvedScope }
}
