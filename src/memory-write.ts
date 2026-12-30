// 记忆写入的事务命令层：把“锁内重读热层/冷墓碑 → 重复与遗忘检查 → 冲突策略（用户显式取代 / 非用户进候选）→
// 追加记忆 / 记 evidence / 更新候选队列”放进同一个跨进程临界区。纯判定规则在 core/insights/*。

import { evidenceLabel } from '../core/insights/memory-evidence.ts'
import { activeEntries } from '../core/memory.ts'
import {
  buildMemoryWriteMeta,
  evaluateMemoryAddCandidate,
  memoryConflictPolicy,
  normalizeMemoryWriteSource,
  resolveMemoryScope,
} from '../core/insights/memory-write-policy.ts'
import { findConflictingEntries } from '../core/insights/memory-conflict.ts'
import { enqueueConflictCandidate, enqueueMemoryMirrors } from '../core/insights/candidates.ts'
import { candidatesFile, loadCandidates, saveCandidates } from './memory-candidate-store.ts'
import { forgottenFile, loadForgotten, forgetText } from './forgotten.ts'
import { invalidateMemory } from './memory-history.ts'
import { evidenceFile, recordEvidence } from './memory-evidence.ts'
import { projectMemoryFile, globalMemoryFile, withMemoryLocks } from './memory-io.ts'
import { addMemory, loadGlobalMemory, loadProjectMemory, removeMemory, today } from './memory.ts'

export { resolveMemoryScope }

const SCOPE_LABEL = { project: '项目', global: '全局' }

export function forgottenAddMessage(tombstone) {
  return (
    `这条记忆在 ${tombstone.date || '之前'} 被删除过（${tombstone.scope === 'global' ? '全局' : '项目'}遗忘清单），` +
    '换个说法也不会写回。用户明确要求重新记住时，先用 action: "unforget" 从遗忘清单移除它。'
  )
}

export function duplicateAddMessage(duplicateScope, index, evidence = null) {
  return `已有等价记忆在${SCOPE_LABEL[duplicateScope]}第 ${index} 条${evidenceLabel(evidence)}，不需要重复写入；要改内容先 remove 再 add`
}

// 锁文件清单：两个作用域热层 + 两份遗忘清单 + 本项目 evidence 计数 + 候选队列（冲突时写候选/镜像）。
function memoryWriteLockFiles(cwd) {
  return [
    projectMemoryFile(cwd),
    globalMemoryFile(),
    forgottenFile(cwd, 'project'),
    forgottenFile(cwd, 'global'),
    evidenceFile(cwd),
    candidatesFile(cwd),
  ]
}

function conflictTargetIndex(rawEntries, conflict) {
  return rawEntries.findIndex(entry => entry.text === conflict.text && entry.date === conflict.date)
}

