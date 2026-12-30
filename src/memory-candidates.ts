// 候选队列的 IO 适配。硬约束：只有显式 accept 才会写 memory.md；
// 没有决定时 reviewCandidates 是纯读，非交互环境不可能因此改动长期记忆。

import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { projectStateDir } from './config.ts'
import {
  MEMORY_SCOPES,
  addMemory,
  invalidateMemory,
  isEntryInvalid,
  loadGlobalMemory,
  loadMemory,
  loadProjectMemory,
  today,
} from './memory.ts'
import { validateMemoryText } from '../core/insights/guards.ts'
import { normalizeMemoryKey } from '../core/insights/memory-rank.ts'
import { findActiveDuplicate } from '../core/insights/memory-write-policy.ts'
import { findConflictingEntries } from '../core/insights/memory-conflict.ts'
import { forgottenFile, forgetText, findForgotten } from './forgotten.ts'
import { evidenceFile, recordEvidence } from './memory-evidence.ts'
import { globalMemoryFile, projectMemoryFile, withMemoryLock, withMemoryLocks } from './memory-io.ts'
import { writeAtomicFile } from './atomic-write.ts'
import {
  candidateMemoryText,
  decideCandidate,
  emptyCandidates,
  enqueueMemoryMirrors,
  mergeCandidates,
  parseCandidates,
  pendingCandidates,
  serializeCandidates,
} from '../core/insights/candidates.ts'
import { renderCandidateList } from '../core/insights/render.ts'

const FILE = 'memory-candidates.json'

export function candidatesFile(cwd) {
  return path.join(projectStateDir(cwd), FILE)
}

function reviewLockFiles(cwd) {
  return [
    candidatesFile(cwd),
    projectMemoryFile(cwd),
    globalMemoryFile(),
    forgottenFile(cwd, 'project'),
    forgottenFile(cwd, 'global'),
    evidenceFile(cwd),
  ]
}

