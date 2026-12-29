// AI生成
import { isVerificationCommand, verificationCommandSegments } from './completion-gate.ts'

export function acceptanceCommands(acceptance) {
  const commands = []
  for (const line of String(acceptance ?? '').split(/\r?\n/)) {
    const trimmed = line.trim().replace(/^(?:[-*+]|\d+[.)])\s*/, '')
    const quoted = [...trimmed.matchAll(/`([^`]+)`/g)].map(match => match[1].trim())
    const candidates = quoted.length
      ? quoted
      : [trimmed.replace(/^(?:验收)?命令\s*[:：]\s*/, '')]
    for (const command of candidates) {
      if (isVerificationCommand(command) && !commands.includes(command)) commands.push(command)
    }
  }
  return commands
}

export function bestOfTaskError(task) {
  if (task.bestOf === undefined || task.bestOf === 0 || task.bestOf === '') return ''
  const count = Number(task.bestOf)
  if (!Number.isInteger(count) || count < 2 || count > 4) return 'best_of 必须是 2-4 的整数'
  if (task.worktree !== true) return 'Best-of-N 必须显式开启 worktree: true，禁止在共享目录并行写'
  if (task.worktreeAutoMerge === true) return 'Best-of-N 禁止 worktree_auto_merge：只能先选候选，再显式合并'
  if (task.readOnly === true) return '只读任务不需要 Best-of-N 候选修改'
  if (!acceptanceCommands(task.acceptance).length) return 'Best-of-N 需要 acceptance 中包含可执行测试/lint/构建命令'
  return ''
}

// 验收覆盖只认规范化后的 argv 段精确匹配：既不用 includes 让 `npm test-extra` / `npm test --help` 蒙混过关，
// 也不接受追加参数改变测试范围（追加参数时必须由模型重跑与验收一致的命令）。
export function commandCovered(required, actualCommands) {
  const requiredSegments = verificationCommandSegments(required)
  if (!requiredSegments.length) return false
  const actualSegments = []
  for (const actual of actualCommands ?? []) {
    if (!isVerificationCommand(actual)) continue
    actualSegments.push(...verificationCommandSegments(actual))
  }
  return requiredSegments.every(requiredTokens => actualSegments.some(actualTokens => (
    actualTokens.length === requiredTokens.length && actualTokens.every((token, index) => token === requiredTokens[index])
  )))
}

export function candidateAccepted(candidate, requiredCommands) {
  const handoff = candidate.outcome?.handoff
  if (candidate.outcome?.ok !== true || handoff?.verification !== 'verified') return false
  const actual = handoff.verificationCommands ?? []
  return requiredCommands.every(command => commandCovered(command, actual))
}

export function selectBestCandidate(candidates, requiredCommands) {
  return candidates
    .filter(candidate => candidateAccepted(candidate, requiredCommands))
    .sort((left, right) => {
      const a = left.outcome.handoff
      const b = right.outcome.handoff
      return (a.patchBytes - b.patchBytes)
        || ((a.files?.length ?? 0) - (b.files?.length ?? 0))
        || ((left.outcome.durationMs ?? 0) - (right.outcome.durationMs ?? 0))
        || left.id.localeCompare(right.id)
    })[0] ?? null
}

export function candidateSummaries(candidates, requiredCommands) {
  return candidates.map(candidate => ({
    id: candidate.id,
    ok: candidateAccepted(candidate, requiredCommands),
    verification: candidate.outcome?.handoff?.verification ?? candidate.outcome?.verification ?? null,
    patchBytes: candidate.outcome?.handoff?.patchBytes ?? 0,
    files: candidate.outcome?.handoff?.files?.length ?? 0,
    branch: candidate.outcome?.handoff?.branch ?? '',
    error: candidate.outcome?.error ?? '',
  }))
}
