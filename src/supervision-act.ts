// Supervise 工具的整改干预：内存队列/会话收件箱投递、本看板续做或重试、派带监督闭环的整改执行 Agent。
// 目标定位与证据复核在同目录 supervision-review.ts（单向依赖，避免环）。

import { normalizeTask } from '../core/assistant/plan.ts'
import { isRunActive } from '../core/assistant/runs.ts'
import { assessRunEntry, buildSupervisionFeedback } from '../core/assistant/supervision.ts'
import { prepareDispatch } from './assistant-dispatch.ts'
import { loadTaskRecord } from './task-record.ts'
import { appendSessionDirective, queueWorkerDirective } from './supervision-inbox.ts'
import { deepReviewProject, verdictLabel } from './supervision-evidence.ts'
import { ensureProjectInState, locateSupervisionTarget, pickRunEntries, reviewTarget } from './supervision-review.ts'

export { locateSupervisionTarget, reviewTarget }

function remediationNote(quality, { goal = '', acceptance = '', note = '', issues = [] }: any = {}) {
  const labels = [...new Set([...(quality?.flags ?? []).map(flag => flag.label), ...issues.map(item => String(item).trim()).filter(Boolean)])]
  return [
    '上一次提交未通过助理质量监督，请针对下列问题返工并完成验证：',
    ...labels.map(label => `- ${label}`),
    '要求：对照原目标与验收标准逐项完成遗漏内容，用工具运行测试/构建检查拿到通过证据后用 TodoWrite 更新待办；不要只汇报进度。确有外部阻塞时写明阻塞原因、已尝试办法与所需条件。',
    goal ? `原目标：${goal.slice(0, 400)}` : '',
    acceptance ? `原验收标准：${acceptance.slice(0, 400)}` : '',
    note ? `监督补充要求：${note}` : '',
  ].filter(Boolean).join('\n')
}

async function dispatchRemediation(state, { project, specBase = null, quality, note = '', issues = [], acceptance = '', fromRunId = '', background = true }: any) {
  await ensureProjectInState(state, project.path)
  const goal = specBase?.goal || `完成 ${project.name} 中未达标的工作`
  const combinedNote = remediationNote(quality, { goal, acceptance: acceptance || specBase?.acceptance || '', note, issues })
  const spec = normalizeTask({
    id: `sup-${Date.now().toString(36).slice(-6)}`,
    project: project.name || project.path,
    goal: `${goal}\n\n【助理监督整改任务】${combinedNote}`,
    context: `这是一次质量整改派发，源自运行 ${fromRunId || '外部会话/工作区'}。请结合工作区现状与上次交付直接补齐缺口，不要推倒重来。`,
    acceptance: acceptance || specBase?.acceptance || '逐项满足原验收标准；修改文件后运行相关测试/构建检查并通过；未满足项不得声称已完成。',
    continues: specBase?.continues || '',
    read_only: false,
  }, 0)
  const prepared = await prepareDispatch(state, { tasks: [spec], supervise: true }, { checkRepeats: false })
  if (!state.runs) throw new Error('当前助理会话没有可用的运行看板，无法后台派发整改任务')
  const { run } = await state.runs.start(prepared, { state, background, action: 'route', title: `监督整改：${project.name}`.slice(0, 80) })
  return { action: 'dispatch', runId: run.id, taskId: run.tasks[0]?.id, project: project.name, projectPath: project.path }
}

