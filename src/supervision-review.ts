// 监督目标定位与证据复核：跨工作区定位运行/会话/工作区，汇总客观信号、git 差异与可选独立只读复审。

import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { normalizeStoredRun } from '../core/assistant/runs.ts'
import { resolveProject } from '../core/assistant/registry.ts'
import {
  assessRunEntry,
  mergeDiscoveredProjects,
  renderSupervisionScan,
  sameWorkspacePath,
} from '../core/assistant/supervision.ts'
import { runFile } from './assistant-run-store.ts'
import { liveRunBoardSnapshots } from './assistant-run-hub.ts'
import { loadTaskRecord } from './task-record.ts'
import { collectGitEvidence, deepReviewProject, verdictLabel } from './supervision-evidence.ts'
import { discoverWorkspaceCandidates, scanSupervision } from './supervision-scan.ts'
import { readSessionSupervisionSummary } from './supervision-store-read.ts'

export async function ensureProjectInState(state, rawProject, fallbackName = '') {
  const wanted = String(rawProject ?? '').trim()
  const resolved = (wanted && resolveProject(state.registry, wanted)) || null
  if (resolved) return resolved
  const candidatePath = wanted ? path.resolve(state.agent.cwd, wanted) : path.resolve(state.agent.cwd)
  try {
    if (!(await stat(candidatePath)).isDirectory()) throw new Error('not dir')
  } catch {
    throw new Error(`目标工作区不存在：${wanted || candidatePath}。先用 Supervise action="scan" 查看可监督的工作区名称与路径。`)
  }
  const name = path.basename(candidatePath) || 'workspace'
  const merged = mergeDiscoveredProjects(state.registry.projects, [{ path: candidatePath, name: fallbackName || name }])
  state.registry.projects = merged.projects
  return merged.added.find(item => sameWorkspacePath(item.path, candidatePath))
    ?? resolveProject(state.registry, candidatePath)
}

async function findSessionWorkspace(state, sessionId) {
  const candidates = await discoverWorkspaceCandidates(state)
  for (const candidate of candidates) {
    const record = await readSessionSupervisionSummary(candidate.path, sessionId).catch(() => null)
    if (record) return { workspacePath: candidate.path, workspaceName: candidate.name, record }
  }
  return null
}

async function locateRun(state, runId) {
  const id = String(runId ?? '').trim()
  if (!id) return null
  if (state.runs?.findRun?.(id)) {
    return { run: state.runs.findRun(id), board: state.runs, boardState: state, storageCwd: state.runs.cwd, liveBoard: true, ownBoard: true }
  }
  for (const item of liveRunBoardSnapshots()) {
    const run = item.runs.find(entry => entry.id === id)
    if (run) {
      const board = item.board
      return {
        run,
        board,
        boardState: board?.state ?? state,
        storageCwd: board.cwd,
        liveBoard: Boolean(board),
        ownBoard: false,
      }
    }
  }
  const cwds = [...new Set([state.runs?.cwd, state.agent?.cwd, ...(await discoverWorkspaceCandidates(state)).map(item => item.path)].filter(Boolean))]
  for (const cwd of cwds) {
    try {
      const run = normalizeStoredRun(JSON.parse(await readFile(runFile(cwd, id), 'utf8')))
      if (run) return { run, board: null, boardState: state, storageCwd: cwd, liveBoard: false, ownBoard: false }
    } catch {
      // 继续找下一个可能的存储目录。
    }
  }
  return null
}

// 统一定位监督对象：run（Route 运行里的任务）、session（本地会话）或 workspace（工作区概览）。
export async function locateSupervisionTarget(state, input: any = {}) {
  if (input.session_id) {
    const sessionId = String(input.session_id).trim()
    let found = null
    if (input.workspace) {
      const project = await ensureProjectInState(state, input.workspace)
      const record = await readSessionSupervisionSummary(project.path, sessionId)
      if (record) found = { workspacePath: project.path, workspaceName: project.name, record }
      if (!found) throw new Error(`在工作区 ${project.path} 里找不到会话 "${sessionId}" 的有效记录`)
    } else {
      found = await findSessionWorkspace(state, sessionId)
      if (!found) throw new Error(`跨已发现工作区找不到会话 "${sessionId}"：请补充 workspace（名称或目录路径）`)
    }
    return { kind: 'session', ...found }
  }

  if (input.run_id) {
    const located = await locateRun(state, input.run_id)
    if (!located) throw new Error(`找不到运行 "${input.run_id}"（本进程看板与各工作区 .geini/assistant/runs 里都没有）`)
    const entries = located.run.tasks.filter(entry => !input.task_id || entry.id === input.task_id)
    if (!entries.length) throw new Error(`运行 ${located.run.id} 里没有任务 "${input.task_id}"`)
    const project = await ensureProjectInState(state, input.workspace || entries[0].projectPath || located.run.tasks[0].projectPath)
    return { kind: 'run', project, entries, ...located }
  }

  if (input.workspace) {
    const project = await ensureProjectInState(state, input.workspace)
    return { kind: 'workspace', project }
  }
  return { kind: 'none' }
}

