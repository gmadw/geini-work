// TUI 的待办与进度渲染。全屏模式放在顶行右侧，文档模式放在输入框上方。
// 纯函数：只依赖 state 与 core/progress.js 的快照，不碰终端写入。
import { t } from '../i18n.ts'
import { clipTuiLine, displayWidth, fitTuiText } from '../text/width.ts'
import { COLORS } from './palette.ts'
import { formatDuration } from './duration.ts'

const STATUS_MARK = { completed: '✓', in_progress: '·', pending: ' ' }
const MAX_TODO_ROWS = 4
// 固定行数：顶框 + 标题 + 进度条 + 4 行待办 + 底框。行数恒定才能保证文档模式光标跳变有界。
const PROGRESS_BLOCK_ROWS = 8

// 一行的待办：`· 正在改产出栏` / `  跑一遍 verify`
function renderTodoLine(todo, width) {
  const mark = STATUS_MARK[todo.status] ?? ' '
  const label = todo.status === 'in_progress' ? todo.activeForm || todo.content : todo.content
  const color = todo.status === 'completed' ? COLORS.ok : todo.status === 'in_progress' ? COLORS.accent : COLORS.dim
  return `${color}${mark} ${fitTuiText(label, Math.max(0, width - 2))}${COLORS.reset}`
}

// 顶行右侧：`2/4 · 63% · 4s`。宽度不够时只留百分比，避免挤掉 cwd。
export function renderTuiProgressLine(snapshot, width, now = Date.now()) {
  if (!snapshot || !snapshot.startedAt) return ''
  const counts = snapshot.counts ?? { total: 0, completed: 0, in_progress: 0, pending: 0 }
  if (!counts.total && !snapshot.running) return ''
  const elapsed = formatDuration(Math.max(0, now - snapshot.startedAt))
  const busy = snapshot.running?.name
    ? ` ${snapshot.running.name}`
    : counts.in_progress > 0
      ? ` ${t('思考下一步')}`
      : ''
  const text = counts.total ? `${counts.completed}/${counts.total} · ${snapshot.percent}% · ${elapsed}${busy}` : `${elapsed}${busy}`
  return fitTuiText(text, Math.max(0, width))
}

