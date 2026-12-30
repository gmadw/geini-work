// AI生成
// 多工作区运行看板的纯状态模型：状态判定、序列化、重启中断标记与展示摘要。
// 不碰文件、时钟或进程：RunBoard 与持久化层负责持有时间戳并调用这里的不变量。
import { normalizeHandoff, specExtras, taskViewExtras } from './handoff.ts'
import { normalizeAcpMeta, normalizeUsage } from './run-meta.ts'
export { normalizeAcpMeta, normalizeUsage } from './run-meta.ts'

export const RUN_STATUSES = Object.freeze(['queued', 'running', 'gate_pending', 'completed', 'failed', 'cancelled', 'interrupted'])

export const TASK_STATUSES = Object.freeze(['queued', 'running', 'gate_pending', 'completed', 'failed', 'cancelled', 'skipped', 'interrupted'])

const ACTIVE_RUNS = new Set(['queued', 'running', 'gate_pending'])
const ACTIVE_TASKS = new Set(['queued', 'running', 'gate_pending'])
export const INTERRUPTED_MESSAGE = '进程退出或宿主关闭导致运行中断，未自动重放；确认现场后可用「重试」或「续做」重新发起'

export function isRunActive(status) {
  return ACTIVE_RUNS.has(String(status ?? ''))
}

export function isTaskActive(status) {
  return ACTIVE_TASKS.has(String(status ?? ''))
}

function text(value, limit = 0) {
  const result = String(value ?? '')
  return limit > 0 && result.length > limit ? `${result.slice(0, limit)}…` : result
}

function strList(value, limit = 20) {
  if (!Array.isArray(value)) return []
  return value.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, limit)
}

function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback
}

export function runCounts(tasks = []) {
  const counts = { total: tasks.length, queued: 0, running: 0, gate_pending: 0, completed: 0, failed: 0, cancelled: 0, skipped: 0, interrupted: 0, active: 0, ok: 0 }
  for (const task of tasks) {
    const status = oneOf(task?.status, TASK_STATUSES, 'queued')
    counts[status] += 1
    if (isTaskActive(status)) counts.active += 1
    if (task?.ok) counts.ok += 1
  }
  return counts
}

function normalizeSpec(raw: any = {}) {
  return {
    id: String(raw.id ?? ''),
    project: text(raw.project),
    agent: text(raw.agent),
    goal: text(raw.goal),
    context: text(raw.context),
    acceptance: text(raw.acceptance),
    constraints: strList(raw.constraints),
    notes: text(raw.notes),
    files: strList(raw.files),
    dependsOn: strList(raw.dependsOn),
    space: text(raw.space),
    continues: text(raw.continues),
    model: text(raw.model),
    retries: Math.max(0, Math.floor(Number(raw.retries) || 0)),
    fallbackAgent: text(raw.fallbackAgent),
    fallbackModel: text(raw.fallbackModel),
    timeoutMs: Math.max(0, Number(raw.timeoutMs) || 0),
    bestOf: Math.max(0, Math.floor(Number(raw.bestOf) || 0)),
    runtime: text(raw.runtime),
    ...specExtras(raw),
  }
}

function normalizeApprovalTicket(raw: any = {}) {
  if (!raw || typeof raw !== 'object' || !raw.stageId) return null
  return {
    id: text(raw.id),
    stageId: text(raw.stageId),
    kind: 'approve',
    status: oneOf(raw.status, ['pending', 'approved', 'rejected', 'expired', 'superseded'], 'pending'),
    createdAt: Number(raw.createdAt) || 0,
    decidedAt: Number(raw.decidedAt) || 0,
    question: text(raw.question, 600),
    source: text(raw.source, 80),
  }
}

function normalizeSopWhen(raw: any) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const on = oneOf(String(raw.on ?? 'success').toLowerCase(), ['success', 'failure', 'always'], 'success')
  const stages = {}
  if (raw.stages && typeof raw.stages === 'object' && !Array.isArray(raw.stages)) {
    for (const [id, cond] of Object.entries(raw.stages as Record<string, any>)) {
      if (!cond || typeof cond !== 'object') continue
      const entry: any = {}
      if (typeof cond.status === 'string' && cond.status) entry.status = cond.status
      if (typeof cond.gate === 'string' && cond.gate) entry.gate = cond.gate
      if (Object.keys(entry).length) stages[id] = entry
    }
  }
  return { on, ...(Object.keys(stages).length ? { stages } : {}) }
}

