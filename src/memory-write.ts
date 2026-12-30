// 记忆写入的事务命令层：把“锁内重读热层/冷墓碑 → 重复与遗忘检查 → 追加/删除记忆 → 写墓碑或 evidence”
// 放进同一个跨进程临界区（mutateMemoryTx 按全序一次拿齐涉及文件锁）。纯判定规则在 core/insights/memory-write-policy.ts。

import { evidenceLabel } from '../core/insights/memory-evidence.ts'
import { evaluateMemoryAddCandidate, resolveMemoryScope } from '../core/insights/memory-write-policy.ts'
import { forgottenFile, loadForgotten, forgetText } from './forgotten.ts'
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

// 锁文件清单：两个作用域热层 + 两份遗忘清单 + 本项目 evidence 计数（跨域去重与墓碑查询都依赖后两者新鲜一致）。
function addLockFiles(cwd) {
  return [
    projectMemoryFile(cwd),
    globalMemoryFile(),
    forgottenFile(cwd, 'project'),
    forgottenFile(cwd, 'global'),
    evidenceFile(cwd),
  ]
}

export async function commitMemoryAdd(cwd, text, {
  scope = 'project',
  date = today(),
  now = Date.now(),
  onDuplicate = 'throw',
  onForgotten = 'throw',
  checkDuplicate = true,
  checkForgotten = true,
  recordEvidenceOnAdd = true,
  recordEvidenceOnDuplicate = true,
  lockOptions,
  tx,
}: any = {}) {
  const resolvedScope = resolveMemoryScope(scope)
  return withMemoryLocks(addLockFiles(cwd), async innerTx => {
    // 锁内重读最新状态：拿锁之前看到的任何快照都不用于判重/查墓碑/算序号。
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
      const evidence = recordEvidenceOnDuplicate ? await recordEvidence(cwd, decision.text, { now, tx: innerTx }) : null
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

    const writtenEntries = await addMemory(cwd, decision.text, { date, scope: decision.scope, tx: innerTx })
    const evidence = recordEvidenceOnAdd ? await recordEvidence(cwd, decision.text, { now, tx: innerTx }) : null
    return {
      written: true,
      scope: decision.scope,
      index: writtenEntries.length,
      text: decision.text,
      evidence,
    }
  }, { tx, lockOptions })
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
