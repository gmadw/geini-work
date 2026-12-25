// 助理的闭环：感知 → 思考 → 执行 → 更新。
// 不预设固定步骤：每一轮结束只看"状态变没变"，没到位就带着新感知继续，停滞或超轮次才收尾。
// 纯状态机，宿主持有它并决定怎么驱动模型。

export const PHASES = ['perceive', 'think', 'act', 'update']

export const DEFAULT_MAX_CYCLES = 6
// 同一个任务 id 失败到这么多次就不再原样重派：Router 该换方法或重新拆任务，
// 否则轮次预算会被同一个必然失败的派发烧光。
export const DEFAULT_MAX_TASK_FAILURES = 2

function normalizeCycles(value) {
  const cycles = Number(value)
  return Number.isFinite(cycles) && cycles >= 1 ? Math.floor(cycles) : DEFAULT_MAX_CYCLES
}

export function createCycle({ goal = '', maxCycles = DEFAULT_MAX_CYCLES }: any = {}): any {
  return {
    goal: String(goal ?? ''),
    previousGoal: '',
    maxCycles: normalizeCycles(maxCycles),
    rounds: 0,
    dispatched: 0,
    askedUser: false,
    stall: 0,
    lastSignature: '',
    results: [],
    history: [],
    // 任务 id → 累计失败次数：成功一次就清零，跨轮交接时一起带走。
    failures: {},
    // 任务 id → { goal, round }：已经成功过的任务。重复派发同 id 同 goal 会把副作用再做一遍
    // （写文件、发消息、跑迁移），所以 Route 必须能认出来并拒绝。
    completed: {},
    // 任务 id → verified / unverified：验证状态跨轮累积。只看最后一轮的话，
    // 上一轮改了文件没验证、这一轮做了别的，收尾时那条未验证结论就消失了。
    verification: {},
    continued: false,
  }
}

export function openTodos(todos) {
  return (todos ?? []).filter(todo => todo?.status !== 'completed')
}

function hashText(text) {
  const value = String(text ?? '')
  let hash = 5381
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash + value.charCodeAt(index)) >>> 0
  }
  return hash.toString(36)
}

// 一轮"状态指纹"：派发数、未完成待办数，以及每个结果的 id / 成败 / 结论摘要。
// 只比派发数与待办数会把"换了任务但数量相同"误判成停滞，也会把"任务 id 复用、
// 实际做了别的事"误判成有进展；带上结论摘要才能真正区分"在原地打转"和"在往前走"。
export function progressSignature({ dispatched = 0, results = [], openTodoCount = 0 }: any = {}) {
  const outcomes = results
    .map(result => {
      const body = `${result?.summary ?? ''}${result?.error ?? ''}`.slice(0, 400)
      return `${result?.id ?? '?'}:${result?.ok ? 'ok' : 'fail'}:${hashText(body)}`
    })
    .join(',')
  return `${dispatched}|${openTodoCount}|${outcomes}`
}

// 一轮结束：把这一轮的派发与结果记进闭环，并判断是否在原地打转。
export function recordRound(cycle, { dispatched = 0, results = [], askedUser = false, openTodoCount = 0 }: any = {}) {
  cycle.rounds += 1
  cycle.dispatched += dispatched
  cycle.askedUser = askedUser === true
  cycle.results = results
  for (const result of results) {
    const id = String(result?.id ?? '')
    if (!id) continue
    if (result?.ok) {
      delete cycle.failures[id]
      cycle.completed[id] = { goal: String(result?.goal ?? ''), round: cycle.rounds }
      if (result?.verification === 'verified' || result?.verification === 'unverified') {
        cycle.verification[id] = result.verification
      }
    } else {
      cycle.failures[id] = (cycle.failures[id] ?? 0) + 1
    }
  }
  const signature = progressSignature({ dispatched, results, openTodoCount })
  cycle.stall = signature === cycle.lastSignature ? cycle.stall + 1 : 0
  cycle.lastSignature = signature
  cycle.history.push({
    round: cycle.rounds,
    dispatched,
    openTodoCount,
    askedUser: cycle.askedUser,
    ok: results.filter(result => result.ok).length,
    failed: results.filter(result => !result.ok).length,
  })
  return cycle
}

// 已经成功过、且 goal 没变的任务：重派会把副作用再做一遍（写文件、发消息、跑迁移）。
export function repeatedTasks(tasks, completed) {
  const done = completed ?? {}
  return (tasks ?? []).filter(task => {
    const entry = done[task?.id]
    return Boolean(entry) && String(entry.goal ?? '') === String(task?.goal ?? '')
  })
}

function exhaustedTask(cycle, maxTaskFailures) {
  const limit = Math.max(1, Number(maxTaskFailures) || DEFAULT_MAX_TASK_FAILURES)
  for (const [id, count] of Object.entries((cycle.failures ?? {}) as Record<string, number>)) {
    if (count >= limit) return id
  }
  return null
}

