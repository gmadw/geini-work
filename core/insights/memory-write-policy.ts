// 记忆写入侧的共享冲突判定（纯函数，不读文件、不取时钟）：
// `Memory add`、CLI `memory add`、自动记忆钩子与候选队列 review 共用同一套重复/墓碑判定谓词，
// 调用方负责在跨进程事务临界区内把最新读到的条目传进来，消除“锁外检查、锁内追加”的 TOCTOU。

import { isEntryInvalid } from '../memory.ts'
import { validateMemoryText } from './guards.ts'
import { normalizeMemoryKey } from './memory-rank.ts'
import { findTombstone } from './tombstone.ts'

export const MEMORY_TRUST_LEVELS = Object.freeze(['trusted-user', 'corroborated', 'unverified-external'])
export const MEMORY_SOURCE_VALUES = Object.freeze(['user', 'agent', 'web', 'mcp', 'import'])

// 写侧来源/信任归一：用户显式指令是权威来源；网页/MCP/外部资料与模型推断默认不可信（unverified-external），
// 只有用户确认或显式标 corroborated 才进入权威记忆区。
export function normalizeMemoryWriteSource(source, trust) {
  const raw = String(source ?? 'user_direct').trim().toLowerCase()
  let role = 'agent'
  let metaSource = 'agent'
  if (raw === 'user_direct' || raw === 'user' || raw === 'explicit-user' || raw === 'user-direct') {
    role = 'user_direct'; metaSource = 'user'
  } else if (raw === 'web' || raw === 'external' || raw === 'external-web') {
    role = 'external'; metaSource = 'web'
  } else if (raw === 'mcp') {
    role = 'external'; metaSource = 'mcp'
  } else if (raw === 'import') {
    role = 'import'; metaSource = 'import'
  } else if (raw === 'agent' || raw === 'model') {
    role = 'agent'; metaSource = 'agent'
  } else {
    throw new Error(`记忆来源 "${source}" 不支持：只接受 user_direct / user / agent / web / mcp / external / import`)
  }
  const requestedTrust = String(trust ?? '').trim()
  if (requestedTrust && !MEMORY_TRUST_LEVELS.includes(requestedTrust)) {
    throw new Error(`记忆信任级别 "${trust}" 不支持：只接受 ${MEMORY_TRUST_LEVELS.join(' / ')}`)
  }
  const defaultTrust = role === 'user_direct' ? 'trusted-user' : 'unverified-external'
  return { role, source: metaSource, trust: requestedTrust || defaultTrust }
}

// 只有用户显式指令（“记住/以后都…”）遇到极性冲突时允许直接取代旧条；模型推断与外部来源必须走候选裁决。
export function memoryConflictPolicy(role) {
  return role === 'user_direct' ? 'supersede' : 'queue-candidate'
}

export function buildMemoryWriteMeta({ sourceInfo, sourceRef = '', validFrom = '', supersedes = null, recordedAt = '', metaExtra = null }: any) {
  const meta: any = { source: sourceInfo.source, trust: sourceInfo.trust }
  const ref = String(sourceRef ?? '').trim().slice(0, 300)
  if (ref) meta.sourceRef = ref
  const from = String(validFrom ?? '').trim()
  if (from) {
    if (!Number.isFinite(Date.parse(from))) throw new Error(`validFrom 需要合法的 ISO 时间（收到 "${validFrom}"）`)
    meta.validFrom = from
  }
  if (recordedAt) meta.recordedAt = recordedAt
  const list = Array.isArray(supersedes) ? supersedes.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 20) : []
  if (list.length) meta.supersedes = list
  if (metaExtra && typeof metaExtra === 'object' && !Array.isArray(metaExtra)) meta.metaExtra = { ...metaExtra }
  return meta
}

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
