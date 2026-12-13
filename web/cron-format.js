
// 定时任务的展示口径：调度、截止日期与下一次触发的写法只在这里定义一份。
const pad = value => String(value).padStart(2, '0')
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const INTERVALS = [
  { ms: 15 * 60_000, label: '每 15 分钟' },
  { ms: 30 * 60_000, label: '每 30 分钟' },
  { ms: 3_600_000, label: '每 1 小时' },
  { ms: 2 * 3_600_000, label: '每 2 小时' },
  { ms: 6 * 3_600_000, label: '每 6 小时' },
  { ms: 12 * 3_600_000, label: '每 12 小时' },
  { ms: 24 * 3_600_000, label: '每 24 小时' },
]

export { INTERVALS, pad }

export function formatSchedule(schedule) {
  if (!schedule) return '未设置'
  if (schedule.type === 'daily') return `每天 ${schedule.time}`
  if (schedule.type === 'weekly') return `每${WEEKDAYS[schedule.weekday - 1] ?? '周?'} ${schedule.time}`
  if (schedule.type === 'monthly') return `每月 ${schedule.day} 日 ${schedule.time}`
  if (schedule.type === 'every') {
    const preset = INTERVALS.find(item => item.ms === schedule.ms)
    if (preset) return preset.label
    if (schedule.ms % 86_400_000 === 0) return `每 ${schedule.ms / 86_400_000} 天`
    if (schedule.ms % 3_600_000 === 0) return `每 ${schedule.ms / 3_600_000} 小时`
    return `每 ${Math.max(1, Math.round(schedule.ms / 60_000))} 分钟`
  }
  if (schedule.type === 'at') return `${shortDate(Date.parse(schedule.at))} 起一次`
  return '未设置'
}

export function shortDate(at) {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return '—'
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function shortNext(at) {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return '已停'
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  const tomorrow = new Date(now)
  tomorrow.setDate(now.getDate() + 1)
  if (sameDay) return `今天 ${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.toDateString() === tomorrow.toDateString()) return `明天 ${pad(date.getHours())}:${pad(date.getMinutes())}`
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