// 收尾判定：向用户提问后必须停下等回答，否则用户答完发现助理已经自己跑完下一轮。
// 未完成待办是"继续"的唯一信号：清单清空且没有失败，就该把结论交还用户。
export function shouldContinue(cycle, { openTodoCount = 0, maxTaskFailures = DEFAULT_MAX_TASK_FAILURES }: any = {}) {
  if (cycle.askedUser) return { done: true, reason: 'awaiting_user' }
  const last = cycle.history.at(-1)
  if (!last) return { done: false, reason: 'continue' }
  if (cycle.rounds >= cycle.maxCycles) return { done: true, reason: 'max_cycles' }
  if (cycle.stall >= 2) return { done: true, reason: 'stalled' }
  if (last.failed > 0) {
    const task = exhaustedTask(cycle, maxTaskFailures)
    // 同一任务反复失败说明重派没有意义：停下来让 Router 换方案，别把剩下的轮次耗光。
    return task ? { done: true, reason: 'repeated_failure', task } : { done: false, reason: 'retry_failures' }
  }
  if (openTodoCount > 0) return { done: false, reason: 'open_todos' }
  return { done: true, reason: last.dispatched === 0 ? 'nothing_to_do' : 'goal_met' }
}

// 跨轮交接：上一轮因为提问、停滞、反复失败或轮次上限停下，待办却还没清空时，
// 下一条用户消息接着跑同一个闭环——轮次、失败计数与历史都带过去，只把本轮的预算给足。
// 没有它，长任务每说一句话就从第 1 轮重新开始，失败计数与停滞判定全部清零。
export function carryCycle(previous, { goal = '', maxCycles = DEFAULT_MAX_CYCLES }: any = {}) {
  const cycle = createCycle({ goal: String(goal ?? '') || previous?.goal, maxCycles })
  if (!previous) return cycle
  cycle.previousGoal = String(previous.goal ?? '')
  cycle.continued = true
  cycle.rounds = Number(previous.rounds) || 0
  cycle.dispatched = Number(previous.dispatched) || 0
  cycle.maxCycles = cycle.rounds + cycle.maxCycles
  cycle.results = [...(previous.results ?? [])]
  cycle.history = [...(previous.history ?? [])]
  cycle.failures = { ...(previous.failures ?? {}) }
  cycle.completed = { ...(previous.completed ?? {}) }
  cycle.verification = { ...(previous.verification ?? {}) }
  return cycle
}

// 落盘只留结论摘要，不留任务全文：闭环状态是"下一步怎么走"的索引，
// 全文已经在会话消息与产物里，重复存一份只会让会话文件膨胀。
export function serializeCycle(cycle) {
  if (!cycle || typeof cycle !== 'object') return null
  return {
    goal: String(cycle.goal ?? ''),
    previousGoal: String(cycle.previousGoal ?? ''),
    maxCycles: normalizeCycles(cycle.maxCycles),
    rounds: Math.max(0, Number(cycle.rounds) || 0),
    dispatched: Math.max(0, Number(cycle.dispatched) || 0),
    askedUser: cycle.askedUser === true,
    stall: Math.max(0, Number(cycle.stall) || 0),
    lastSignature: String(cycle.lastSignature ?? ''),
    results: (cycle.results ?? []).map(result => ({
      id: String(result?.id ?? ''),
      ok: result?.ok === true,
      summary: String(result?.summary ?? '').slice(0, 200),
      error: String(result?.error ?? '').slice(0, 400),
      // 验证状态要跨会话留存：续跑后的收尾仍然不能说成"已核对"。
      verification: result?.verification ?? null,
    })),
    history: (cycle.history ?? []).map(round => ({ ...round })),
    failures: { ...(cycle.failures ?? {}) },
    completed: { ...(cycle.completed ?? {}) },
    verification: { ...(cycle.verification ?? {}) },
    continued: cycle.continued === true,
  }
}

// 还原时一律走 createCycle 兜底：会话文件可能被截断或来自旧版本，
// 缺字段的闭环照常能用，而不是把半个对象当成完整状态。
export function restoreCycle(raw): any {
  if (!raw || typeof raw !== 'object') return null
  const cycle = createCycle({ goal: raw.goal ?? '', maxCycles: raw.maxCycles })
  cycle.previousGoal = String(raw.previousGoal ?? '')
  cycle.rounds = Math.max(0, Number(raw.rounds) || 0)
  cycle.dispatched = Math.max(0, Number(raw.dispatched) || 0)
  cycle.askedUser = raw.askedUser === true
  cycle.stall = Math.max(0, Number(raw.stall) || 0)
  cycle.lastSignature = String(raw.lastSignature ?? '')
  cycle.results = Array.isArray(raw.results) ? raw.results.map(result => ({ ...result })) : []
  cycle.history = Array.isArray(raw.history) ? raw.history.map(round => ({ ...round })) : []
  cycle.failures = raw.failures && typeof raw.failures === 'object' ? { ...raw.failures } : {}
  cycle.completed = raw.completed && typeof raw.completed === 'object' ? { ...raw.completed } : {}
  cycle.verification = raw.verification && typeof raw.verification === 'object' ? { ...raw.verification } : {}
  cycle.continued = raw.continued === true
  return cycle
}