export async function steerTarget(state, input: any = {}) {
  const mode = String(input.mode || 'auto').trim()
  const allowedModes = new Set(['auto', 'continue', 'retry', 'dispatch', 'message'])
  if (!allowedModes.has(mode)) throw new Error(`不支持的 mode "${mode}"：可选 auto / continue / retry / dispatch / message`)

  const target = await locateSupervisionTarget(state, input)
  const note = String(input.note || input.message || '').trim()
  const issues = Array.isArray(input.issues) ? input.issues.map(String).filter(Boolean) : []

  if (target.kind === 'none') {
    if (mode === 'dispatch' && input.goal && input.workspace) {
      const project = await ensureProjectInState(state, input.workspace)
      const result = await dispatchRemediation(state, {
        project,
        specBase: { goal: String(input.goal), acceptance: String(input.acceptance || ''), continues: '' },
        quality: { flags: [] },
        note,
        acceptance: String(input.acceptance || ''),
        background: input.background !== false,
      })
      return `已按指定目标派发监督整改任务：run_id=${result.runId}，task_id=${result.taskId}，工作区=${result.projectPath}（后台执行，监督闭环自动复查未验证项）。`
    }
    throw new Error('steer 需要指定 run_id（可加 task_id）、session_id，或用 mode="dispatch" + workspace + goal 直接派发新任务')
  }

  if (target.kind === 'workspace') {
    if (mode === 'dispatch' && input.goal) {
      const result = await dispatchRemediation(state, {
        project: target.project,
        specBase: { goal: String(input.goal), acceptance: String(input.acceptance || ''), continues: '' },
        quality: { flags: [] },
        note,
        acceptance: String(input.acceptance || ''),
        background: input.background !== false,
      })
      return `已派发监督任务到 ${target.project.path}：run_id=${result.runId}，task_id=${result.taskId}`
    }
    throw new Error('steer 目标指定了 workspace 但缺少 run_id / session_id：先用 Supervise action="scan" 找到具体运行或会话句柄再监督')
  }

  if (target.kind === 'session') {
    const summary = target.record.summary
    const project = { name: target.workspaceName, path: target.workspacePath }
    if (input.deep === true) {
      const deep = await deepReviewProject(state, project, { goal: summary.goal || summary.prompt, claims: summary.prompt })
      issues.push(`独立只读复审（${verdictLabel(deep.verdict)}）：${deep.text.slice(0, 1200)}`)
    }
    const msg = buildSupervisionFeedback(summary.assessment, { goal: summary.goal || summary.prompt, note: [note, ...issues].filter(Boolean).join('；') })
    if (mode === 'message' || (summary.active && mode === 'auto')) {
      const { id, inbox } = await appendSessionDirective(project.path, target.record.sessionId, {
        message: msg,
        from: 'supervise-tool',
        fromSession: state.agent?.session?.id || '',
      })
      return [
        `已向会话 ${target.record.sessionId}（${project.path}）投递监督指令（id=${id}，收件箱 ${inbox}）。`,
        summary.active
          ? '该会话当前正在执行：它下次尝试 end_turn 提交结果前会收到这条指令并继续整改（不会直接打断正在运行的工具）。'
          : '注意：该会话当前没有正在运行的回合，指令已写入其收件箱，会在它下次运行并尝试结束回合时生效。若要立即整改产物，请用 mode="dispatch"。',
      ].join('\n')
    }
    const result = await dispatchRemediation(state, {
      project,
      specBase: { goal: summary.goal || summary.prompt, acceptance: String(input.acceptance || ''), continues: '' },
      quality: summary.assessment,
      note,
      issues,
      acceptance: String(input.acceptance || ''),
      background: input.background !== false,
    })
    return `目标会话当前不在执行中，已改为在该工作区派发监督整改任务：run_id=${result.runId}，task_id=${result.taskId}，项目=${project.path}。`
  }

  // kind === 'run'
  const entry = pickRunEntries({ ...target, inputTaskId: input.task_id })[0]
  const project = { name: entry.project || target.project.name, path: entry.projectPath || target.project.path }
  const taskRecord = entry.recordId ? await loadTaskRecord(project.path, entry.recordId).catch(() => null) : null
  const quality = assessRunEntry(entry)
  if (input.deep === true) {
    const deep = await deepReviewProject(state, project, { goal: entry.spec?.goal || '', acceptance: entry.spec?.acceptance || '', claims: entry.text || entry.error || '' })
    issues.push(`独立只读复审（${verdictLabel(deep.verdict)}）：${deep.text.slice(0, 1200)}`)
    if (deep.verdict === 'fail' || deep.verdict === 'suspect') {
      quality.flags.push({ code: 'deep_review_gap', severity: deep.verdict === 'fail' ? 'high' : 'medium', label: `独立只读复审判定${verdictLabel(deep.verdict)}` })
      if (deep.verdict === 'fail') quality.verdict = 'fail'
    }
  }
  const extraNote = [note, ...issues].filter(Boolean).join('\n')
  const feedbackMsg = buildSupervisionFeedback(quality, { goal: entry.spec?.goal || '', acceptance: entry.spec?.acceptance || '', note: extraNote })
  const activeRun = isRunActive(target.run.status)
  const entrySettled = !['queued', 'running'].includes(entry.status)

  if (mode === 'message' || ((mode === 'auto' || mode === 'continue') && activeRun)) {
    if (target.board && activeRun) {
      if (entrySettled) {
        throw new Error(`任务 ${entry.id} 已结束（${entry.status}），但运行 ${target.run.id} 仍有其它任务在跑：不能向已结束的 Worker 注入；请等运行结束后再 continue，或显式用 mode="dispatch"`)
      }
      queueWorkerDirective(target.boardState ?? state, {
        taskId: entry.id,
        runId: target.run.id,
        message: feedbackMsg,
        from: 'supervise-tool',
      })
      return `已把监督整改指令放入运行 ${target.run.id} / 任务 ${entry.id} 的内存队列：该 Worker 下次尝试结束回合前会收到并继续整改。`
    }
    if (!target.board) {
      const ownerSessionId = target.run.sessionId
      if (ownerSessionId) {
        const { id } = await appendSessionDirective(target.storageCwd, ownerSessionId, {
          message: `[助理监督] 你发起的后台运行 ${target.run.id} 中任务 ${entry.id} 存在质量问题，请使用 RouteManage 查看并用 continue 监督它完成整改。\n\n${feedbackMsg}`,
          from: 'supervise-tool',
          runId: target.run.id,
          taskId: entry.id,
        })
        return `运行来自其它会话（session_id=${ownerSessionId}）：已把监督提示投递到该 Router 会话收件箱（id=${id}），由其 Agent 处理。若要直接在本会话派发整改执行 Agent，请用 mode="dispatch"。`
      }
      throw new Error(`运行 ${target.run.id} 不在本进程活跃看板里：无法向其 Worker 注入内存队列，请用 mode="dispatch" 派发整改任务`)
    }
  }

  if ((mode === 'auto' || mode === 'continue') && target.board && !activeRun) {
    const noteText = remediationNote(quality, { goal: entry.spec?.goal || '', acceptance: entry.spec?.acceptance || '', note: extraNote })
    const run = await target.board.continueRun(target.run.id, { taskId: entry.id, note: noteText, supervise: true, state: target.boardState ?? state })
    return [
      `已对运行 ${target.run.id} 的任务 ${entry.id} 发起续做整改（复用上次对话记录），新 run_id=${run.id}。`,
      `发现的问题：${quality.reason}`,
      '整改运行已开启自动质量监督闭环：若续做后仍未完成或未通过验证，会在限定轮数内自动再督促。',
    ].join('\n')
  }
  if (mode === 'retry' && target.board) {
    if (activeRun) throw new Error(`运行 ${target.run.id} 仍在进行中，不能 retry：先取消或改用 mode="message"`)
    const run = await target.board.retryRun(target.run.id, { taskId: entry.id, state: target.boardState ?? state })
    return `已重试运行 ${target.run.id} 的任务 ${entry.id}，新 run_id=${run.id}（全新对话重跑）。`
  }

  // mode === 'dispatch' 或外部落盘运行的 auto/continue
  const hasRecord = Boolean(entry.recordId && taskRecord)
  const result = await dispatchRemediation(state, {
    project,
    specBase: {
      goal: entry.spec?.goal || '完成未达标任务',
      acceptance: entry.spec?.acceptance || '',
      continues: hasRecord ? entry.recordId : '',
    },
    quality,
    note: extraNote,
    acceptance: String(input.acceptance || ''),
    fromRunId: target.run.id,
    background: input.background !== false,
  })
  return `已针对运行 ${target.run.id} / 任务 ${entry.id} 的不达标问题（${quality.reason}）派发监督整改执行 Agent：run_id=${result.runId}，task_id=${result.taskId}，工作区=${project.path}${hasRecord ? '（已挂载上次任务记录上下文）' : ''}。`
}
