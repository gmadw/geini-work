// 确定性的日期/时区计算内核：所有“当前时刻”由调用方以 nowMs 显式传入，纯函数、跨平台一致。

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
const WEEKDAY_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const WEEKDAY_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

export function isLeapYear(year) {
  const y = Number(year)
  if (!Number.isInteger(y) || y < 1 || y > 9999) throw new Error(`年份必须是 1–9999 的整数，收到：${year}`)
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

export function daysInMonth(year, month) {
  const y = Number(year), m = Number(month)
  if (!Number.isInteger(y) || y < 1 || y > 9999) throw new Error(`年份必须是 1–9999 的整数，收到：${year}`)
  if (!Number.isInteger(m) || m < 1 || m > 12) throw new Error(`月份必须是 1–12 的整数，收到：${month}`)
  return m === 2 && isLeapYear(y) ? 29 : MONTH_DAYS[m - 1]
}

export function assertTimeZone(timeZone = 'UTC') {
  const tz = String(timeZone || 'UTC').trim() || 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0)
  } catch {
    throw new Error(`无效 IANA 时区 "${timeZone}"，请使用标准时区名，如 "Asia/Shanghai"、"UTC"、"America/New_York"、"Europe/London"`)
  }
  return tz
}

function zonedParts(ms, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23', weekday: 'short',
  }).formatToParts(new Date(ms))
  const map: Record<string, string> = {}
  for (const p of parts) if (p.type !== 'literal') map[p.type] = p.value
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour)
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour,
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[map.weekday] ?? 0,
  }
}

function tzOffsetMs(ms, tz) {
  const p = zonedParts(ms, tz)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

function formatOffset(offsetMs) {
  const totalMin = Math.round(offsetMs / 60000)
  const sign = totalMin < 0 ? '-' : '+'
  const abs = Math.abs(totalMin)
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
}

const pad2 = n => String(n).padStart(2, '0')

function zonedToUtcMs(year, month, day, hour, minute, second, tz) {
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, second)
  let guess = targetUtc
  for (let i = 0; i < 4; i++) {
    const next = targetUtc - tzOffsetMs(guess, tz)
    if (next === guess) break
    guess = next
  }
  const check = zonedParts(guess, tz)
  if (check.year !== year || check.month !== month || check.day !== day || check.hour !== hour || check.minute !== minute || check.second !== second) {
    throw new Error(`本地时间 ${year}-${pad2(month)}-${pad2(day)} ${pad2(hour)}:${pad2(minute)}:${pad2(second)} 在时区 ${tz} 落在夏令时跳变区间，无法对应唯一时刻，请改用带时区偏移的 ISO 字符串（如 ...+08:00）`)
  }
  return guess
}

function assertCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || year < 1 || year > 9999) throw new Error(`年份不合法：${year}`)
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error(`月份必须在 1–12 之间，收到 ${month}`)
  const maxDay = daysInMonth(year, month)
  if (!Number.isInteger(day) || day < 1 || day > maxDay) throw new Error(`${year}-${pad2(month)} 月份只有 1–${maxDay} 日，收到 ${day} 日`)
}

export function parseDateMs(input, timeZone = 'UTC', label = 'date') {
  const tz = assertTimeZone(timeZone)
  if (input === undefined || input === null || input === '') throw new Error(`缺少 ${label} 日期参数（支持 YYYY-MM-DD、YYYY-MM-DD HH:mm:ss 或 ISO 字符串）`)
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error(`${label} 时间戳不是有限数字`)
    return input
  }
  const text = String(input).trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
    assertCalendarDate(y, mo, d)
    return zonedToUtcMs(y, mo, d, 0, 0, 0, tz)
  }
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text)
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
    const h = Number(m[4]), mi = Number(m[5]), s = Number(m[6] ?? 0)
    assertCalendarDate(y, mo, d)
    if (h > 23 || mi > 59 || s > 59) throw new Error(`时间超出范围：${text}（小时 0–23、分秒 0–59）`)
    return zonedToUtcMs(y, mo, d, h, mi, s, tz)
  }
  // 带 Z 或 ±HH:mm 偏移的 ISO 字符串也校验日历日（避免 2026-02-30T00:00:00Z 被引擎静默滚到 3 月）。
  m = /^(\d{4})-(\d{2})-(\d{2})[T ]/.exec(text)
  if (m) assertCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))
  const ms = Date.parse(text)
  if (!Number.isFinite(ms)) throw new Error(`${label} 不是可识别的日期时间：${text}（推荐 YYYY-MM-DD、YYYY-MM-DD HH:mm:ss 或带偏移 ISO 格式）`)
  return ms
}