// 未验证的结论：worker 改了东西却没跑验证就收尾。验证状态按任务 id 跨轮累积，
// 只看最后一轮会漏掉更早的未验证结论——而那正是收尾时最该说出来的部分。
export function unverifiedIds(cycle) {
  return Object.entries(cycle?.verification ?? {})
    .filter(([, state]) => state === 'unverified')
    .map(([id]) => id)
}

const STOP_TEXT = {
  max_cycles: cycle => `达到轮次上限（${cycle.maxCycles} 轮）`,
  stalled: () => '连续两轮没有新进展',
  repeated_failure: (cycle, verdict) => `任务 ${verdict?.task ?? '?'} 反复失败，原样重派没有意义`,
  awaiting_user: () => '已向你提问，等你回答',
}

// 收尾时给用户的一句话：为什么停、跑了多少、还剩什么、下一条消息会怎样。
// 正常完成（goal_met / nothing_to_do）没有可报告的，返回空串。
export function stopReport(cycle, verdict, { todos = [] }: any = {}) {
  const lines = []
  const describe = STOP_TEXT[verdict?.reason]
  if (describe) lines.push(`[router] 收尾：${describe(cycle, verdict)}，${cycleSummary(cycle)}`)
  // 正常完成也要说：宿主知道哪些结论没验证，Router 不能用"已完成"盖过去。
  const unverified = unverifiedIds(cycle)
  if (unverified.length) {
    lines.push(
      `其中 ${unverified.length} 个任务只给了未验证结论（${unverified.join('、')}）：` +
        '转述给用户时要说明还没跑验证，不能说成已核对。',
    )
  }
  if (lines.length === 0) return ''
  const open = openTodos(todos)
  if (open.length) {
    lines.push(`未完成待办 ${open.length} 项：${open.map(todo => todo.content).join('；')}`)
    lines.push('下一条消息会接着这个闭环继续；要换目标就先说清。')
  }
  return lines.join('\n')
}

// 下一轮的感知：把上一轮的结果、失败与未完成待办摆给 Router，让它基于新状态重新决定。
export function renderPerception(cycle, { todos = [], maxTaskFailures = DEFAULT_MAX_TASK_FAILURES }: any = {}) {
  const lines = [`# 第 ${cycle.rounds + 1} 轮感知`, '']
  lines.push(`目标：${cycle.goal || '(未记录)'}`)
  if (cycle.continued && cycle.previousGoal) {
    lines.push(`接续上一轮未完成的目标：${cycle.previousGoal}`)
  }
  const open = openTodos(todos)
  lines.push(open.length ? `未完成待办（${open.length}）：\n${open.map(todo => `- [${todo.status}] ${todo.content}`).join('\n')}` : '待办：全部完成')

  const failed = cycle.results.filter(result => !result.ok)
  if (failed.length) {
    lines.push(`上一轮失败（${failed.length}）：`)
    for (const result of failed) lines.push(`- [${result.id}] ${result.error || '执行失败'}`)
  }
  const done = cycle.results.filter(result => result.ok)
  if (done.length) {
    lines.push(`上一轮完成（${done.length}）：`)
    for (const result of done) lines.push(`- [${result.id}] ${result.summary || '已完成'}`)
  }
  const unverified = unverifiedIds(cycle)
  if (unverified.length) {
    lines.push(`未验证结论（${unverified.length}）：改了文件但没跑验证，转述给用户时必须说明`)
    for (const id of unverified) lines.push(`- [${id}] 未验证`)
  }

  const repeated = Object.entries((cycle.failures ?? {}) as Record<string, number>).filter(([, count]) => count >= maxTaskFailures)
  if (repeated.length) {
    lines.push(
      `反复失败的任务（不要再原样重派）：${repeated.map(([id, count]) => `${id}（${count} 次）`).join('、')}`,
    )
  }

  const finished = Object.entries((cycle.completed ?? {}) as Record<string, any>)
  if (finished.length) {
    lines.push(
      `已经完成的任务（重复派发会被拒绝；要改就换 id 或改写 goal）：${finished
        .map(([id, info]) => `${id}（第 ${info?.round ?? '?'} 轮）`)
        .join('、')}`,
    )
  }

  lines.push('')
  lines.push('先 Perceive 看清当前状态，再决定：继续派发（Route）、收尾汇报，还是需要向用户提问。')
  lines.push('没有可派发的工作时直接给最终汇报，不要为了"再跑一轮"编造任务。')
  return lines.join('\n')
}

export function cycleSummary(cycle) {
  const rounds = cycle.history.length
  const dispatched = cycle.history.reduce((total, round) => total + round.dispatched, 0)
  const failed = cycle.history.reduce((total, round) => total + round.failed, 0)
  return `共 ${rounds} 轮，派发 ${dispatched} 个任务，失败 ${failed} 个`
}