function normalizeSopMeta(raw: any) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const approvals = (Array.isArray(raw.approvals) ? raw.approvals : []).map(normalizeApprovalTicket).filter(Boolean)
  return {
    name: text(raw.name),
    version: Math.max(0, Number(raw.version) || 0),
    templateHash: text(raw.templateHash),
    input: text(raw.input, 4000),
    inputHash: text(raw.inputHash),
    source: text(raw.source, 500),
    recordPath: text(raw.recordPath, 600),
    approvals,
  }
}

export function normalizeStoredTask(raw: any = {}) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null
  const status = oneOf(raw.status, TASK_STATUSES, 'queued')
  const spec = normalizeSpec(raw.spec ?? raw)
  const gateSource = raw.gate ?? raw.spec?.gate
  const whenSource = raw.when ?? raw.spec?.when
  return {
    id: String(raw.id),
    spec,
    project: text(raw.project || spec.project),
    projectPath: text(raw.projectPath),
    agent: text(raw.agent || spec.agent),
    model: text(raw.model || spec.model),
    recordId: text(raw.recordId || `${raw.runId ?? ''}-${raw.id}`),
    continueFrom: text(raw.continueFrom || spec.continues),
    status,
    attempt: Math.max(0, Number(raw.attempt) || 0),
    currentTool: text(raw.currentTool, 120),
    lastProgress: text(raw.lastProgress, 400),
    toolCount: Math.max(0, Number(raw.toolCount) || 0),
    awaitingPermission: false,
    startedAt: Number(raw.startedAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    finishedAt: Number(raw.finishedAt) || 0,
    durationMs: Math.max(0, Number(raw.durationMs) || 0),
    ok: raw.ok === true,
    skipped: raw.skipped === true || status === 'skipped',
    error: text(raw.error, 2000),
    text: text(raw.text, 6000),
    summary: text(raw.summary, 300),
    verification: raw.verification ?? null,
    openTodos: strList(raw.openTodos, 20),
    artifact: text(raw.artifact),
    resumed: raw.resumed === true,
    handoff: normalizeHandoff(raw.handoff),
    // 外部 ACP runner 的运行证据与用量：usageKnown=false 表示 runner 未上报（订阅制常见），费用未知而不是 0。
    runtime: text(raw.runtime || spec.runtime, 120),
    usageKnown: raw.usageKnown === true ? true : raw.usageKnown === false ? false : null,
    usage: normalizeUsage(raw.usage),
    cost: typeof raw.cost === 'number' && Number.isFinite(raw.cost) ? raw.cost : null,
    acp: normalizeAcpMeta(raw.acp),
    // SOP 阶段字段：闸门、when 条件、输入/结果哈希、审批票据与阶段备注（普通 Route 任务为空值）。
    gate: gateSource === 'verify' || gateSource === 'approve' ? gateSource : null,
    gateResult: raw.gateResult === undefined || raw.gateResult === null ? null : text(raw.gateResult, 40),
    when: normalizeSopWhen(whenSource),
    inputHash: text(raw.inputHash),
    resultHash: text(raw.resultHash),
    note: text(raw.note, 500),
    reused: raw.reused === true,
    whenSkipped: raw.whenSkipped === true,
    approvalTicket: normalizeApprovalTicket(raw.approvalTicket),
  }
}

export function normalizeStoredRun(raw: any = {}) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null
  const tasks = (Array.isArray(raw.tasks) ? raw.tasks : []).map(normalizeStoredTask).filter(Boolean)
  if (!tasks.length) return null
  const status = oneOf(raw.status, RUN_STATUSES, 'interrupted')
  const sop = normalizeSopMeta(raw.sop)
  return {
    id: String(raw.id),
    sessionId: text(raw.sessionId),
    title: text(raw.title || tasks[0].spec.goal.slice(0, 60), 120),
    background: raw.background !== false,
    action: ['route', 'retry', 'continue', 'sop'].includes(raw.action) ? raw.action : 'route',
    sourceRunId: text(raw.sourceRunId),
    status,
    createdAt: Number(raw.createdAt) || 0,
    startedAt: Number(raw.startedAt) || 0,
    finishedAt: Number(raw.finishedAt) || 0,
    updatedAt: Number(raw.updatedAt) || Date.now(),
    durationMs: Math.max(0, Number(raw.durationMs) || 0),
    summary: text(raw.summary, 400),
    error: text(raw.error, 1000),
    ...(sop ? { sop } : {}),
    tasks,
  }
}

export function serializeRun(run) {
  return normalizeStoredRun(JSON.parse(JSON.stringify({
    ...run,
    status: run.status,
    tasks: run.tasks,
  })))
}