export function formatInstant(ms, timeZone = 'UTC') {
  const tz = assertTimeZone(timeZone)
  const p = zonedParts(ms, tz)
  const offset = formatOffset(tzOffsetMs(ms, tz))
  const date = `${String(p.year).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)}`
  const time = `${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`
  const jsDay = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
  return {
    date,
    time,
    datetime: `${date} ${time}`,
    iso: `${date}T${time}${offset}`,
    timeZone: tz,
    utcOffset: offset,
    weekday: p.weekday ?? jsDay,
    weekdayIso: jsDay === 0 ? 7 : jsDay,
    weekdayNameEn: WEEKDAY_EN[jsDay],
    weekdayNameZh: WEEKDAY_ZH[jsDay],
    isWeekend: jsDay === 0 || jsDay === 6,
    timestampMs: ms,
    unixSeconds: Math.floor(ms / 1000),
  }
}

export function formatNow(nowMs, timeZone = 'UTC') {
  return formatInstant(Number(nowMs), timeZone)
}

function calendarDayNumber(year, month, day) {
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000)
}

export function addDateTime(nowMs, { date = '', timeZone = 'UTC', years = 0, months = 0, weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0 } = {}) {
  const tz = assertTimeZone(timeZone)
  const num = (v, name) => { const n = Number(v ?? 0); if (!Number.isFinite(n)) throw new Error(`${name} 必须是有限数字，收到 ${v}`); return n }
  const yAdd = num(years, 'years'), mAdd = num(months, 'months'), wAdd = num(weeks, 'weeks'), dAdd = num(days, 'days')
  const hAdd = num(hours, 'hours'), miAdd = num(minutes, 'minutes'), sAdd = num(seconds, 'seconds')
  const baseMs = date ? parseDateMs(date, tz, 'date') : Number(nowMs)
  const p = zonedParts(baseMs, tz)
  // 先按日历年月做月末钳制（如 1 月 31 日 + 1 月 → 2 月 28/29 日，而不是溢出到 3 月 3 日）。
  const totalMonths = p.year * 12 + (p.month - 1) + Math.trunc(yAdd) * 12 + Math.trunc(mAdd)
  const targetYear = Math.floor(totalMonths / 12)
  const targetMonth = (totalMonths % 12 + 12) % 12 + 1
  const targetDay = Math.min(p.day, daysInMonth(targetYear, targetMonth))
  const baseDayNum = calendarDayNumber(targetYear, targetMonth, targetDay) + Math.trunc(wAdd) * 7 + Math.trunc(dAdd)
  const dayDate = new Date(baseDayNum * 86400000)
  const dayMs = zonedToUtcMs(dayDate.getUTCFullYear(), dayDate.getUTCMonth() + 1, dayDate.getUTCDate(), p.hour, p.minute, p.second, tz)
  const afterMs = dayMs + ((hAdd * 3600) + (miAdd * 60) + sAdd) * 1000
  if (!Number.isFinite(afterMs) || Math.abs(afterMs) > 8.64e15) throw new Error('加减后的日期超出可表示范围')
  return {
    before: formatInstant(baseMs, tz),
    after: formatInstant(Math.round(afterMs), tz),
    deltaMs: Math.round(afterMs) - baseMs,
  }
}

export function diffDateTime({ start, end, timeZone = 'UTC' }: { start?: any; end?: any; timeZone?: string } = {}) {
  const tz = assertTimeZone(timeZone)
  const startMs = parseDateMs(start, tz, 'start')
  const endMs = parseDateMs(end, tz, 'end')
  const ms = endMs - startMs
  const s1 = formatInstant(startMs, tz), s2 = formatInstant(endMs, tz)
  return {
    start: s1.iso,
    end: s2.iso,
    timeZone: tz,
    milliseconds: ms,
    seconds: Math.round((ms / 1000) * 1000) / 1000,
    minutes: Math.round((ms / 60000) * 10000) / 10000,
    hours: Math.round((ms / 3600000) * 10000) / 10000,
    days: Math.round((ms / 86400000) * 1000000) / 1000000,
    calendarDays: calendarDayNumber(Number(s2.date.slice(0, 4)), Number(s2.date.slice(5, 7)), Number(s2.date.slice(8, 10)))
      - calendarDayNumber(Number(s1.date.slice(0, 4)), Number(s1.date.slice(5, 7)), Number(s1.date.slice(8, 10))),
  }
}

export function weekdayInfo(date, timeZone = 'UTC') {
  const tz = assertTimeZone(timeZone)
  const ms = parseDateMs(date, tz, 'date')
  return formatInstant(ms, tz)
}
