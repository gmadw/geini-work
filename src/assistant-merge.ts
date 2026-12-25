// RunBoard 上 worktree 分支的显式合并与结构化补丁应用。
// 宿主边界：无人值守宿主（非交互终端 / cron / 非 loopback Web）不允许借 HTTP 直调绕过提问通道写工作区。

import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { resolveProject } from '../core/assistant/registry.ts'
import { isTaskActive } from '../core/assistant/runs.ts'
import { applyPatchToWorkspace, mergeWorktreeBranch } from './assistant-worktree.ts'
import { loadHandoffByRef } from './assistant-handoff-store.ts'

function emptySummary() {
  return { total: 0, merged: 0, conflict: 0, refused: 0, failed: 0, skipped: 0 }
}

async function syncManifestFile(handoff) {
  if (!handoff?.handoffPath) return
  try {
    await writeFile(handoff.handoffPath, JSON.stringify(handoff, null, 2), 'utf8')
  } catch {
    // 清单文件被外部清理时不阻断合并结论：运行记录里的 entry.handoff 已持久化。
  }
}

function isUnattendedHost(board, state) {
  const agent = state?.agent ?? board.state?.agent ?? board.agent
  if (agent?.unattended === true) return true
  return board.host?.interactiveHost === false
}

export async function mergeRunWorktrees(board, runId, { taskId = '', cleanup = true, state = null }: any = {}) {
  await board.ready
  const run = board.findRun(runId)
  if (!run) throw new Error(`找不到运行 "${runId}"：先用 RouteManage action="list" 查询`)

  const wanted = String(taskId ?? '').trim()
  if (wanted && !run.tasks.some(entry => entry.id === wanted)) {
    throw new Error(`运行 ${run.id} 里没有任务 "${wanted}"`)
  }

  if (isUnattendedHost(board, state)) {
    return {
      ok: false,
      message: '当前是无人值守宿主（非交互终端 / cron / 非 loopback Web），写工作区的合并操作被拒绝：请在有人值守的交互会话或本机浏览器看板上执行 merge。',
      mergeSummary: { ...emptySummary(), refused: 1 },
      results: [],
    }
  }

  const candidates = run.tasks.filter(entry => !wanted || entry.id === wanted)
  const results = []
  for (const entry of candidates) {
    const handoff = entry.handoff
    if (!handoff?.branch) {
      if (wanted) {
        results.push({ taskId: entry.id, status: 'refused', error: `任务 ${entry.id} 没有 worktree 分支（未开启 worktree: true）` })
      }
      continue
    }
    if (handoff.mergeStatus === 'merged') {
      if (wanted) results.push({ taskId: entry.id, branch: handoff.branch, status: 'merged', alreadyUpToDate: true, message: '该分支此前已合并' })
      continue
    }
    if (isTaskActive(entry.status)) {
      results.push({ taskId: entry.id, branch: handoff.branch, status: 'skipped', error: '任务仍在运行，等任务结束后再合并' })
      continue
    }
    if (handoff.mergeStatus === 'none') {
      results.push({ taskId: entry.id, branch: handoff.branch, status: 'skipped', error: '分支没有需要合并的改动' })
      continue
    }
    const projectPath = handoff.projectPath || entry.projectPath
    const merged = await mergeWorktreeBranch({
      projectPath,
      branch: handoff.branch,
      worktreePath: handoff.worktreePath || '',
      cleanup: cleanup !== false,
    })
    entry.handoff = {
      ...handoff,
      mergeStatus: merged.status,
      mergeError: merged.error || merged.cleanupWarning || '',
    }
    await syncManifestFile(entry.handoff)
    results.push({
      taskId: entry.id,
      branch: handoff.branch,
      status: merged.status,
      mergeCommit: merged.mergeCommit || '',
      error: merged.error || '',
      warning: merged.cleanupWarning || '',
      worktreeRemoved: merged.worktreeRemoved === true,
      message: merged.status === 'merged'
        ? `分支 ${handoff.branch} 已合并到 ${merged.targetBranch}${merged.alreadyUpToDate ? '（无新增提交，已是最新）' : ''}`
        : `分支 ${handoff.branch} 合并结果：${merged.status}（${merged.error || '已保留现场'}）`,
    })
  }

  const mergeSummary = emptySummary()
  for (const item of results) {
    mergeSummary.total += 1
    if (item.status in mergeSummary) mergeSummary[item.status] += 1
  }
  const lines = results.map(item => `- [${item.taskId}] ${item.message ?? `${item.branch}：${item.status}（${item.error}）`}${item.warning ? `；提示：${item.warning}` : ''}`)
  const message = results.length
    ? `运行 ${run.id} worktree 合并结果：成功 ${mergeSummary.merged}，冲突 ${mergeSummary.conflict}，拒绝 ${mergeSummary.refused}，失败 ${mergeSummary.failed}，跳过 ${mergeSummary.skipped}。\n${lines.join('\n')}\n` +
      (mergeSummary.conflict || mergeSummary.refused || mergeSummary.failed
        ? '冲突/被拒的分支与 worktree 已保留，原工作区未被半成品 merge 污染；处理冲突或清理未提交改动后可再次 merge，或改用 RouteManage action="apply_patch" 应用补丁。'
        : '')
    : `运行 ${run.id} 里没有可合并的 worktree 分支（需要 Route 任务开启 worktree: true 且产生了分支改动）`

  run.updatedAt = Date.now()
  await board.persistNow(run)
  board.emitNow()
  board.agent?.logLedger?.('worktree_merge', { runId: run.id, taskId: wanted || undefined, ...mergeSummary }).catch?.(() => {})
  return { ok: mergeSummary.conflict === 0 && mergeSummary.failed === 0 && mergeSummary.refused === 0, message, mergeSummary, results }
}