export function interruptStaleRuns(runs = [], now = Date.now()) {
  const interruptedIds = []
  for (const run of runs) {
    if (!isRunActive(run.status)) continue
    // gate_pending 是持久审批票据：重启后票据仍 pending，不按"运行中断"收尾——
    // 进程恢复时不重跑前面阶段，等用户用 resume 重发审批请求或显式拒绝。
    if (run.status === 'gate_pending') continue
    run.status = 'interrupted'
    run.error = INTERRUPTED_MESSAGE
    run.summary = '运行中断，未自动重放'
    run.finishedAt = run.finishedAt || now
    run.updatedAt = now
    if (run.startedAt) run.durationMs = Math.max(0, now - run.startedAt)
    for (const task of run.tasks) {
      if (!isTaskActive(task.status)) continue
      task.status = 'interrupted'
      task.ok = false
      task.error = INTERRUPTED_MESSAGE
      task.currentTool = ''
      task.awaitingPermission = false
      task.finishedAt = now
      task.updatedAt = now
      if (task.startedAt) task.durationMs = Math.max(0, now - task.startedAt)
    }
    interruptedIds.push(run.id)
  }
  return interruptedIds
}

export function taskView(task, run) {
  const goal = task.spec?.goal ?? ''
  return {
    id: task.id,
    runId: run.id,
    runTitle: run.title,
    runStatus: run.status,
    runBackground: run.background,
    recordId: task.recordId,
    project: task.project,
    projectPath: task.projectPath,
    agent: task.agent,
    model: task.model,
    goal: text(goal, 600),
    acceptance: text(task.spec?.acceptance, 600),
    dependsOn: [...(task.spec?.dependsOn ?? [])],
    continues: task.continueFrom || task.spec?.continues || '',
    status: task.status,
    ok: task.ok === true,
    skipped: task.skipped === true,
    attempt: task.attempt,
    currentTool: task.status === 'running' ? task.currentTool : '',
    lastProgress: text(task.lastProgress, 240),
    toolCount: task.toolCount,
    awaitingPermission: task.awaitingPermission === true,
    startedAt: task.startedAt,
    updatedAt: task.updatedAt,
    finishedAt: task.finishedAt,
    durationMs: task.durationMs || (task.startedAt && !task.finishedAt ? Date.now() - task.startedAt : 0),
    error: text(task.error, 600),
    summary: text(task.summary || (task.ok ? task.text.split('\n')[0] : ''), 240),
    resultText: text(task.text, 1200),
    verification: task.verification ?? null,
    openTodos: [...(task.openTodos ?? [])],
    artifact: task.artifact || '',
    resumed: task.resumed === true,
    ...(task.spec?.runtime || task.runtime ? { runtime: task.spec?.runtime || task.runtime } : {}),
    ...(task.usageKnown === true || task.usageKnown === false ? { usageKnown: task.usageKnown } : {}),
    ...(task.usage ? { usage: task.usage } : {}),
    ...(task.cost !== null && task.cost !== undefined ? { cost: task.cost } : {}),
    ...(task.acp ? { acp: task.acp } : {}),
    ...(task.gate ? { gate: task.gate, gateResult: task.gateResult ?? null } : {}),
    ...(task.note ? { note: task.note } : {}),
    ...(task.reused === true ? { reused: true } : {}),
    ...taskViewExtras(task),
  }
}

export function runView(run) {
  return {
    id: run.id,
    title: run.title,
    background: run.background,
    action: run.action,
    sourceRunId: run.sourceRunId || '',
    status: run.status,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    updatedAt: run.updatedAt,
    durationMs: run.durationMs,
    summary: run.summary || '',
    error: run.error || '',
    ...(run.sop
      ? {
          sop: {
            name: run.sop.name,
            version: run.sop.version,
            templateHash: run.sop.templateHash,
            inputHash: run.sop.inputHash,
            recordPath: run.sop.recordPath,
            approvals: (run.sop.approvals ?? []).map(item => ({
              stageId: item.stageId,
              status: item.status,
              createdAt: item.createdAt,
              decidedAt: item.decidedAt,
              source: item.source || '',
            })),
          },
        }
      : {}),
    counts: runCounts(run.tasks),
    tasks: run.tasks.map(task => taskView(task, run)),
  }
}

function runRank(status) {
  if (isRunActive(status)) return 0
  if (status === 'interrupted') return 1
  return 2
}