// 全屏帧的顶行左侧是品牌信息，右侧留给进度；进度过长时先压缩品牌、再裁掉进度。
// header 自带 ANSI 色码，直接在带色字符串上截断会把转义序列切断、宽度算不准，
// 所以这里把 header 拆成“纯文本 + 颜色段”再按显示宽度重新拼。
export function renderTuiHeaderWithProgress(header, width, snapshot, now = Date.now()) {
  if (!header) return ''
  const total = Math.max(1, Math.floor(width))
  const progress = renderTuiProgressLine(snapshot, total, now)
  if (!progress) return header
  const progressWidth = displayWidth(progress)
  // room 还要留一格分隔：header + 空格 + 进度 = total
  const room = Math.max(1, total - progressWidth - 1)
  // header 本身就带颜色：按显示宽度逐段累加，截到 room 为止，颜色跟着文本走。
  const segments = []
  let used = 0
  const re = /\x1b\[[0-9;]*m|[^\x1b]|\x1b(?!\[[0-9;]*m)/gsu
  for (const piece of header.matchAll(re)) {
    if (used >= room) break
    segments.push(piece[0])
    if (!piece[0].startsWith('\x1b[')) used += displayWidth(piece[0])
  }
  const clipped = segments.join('')
  const gap = Math.max(1, room - used)
  return `${clipped}${' '.repeat(gap)}${progress}`
}

// 文档模式把排队行放在输入框下方，靠固定上界保证光标回位的上移行数不超过 4。
// 更长的队列只在状态栏显示总数。
const MAX_QUEUE_ROWS = 2

// 运行中排队的消息：贴着输入框上方显示，第一条提示 Ctrl+O 可以插队。
// 纯展示：队列的增减由宿主（tui.js）负责。
export function renderTuiQueueRows(state, width) {
  const items = state.queued ?? []
  if (!items.length) return []
  const limit = Math.max(1, width)
  const shown = items.slice(0, MAX_QUEUE_ROWS)
  const rows = shown.map((item, index) => {
    const text = String(item?.text ?? '').replace(/\s+/g, ' ').trim()
    const hint = index === 0 ? `  ${t('Ctrl+O 插队')}` : ''
    const line = t('排队 {n}. {text}{hint}', { n: index + 1, text, hint })
    return `${COLORS.dim}${clipTuiLine(line, limit)}${COLORS.reset}`
  })
  return rows
}

// 文档模式的固定行：标题 + 进度条 + 待办列表。宽度变化时整行重画，行数固定。
export function renderTuiProgressBlock(snapshot, width, now = Date.now()) {
  if (!snapshot || !snapshot.startedAt) return []
  const inner = Math.max(1, width - 2)
  const lines = []
  const counts = snapshot.counts ?? { total: 0, completed: 0, in_progress: 0, pending: 0 }
  const running = snapshot.running?.name
  const status = snapshot.awaiting
    ? COLORS.permission + t('等你确认') + COLORS.reset
    : running
      ? COLORS.accent + t('正在执行 {running}', { running }) + COLORS.reset
      : counts.total
        ? `${COLORS.ok}${counts.completed}/${counts.total}${COLORS.reset}`
        : COLORS.dim + t('运行中') + COLORS.reset
  const elapsed = formatDuration(Math.max(0, now - snapshot.startedAt))
  const title = `${status} · ${elapsed}`
  lines.push(`${COLORS.border}┌${'─'.repeat(inner)}┐${COLORS.reset}`)
  lines.push(`${COLORS.border}│${COLORS.reset} ${fitTuiText(title, inner - 2)}${' '.repeat(Math.max(0, inner - 2 - displayWidth(title) - 1))} ${COLORS.border}│${COLORS.reset}`)

  if (counts.total) {
    // 进度条：`[####·········]`，进行中用 accent，完成用 ok，其余留空
    const filled = Math.round((counts.completed / counts.total) * (inner - 4))
    const half = Math.round(((counts.completed + counts.in_progress * 0.5) / counts.total) * (inner - 4))
    const bar = ' '.repeat(inner - 4).split('')
    for (let i = 0; i < filled; i += 1) bar[i] = '#'
    for (let i = filled; i < half; i += 1) bar[i] = '·'
    bar.fill(' ', half)
    const barText = `[${bar.join('')}]`
    lines.push(`${COLORS.border}│${COLORS.reset} ${barText}${' '.repeat(Math.max(0, inner - 2 - displayWidth(barText) - 1))} ${COLORS.border}│${COLORS.reset}`)
  }

  const todos = (snapshot.todos ?? []).slice(0, MAX_TODO_ROWS)
  for (const todo of todos) {
    const line = renderTodoLine(todo, inner - 2)
    const plain = line.replace(/\x1b\[[0-9;]*m/g, '')
    // 边框 2 列 + 内容 displayWidth(plain)，剩余补空格到 inner
    lines.push(`${COLORS.border}│${COLORS.reset} ${line}${' '.repeat(Math.max(0, inner - 2 - displayWidth(plain) - 1))} ${COLORS.border}│${COLORS.reset}`)
  }
  // 补齐到固定行数：文档模式靠“行数恒定”保证光标跳变有界，
  // 行数随待办增减会让流式重绘时 ESC[<n>A 越跳越远。
  while (lines.length < PROGRESS_BLOCK_ROWS) {
    lines.push(`${COLORS.border}│${COLORS.reset}${' '.repeat(inner)}${COLORS.border}│${COLORS.reset}`)
  }
  lines.push(`${COLORS.border}└${'─'.repeat(inner)}┘${COLORS.reset}`)
  return lines
}