export async function applyRunHandoffPatch(state, input: any = {}, { board = null }: any = {}) {
  const routerCwd = state?.agent?.cwd ?? ''
  const targetProject = input.project
    ? resolveProject(state?.registry, input.project)
    : resolveProject(state?.registry, routerCwd) ?? { name: '当前工作区', path: routerCwd }
  if (!targetProject?.path) {
    return { ok: false, error: `找不到目标项目 "${input.project}"：先用 Perceive 查看已注册项目名，或省略 project 应用到当前工作区` }
  }
  const targetPath = targetProject.path

  let patchPath = ''
  let sourceLabel = ''
  if (String(input.patch_path ?? '').trim()) {
    patchPath = path.resolve(routerCwd, String(input.patch_path).trim())
    sourceLabel = patchPath
  } else if (input.run_id) {
    const runBoard = board ?? state.runs
    const run = runBoard?.findRun?.(String(input.run_id).trim())
    if (!run) return { ok: false, error: `找不到运行 "${input.run_id}"` }
    const wanted = String(input.task_id ?? '').trim()
    const entry = wanted ? run.tasks.find(item => item.id === wanted) : run.tasks.find(item => item.handoff?.patchPath)
    if (!entry) return { ok: false, error: `运行 ${run.id} 里没有任务 "${wanted}"` }
    patchPath = entry.handoff?.patchPath || ''
    sourceLabel = `运行 ${run.id} 任务 ${entry.id} 的补丁`
  } else {
    const ref = String(input.ref ?? input.task_id ?? '').trim()
    if (ref) {
      const bases = [...new Set([targetPath, routerCwd, ...(state?.registry?.projects ?? []).map(item => item.path)])]
      const found = await loadHandoffByRef(bases.filter(Boolean), ref)
      patchPath = found?.patchPath || ''
      sourceLabel = `交接 ${ref} 的补丁`
      if (!patchPath && /\.(diff|patch)$/i.test(ref)) {
        patchPath = path.resolve(routerCwd, ref)
        sourceLabel = patchPath
      }
    }
  }

  if (!patchPath) {
    return { ok: false, error: 'apply_patch 需要 patch_path（补丁文件路径）、run_id（+ 可选 task_id）或 ref / task_id（已保存交接 id）之一' }
  }
  const checkOnly = input.check_only === true
  const applied = await applyPatchToWorkspace({ targetPath, patchPath, checkOnly })
  await state.agent?.logLedger?.('patch_apply', {
    target: targetPath,
    patchPath,
    checkOnly,
    ok: applied.ok === true,
    files: applied.files?.length ?? 0,
    error: applied.error ?? '',
  })?.catch?.(() => {})

  const message = applied.ok
    ? `${checkOnly ? '预检通过' : '已应用'}${sourceLabel} 到 ${targetPath}${applied.files?.length ? `（涉及 ${applied.files.length} 个文件：${applied.files.join('、')}）` : ''}。` +
      (checkOnly ? '这是 git apply --check 预检，尚未改动任何文件；确认后去掉 check_only 再执行应用。' : '补丁已写入工作区，请接着在本项目跑测试验证后再决定是否提交。')
    : `补丁未能应用到 ${targetPath}：${applied.error}`

  return { ok: applied.ok === true, message, error: applied.error || '', patchPath, targetPath, files: applied.files ?? [], checkOnly }
}
