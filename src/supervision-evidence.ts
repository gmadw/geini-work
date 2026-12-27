// 监督证据采集：只读 git 状态/差异与独立只读 Worker 复审（plan 模式 + readOnly 工具硬边界）。

import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { normalizeTask } from '../core/assistant/plan.ts'

function gitCmd(cwd, args) {
  return new Promise<{ ok: boolean; text: string }>(resolve => {
    execFile('git', args, { cwd, timeout: 8000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      resolve({ ok: !error, text: String(stdout ?? '') })
    })
  })
}

export async function collectGitEvidence(cwd) {
  try {
    if (!(await stat(cwd)).isDirectory()) return '目录不存在，无法检查改动。'
  } catch {
    return `目录不存在：${cwd}`
  }
  const status = await gitCmd(cwd, ['status', '--short'])
  if (!status.ok) return '非 git 仓库或 git 不可用：请结合结论与只读复审判断实际产物。'
  const statOut = await gitCmd(cwd, ['diff', 'HEAD', '--stat'])
  const diff = await gitCmd(cwd, ['diff', 'HEAD'])
  const statusLines = status.text.trim().split('\n').filter(Boolean)
  const lines = [
    `git status --short（${statusLines.length} 项）：${status.text.trim() ? status.text.trim().slice(0, 1500) : '干净'}`,
    `git diff --stat：${statOut.text.trim() || '无已跟踪文件改动'}`,
  ]
  if (diff.text.trim()) lines.push(`git diff 摘录（最多 4000 字）：\n${diff.text.slice(0, 4000)}`)
  return lines.join('\n')
}

// 独立只读复审：由目标工作区里的 plan 模式只读 Worker 核对真实文件与 diff，第一行给出结构化结论。
export async function deepReviewProject(state, project, { goal = '', acceptance = '', claims = '' } = {}) {
  const reviewId = `deep-review-${Date.now().toString(36).slice(-6)}`
  const task = normalizeTask({
    id: reviewId,
    project: project.name,
    read_only: true,
    goal:
      `独立审查工作区 ${project.path} 中一项任务的完成质量。只读检查实际文件、git diff 与已有测试证据，绝不修改文件。\n` +
      `原任务目标：${goal || '(未提供)'}\n原任务验收标准：${acceptance || '(未提供)'}\n被审任务的自述结论：\n${claims.slice(0, 2000)}`,
    context: '你是独立质量监督员。不要轻信自述，必须打开相关文件核对实现是否存在、是否满足验收标准、有没有明显偷懒或半截实现；如能只读判断测试脚本合理性也可指出测试缺口。',
    acceptance: '第一行严格写「结论：通过」或「结论：不通过」或「结论：存疑」，随后逐条列出证据（文件路径+行号）与未满足项。',
  }, 0)
  const outcome = await state.spawnWorker(task, { project, emitEvents: false })
  const match = /结论\s*[:：]\s*(不通过|存疑|通过)/.exec(outcome?.text || '')
  const verdict = match?.[1] === '不通过' ? 'fail' : match?.[1] === '存疑' ? 'suspect' : match?.[1] === '通过' ? 'pass' : (outcome?.ok ? 'suspect' : 'fail')
  return { verdict, ok: outcome?.ok === true, text: String(outcome?.text ?? outcome?.error ?? '').slice(0, 4000), verification: outcome?.verification ?? null }
}

export function verdictLabel(verdict) {
  return verdict === 'fail' ? '不通过' : verdict === 'suspect' ? '存疑' : '通过'
}
