// 跨工作区任务质量监督：质量判定、会话账本提炼、工作区合并与监督反馈文本。
// 纯函数，不读文件、不碰时钟与网络；时间戳由调用方传入。

import { normalizeName, normalizeProject } from './registry.ts'

export const VERDICT_LABELS = Object.freeze({
  running: '运行中',
  pass: '良好',
  suspect: '存疑',
  fail: '不达标',
  inactive: '未完结（取消/跳过/中断）',
})

const WRITE_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit'])
const NON_ACTIONABLE_STATUSES = new Set(['cancelled', 'skipped', 'interrupted'])
const ADMISSION_PATTERNS = [
  /(?:尚未|还没|未能)(?:完成|通过|实现|修复|跑完)/,
  /未通过(?:测试|验收|构建|编译)/,
  /以下[^。\n]{0,18}未完成/,
]

function asText(value) {
  return String(value ?? '').trim()
}

function todoTexts(openTodos) {
  if (!Array.isArray(openTodos)) return []
  return openTodos
    .map(item => (typeof item === 'string' ? item : asText(item?.content)))
    .filter(Boolean)
    .slice(0, 20)
}

export function normalizeWorkspacePath(value) {
  const raw = asText(value).replace(/\\/g, '/')
  if (!raw) return ''
  return raw.length > 1 ? raw.replace(/\/+$/, '') : raw
}

export function sameWorkspacePath(left, right) {
  return normalizeWorkspacePath(left).toLowerCase() === normalizeWorkspacePath(right).toLowerCase()
}

// 质量分级：运行中只挂风险提示不判失败；结束后按硬失败（未完成/未验证）与软风险（自述缺口/证据单薄）分级。
export function assessTaskQuality(input: any = {}, { maxSupervisionRounds = 2, supervisionRounds: optionRounds = undefined }: any = {}) {
  const status = asText(input.status)
  const active = input.active === true || status === 'queued' || status === 'running'
  const cancelledLike = status === 'cancelled' || status === 'skipped' || input.cancelled === true
  const openTodos = todoTexts(input.openTodos)
  const text = asText(input.text ?? input.conclusion)
  const goal = asText(input.goal)
  const acceptance = asText(input.acceptance)
  const ok = input.ok === true || (input.ok === undefined && status === 'completed')
  const flags: { code: string; severity: string; label: string }[] = []

  const interrupted = !active && status === 'interrupted'
  if (!active && !cancelledLike && !interrupted) {
    if (input.ok === false || status === 'failed') {
      flags.push({
        code: 'unfinished_task',
        severity: 'high',
        label: `任务未成功完成（${input.endReason || status || '失败'}）${asText(input.error) ? `：${asText(input.error).slice(0, 160)}` : ''}`,
      })
    }
    if (openTodos.length > 0 || input.endReason === 'unfinished_todos') {
      flags.push({
        code: 'open_todos',
        severity: 'high',
        label: `仍有 ${openTodos.length || 1} 项未完成待办${openTodos.length ? `：${openTodos.slice(0, 5).join('；').slice(0, 200)}` : ''}`,
      })
    }
    const changedCount = Number(input.changedCount) || 0
    if (input.verification === 'unverified' || (changedCount > 0 && input.verification !== 'verified')) {
      flags.push({
        code: 'unverified_changes',
        severity: 'high',
        label: input.verification === 'unverified'
          ? '修改了文件但完成门禁判定为未验证（unverified），缺少测试/检查通过证据'
          : `存在 ${changedCount} 个文件改动，但缺少验证通过记录`,
      })
    }
    const visibleEmpty = typeof input.visibleChars === 'number' && input.visibleChars === 0
    if (ok && (text.length === 0 || visibleEmpty) && (goal || acceptance)) {
      flags.push({ code: 'empty_submission', severity: 'high', label: '任务标记完成，但没有产出任何结论或交付说明' })
    }
    const admissionHit = text.length > 0 && ADMISSION_PATTERNS.some(pattern => pattern.test(text))
    if (admissionHit) {
      flags.push({ code: 'self_reported_gap', severity: 'medium', label: '交付说明中自述仍有未完成、未实现或未通过项' })
    }
    const unfinishedNudges = Number(input.unfinishedNudges) || 0
    const verificationNudges = Number(input.verificationNudges) || 0
    if (unfinishedNudges >= 2 || verificationNudges >= 2) {
      flags.push({
        code: 'repeated_gate_nudges',
        severity: 'medium',
        label: `收尾时多次触发完成门禁提醒（待办提醒 ${unfinishedNudges} 次，验证提醒 ${verificationNudges} 次）才结束`,
      })
    }
    if (ok && text.length > 0 && text.length < 40 && acceptance.length >= 8) {
      flags.push({ code: 'thin_submission', severity: 'medium', label: '结论过于简略，看不出是否逐条满足验收标准' })
    }
  }

  const verdict = active
    ? 'running'
    : cancelledLike || interrupted
      ? 'inactive'
      : flags.some(flag => flag.severity === 'high')
        ? 'fail'
        : flags.some(flag => flag.severity === 'medium') ? 'suspect' : 'pass'

  const supervisionRounds = Number(optionRounds ?? input.supervisionRounds) || 0
  const maxRounds = Math.max(0, Number(maxSupervisionRounds) || 0)
  const budgetExhausted = supervisionRounds >= maxRounds
  const autoActionable = (verdict === 'fail' || verdict === 'suspect') && !budgetExhausted

  return {
    verdict,
    label: VERDICT_LABELS[verdict] ?? verdict,
    flags,
    codes: flags.map(flag => flag.code),
    autoActionable,
    supervisionRounds,
    reason: flags.length
      ? flags.map(flag => flag.label).join('；')
      : active ? '任务仍在执行中' : cancelledLike || status === 'interrupted' ? `状态为 ${status}（非质量整改自动重试对象）` : '完成状态、待办与验证门禁均无异常',
  }
}