export async function loadCandidates(cwd) {
  try {
    return parseCandidates(await readFile(candidatesFile(cwd), 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyCandidates()
    throw error
  }
}

export async function saveCandidates(cwd, state, { tx }: any = {}) {
  const file = candidatesFile(cwd)
  return withMemoryLock(file, async () => {
    await writeAtomicFile(file, serializeCandidates(state))
    return state
  }, { tx })
}

// 只写候选文件，绝不写 memory.md；合并必须在跨进程锁内重读最新队列后完成，防并发蒸馏互相覆盖。
export async function proposeCandidates(cwd, lessons, { now = Date.now(), lockOptions }: any = {}) {
  return withMemoryLock(candidatesFile(cwd), async innerTx => {
    const state = await loadCandidates(cwd)
    const merged = mergeCandidates(state, lessons, { now })
    if (merged.added || merged.updated) await saveCandidates(cwd, merged.state, { tx: innerTx })
    return { ...merged, pending: pendingCandidates(merged.state).length }
  }, { lockOptions })
}

// 拒绝镜像候选就是裁决"热层里那条作废"：按语义 key 找到它在哪个作用域的第几条，
// 不删行而是补 invalidAt / supersededBy 元数据（写侧血缘），历史仍可查。
async function retireMemoryText(cwd, text, { supersededBy = '', now = Date.now(), tx }: any = {}) {
  const key = normalizeMemoryKey(text)
  if (!key) return null
  for (const scope of MEMORY_SCOPES) {
    const raw = scope === 'global' ? await loadGlobalMemory() : await loadProjectMemory(cwd)
    const index = raw.findIndex(entry => normalizeMemoryKey(entry.text) === key && !isEntryInvalid(entry, now))
    if (index >= 0) {
      const updated = await invalidateMemory(cwd, index + 1, {
        scope,
        supersededBy,
        invalidAt: new Date(now).toISOString(),
        now,
        tx,
      })
      return { scope, index: index + 1, supersededBy: updated.supersededBy ?? '', invalidAt: updated.invalidAt ?? '' }
    }
  }
  return null
}

// 谁取代了它：队列里还挂着的、与旧条目冲突的待审新条目（如果有）就是取代者。
function findSuperseder(state, oldText) {
  const pending = (state.candidates ?? []).filter(item => item.kind === 'lesson' && item.status === 'pending')
  const hit = pending.find(item => findConflictingEntries(item.rule, [{ text: oldText }]).length > 0)
  return hit?.rule ?? ''
}

function normalizeExpectedMap(expectedRevisions, expectedRevision, ids) {
  const map = new Map()
  if (expectedRevisions instanceof Map) {
    for (const [id, rev] of expectedRevisions) map.set(String(id), Number(rev))
  } else if (expectedRevisions && typeof expectedRevisions === 'object') {
    for (const [id, rev] of Object.entries(expectedRevisions)) map.set(String(id), Number(rev))
  }
  if (expectedRevision !== undefined && expectedRevision !== null && expectedRevision !== '') {
    const rev = Number(expectedRevision)
    for (const id of ids) if (!map.has(String(id))) map.set(String(id), rev)
  }
  return map
}

function staleRevisionError(stale) {
  const detail = stale
    .map(item => `"${item.id}"（期望 revision ${item.expectedRevision}，当前 ${item.currentRevision}，状态 ${item.status}）`)
    .join('、')
  const error: any = new Error(
    `候选乐观锁冲突（stale-revision）：本次裁决未写入任何记忆或改动队列。${detail}。` +
      '这些候选可能已被另一进程裁决或证据已更新；请先重新运行 geini memory review 查看当前 revision 后重试。',
  )
  error.name = 'StaleCandidateRevisionError'
  error.code = 'STALE_CANDIDATE_REVISION'
  error.stale = stale
  return error
}

export async function reviewCandidates(cwd, {
  accept = [],
  reject = [],
  reopen = [],
  note = '',
  now = Date.now(),
  expectedRevisions = null,
  expectedRevision = undefined,
  lockOptions,
}: any = {}) {
  return withMemoryLocks(reviewLockFiles(cwd), async innerTx => {
    // 锁内重读队列、记忆与墓碑：锁外快照一律不可信。
    let state = await loadCandidates(cwd)
    const expectedMap = normalizeExpectedMap(expectedRevisions, expectedRevision, [...accept, ...reject, ...reopen])
    if (expectedMap.size > 0) {
      const stale = []
      for (const [id, expected] of expectedMap) {
        const candidate = state.candidates.find(item => item.id === id)
        if (!candidate) throw new Error(`候选 "${id}" 不存在：先运行 geini memory review 看当前待审清单`)
        if (!Number.isFinite(expected) || Number(candidate.revision) !== expected) {
          stale.push({ id, expectedRevision: expected, currentRevision: candidate.revision ?? null, status: candidate.status })
        }
      }
      if (stale.length > 0) throw staleRevisionError(stale)
    }

    const accepted = []
    const rejected = []
    const reopened = []
    const skipped = []
    const retired = []

    for (const id of accept) {
      const candidate = state.candidates.find(item => item.id === id)
      if (!candidate) throw new Error(`候选 "${id}" 不存在：先运行 geini memory review 看当前待审清单`)
      if (candidate.status === 'accepted') {
        skipped.push({ id, reason: 'already-accepted' })
        continue
      }
      const check = validateMemoryText(candidateMemoryText(candidate))
      if (!check.ok) throw new Error(`候选 "${id}" 不能写进记忆（${check.reason}）：${check.hint}`)
      // 锁内实时查墓碑与热层重复：与 commitMemoryAdd 共用 findActiveDuplicate 判重谓词。
      const forgotten = await findForgotten(cwd, check.text)
      if (forgotten) {
        state = decideCandidate(state, id, 'reject', {
          now,
          note: `${note} 用户删过这条（${forgotten.date || '此前'}），不再写回`.trim(),
        })
        skipped.push({ id, reason: 'forgotten' })
        continue
      }
      const memory = await loadMemory(cwd, { now })
      const duplicate = findActiveDuplicate(memory, check.text, now)
      if (duplicate) {
        // 同一期望再次出现：不重复写，但把次数记下来，供 review 判断它是不是稳定偏好。
        await recordEvidence(cwd, check.text, { now, tx: innerTx })
        state = decideCandidate(state, id, 'accept', { now, note: `${note} 已有等价记忆，未重复写入`.trim() })
        skipped.push({ id, reason: 'duplicate-memory' })
        continue
      }
      const conflicts = findConflictingEntries(check.text, memory)
      if (conflicts.length > 0) {
        // 两条互相矛盾的记录不能同时进热层：新的不写，旧的那条镜像进队列，由人裁决。
        const mirrored = enqueueMemoryMirrors(state, conflicts, { now })
        state = mirrored.state
        skipped.push({
          id,
          reason: 'conflict',
          conflictsWith: conflicts.map(entry => entry.text),
          mirrored: mirrored.added,
        })
        continue
      }
      await addMemory(cwd, check.text, { date: today(), tx: innerTx })
      await recordEvidence(cwd, check.text, { now, tx: innerTx })
      state = decideCandidate(state, id, 'accept', { now, note })
      accepted.push(id)
    }

    for (const id of reject) {
      const candidate = state.candidates.find(item => item.id === id)
      const supersededBy = candidate?.kind === 'memory' ? findSuperseder(state, candidate.rule) : ''
      const retiredEntry = candidate?.kind === 'memory'
        ? await retireMemoryText(cwd, candidate.rule, { supersededBy, now, tx: innerTx })
        : null
      // 拒绝镜像候选就是"这件事别再记"：墓碑让它无法被下一轮整固换个说法再提出来。
      if (candidate?.kind === 'memory') {
        await forgetText(cwd, candidateMemoryText(candidate), { scope: 'project', date: today(), tx: innerTx })
      }
      state = decideCandidate(state, id, 'reject', { now, note })
      rejected.push(id)
      if (retiredEntry) retired.push({ id, ...retiredEntry })
    }
    for (const id of reopen) {
      state = decideCandidate(state, id, 'reopen', { now, note })
      reopened.push(id)
    }

    if (accept.length || reject.length || reopen.length) await saveCandidates(cwd, state, { tx: innerTx })
    const revisions = Object.fromEntries(state.candidates.map(item => [item.id, item.revision]))
    return { state, accepted, rejected, reopened, skipped, retired, pending: pendingCandidates(state).length, revisions }
  }, { lockOptions })
}

function one(value) {
  return value === undefined || value === null || value === '' ? [] : [String(value)]
}

export async function runMemoryReviewCommand(opts: any = {}) {
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const accept = one(opts.accept)
  const reject = one(opts.reject)
  const reopen = one(opts.reopen)

  if (accept.length === 0 && reject.length === 0 && reopen.length === 0) {
    const state = await loadCandidates(cwd)
    process.stdout.write(opts.json ? `${JSON.stringify(state, null, 2)}\n` : renderCandidateList(state))
    return 0
  }

  const expectOption = opts.expect
  const expectPairs = typeof expectOption === 'string' && expectOption.includes(':')
    ? Object.fromEntries(expectOption.split(',').map(part => {
      const [id, rev] = part.split(':')
      return [String(id ?? '').trim(), Number(rev)]
    }).filter(([id]) => id))
    : null
  const singleExpect = expectOption !== undefined && !expectPairs ? Number(expectOption) : undefined

  const result = await reviewCandidates(cwd, {
    accept,
    reject,
    reopen,
    note: opts.note ?? '',
    expectedRevisions: expectPairs ?? opts.expectedRevisions ?? null,
    expectedRevision: singleExpect !== undefined && Number.isFinite(singleExpect) ? singleExpect : opts.expectedRevision,
  })
  const lines = []
  if (result.accepted.length) lines.push(`已写入记忆：${result.accepted.join(', ')}`)
  if (result.rejected.length) lines.push(`已拒绝并停止注入：${result.rejected.join(', ')}`)
  if (result.reopened.length) lines.push(`已重新入队：${result.reopened.join(', ')}`)
  for (const item of result.retired) {
    const label = item.scope === 'global' ? '全局' : '项目'
    const by = item.supersededBy ? `，由「${item.supersededBy}」取代` : ''
    lines.push(`已作废${label}记忆第 ${item.index} 条（冲突裁决：旧条目不再注入${by}；保留历史，geini memory history 可查）`)
  }
  for (const item of result.skipped) {
    if (item.reason === 'conflict') {
      lines.push(
        `跳过 ${item.id}：与已有记忆冲突（${item.conflictsWith.join('；')}）。` +
          `新条目没有写进记忆；旧条目已镜像进待审清单（${item.mirrored.join(', ')}）。` +
          `先 --reject 旧条目再 --accept ${item.id}，或直接 --reject ${item.id}。`,
      )
      continue
    }
    lines.push(`跳过 ${item.id}：${item.reason}`)
  }
  lines.push(`待审候选还剩 ${result.pending} 条`)
  process.stdout.write(`${lines.join('\n')}\n`)
  return 0
}
