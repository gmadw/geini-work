// RouteManage：Router 查看、取消、重试、续做多工作区运行（含后台运行）的工具。
// 列入 ROUTER_FREE_TOOLS，不受单轮调查工具轮次上限约束；执行 Agent 拿不到它。

import { summarizeResult } from '../core/assistant/context.ts'
import { isRunActive, renderRunsText, runCounts } from '../core/assistant/runs.ts'

function findTaskRun(board, taskId) {
  const id = String(taskId ?? '').trim()
  if (!id) return null
  const matches = board.runs.filter(run => run.tasks.some(task => task.id === id))
  matches.sort((left, right) => right.createdAt - left.createdAt)
  return matches[0] ?? null
}

function detailText(run) {
  const counts = runCounts(run.tasks)
  const head = `run_id=${run.id} [${run.status}] ${run.title}（来源 ${sourceLabel(run)}）` +
    ` · 完成 ${counts.completed}/${counts.total}${counts.active ? `，进行中/排队 ${counts.active}` : ''}`
  const lines = run.tasks.map(task => {
    const progress = task.status === 'running'
      ? `${task.currentTool ? `当前工具 ${task.currentTool}；` : ''}${task.lastProgress || '执行中'}`
      : task.lastProgress || ''
    const base = summarizeResult(
      { id: task.id, project: task.project, agent: task.agent },
      { ...task, ok: task.ok, text: task.text, error: task.error },
    )
    const handoff = task.handoff
    const handoffText = handoff
      ? `\n  交接：${handoff.branch ? `分支 ${handoff.branch}（合并 ${handoff.mergeStatus}）` : '非 worktree'}${handoff.files?.length ? `，改动 ${handoff.files.length} 个文件` : ''}` +
        `${handoff.patterns?.length ? `，可借鉴 ${handoff.patterns.length} 条` : ''}${handoff.patchPath ? `，补丁 ${handoff.patchPath}` : ''}` +
        `${handoff.mergeError ? `；${handoff.mergeError}` : ''}`
      : ''
    return `${base}\n  状态：${task.status}${task.awaitingPermission ? '（等待授权）' : ''}，尝试 ${task.attempt || 0} 次` +
      `${task.skipped ? '，已跳过' : ''}${progress ? `，${progress}` : ''}${task.openTodos?.length ? `\n  未完成待办：${task.openTodos.join('；')}` : ''}` +
      `${task.artifact ? `\n  全文：${task.artifact}` : ''}${handoffText}`
  })
  const tip = isRunActive(run.status)
    ? '提示：该运行仍在进行，无需连续轮询；可继续做别的事，或用 RouteManage action="cancel" 中止它。'
    : run.status === 'interrupted'
      ? '提示：中断的运行不会自动重放。先检查工作区现场，再用 action="retry" 重跑未完成项或 action="continue" 在原对话上续做。'
      : '提示：可用 action="retry" 重跑失败/未完成项，action="continue" 在原任务对话上继续（可带 note 补充新要求），worktree 分支用 action="merge" 合并（可传 task_id 或 run_id 合整批），补丁用 action="apply_patch" 先预检再应用。'
  return [head, ...lines, tip].join('\n\n')
}

function sourceLabel(run) {
  return { route: run.background ? '后台 Route' : 'Route', retry: `重试自 ${run.sourceRunId}`, continue: `续做自 ${run.sourceRunId}` }[run.action] ?? run.action
}

