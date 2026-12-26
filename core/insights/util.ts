// 跨会话聚合的纯工具：稳定键、路径与命令归一化、时间桶、分位数。
// 不碰 node:*，宿主能力（工作区路径、当前时间）一律由调用方传入。

const DAY_MS = 86_400_000
const WEEK_MS = DAY_MS * 7

export function round(value, digits = 6) {
  const factor = 10 ** digits
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number * factor) / factor : 0
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key])
    return out
  }
  return value
}

// 同一调用必须得到同一个键：键序不同但内容相同的 input 视为同一次调用。
export function stableKey(name, input) {
  let text
  try {
    text = JSON.stringify(sortValue(input ?? {}))
  } catch {
    // 循环引用之类的输入没法稳定序列化：退化成工具名，重复判定会变宽松但不会崩。
    text = ''
  }
  return `${name}:${text}`.slice(0, 120)
}

export function normalizeTarget(raw) {
  const text = String(raw ?? '').trim().replace(/^["']|["']$/g, '')
  if (!text) return ''
  return text
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/(^|\/)\.\//g, '$1')
    .replace(/\/+$/, '')
    .toLowerCase()
}

// 只取可执行名：命令前缀、路径、.exe/.cmd 垫片都不参与统计。
export function commandVerb(command) {
  const first = String(command ?? '').trim().split(/\s+/)[0] ?? ''
  if (!first || first.startsWith('-') || first.startsWith('$')) return ''
  const base = first.replace(/["']/g, '').split(/[\\/]/).pop() ?? ''
  const verb = base.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()
  return verb && verb.length <= 24 ? verb : ''
}

// 报告里只出现工作区相对路径：宿主目录结构不该被写进可提交的文件。
export function relativeTarget(target, workspace) {
  const value = normalizeTarget(target)
  if (!value) return ''
  const root = normalizeTarget(workspace)
  if (!root) return value
  if (value === root) return '.'
  if (value.startsWith(`${root}/`)) return value.slice(root.length + 1)
  if (/^[a-z]:\//.test(value) || value.startsWith('/') || value.startsWith('~')) return '<outside>'
  return value
}

function isoWeekKey(date) {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  target.setUTCDate(target.getUTCDate() - ((target.getUTCDay() + 6) % 7) + 3)
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4))
  firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7) + 3)
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / WEEK_MS)
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

// 统一按 UTC 分桶，避免同一条记录在本机和 CI 落进不同的桶。
export function bucketKey(ts, unit = 'day') {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  return unit === 'week' ? isoWeekKey(date) : date.toISOString().slice(0, 10)
}

export function dayIndex(ts) {
  const time = new Date(ts).getTime()
  return Number.isFinite(time) ? Math.floor(time / DAY_MS) : null
}

export function percentile(values, p) {
  const sorted = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[Math.min(sorted.length, rank) - 1]
}

// 老会话没有 blockedBy 字段：只能从错误文本的前缀反推，推不出来就留空而不是猜。
export function inferBlockedBy(errorText) {
  const text = String(errorText ?? '')
  if (!text) return null
  if (text.startsWith('Permission denied by user.')) return 'permission'
  if (text.startsWith('Permission denied by hook:')) return 'hook_ask'
  if (text.startsWith('Blocked by hook:')) return 'hook'
  if (text.startsWith('[sandbox] 已拒绝')) return 'sandbox'
  if (/^Tool ".+" is not allowed\.$/.test(text)) return 'not_allowed'
  if (text === '执行中断') return 'aborted'
  if (text.startsWith('Error: ')) return 'error'
  return null
}
