// AI生成
import { groupTurns } from '../ledger.ts'
import { classifyError, errorSignature } from './signatures.ts'
import { commandVerb, relativeTarget } from './util.ts'

function callsOf(turn) {
  return turn.roundList.flatMap(round => round.calls)
}

function targetOf(call, workspace) {
  const input = call.call?.input ?? {}
  return typeof input.file_path === 'string' ? relativeTarget(input.file_path, workspace) : ''
}

function verbOf(call) {
  return call.call?.name === 'Bash' ? commandVerb(call.call?.input?.command) : ''
}

function sameRepairSubject(failed, candidate, workspace) {
  if (failed.call?.name !== candidate.call?.name) return false
  const failedTarget = targetOf(failed, workspace)
  const candidateTarget = targetOf(candidate, workspace)
  if (failedTarget || candidateTarget) return failedTarget !== '' && failedTarget === candidateTarget
  if (failed.call?.name === 'Bash') {
    const verb = verbOf(failed)
    return verb !== '' && verb === verbOf(candidate)
  }
  return true
}

function adviceFor(failed, recovered, between, workspace) {
  const name = failed.call?.name ?? '工具'
  if (name === 'Edit') {
    const readFirst = between.some(call => call.call?.name === 'Read' && call.result?.ok !== false
      && targetOf(call, workspace) === targetOf(failed, workspace))
    return readFirst
      ? '已验证修复路径：先 Read 目标文件，再复制实际片段构造精确的 old_string 后重试 Edit；不要沿用失败值。'
      : '已验证修复路径：同一目标的 Edit 在修正匹配文本后成功；先 Read 实际片段，再缩小 old_string 后重试。'
  }
  if (name === 'Bash') {
    const verb = verbOf(recovered) || '同类'
    return `已验证修复路径：${verb} 命令在修正后成功；先核对当前目录、命令参数和前置条件，不要原样重复失败命令。`
  }
  return `已验证修复路径：${name} 在修正输入后成功；先核对目标状态与参数，再重试，不要原样重复失败调用。`
}

export function distillSessionRepairs(entries, { session = '', workspace = '' } = {}) {
  const repairs = []
  for (const turn of groupTurns(entries)) {
    if (turn.end?.gate !== 'verified') continue
    const calls = callsOf(turn)
    for (let index = 0; index < calls.length; index += 1) {
      const failed = calls[index]
      if (!failed.result || failed.result.ok !== false) continue
      const blockedBy = failed.result.blockedBy ?? null
      if (blockedBy && blockedBy !== 'error') continue
      const error = failed.result.error ?? failed.result.preview ?? ''
      const signature = errorSignature(error)
      if (!signature) continue
      for (let next = index + 1; next < Math.min(calls.length, index + 7); next += 1) {
        const recovered = calls[next]
        if (recovered.result?.ok !== true || !sameRepairSubject(failed, recovered, workspace)) continue
        repairs.push({
          tool: failed.call?.name ?? '',
          errorClass: classifyError(error),
          signature,
          advice: adviceFor(failed, recovered, calls.slice(index + 1, next), workspace),
          session,
          turn: turn.turn,
        })
        break
      }
    }
  }
  return repairs
}

export function mergeVerifiedRepairs(digests, { maxRepairs = 50 } = {}) {
  const groups = new Map()
  for (const digest of digests) {
    for (const repair of digest.repairs ?? []) {
      const key = `${repair.tool}\0${repair.signature}\0${repair.advice}`
      const group = groups.get(key) ?? {
        tool: repair.tool,
        errorClass: repair.errorClass,
        signature: repair.signature,
        advice: repair.advice,
        occurrences: 0,
        sessions: new Set(),
        examples: [],
      }
      group.occurrences += 1
      group.sessions.add(repair.session || digest.session)
      if (group.examples.length < 3) group.examples.push({ session: repair.session || digest.session, turn: repair.turn })
      groups.set(key, group)
    }
  }
  return [...groups.values()]
    .map(group => ({
      tool: group.tool,
      errorClass: group.errorClass,
      signature: group.signature,
      advice: group.advice,
      evidence: {
        occurrences: group.occurrences,
        sessionCount: group.sessions.size,
        examples: group.examples,
      },
    }))
    .sort((left, right) => right.evidence.sessionCount - left.evidence.sessionCount
      || right.evidence.occurrences - left.evidence.occurrences
      || left.signature.localeCompare(right.signature))
    .slice(0, maxRepairs)
}

export function repairHintFor(repairs, { tool, error }) {
  const signature = errorSignature(error)
  const errorClass = classifyError(error)
  const candidates = repairs
    .filter(repair => repair.tool === tool)
    .map(repair => ({
      repair,
      score: repair.signature === signature ? 2 : (repair.errorClass === errorClass && errorClass !== 'unknown' ? 1 : 0),
    }))
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score
      || (right.repair.evidence?.sessionCount ?? 0) - (left.repair.evidence?.sessionCount ?? 0))
  if (!candidates.length || !signature) return ''
  const repair = candidates[0].repair
  const sessions = repair.evidence?.sessionCount ?? 0
  return `\n\n[verified repair history]\n${repair.advice}\n证据：${repair.evidence?.occurrences ?? 0} 次已验证修复 / ${sessions} 个会话。仅作线索，当前错误与权限约束优先。`
}
