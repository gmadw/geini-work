// cron 排期解析与下一次触发时间计算（纯函数，无 IO）：从 cron.ts 抽出，控制单文件规模。

function parseEveryMs(raw, label) {
  const ms = typeof raw === 'string' ? parseDuration(raw) : Number(raw)
  if (!Number.isFinite(ms) || ms <= 0) throw new Error(`every 间隔必须大于 0："${label}"（例如 every 30m）`)
  return ms
}

function parseAtIso(value) {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(String(value ?? ''))
  if (!Number.isFinite(ms)) {
    throw new Error(`at 时间格式无效："${String(value)}"（请使用 ISO 8601 时间，如 2026-12-01T09:00:00Z）`)
  }
  return new Date(ms).toISOString()
}

export function assertFutureAt(schedule) {
  if (schedule?.type === 'at' && Date.parse(schedule.at) <= Date.now()) {
    throw new Error(`at 时间已经过去了（${schedule.at}）：请换一个未来的时间`)
  }
}

const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

function normalizeDaily(value) {
  const time = String(value).trim()
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error(`bad daily time "${time}" (use HH:MM)`)
  }
  return time
}

function normalizeMonthDay(value) {
  const day = Number(value)
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    throw new Error(`bad monthly day "${value}" (use 1-31)`)
  }
  return day
}

// 1 = 周一 … 7 = 周日。用 ISO 的编号而不是 JS 的 0 = 周日，界面上少一次换算。
function normalizeWeekday(value) {
  const weekday = Number(value)
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
    throw new Error(`bad weekly weekday "${value}" (use 1-7, Monday to Sunday)`)
  }
  return weekday
}

export function parseDuration(text) {
  const match = String(text).trim().match(/^(\d+)\s*(ms|s|m|h|d)$/i)
  if (!match) throw new Error(`bad duration "${text}" (use forms like 30m, 2h, 1d)`)
  return Number(match[1]) * UNIT_MS[match[2].toLowerCase()]
}

export function normalizeSchedule(raw) {
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (text.startsWith('every ')) return { type: 'every', ms: parseEveryMs(text.slice(6), text) }
    if (text.startsWith('daily ')) return { type: 'daily', time: normalizeDaily(text.slice(6)) }
    if (text.startsWith('weekly ')) {
      const [weekday, time] = text.slice(7).trim().split(/\s+/)
      return { type: 'weekly', weekday: normalizeWeekday(weekday), time: normalizeDaily(time) }
    }
    if (text.startsWith('monthly ')) {
      const [day, time] = text.slice(8).trim().split(/\s+/)
      return { type: 'monthly', day: normalizeMonthDay(day), time: normalizeDaily(time) }
    }
    if (text.startsWith('at ')) return { type: 'at', at: parseAtIso(text.slice(3).trim()) }
    throw new Error(`unrecognized schedule "${text}"`)
  }
  if (raw?.type === 'every' && Number.isFinite(raw.ms) && raw.ms > 0) return { type: 'every', ms: raw.ms }
  if (raw?.type === 'daily') return { type: 'daily', time: normalizeDaily(raw.time) }
  if (raw?.type === 'weekly') {
    return { type: 'weekly', weekday: normalizeWeekday(raw.weekday), time: normalizeDaily(raw.time) }
  }
  if (raw?.type === 'monthly') {
    return { type: 'monthly', day: normalizeMonthDay(raw.day), time: normalizeDaily(raw.time) }
  }
  if (raw?.type === 'at') return { type: 'at', at: parseAtIso(raw.at) }
  if (raw?.every) return { type: 'every', ms: parseEveryMs(raw.every, raw.every) }
  if (raw?.daily) return { type: 'daily', time: normalizeDaily(raw.daily) }
  if (raw?.weekly) {
    return { type: 'weekly', weekday: normalizeWeekday(raw.weekday), time: normalizeDaily(raw.weekly) }
  }
  if (raw?.monthly) {
    return { type: 'monthly', day: normalizeMonthDay(raw.day), time: normalizeDaily(raw.monthly) }
  }
  if (raw?.at) return { type: 'at', at: parseAtIso(raw.at) }
  throw new Error('schedule needs one of every / daily / weekly / monthly / at')
}

function clockParts(time) {
  const [hours, minutes] = normalizeDaily(time).split(':').map(Number)
  return { hours, minutes }
}

function nextWeeklyRun(weekday, time, from) {
  const { hours, minutes } = clockParts(time)
  const next = new Date(from)
  next.setHours(hours, minutes, 0, 0)
  // 7（周日）换算成 0，其余与 Date.getDay() 一致。
  const target = weekday % 7
  let days = (target - next.getDay() + 7) % 7
  if (days === 0 && next.getTime() <= from) days = 7
  next.setDate(next.getDate() + days)
  return next.getTime()
}

// 每月 N 日：没有 N 日的月份按当月最后一天跑（31 日在二月落到 28/29 日）。
function nextMonthlyRun(day, time, from) {
  const { hours, minutes } = clockParts(time)
  const base = new Date(from)
  for (let offset = 0; offset < 24; offset += 1) {
    const year = base.getFullYear()
    const month = base.getMonth() + offset
    const lastDay = new Date(year, month + 1, 0).getDate()
    const candidate = new Date(year, month, Math.min(day, lastDay), hours, minutes, 0, 0)
    if (candidate.getTime() > from) return candidate.getTime()
  }
  return null
}

function nextRunOf(schedule, from) {
  if (schedule.type === 'every') return from + schedule.ms
  if (schedule.type === 'at') return Date.parse(schedule.at)
  if (schedule.type === 'daily') {
    const { hours, minutes } = clockParts(schedule.time)
    const next = new Date(from)
    next.setHours(hours, minutes, 0, 0)
    if (next.getTime() <= from) next.setDate(next.getDate() + 1)
    return next.getTime()
  }
  if (schedule.type === 'weekly') return nextWeeklyRun(schedule.weekday, schedule.time, from)
  if (schedule.type === 'monthly') return nextMonthlyRun(schedule.day, schedule.time, from)
  return null
}

// deadline（毫秒时间戳）之后不再排期：下一次触发越过截止日期就返回 null，任务随之停用。
export function computeNextRun(schedule, from = Date.now(), deadline = null) {
  const next = nextRunOf(schedule, from)
  if (next === null) return null
  const limit = deadline === null || deadline === undefined ? null : Number(deadline)
  if (limit !== null && Number.isFinite(limit) && next > limit) return null
  return next
}