export function assessRunEntry(entry: any = {}, options: any = {}) {
  return assessTaskQuality({
    status: entry.status,
    ok: entry.ok,
    openTodos: entry.openTodos,
    verification: entry.verification,
    text: entry.text || entry.summary,
    error: entry.error,
    goal: entry.spec?.goal ?? entry.goal,
    acceptance: entry.spec?.acceptance ?? entry.acceptance,
    changedCount: options.changedCount ?? entry.changedCount ?? (Array.isArray(entry.handoff?.files) ? entry.handoff.files.length : 0),
    supervisionRounds: options.supervisionRounds ?? entry.supervisionRounds ?? 0,
  }, options)
}

function parseTs(value) {
  const ms = Date.parse(String(value ?? ''))
  return Number.isFinite(ms) ? ms : 0
}

// 从会话账本事件还原最近一次回合的活跃度、开放待办与完成门禁记录。
export function summarizeSessionEvents(events: any[] = [], { todos = null, now = Date.now(), staleMs = 120000, fileMtimeMs = 0 }: any = {}) {
  let lastStart = -1
  let lastEnd = -1
  let goal = ''
  for (let i = 0; i < events.length; i += 1) {
    const item = events[i]
    if (item?.type === 'goal' && item.goal) goal = asText(item.goal)
    if (item?.type !== 'ledger') continue
    if (item.event === 'turn_start') lastStart = i
    else if (item.event === 'turn_end') lastEnd = i
  }

  const startEvent = lastStart >= 0 ? events[lastStart] : null
  const endEvent = lastEnd > lastStart ? events[lastEnd] : null
  const openTurn = lastStart > lastEnd
  const segment = lastStart >= 0 ? events.slice(lastStart, endEvent ? lastEnd + 1 : undefined) : []

  let writes = 0
  let unfinishedNudges = 0
  let verificationNudges = 0
  let nudgeOpenTodos: string[] = []
  let lastEventMs = fileMtimeMs || 0
  for (const item of segment) {
    const ts = parseTs(item?.ts)
    if (ts > lastEventMs) lastEventMs = ts
    if (item?.type !== 'ledger') continue
    if (item.event === 'tool_call' && WRITE_TOOLS.has(item.name)) writes += 1
    if (item.event === 'completion_gate') {
      if (item.action === 'unfinished_nudge') {
        unfinishedNudges += 1
        if (Array.isArray(item.openTodos) && item.openTodos.length) nudgeOpenTodos = item.openTodos.map(asText).filter(Boolean)
      }
      if (item.action === 'nudge' || item.action === 'unverified') verificationNudges += 1
    }
  }
  for (const item of events.slice(-40)) {
    const ts = parseTs(item?.ts)
    if (ts > lastEventMs) lastEventMs = ts
  }

  const stale = openTurn && lastEventMs > 0 && now - lastEventMs > staleMs
  const active = openTurn && !stale
  const fallbackTodos = Array.isArray(todos)
    ? todoTexts(todos.filter(todo => todo?.status !== 'completed'))
    : []
  const openTodos = nudgeOpenTodos.length ? nudgeOpenTodos : fallbackTodos
  const status = active ? 'running' : stale ? 'interrupted' : endEvent ? String(endEvent.status ?? (endEvent.endReason === 'completed' ? 'completed' : 'stopped')) : ''
  const endReason = endEvent ? asText(endEvent.endReason) : active ? '' : stale ? 'stale_open_turn' : ''
  const gate = endEvent?.gate ?? null
  const startedAt = parseTs(startEvent?.ts)
  const endedAt = parseTs(endEvent?.ts)
  const changedCount = !endEvent || gate ? null : writes
  const assessment = assessTaskQuality({
    status: openTurn ? (active ? 'running' : 'interrupted') : status || (endedAt ? 'completed' : ''),
    ok: !openTurn && endReason === 'completed' ? true : !openTurn && status ? false : undefined,
    endReason,
    openTodos,
    verification: gate === 'verified' ? 'verified' : gate === 'unverified' ? 'unverified' : null,
    visibleChars: endEvent ? Number(endEvent.visibleChars ?? 1) : undefined,
    goal: asText(startEvent?.prompt) || goal,
    unfinishedNudges,
    verificationNudges,
    active,
  })

  return {
    openTurn,
    active,
    stale,
    state: active ? 'running' : stale ? 'stale' : 'idle',
    lastEventMs,
    startedAt,
    endedAt: openTurn ? 0 : endedAt,
    status,
    endReason,
    gate,
    verification: gate === 'verified' ? 'verified' : gate === 'unverified' ? 'unverified' : null,
    writes,
    unfinishedNudges,
    verificationNudges,
    openTodos,
    prompt: asText(startEvent?.prompt).slice(0, 200),
    goal,
    model: asText(startEvent?.model),
    assessment,
  }
}