export function pickRunEntries(target) {
  if (target.entries.length === 1 || target.inputTaskId) return target.entries
  const poor = target.entries.filter(entry => {
    const quality = assessRunEntry(entry)
    return quality.verdict === 'fail' || quality.verdict === 'suspect'
  })
  return poor.length ? poor : target.entries
}

export async function reviewTarget(state, input: any = {}) {
  const target = await locateSupervisionTarget(state, input)
  if (target.kind === 'none') {
    return renderSupervisionScan(await scanSupervision(state, { itemLimit: 20 }))
  }

  if (target.kind === 'workspace') {
    const scan = await scanSupervision(state, { workspace: input.workspace, itemLimit: 20, includeAll: true })
    const lines = [renderSupervisionScan(scan, { limit: 20 }), '', '## 工作区改动证据', await collectGitEvidence(target.project.path)]
    return lines.join('\n')
  }

  if (target.kind === 'session') {
    const summary = target.record.summary
    const q = summary.assessment
    const project = { name: target.workspaceName, path: target.workspacePath }
    const lines = [
      `会话监督复核：${target.sessionId || input.session_id}（工作区 ${project.path}）`,
      `活跃度：${summary.active ? '正在执行（有未结束回合且近期活跃）' : summary.stale ? '长时间无新账本事件，可能跑长命令或已中断' : '当前空闲（回合已结束）'}`,
      `状态：${summary.status || '(未知)'}${summary.endReason ? ` / ${summary.endReason}` : ''}，验证门禁：${summary.verification || '无'}`,
      `未完成待办 ${summary.openTodos.length} 项：${summary.openTodos.join('；') || '无'}`,
      `最近提示词：${summary.prompt || '(未读到)'}`,
      `质量判定：${q.label} — ${q.reason}`,
      '',
      '## 工作区改动证据',
      await collectGitEvidence(project.path),
    ]
    if (input.deep === true) {
      const deep = await deepReviewProject(state, project, { goal: summary.goal || summary.prompt, claims: lines.slice(0, 8).join('\n') })
      lines.push('', `## 独立只读复审（结论：${verdictLabel(deep.verdict)}）`, deep.text)
    }
    return lines.join('\n')
  }

  const entries = pickRunEntries({ ...target, inputTaskId: input.task_id })
  const lines = [
    `运行 ${target.run.id}（状态 ${target.run.status}，${target.liveBoard ? '本进程实时看板' : '磁盘只读记录'}）复核结果：`,
  ]
  const remediateTasks = []
  for (const entry of entries) {
    const taskRecord = entry.recordId ? await loadTaskRecord(entry.projectPath || target.project.path, entry.recordId).catch(() => null) : null
    let quality = assessRunEntry(entry)
    if (taskRecord && entry.status === 'completed' && quality.verdict === 'pass' && Array.isArray(taskRecord.files) && taskRecord.files.length > 0 && taskRecord.verification !== 'verified') {
      quality = assessRunEntry({ ...entry, changedCount: taskRecord.files.length })
    }
    const project = { name: entry.project || target.project.name, path: entry.projectPath || target.project.path }
    lines.push(
      '',
      `### 任务 ${entry.id}（${project.path}）`,
      `状态：${entry.status}${entry.skipped ? '（跳过）' : ''}，尝试次数 ${entry.attempt || 1}，验证门禁：${entry.verification || '无'}`,
      `目标：${entry.spec?.goal || '(未记录)'}`,
      `验收标准：${entry.spec?.acceptance || '(未记录)'}`,
      `未完成待办 ${(entry.openTodos ?? []).length} 项：${(entry.openTodos ?? []).join('；') || '无'}`,
      `进度/错误：${entry.lastProgress || entry.error || '无'}`,
      `自述结论摘录：\n${(taskRecord?.conclusion || entry.text || '(无)').slice(0, 1200)}`,
      `交接文件：${Array.isArray(entry.handoff?.files) && entry.handoff.files.length ? entry.handoff.files.join(', ') : taskRecord?.files?.slice(0, 20).join(', ') || '(无记录)'}`,
      `质量判定：${quality.label} — ${quality.reason}`,
      await collectGitEvidence(project.path),
    )
    remediateTasks.push({ entry, quality, project })
  }
  if (input.deep === true && remediateTasks.length) {
    const first = remediateTasks[0]
    const deep = await deepReviewProject(state, first.project, {
      goal: first.entry.spec?.goal || '',
      acceptance: first.entry.spec?.acceptance || '',
      claims: first.entry.text || first.entry.error || '',
    })
    lines.push('', `## 独立只读复审（任务 ${first.entry.id}，结论：${verdictLabel(deep.verdict)}）`, deep.text)
  }
  return lines.join('\n')
}