export function boardSnapshot(runs = [], { sessionId = '', projects = [], pendingPermissions = [], limit = 30 }: any = {}) {
  const sorted = [...runs].sort((left, right) => {
    const rank = runRank(left.status) - runRank(right.status)
    return rank || (right.createdAt || 0) - (left.createdAt || 0)
  })
  const active = sorted.filter(run => isRunActive(run.status))
  const rest = sorted.filter(run => !isRunActive(run.status)).slice(0, Math.max(1, limit))
  const visible = [...active, ...rest]
  const views = visible.map(runView)

  const byPath = new Map()
  const workspace = project => {
    const key = project.path
    if (!byPath.has(key)) {
      byPath.set(key, {
        name: project.name,
        path: project.path,
        description: project.description ?? '',
        counts: { active: 0, running: 0, completed: 0, failed: 0, interrupted: 0, cancelled: 0, skipped: 0, total: 0 },
        runIds: [],
      })
    }
    return byPath.get(key)
  }
  for (const project of projects) workspace(project)
  for (const run of visible) {
    for (const task of run.tasks) {
      if (!task.projectPath) continue
      workspace({ name: task.project, path: task.projectPath }).runIds.push(run.id)
    }
  }
  const workspaces = [...byPath.values()].map(item => {
    const ownRuns = views
      .map(view => ({ ...view, tasks: view.tasks.filter(task => task.projectPath === item.path) }))
      .filter(view => view.tasks.length)
    const seenTasks = new Map()
    for (const own of ownRuns) for (const task of own.tasks) seenTasks.set(task.id + ':' + own.id, task)
    const uniqueTasks = [...seenTasks.values()]
    item.counts = {
      active: uniqueTasks.filter(task => isTaskActive(task.status)).length,
      running: uniqueTasks.filter(task => task.status === 'running').length,
      completed: uniqueTasks.filter(task => task.status === 'completed').length,
      failed: uniqueTasks.filter(task => task.status === 'failed').length,
      skipped: uniqueTasks.filter(task => task.status === 'skipped').length,
      interrupted: uniqueTasks.filter(task => task.status === 'interrupted').length,
      cancelled: uniqueTasks.filter(task => task.status === 'cancelled').length,
      total: uniqueTasks.length,
    }
    item.runIds = [...new Set(item.runIds)]
    return { ...item, runs: ownRuns }
  })
  workspaces.sort((left, right) => right.counts.active - left.counts.active || right.counts.total - left.counts.total)

  return {
    sessionId,
    updatedAt: Date.now(),
    activeRuns: active.length,
    pendingPermissions: pendingPermissions.map(item => ({
      id: item.id,
      runId: item.runId,
      taskId: item.taskId,
      project: item.project,
      question: item.question,
      at: item.at,
    })),
    runs: views,
    workspaces,
  }
}

function statusLabel(task) {
  if (task.awaitingPermission) return '等待授权'
  return {
    queued: '排队中',
    running: '运行中',
    gate_pending: '等待闸门',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
    skipped: '已跳过',
    interrupted: '已中断',
  }[task.status] ?? task.status
}

export function renderRunsText(runs = [], { limit = 8, project = '' }: any = {}) {
  const wanted = String(project ?? '').trim().toLowerCase()
  const selected = runs
    .filter(run => !wanted || run.tasks.some(task => task.project.toLowerCase() === wanted || task.projectPath.toLowerCase().includes(wanted)))
    .sort((left, right) => (isRunActive(right.status) ? 1 : 0) - (isRunActive(left.status) ? 1 : 0) || right.createdAt - left.createdAt)
    .slice(0, Math.max(1, limit))
  if (!selected.length) return '## 多工作区运行\n暂无后台或看板运行记录。用 Route run_in_background=true 可在后台并行推进多个工作区。'
  const lines = ['## 多工作区运行（运行 id 供 RouteManage 使用）']
  for (const run of selected) {
    const counts = runCounts(run.tasks)
    lines.push(`- run_id=${run.id} [${run.status}] ${run.title}（完成 ${counts.completed}/${counts.total}${counts.active ? `，进行中/排队 ${counts.active}` : ''}）`)
    for (const task of run.tasks.slice(0, 12)) {
      const mark = task.verification === 'verified' ? ' · 已验证' : task.verification === 'unverified' ? ' · 未验证' : ''
      const detail = task.status === 'running'
        ? `${task.currentTool ? `当前工具 ${task.currentTool} · ` : ''}${task.lastProgress || '执行中'}`
        : task.ok
          ? (task.summary || task.text.slice(0, 100))
          : task.error || task.summary
      const branchNote = task.handoff?.branch ? ` · 分支 ${task.handoff.branch}（${task.handoff.mergeStatus}）` : task.handoff?.patchPath ? ' · 有补丁交接' : ''
      lines.push(`  - [${task.id}] ${task.project} · ${statusLabel(task)}${mark}${branchNote}${detail ? `：${text(detail, 140)}` : ''}`)
    }
  }
  lines.push('用 RouteManage action="status" run_id="…" 查看单次详情，action="cancel" 取消，action="retry" / "continue" 重试或续做，worktree 分支用 action="merge" 合并。不要空转轮询后台任务。')
  return lines.join('\n')
}