// 统一记忆写入口：Memory add、CLI `geini memory add`、自动记忆钩子与候选 review 全部走这里。
// - user_direct 遇到极性冲突：直接取代旧条（旧条写 invalidAt/expiredAt/supersededBy，新条写 supersedes）；
// - agent/external/import 遇到极性冲突：不写热层，把新条与冲突对送候选队列并把旧条镜像待审。
export async function applyMemoryChange(cwd, text, {
  scope = 'project',
  source = 'agent',
  sourceRef = '',
  trust = '',
  validFrom = '',
  date = today(),
  now = Date.now(),
  onDuplicate = 'throw',
  onForgotten = 'throw',
  checkDuplicate = true,
  checkForgotten = true,
  recordEvidenceOnAdd = true,
  recordEvidenceOnDuplicate = true,
  metaExtra = null,
  lockOptions,
  tx,
}: any = {}) {
  const resolvedScope = resolveMemoryScope(scope)
  const sourceInfo = normalizeMemoryWriteSource(source, trust)
  return withMemoryLocks(memoryWriteLockFiles(cwd), async innerTx => {
    // 锁内重读最新状态：拿锁之前看到的任何快照都不用于判重/查墓碑/冲突裁决。
    const [projectEntries, globalEntries, projectForgotten, globalForgotten] = await Promise.all([
      loadProjectMemory(cwd),
      loadGlobalMemory(),
      loadForgotten(cwd, 'project'),
      loadForgotten(cwd, 'global'),
    ])
    const tombstones = [
      ...projectForgotten.map(entry => ({ ...entry, scope: 'project' })),
      ...globalForgotten.map(entry => ({ ...entry, scope: 'global' })),
    ]
    const decision = evaluateMemoryAddCandidate({
      text, projectEntries, globalEntries, tombstones, scope: resolvedScope, now,
      checkForgotten, checkDuplicate,
    })

    if (decision.kind === 'invalid') {
      throw new Error(`记忆写入被拒绝（${decision.check.reason}）：${decision.check.hint}`)
    }
    if (decision.kind === 'forgotten') {
      if (onForgotten === 'throw') throw new Error(forgottenAddMessage(decision.tombstone))
      return { written: false, reason: 'forgotten', tombstone: decision.tombstone, text: decision.text, scope: decision.scope }
    }
    if (decision.kind === 'duplicate') {
      const evidence = recordEvidenceOnDuplicate
        ? await recordEvidence(cwd, decision.text, { now, tx: innerTx, ref: sourceRef || `duplicate:${sourceInfo.source}` })
        : null
      if (onDuplicate === 'throw') {
        throw new Error(duplicateAddMessage(decision.duplicateScope, decision.index, evidence))
      }
      return {
        written: false,
        reason: 'duplicate',
        duplicateScope: decision.duplicateScope,
        index: decision.index,
        evidence,
        text: decision.text,
        scope: decision.scope,
      }
    }

    const activeAll = [
      ...activeEntries(projectEntries, now).map(entry => ({ ...entry, scope: 'project' })),
      ...activeEntries(globalEntries, now).map(entry => ({ ...entry, scope: 'global' })),
    ]
    const conflicts = findConflictingEntries(decision.text, activeAll)
    const recordedAt = new Date(now).toISOString()
    if (conflicts.length > 0 && memoryConflictPolicy(sourceInfo.role) !== 'supersede') {
      const candidateState = await loadCandidates(cwd)
      const queued = enqueueConflictCandidate(candidateState, decision.text, { now, conflicts })
      const mirrored = enqueueMemoryMirrors(queued.state, conflicts, { now })
      await saveCandidates(cwd, mirrored.state, { tx: innerTx })
      return {
        written: false,
        reason: 'conflict',
        text: decision.text,
        scope: decision.scope,
        source: sourceInfo.source,
        trust: sourceInfo.trust,
        conflicts: conflicts.map(entry => ({ text: entry.text, scope: entry.scope, overlap: entry.overlap })),
        candidates: queued.added ? [queued.id] : [],
        candidateId: queued.id,
        mirrored: mirrored.added,
      }
    }

    const supersededTexts = []
    if (conflicts.length > 0) {
      for (const conflict of conflicts) {
        const rawList = conflict.scope === 'global' ? globalEntries : projectEntries
        const index = conflictTargetIndex(rawList, conflict)
        if (index < 0) continue
        await invalidateMemory(cwd, index + 1, {
          scope: conflict.scope,
          supersededBy: decision.text,
          invalidAt: recordedAt,
          expiredAt: recordedAt,
          now,
          tx: innerTx,
        })
        supersededTexts.push(conflict.text)
      }
    }

    const metadata = buildMemoryWriteMeta({
      sourceInfo,
      sourceRef,
      validFrom,
      supersedes: supersededTexts,
      recordedAt,
      metaExtra,
    })
    const writtenEntries = await addMemory(cwd, decision.text, { date, scope: decision.scope, tx: innerTx, meta: metadata })
    const evidence = recordEvidenceOnAdd
      ? await recordEvidence(cwd, decision.text, { now, tx: innerTx, ref: sourceRef || `source:${sourceInfo.source}` })
      : null
    return {
      written: true,
      scope: decision.scope,
      index: writtenEntries.length,
      text: decision.text,
      evidence,
      source: sourceInfo.source,
      trust: sourceInfo.trust,
      metadata,
      superseded: supersededTexts,
    }
  }, { tx, lockOptions })
}

// 兼容旧调用名：默认按用户显式指令写入（CLI/钩子旧语义），Memory 工具显式传 source:'agent'。
export async function commitMemoryAdd(cwd, text, options: any = {}) {
  return applyMemoryChange(cwd, text, { source: 'user_direct', ...options })
}

export async function commitMemoryRemove(cwd, index, {
  scope = 'project',
  date = today(),
  writeTombstone = true,
  friendlyIndexError = true,
  lockOptions,
}: any = {}) {
  const resolvedScope = resolveMemoryScope(scope)
  const memoryFile = resolvedScope === 'global' ? globalMemoryFile() : projectMemoryFile(cwd)
  return withMemoryLocks([memoryFile, forgottenFile(cwd, resolvedScope)], async innerTx => {
    // 序号校验也放进锁内：拿锁前读到的 entries.length 可能已被并发写入改变。
    const entries = resolvedScope === 'global' ? await loadGlobalMemory() : await loadProjectMemory(cwd)
    const position = Number(index)
    if (!Number.isInteger(position) || position < 1 || position > entries.length) {
      if (!friendlyIndexError) throw new Error(`memory index must be between 1 and ${entries.length}`)
      const other = resolvedScope === 'global' ? 'project' : 'global'
      throw new Error(
        `记忆 #${index} 不存在：${SCOPE_LABEL[resolvedScope]}组当前共 ${entries.length} 条；` +
          `如果该编号在${SCOPE_LABEL[other]}组，请加 scope: "${other}"`,
      )
    }
    const removed = await removeMemory(cwd, position, { scope: resolvedScope, tx: innerTx })
    if (writeTombstone) {
      await forgetText(cwd, removed.text, { scope: resolvedScope, date, tx: innerTx })
    }
    return { removed, index: position, scope: resolvedScope }
  }, { lockOptions })
}