export function buildSupervisionFeedback(input: any = {}, { goal = '', acceptance = '', note = '', maxIssues = 6 }: any = {}) {
  const assessment = Array.isArray(input.flags) ? input : assessTaskQuality(input)
  const issues = (assessment.flags ?? []).slice(0, maxIssues).map(flag => `- ${flag.label}`)
  const lines = [
    '[助理监督] 你刚才提交的完成结果没有通过质量审查，end_turn 暂不被接受。请继续用工具把任务做完并验证，不要只汇报进度。',
  ]
  if (issues.length) lines.push('审查发现的问题：', ...issues)
  else if (note) lines.push(`审查意见：${asText(note)}`)
  lines.push(
    '整改要求：',
    '1. 对照原目标与验收标准逐项核对未完成项，用工具实际完成，并用 TodoWrite 更新待办状态。',
    '2. 改过文件后必须运行相关测试/构建检查（或用 Verify 复核可只读证明的检查项），拿到通过证据再收尾；检查失败就继续修。',
    '3. 只有遇到无法自行解除的外部阻塞（如缺密钥、权限或外部服务不可用）时才能停下，并明确写出阻塞原因、已尝试办法与需要的条件，不得把未完成说成已完成。',
  )
  if (asText(goal)) lines.push(`原目标：${asText(goal).slice(0, 400)}`)
  if (asText(acceptance)) lines.push(`验收标准：${asText(acceptance).slice(0, 400)}`)
  if (asText(note) && issues.length) lines.push(`监督补充说明：${asText(note).slice(0, 600)}`)
  return lines.join('\n')
}