export function createRouteManageTool() {
  return {
    name: 'RouteManage',
    readOnly: false,
    description:
      'Manage multi-workspace and background runs created by Route: list runs, inspect status/progress/results/handoffs by run_id (or latest task_id), cancel, retry, continue, explicitly merge worktree branches (action="merge", non-force, refuses dirty target or conflicts after abort), or precheck/apply a handoff patch (action="apply_patch" with check_only / patch_path / run_id).',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'status', 'cancel', 'retry', 'continue', 'merge', 'apply_patch'] },
        run_id: { type: 'string', description: 'Route 返回的 run_id；status / merge / apply_patch 省略时可按 task_id 查最近一次运行' },
        task_id: { type: 'string', description: '只针对某个任务 id 做 status / retry / continue / merge；merge 不传时合并该运行全部待合并分支' },
        note: { type: 'string', description: 'continue 时补充给执行 Agent 的新要求（可选）' },
        cleanup: { type: 'boolean', description: 'merge 成功后是否用非强制 git worktree remove 与 branch -d 清理（默认 true；绝不 force 删除）' },
        project: { type: 'string', description: 'apply_patch 目标项目名（默认当前工作区项目；补丁应用到该工作区根目录）' },
        patch_path: { type: 'string', description: 'apply_patch 直接指定补丁文件路径（优先于 run_id / task_id）' },
        ref: { type: 'string', description: 'apply_patch 指定已保存交接 id 或 handoff.json 路径（也可省略 ref 直接传 task_id）' },
        check_only: { type: 'boolean', description: 'apply_patch 时 true 只跑 git apply --check 预检不改文件，false/省略 则预检通过后真正应用' },
        limit: { type: 'number', description: 'list 时最多列出的运行数（默认 8）' },
      },
      required: ['action'],
    },
    async run(input, ctx) {
      const state = ctx?.assistant
      if (!state) throw new Error('这个工具只在助理模式下可用：用 /assistant 或 geini assistant 进入')
      const board = state.runs
      if (!board) throw new Error('运行看板不可用：请重新进入助理模式')
      await board.ready
      const action = String(input?.action ?? '').trim()
      const runId = String(input?.run_id ?? '').trim()

      if (action === 'list') {
        const limit = Math.max(1, Math.min(30, Number(input?.limit) || 8))
        const summary = renderRunsText(board.runs, { limit })
        return board.runs.length ? `${summary}\n\n提示：status 传 run_id 看完整错误与验证状态；cancel/retry/continue 传 run_id。` : summary
      }

      const resolveRun = () => board.findRun(runId) ?? (input?.task_id ? findTaskRun(board, input.task_id) : null)
      if (action === 'status') {
        const run = resolveRun()
        if (!run) throw new Error(`找不到运行${runId ? ` "${runId}"` : `（任务 "${input?.task_id ?? ''}"）`}：先用 RouteManage action="list" 查看`)
        const wantedTask = String(input?.task_id ?? '').trim()
        if (wantedTask) {
          const filtered = { ...run, tasks: run.tasks.filter(task => task.id === wantedTask) }
          if (!filtered.tasks.length) throw new Error(`运行 ${run.id} 里没有任务 "${wantedTask}"`)
          return detailText(filtered)
        }
        return detailText(run)
      }
      if (action === 'apply_patch') {
        const { applyRunHandoffPatch } = await import('./assistant-merge.ts')
        const result = await applyRunHandoffPatch(state, {
          project: input?.project,
          patch_path: input?.patch_path,
          ref: input?.ref,
          task_id: input?.task_id,
          run_id: runId,
          check_only: input?.check_only === true,
        }, { board })
        if (!result.ok) throw new Error(result.error)
        return result.message
      }
      if (action === 'merge') {
        // merge 与 status/apply_patch 一样支持只传 task_id：解析最近一次包含该任务的运行，不能先要求 run_id。
        let targetRunId = runId
        if (!targetRunId) {
          if (!input?.task_id) throw new Error(`RouteManage action="merge" 需要 run_id 或 task_id（先用 action="list" 查询）`)
          const run = findTaskRun(board, input.task_id)
          if (!run) throw new Error(`找不到包含任务 "${input.task_id}" 的运行：先用 RouteManage action="list" 查看`)
          targetRunId = run.id
        }
        const result = await board.mergeRun(targetRunId, { taskId: input?.task_id, cleanup: input?.cleanup !== false, state })
        if (!result.mergeSummary.total) throw new Error(result.message)
        return result.message
      }
      if (!runId) throw new Error(`RouteManage action="${action}" 需要 run_id（先用 action="list" 查询）`)

      if (action === 'cancel') {
        const result = await board.cancel(runId)
        if (!result.ok) throw new Error(result.error)
        return `已请求取消 run_id=${result.run.id}：未开始与正在运行的任务已标记取消，正在收尾的资源会清理，已完成的结果保留。`
      }
      if (action === 'retry') {
        const run = await board.retryRun(runId, { taskId: input?.task_id, state })
        return `已重新后台派发 run_id=${run.id}（重试自 ${runId}${input?.task_id ? ` 的 ${input.task_id}` : '的失败/未完成项'}，共 ${run.tasks.length} 个任务）。用 Perceive 或 RouteManage action="status" run_id="${run.id}" 查看进展。`
      }
      if (action === 'continue') {
        const run = await board.continueRun(runId, { taskId: input?.task_id, note: input?.note, state })
        return `已在原任务对话上后台续做 run_id=${run.id}（续自 ${runId}，共 ${run.tasks.length} 个任务，记录 id 已关联）。完成后进展会出现在 Perceive 与看板。`
      }
      throw new Error(`RouteManage 不支持的 action "${action}"：可选 list / status / cancel / retry / continue / merge / apply_patch`)
    },
  }
}
