// 待办清单归一化与实时进度计算。
// 这里只做纯计算：宿主（web-server / TUI）负责把结果画出来，前端负责渲染同一个形状，
// 所以任何格式化逻辑都不写进这个文件，免得 TUI 和浏览器各算一套对不上。

const STATUSES = new Set(['pending', 'in_progress', 'completed'])

// 超时提醒的默认阈值：超过这个时长仍在跑，就认为任务已经卡住。
export const STALL_MS = 90_000

function text(value, limit) {
  const raw = String(value ?? '').replace(/\s+/g, ' ').trim()
  return raw.length > limit ? `${raw.slice(0, limit - 1)}…` : raw
}

// TodoWrite 的输入来自模型，字段经常缺失或带多余空格；这里统一成固定形状，
// 让服务端快照、前端渲染和测试断言看到的是同一份数据。
export function normalizeTodos(list) {
  if (!Array.isArray(list)) return []
  const todos = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const content = text(item.content, 200)
    if (!content) continue
    const status = STATUSES.has(item.status) ? item.status : 'pending'
    todos.push({
      content,
      status,
      activeForm: text(item.activeForm, 200) || content,
    })
  }
  return todos
}

export function countTodos(todos) {
  const counts = { total: 0, pending: 0, in_progress: 0, completed: 0 }
  for (const todo of Array.isArray(todos) ? todos : []) {
    if (!STATUSES.has(todo?.status)) continue
    counts.total += 1
    counts[todo.status] += 1
  }
  return counts
}

// 0-100 的整数。完成数为主、进行中给半分，让“最后一个还在跑”时进度条也有动静。
export function todoProgress(todos) {
  const counts = countTodos(todos)
  if (!counts.total) return 0
  return Math.round(((counts.completed + counts.in_progress * 0.5) / counts.total) * 100)
}

export function applyTurnStart(progress, at) {
  progress.seq += 1
  progress.round += 1
  progress.startedAt = at
  progress.updatedAt = at
  return progress
}

// 由服务端维护、随事件前端的“实时进度”。todos 为空时只报工具活动，
// 因为模型可能根本不调 TodoWrite；那时用户仍然要看到它在干什么。
export function createProgressState() {
  return {
    seq: 0,
    round: 0,
    // 用 null 表示“还没有任何事件”：0 是合法时间戳，用 0 当哨兵会让卡住判定算错。
    startedAt: null,
    updatedAt: null,
    todos: [],
    running: null,
    // 正在等用户点确认；这一段时间不算“卡住”。
    awaiting: false,
    steps: 0,
    failures: 0,
    lastTool: '',
  }
}

export function applyToolStart(progress, { name, toolId, at }) {
  progress.seq += 1
  progress.round += 1
  progress.steps += 1
  progress.updatedAt = at
  if (progress.startedAt === null) progress.startedAt = at
  progress.lastTool = String(name ?? '')
  progress.running = { id: toolId ?? null, name: String(name ?? ''), at }
  return progress
}

// 每批工具结束后清掉正在跑的那一条。失败计数只累加，不清零，
// 这样前端能区分“还在跑”和“跑完但有报错”。
export function applyToolEnd(progress, { toolId, isError, at }) {
  progress.seq += 1
  progress.updatedAt = at
  if (isError) progress.failures += 1
  if (progress.running && (progress.running.id === null || progress.running.id === toolId)) {
    progress.running = null
  }
  return progress
}

export function applyTodos(progress, todos, at) {
  progress.seq += 1
  progress.updatedAt = at
  progress.todos = normalizeTodos(todos)
  return progress
}

// 等授权（人在看确认框）不是“卡住”：安静再久也不该报警，否则“可能卡住”会变成狼来了。
export function applyAwaiting(progress, { waiting, at }) {
  progress.seq += 1
  progress.updatedAt = at
  progress.awaiting = Boolean(waiting)
  return progress
}

// 纯函数版卡住判定：浏览器每 5 秒要重算一次（服务器心跳不可能每次都到），
// 所以判定逻辑必须能脱离服务端状态单独跑，两边才不会得出不同结论。
export function isStalledAt({ updatedAt, awaiting, running, todos }, now, limit = STALL_MS) {
  // null 才表示“还没有任何事件”；0 是合法时间戳，不能当假值跳过。
  if (updatedAt === null || updatedAt === undefined) return false
  if (awaiting) return false
  if (now - updatedAt < limit) return false
  return Boolean(running) || countTodos(todos ?? []).in_progress > 0
}

// 卡住判定：有工具在跑且已经超过阈值；或者待办里有 in_progress 但很久没有新事件。
// 只报“可能卡住”，不断言失败——长时间编译、跑测试本来就会慢。
export function isStalled(progress, now, limit = STALL_MS) {
  if (!progress) return false
  return isStalledAt(
    {
      updatedAt: progress.updatedAt,
      awaiting: progress.awaiting,
      running: progress.running,
      todos: progress.todos,
    },
    now,
    limit,
  )
}

// 发给浏览器的快照：带上派生值，前端就不必重复实现同一套算法。
export function progressSnapshot(progress, now) {
  const counts = countTodos(progress?.todos ?? [])
  return {
    seq: progress?.seq ?? 0,
    round: progress?.round ?? 0,
    steps: progress?.steps ?? 0,
    failures: progress?.failures ?? 0,
    startedAt: progress?.startedAt ?? 0,
    updatedAt: progress?.updatedAt ?? 0,
    elapsedMs: progress?.startedAt === null || progress?.startedAt === undefined
      ? 0
      : Math.max(0, now - progress.startedAt),
    quietMs: progress?.updatedAt === null || progress?.updatedAt === undefined
      ? 0
      : Math.max(0, now - progress.updatedAt),
    running: progress?.running ?? null,
    awaiting: progress?.awaiting === true,
    lastTool: progress?.lastTool ?? '',
    todos: progress?.todos ?? [],
    counts,
    percent: todoProgress(progress?.todos ?? []),
    // 不再带 stalled：这是随时间变化的判定，浏览器每 5 秒用 isStalledAt 自己重算，
    // 服务器只在事件发生时算一次，写进快照反而会变成过期值。
  }
}