// 把外部发现的工作区并入内存路由表（不写 assistant.json）：同名不同路径自动加序号避免覆盖。
export function mergeDiscoveredProjects(existingProjects: any[] = [], discovered: any[] = []) {
  const projects = existingProjects.map(item => ({ ...item }))
  const added: any[] = []
  const byPath = new Map(projects.map(project => [normalizeWorkspacePath(project.path).toLowerCase(), project]))

  for (const item of discovered) {
    const rawPath = asText(item?.path)
    if (!rawPath) continue
    const key = normalizeWorkspacePath(rawPath).toLowerCase()
    if (byPath.has(key)) {
      const current: any = byPath.get(key)
      if (item.description && !current.description) current.description = String(item.description)
      continue
    }
    const baseName = normalizeName(item?.name, '')
      || normalizeName(rawPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop(), 'workspace')
    let name = baseName
    let suffix = 2
    const taken = () => projects.some(project => project.name.toLowerCase() === name.toLowerCase())
    while (taken()) {
      name = `${baseName}-${suffix}`
      suffix += 1
    }
    const project = normalizeProject({ name, path: rawPath, description: item.description || '自动发现的工作区' }, projects.length)
    if (!project) continue
    projects.push(project)
    added.push(project)
    byPath.set(key, project)
  }
  return { projects, added }
}

export function renderSupervisionScan(scan: any = {}, { limit = 30 } = {}) {
  const workspaces = Array.isArray(scan.workspaces) ? scan.workspaces : []
  const activeCount = workspaces.reduce((sum, ws) => sum + (ws.items ?? []).filter(item => item.quality?.verdict === 'running').length, 0)
  const failCount = workspaces.reduce((sum, ws) => sum + (ws.items ?? []).filter(item => item.quality?.verdict === 'fail').length, 0)
  const suspectCount = workspaces.reduce((sum, ws) => sum + (ws.items ?? []).filter(item => item.quality?.verdict === 'suspect').length, 0)
  const lines = [
    `跨工作区扫描：发现 ${workspaces.length} 个相关工作区；运行中 ${activeCount} 项、质量不达标 ${failCount} 项、存疑 ${suspectCount} 项。`,
  ]
  if (!workspaces.length) {
    lines.push('当前没有发现正在执行或近期提交结果的工作区（也未配置已注册项目）。可以直接用 Route 派发任务到指定工作区目录，或传入 workspace 参数定向查看。')
    return lines.join('\n')
  }
  let shown = 0
  for (const ws of workspaces) {
    if (shown >= limit) break
    const items = ws.items ?? []
    if (!items.length && ws.registered !== true) continue
    lines.push('', `## ${ws.name}（${ws.path}）${ws.registered ? ' [已注册]' : ' [已发现，已可路由]'}`)
    for (const item of items) {
      if (shown >= limit) break
      shown += 1
      const q = item.quality ?? { verdict: 'running', label: '运行中', flags: [] }
      const handles = [
        item.runId ? `run_id=${item.runId}` : '',
        item.taskId ? `task_id=${item.taskId}` : '',
        item.sessionId ? `session_id=${item.sessionId}` : '',
      ].filter(Boolean).join(' ')
      lines.push(`- [${q.label}] ${item.kind === 'run' ? 'Route任务' : '会话'}「${item.title || '(未命名)'}」 ${item.status}${item.endReason ? `/${item.endReason}` : ''}${handles ? ` (${handles})` : ''}`)
      if (item.openTodos?.length) lines.push(`  未完成待办 ${item.openTodos.length} 项：${item.openTodos.slice(0, 3).join('；').slice(0, 160)}`)
      if (q.flags?.length) lines.push(`  质量信号：${q.flags.map(flag => flag.label).join('；').slice(0, 260)}`)
      else if (item.lastProgress) lines.push(`  进展：${item.lastProgress}`)
    }
  }
  lines.push(
    '',
    '下一步建议：运行中的任务先用 Supervise action="review" 审查证据；质量不达标/存疑的任务用 Supervise action="steer" 下达整改（可按 run_id+task_id 或 session_id 定位）；传 workspace 名称或目录可只看单个工作区。',
  )
  return lines.join('\n')
}
