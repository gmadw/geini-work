// 搜索结果的日期感知：从摘要 / URL / 发布时间文本里解析日期，并把相对时间窗落成具体日期区间。
// 纯函数、不碰 IO，时区一律跟随进程本地时间。

export const TIME_RANGES = ['any', 'day', 'week', 'month', 'year']
export const SORT_MODES = ['relevance', 'date']

const RANGE_DAYS = { day: 1, week: 7, month: 30, year: 365 }
const DAY_MS = 86_400_000
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

function pad(value) {
  return String(value).padStart(2, '0')
}

function formatYmd(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`
}

function isValidYmd(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day
}

export function localDateString(date = new Date()) {
  return formatYmd(date.getFullYear(), date.getMonth() + 1, date.getDate())
}

// Environment 段用：模型需要知道本地日期、星期与 UTC 偏移，才能把“今天 / 本周”换算成具体日期。
export function localDateContext(now = new Date()) {
  const offsetMinutes = -now.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const hours = pad(Math.floor(Math.abs(offsetMinutes) / 60))
  const minutes = pad(Math.abs(offsetMinutes) % 60)
  let timeZone = ''
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''
  } catch {
    // 极简运行时没有 Intl：只带偏移量也够换算相对日期。
  }
  return {
    date: localDateString(now),
    weekday: WEEKDAYS[now.getDay()],
    offset: `UTC${sign}${hours}:${minutes}`,
    timeZone,
  }
}

function dayResult(date) {
  return { date, precision: 'day' }
}

function daysAgo(now, days) {
  return dayResult(localDateString(new Date(now.getTime() - days * DAY_MS)))
}

const CN_RELATIVE_UNITS = {
  秒: 1 / 86400,
  秒钟: 1 / 86400,
  分钟: 1 / 1440,
  分: 1 / 1440,
  小时: 1 / 24,
  钟头: 1 / 24,
  天: 1,
  日: 1,
  周: 7,
  星期: 7,
  个月: 30,
}

function parseRelative(text, now) {
  const cn = text.match(/(\d+)\s*(秒钟|秒|分钟|分|小时|钟头|天|日|周|星期|个月)\s*之?\s*前/)
  if (cn) return daysAgo(now, Number(cn[1]) * CN_RELATIVE_UNITS[cn[2]])
  const en = text.match(/(\d+)\s*(second|minute|min|hour|day|week|month)s?\s+ago/i)
  if (en) {
    const amount = Number(en[1])
    const unit = en[2].toLowerCase()
    const days = unit === 'second' ? amount / 86400
      : unit === 'minute' || unit === 'min' ? amount / 1440
        : unit === 'hour' ? amount / 24
          : unit === 'day' ? amount
            : unit === 'week' ? amount * 7
              : amount * 30
    return daysAgo(now, days)
  }
  if (/刚刚|刚才|\bjust\s+now\b/i.test(text)) return dayResult(localDateString(now))
  if (/昨天|昨日|\byesterday\b/i.test(text)) return daysAgo(now, 1)
  if (/前天/.test(text)) return daysAgo(now, 2)
  if (/今天|今日|\btoday\b/i.test(text)) return dayResult(localDateString(now))
  return null
}

function parseAbsolute(text, now) {
  const cnFull = text.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/)
  if (cnFull) {
    const [year, month, day] = [Number(cnFull[1]), Number(cnFull[2]), Number(cnFull[3])]
    if (isValidYmd(year, month, day)) return dayResult(formatYmd(year, month, day))
  }
  const numeric = text.match(/(?<!\d)(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/)
  if (numeric) {
    const [year, month, day] = [Number(numeric[1]), Number(numeric[2]), Number(numeric[3])]
    if (isValidYmd(year, month, day)) return dayResult(formatYmd(year, month, day))
  }
  const enMdy = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(20\d{2})\b/i)
  if (enMdy) {
    const year = Number(enMdy[3])
    const month = MONTHS[enMdy[1].toLowerCase()]
    const day = Number(enMdy[2])
    if (isValidYmd(year, month, day)) return dayResult(formatYmd(year, month, day))
  }
  const enDmy = text.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(20\d{2})\b/i)
  if (enDmy) {
    const day = Number(enDmy[1])
    const month = MONTHS[enDmy[2].toLowerCase()]
    const year = Number(enDmy[3])
    if (isValidYmd(year, month, day)) return dayResult(formatYmd(year, month, day))
  }
  const cnMonthDay = text.match(/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/)
  if (cnMonthDay) {
    const month = Number(cnMonthDay[1])
    const day = Number(cnMonthDay[2])
    let year = now.getFullYear()
    if (!isValidYmd(year, month, day)) return null
    // 没写年份的日期（“12月15日”）：落在未来就退一年，避免把去年的旧闻当成今年。
    if (formatYmd(year, month, day) > localDateString(new Date(now.getTime() + DAY_MS))) year -= 1
    if (isValidYmd(year, month, day)) return dayResult(formatYmd(year, month, day))
  }
  const cnMonth = text.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月/)
  if (cnMonth) {
    const year = Number(cnMonth[1])
    const month = Number(cnMonth[2])
    if (year >= 1970 && year <= 2100 && month >= 1 && month <= 12) {
      return { date: formatYmd(year, month, 1), precision: 'month' }
    }
  }
  return null
}

export function parseDateText(text, now = new Date()) {
  const raw = String(text ?? '')
  if (!raw.trim()) return null
  return parseRelative(raw, now) ?? parseAbsolute(raw, now)
}

function inferMonthDay(month, day, now) {
  let year = now.getFullYear()
  if (!isValidYmd(year, month, day)) return null
  if (formatYmd(year, month, day) > localDateString(new Date(now.getTime() + DAY_MS))) year -= 1
  if (!isValidYmd(year, month, day)) return null
  return dayResult(formatYmd(year, month, day))
}

// 发布时间字段（RSS pubDate、SearXNG publishedDate、360 资讯的 time 文本）：先按时间戳解析，再退回普通日期文本。
export function parseTimestamp(value, now = new Date()) {
  const text = String(value ?? '').trim()
  if (!text) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [year, month, day] = text.split('-').map(Number)
    return isValidYmd(year, month, day) ? dayResult(formatYmd(year, month, day)) : null
  }
  // 只有时分（如 360 资讯里的 “12:19”）：通常是当天的发布时刻。
  if (/^\d{1,2}:\d{2}$/.test(text)) return dayResult(localDateString(now))
  const monthDay = text.match(/^(\d{1,2})[-/](\d{1,2})$/)
  if (monthDay) return inferMonthDay(Number(monthDay[1]), Number(monthDay[2]), now)
  // 带时区的完整时间戳（ISO / RFC822）按瞬间换算到本地日期；不带时区的“2026-12-10”上面已按字面处理，避免 UTC 偏移把日期挪到前一天。
  if (/[T:]|GMT|UTC|\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/i.test(text)) {
    const parsed = new Date(text)
    if (!Number.isNaN(parsed.getTime())) return dayResult(localDateString(parsed))
  }
  return parseDateText(text, now)
}

export function extractDateFromUrl(rawUrl) {
  let pathname
  try {
    pathname = new URL(String(rawUrl)).pathname
  } catch {
    return null
  }
  const dashed = pathname.match(/(?:^|\/)(20\d{2})[/_-](\d{1,2})[/_-](\d{1,2})(?=\/|$|[._-])/)
  if (dashed) {
    const [year, month, day] = [Number(dashed[1]), Number(dashed[2]), Number(dashed[3])]
    if (isValidYmd(year, month, day)) return dayResult(formatYmd(year, month, day))
  }
  const compact = pathname.match(/(?:^|\/)(20\d{2})(\d{2})(\d{2})(?=\/|$|[._-])/)
  if (compact) {
    const [year, month, day] = [Number(compact[1]), Number(compact[2]), Number(compact[3])]
    if (isValidYmd(year, month, day)) return dayResult(formatYmd(year, month, day))
  }
  return null
}

export function resolveResultDate(result, now = new Date()) {
  for (const field of [result?.publishedAt, result?.dateText]) {
    const parsed = parseTimestamp(field, now)
    if (parsed) return parsed
  }
  // URL 里的日期通常就是文章发布日期，比摘要里顺手提到的历史日期更可信。
  const fromUrl = extractDateFromUrl(result?.url)
  if (fromUrl) return fromUrl
  return parseDateText(result?.title, now) ?? parseDateText(result?.snippet, now)
}

function parseYmdInput(value, name) {
  const match = String(value ?? '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!match) throw new Error(`${name} 必须是 YYYY-MM-DD 格式的日期，收到：${value}`)
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (!isValidYmd(year, month, day)) throw new Error(`${name} 不是有效日期：${value}`)
  return formatYmd(year, month, day)
}

export function resolveTimeWindow({ timeRange = 'any', after, before, now = new Date() }: any = {}) {
  const range = String(timeRange ?? 'any')
  if (!TIME_RANGES.includes(range)) {
    throw new Error(`time_range 必须是以下值之一：${TIME_RANGES.join(', ')}`)
  }
  const hasCustom = Boolean(after) || Boolean(before)
  if (range !== 'any' && hasCustom) {
    throw new Error('time_range 与 after/before 只能二选一：相对时间窗用 time_range，具体日期范围用 after/before')
  }
  if (range === 'any' && !hasCustom) return null
  const today = localDateString(now)
  if (range !== 'any') {
    const days = RANGE_DAYS[range]
    const fromDate = localDateString(new Date(now.getTime() - days * DAY_MS))
    return { range, fromDate, toDate: today, label: `past ${range}`, tag: `past ${range} ${fromDate}..${today}`, days }
  }
  const toDate = before ? parseYmdInput(before, 'before') : today
  const fromDate = after ? parseYmdInput(after, 'after') : '1970-01-01'
  if (after && toDate < fromDate) {
    throw new Error(`after（${fromDate}）不能晚于 before（${toDate}）`)
  }
  const tag = `${after ? fromDate : '..'}..${toDate}`
  return { range: 'custom', fromDate, toDate, label: tag, tag, days: null }
}

export function withinWindow(dateInfo, window) {
  if (!window || !dateInfo?.date) return null
  if (dateInfo.precision === 'month') {
    const [year, month] = dateInfo.date.split('-').map(Number)
    const monthEnd = localDateString(new Date(year, month, 0))
    if (monthEnd < window.fromDate || dateInfo.date > window.toDate) return false
    if (dateInfo.date >= window.fromDate && monthEnd <= window.toDate) return true
    return null
  }
  return dateInfo.date >= window.fromDate && dateInfo.date <= window.toDate
}

// 百度 gpc 的 stf 区间参数用 Unix 秒，起止按本地日界取整天。
export function windowEpochSeconds(window) {
  if (!window) return null
  const [fromYear, fromMonth, fromDay] = window.fromDate.split('-').map(Number)
  const [toYear, toMonth, toDay] = window.toDate.split('-').map(Number)
  const from = Math.floor(new Date(fromYear, fromMonth - 1, fromDay, 0, 0, 0, 0).getTime() / 1000)
  const to = Math.floor(new Date(toYear, toMonth - 1, toDay, 23, 59, 59, 999).getTime() / 1000)
  return { from: Math.max(0, from), to }
}
