import { displayWidth, fitTuiText } from '../text/width.ts'
import { t } from '../i18n.ts'
import { COLORS } from './palette.ts'

// 多标签页的纯逻辑。约束（见 AGENTS.md）：不 import node:*、不读宿主全局、
// 不建定时器；时间与宽度都由宿主传入，这样渲染结果完全可测。
// 标签对象对这里是不透明的：只读 title / busy / startedAt 三个字段。
export const MAX_PARALLEL_TASKS = 4

// 标签栏只在多于一个标签时出现，占 1 行；frame 的高度预算要扣掉它。
export const TAB_BAR_ROWS = 1

export function tuiTabBarRows(tabs) {
  return Array.isArray(tabs) && tabs.length > 1 ? TAB_BAR_ROWS : 0
}

export function runningTabCount(tabs) {
  const list = Array.isArray(tabs) ? tabs : []
  return list.filter(tab => tab?.busy === true).length
}

// 并行上限和 geini web 的 MAX_RUNNING_TASKS 一致：第 5 轮必须等前面收尾。
export function canStartTask(tabs, max = MAX_PARALLEL_TASKS) {
  return runningTabCount(tabs) < Math.max(1, max)
}

export function cycleTab(count, active, delta) {
  const total = Math.max(0, Math.floor(count))
  if (total === 0) return 0
  const step = Math.trunc(delta) || 0
  return ((Math.floor(active) + step) % total + total) % total
}

export function addTab(tabs, tab) {
  const list = Array.isArray(tabs) ? [...tabs, tab] : [tab]
  return { tabs: list, active: list.length - 1 }
}

export function closeTab(tabs, active, index = active) {
  const list = Array.isArray(tabs) ? tabs : []
  // 最后一个标签不关闭：关掉它等于退出程序，而那有单独的 /exit。
  if (list.length <= 1) return { tabs: list, active: 0, closed: null }
  const at = Math.max(0, Math.min(list.length - 1, Math.floor(index) || 0))
  const closed = list[at]
  const next = list.filter((_, position) => position !== at)
  let nextActive = Math.floor(active) || 0
  if (at < nextActive) nextActive -= 1
  else if (at === nextActive) nextActive = Math.min(at, next.length - 1)
  return { tabs: next, active: Math.max(0, Math.min(next.length - 1, nextActive)), closed }
}

function formatTabElapsed(ms) {
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 60) return `${total}s`
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, '0')}s`
}

// 标签标题 = 工作区名 + 该工作区内的会话序号（例如 `geini 3`）。
// 纯函数：不碰 node:path，Windows 与 POSIX 分隔符都认。
export function tabTitle(cwd, ordinal) {
  const clean = String(cwd ?? '').replace(/[\\/]+$/, '')
  const name = clean.split(/[\\/]/).pop() || clean || t('工作区')
  const n = Math.max(1, Math.floor(Number(ordinal)) || 1)
  return `${name} ${n}`
}

function tabToken(tab, index, now) {
  const busy = tab?.busy === true
  const elapsed = busy && tab?.startedAt ? ` ${formatTabElapsed(now - tab.startedAt)}` : ''
  // 宿主都会给 title；没有 title 的调用方（纯渲染测试/嵌入方）退回序号标签。
  const label = tab?.title || t('标签 {n}', { n: index + 1 })
  return `${index === 0 ? ' ' : ' │ '}${busy ? '●' : '·'} ${label}${elapsed} `
}

// 每个标签在整行里占的列区间（0-based 半开区间）。渲染与鼠标命中共用同一份，
// 否则忙标签的耗时文本一变，点击区域就和画出来的标签对不上。
export function tuiTabSpans(tabs, width, now = 0) {
  const total = Math.max(0, Math.floor(width))
  const list = Array.isArray(tabs) ? tabs : []
  if (total === 0 || tuiTabBarRows(list) === 0) return []
  const spans = []
  let used = 0
  for (const [index, tab] of list.entries()) {
    const size = displayWidth(tabToken(tab, index, now))
    if (used + size > total) {
      if (total - used > 0) spans.push({ index, start: used, end: total })
      break
    }
    spans.push({ index, start: used, end: used + size })
    used += size
  }
  return spans
}

// 整行宽度严格等于 width：调用方（frame）依赖这个契约保证「帧高 === 终端高」。
export function renderTuiTabBar(tabs, activeIndex, width, now = 0) {
  const total = Math.max(0, Math.floor(width))
  const list = Array.isArray(tabs) ? tabs : []
  if (total === 0 || tuiTabBarRows(list) === 0) return ''
  const active = Math.max(0, Math.min(list.length - 1, Math.floor(activeIndex) || 0))
  let out = ''
  let used = 0
  for (const span of tuiTabSpans(list, total, now)) {
    const token = tabToken(list[span.index], span.index, now)
    const room = span.end - span.start
    if (room < displayWidth(token)) {
      out += `${COLORS.dim}${fitTuiText(token, room)}${COLORS.reset}`
      used = total
      break
    }
    out += `${span.index === active ? COLORS.accent : COLORS.dim}${token}${COLORS.reset}`
    used += room
  }
  return out + ' '.repeat(Math.max(0, total - used))
}
