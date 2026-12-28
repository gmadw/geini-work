// AI生成
import {
  clipTuiLine,
  displayWidth,
  fitTuiText,
  layoutTuiInput,
  sliceTuiCells,
} from '../text/width.ts'
import { tuiSelectionBounds, tuiSelectionSpan, tuiSelectionText } from './select.ts'
import { COLORS } from './palette.ts'
import { SELECT_OFF, SELECT_ON, renderTuiSegments } from './segments.ts'
import { GUTTER, screenRows } from './rows.ts'
import { renderTuiProgressLine, renderTuiHeaderWithProgress, renderTuiQueueRows } from './progress.ts'
import { formatDuration } from './duration.ts'
import { t } from '../i18n.ts'
import { renderTuiPendingRows } from './paste.ts'
import { questionListHint, questionTypingHint, renderTuiQuestionRows } from './question.ts'
import { renderTuiTabBar, tuiTabBarRows, tuiTabSpans } from './tabs.ts'
import { fitTuiWelcomeRows } from './welcome.ts'

export const SCROLL_GUTTER = 2

export const MIN_SCROLLBAR_WIDTH = 24

export function tuiContentBox(width) {
  const total = Math.max(1, Math.floor(width))
  const barEnabled = total >= MIN_SCROLLBAR_WIDTH
  const gutter = barEnabled ? SCROLL_GUTTER : 0
  const textWidth = Math.max(1, total - gutter - (barEnabled ? 1 : 0))
  const barColumn = barEnabled ? total : 0
  return {
    textWidth,
    barEnabled,
    barColumn,
    barStart: barEnabled ? barColumn - gutter : 0,
  }
}

export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

// 兼容旧导入：formatDuration 已下沉到 duration.ts，frame 继续转出同名函数。
export { formatDuration }

export function renderTuiHeader(info: any, width) {
  const segments = [
    { text: 'geini', color: COLORS.accent },
    { text: '  ', color: COLORS.reset },
    { text: info.model ?? '', color: COLORS.model },
    { text: ' · ', color: COLORS.border },
    { text: info.provider ?? '', color: COLORS.provider },
    { text: ' · ', color: COLORS.border },
    { text: info.mode ?? 'default', color: COLORS.mode },
    { text: ' · ', color: COLORS.border },
    { text: info.cwd ?? '', color: COLORS.cwd },
  ]
  if (info.branch) {
    segments.push({ text: ' · ', color: COLORS.border })
    segments.push({ text: info.branch, color: COLORS.branch })
  }
  if (info.subDirs?.length) {
    segments.push({ text: ' · ', color: COLORS.border })
    segments.push({ text: t('子目录 {count}', { count: info.subDirs.length }), color: COLORS.cwd })
  }
  const limit = Math.max(0, width)
  let used = 0
  let out = ''
  for (const segment of segments) {
    const text = fitTuiText(segment.text, limit - used)
    if (!text) continue
    out += `${segment.color}${text}${COLORS.reset}`
    used += displayWidth(text)
  }
  return out + ' '.repeat(Math.max(0, limit - used)) + COLORS.reset
}

export function renderTuiDivider(width) {
  return `${COLORS.border}${'─'.repeat(Math.max(0, width))}${COLORS.reset}`
}

// 输入框的提示符：权限确认用问号，分步输入用步骤名，其余是普通的 ›。
export function tuiInputPrompt(state) {
  if (state.readText) return `${state.readText.prompt ?? ''} `
  return state.permission ? '? ' : '› '
}

// 密钥输入只换显示字符，state.input 里仍是原值：提交时才交给调用方，绝不进正文。
export function tuiInputView(state, fieldWidth) {
  if (fieldWidth <= 0) return { text: '', column: 0 }
  const text = state.readText?.secret === true
    ? '•'.repeat(Array.from(state.input ?? '').length)
    : state.input
  return layoutTuiInput(text, state.cursor, fieldWidth + 2)
}

export function renderStatusBar(state, info: any = {}, now = Date.now(), scroll = state.scroll, maxWidth = 0) {
  const parts = []
  if (state.readText) {
    const secret = state.readText.secret === true
    parts.push(`${COLORS.accent}${t(secret ? '输入不回显 · Enter 确认 · Esc 取消' : '输入 · Enter 确认 · Esc 取消')}${COLORS.reset}`)
  } else if (state.picker) {
    const title = state.picker.title ? `${state.picker.title} · ` : ''
    parts.push(`${COLORS.accent}${title}↑↓ move · Enter confirm · Esc cancel${COLORS.reset}`)
  } else if (state.question) {
    // 提问面板用 accent 而不是 permission 琥珀：状态栏不能和权限确认长得一样。
    parts.push(`${COLORS.accent}${state.question.typing ? questionTypingHint() : questionListHint()}${COLORS.reset}`)
  } else if (state.permission) {
    parts.push(`${COLORS.permission}${state.permission}${COLORS.reset}`)
  } else if (state.busy) {
    const frame = SPINNER[Math.floor((now - (state.startedAt || now)) / 80) % SPINNER.length]
    parts.push(`${frame} working ${formatDuration(now - (state.startedAt || now))}`)
    const active = state.activeTools?.[state.activeTools.length - 1]
    if (active) parts.push(state.toolDetail ? `${active} ${state.toolDetail}` : active)
    if (state.advisor) {
      const elapsed = formatDuration(now - (state.advisor.startedAt || now))
      const minutes = Math.max(1, Math.round((state.advisor.timeoutMs || 120000) / 60000))
      parts.push(`${COLORS.accent}${t('顾问咨询中 · {elapsed} · 最长 {minutes}m，插话可中断', { elapsed, minutes })}${COLORS.reset}`)
    }
    const queued = state.queued?.length ?? 0
    parts.push(t('Enter 排队{n} · Ctrl+O 插队', { n: queued ? `(${queued})` : '' }))
  } else if (state.selectMode) {
    const exit = state.touchHost ? 'Alt+←' : 'Ctrl+G'
    parts.push(state.touchMode
      ? `${COLORS.accent}TOUCH: swipe scroll · tap for keyboard · Alt+← mouse mode${COLORS.reset}`
      : `${COLORS.accent}SELECT: drag to select and copy · ${exit} to exit${COLORS.reset}`)
  } else {
    if (state.nativeScroll) {
      const full = 'Enter send · wheel/scrollbar scroll · Ctrl+Shift+C copy'
      const mid = 'Enter send · wheel scroll'
      const pick = !maxWidth || displayWidth(full) <= maxWidth
        ? full
        : displayWidth(mid) <= maxWidth
          ? mid
          : 'Enter send'
      parts.push(state.status || pick)
    } else {
      const scrollHint = state.mouseAvailable === false ? 'Ctrl+↑↓/PgUp/PgDn' : 'wheel/PgUp/PgDn'
      const toggleName = state.touchHost ? 'Alt+←' : 'Ctrl+G'
      const selectHint = state.mouseAvailable === false ? `${toggleName} select` : `drag select · ${toggleName} select`
      const full = `Enter send · ${selectHint} · ${scrollHint} scroll`
      const compact = `Enter send · ${toggleName} select · ${scrollHint} scroll`
      const fits = !maxWidth || displayWidth(full) <= maxWidth
      parts.push(state.status || (fits ? full : compact))
    }
  }
  if (!state.bottom) parts.push(`${COLORS.warn}scroll ${scroll}${COLORS.reset}`)
  return parts.join(' · ')
}

export function renderStatusMeta(info: any = {}) {
  const parts = []
  if (info.mode) parts.push(info.mode)
  if (info.model) parts.push(info.model)
  // token 与缓存命中率摘要；宽度不够时由调用方整段隐藏。
  if (info.usage) parts.push(info.usage)
  return parts.join(' · ')
}

export function tuiScrollGeometry(totalRows, viewportRows, offset, trackRows = viewportRows) {
  const total = Math.max(0, Math.floor(totalRows))
  const viewport = Math.max(1, Math.floor(viewportRows))
  const track = Math.max(1, Math.min(viewport, Math.floor(trackRows)))
  const maxScroll = Math.max(0, total - viewport)
  const start = Math.max(0, Math.min(Math.floor(offset), maxScroll))
  const visible = maxScroll > 0
  const minThumb = Math.min(2, track)
  const thumbSize = visible ? Math.max(minThumb, Math.min(track, Math.round((viewport / total) * track))) : track
  const span = track - thumbSize
  const thumbStart = visible && span > 0 ? Math.round((start / maxScroll) * span) : 0
  return { total, viewport, trackRows: track, maxScroll, start, visible, thumbSize, thumbStart }
}

const SCROLL_THUMB = `${COLORS.scroll}█${COLORS.reset}`
const SCROLL_BLANK = ' '

export function renderTuiScrollCell(geometry, row, viewportRows = geometry.viewport) {
  if (!geometry.visible) return SCROLL_BLANK
  if (row >= viewportRows) return SCROLL_BLANK
  return row >= geometry.thumbStart && row < geometry.thumbStart + geometry.thumbSize
    ? SCROLL_THUMB
    : SCROLL_BLANK
}

function highlightTuiSpan(plain, span, width) {
  if (!span) return plain
  const from = Math.max(0, Math.min(span.from, width))
  const to = Math.max(from, Math.min(span.to + 1, width))
  if (to <= from) return plain
  return (
    sliceTuiCells(plain, 0, from) +
    SELECT_ON +
    sliceTuiCells(plain, from, to) +
    SELECT_OFF +
    sliceTuiCells(plain, to, width)
  )
}

function renderTuiRow(line, width, span) {
  if (!line) return `${' '.repeat(Math.max(0, width))}${COLORS.reset}`
  if (line.raw != null) {
    // 欢迎横幅行自带 ANSI 颜色；未选中时原样输出并按正文宽度补空格。
    if (!span) {
      return `${line.raw}${' '.repeat(Math.max(0, width - displayWidth(line.raw)))}${COLORS.reset}`
    }
    return `${highlightTuiSpan(clipTuiLine(line.text ?? '', width), span, width)}${COLORS.reset}`
  }
  if (!line.segments?.length) {
    return `${line.color ?? ''}${highlightTuiSpan(clipTuiLine(line.text, width), span, width)}${COLORS.reset}`
  }
  return renderTuiSegments(line.segments, line.color, width, span)
}

export const MAX_POPUP_ROWS = 10

export function tuiScrollbarLayout(state, now = 0) {
  const width = Math.max(1, state.width)
  const rows = Math.max(4, state.height)
  const bordered = rows >= 8
  // 标签栏（多于一个标签时才出现）要占一行，正文与鼠标命中区同步下移，
  // 这样「帧高 === 终端高」的契约在多标签下仍然成立。太矮的终端宁可暂时不画标签栏，
  // 也不能让帧高超过终端。
  const requestedTabRows = tuiTabBarRows(state.tabs)
  const tabRows = requestedTabRows && rows - (bordered ? 6 : 3) - requestedTabRows >= 1 ? requestedTabRows : 0
  const bodyRows = Math.max(1, rows - (bordered ? 6 : 3) - tabRows)
  const bodyTop = (bordered ? 2 : 1) + tabRows
  const box = tuiContentBox(width)
  // 提问面板、弹层、附件摘要与队列共享非正文预算，并始终给正文留下至少 1 行；
  // 否则正文被夹到 1 行后各面板原样追加，渲染帧行数会超出终端高度。
  const nonBodyCap = Math.max(0, bodyRows - 1)
  const questionRows = state.question ? renderTuiQuestionRows(state, box.textWidth, Math.max(1, nonBodyCap)).slice(0, nonBodyCap) : []
  const picker = state.question ? null : state.picker
  const candidates = picker ? picker.items ?? [] : !state.question && state.suggestOpen ? state.suggestions ?? [] : []
  const activeIndex = picker ? picker.index ?? 0 : state.suggestIndex ?? 0
  const maxPopup = Math.min(MAX_POPUP_ROWS, Math.max(0, nonBodyCap - questionRows.length))
  const popupStart = maxPopup ? Math.max(0, Math.min(activeIndex - maxPopup + 1, candidates.length - maxPopup)) : 0
  const popup = candidates.slice(popupStart, popupStart + maxPopup)
  const docRows = (state.question ? [] : renderTuiPendingRows(state, box.textWidth)).slice(0, Math.max(0, nonBodyCap - questionRows.length - popup.length))
  const queueRows = (state.question ? [] : renderTuiQueueRows(state, box.textWidth)).slice(0, Math.max(0, nonBodyCap - questionRows.length - popup.length - docRows.length))
  const visibleRows = Math.max(1, bodyRows - questionRows.length - popup.length - docRows.length - queueRows.length)
  const welcome = fitTuiWelcomeRows(state.welcomeRows, Math.max(0, bodyRows - 1))
  const transcript = screenRows(state, box.textWidth)
  const screen = welcome.length ? welcome.concat(transcript) : transcript
  const barRows = Math.max(1, visibleRows)
  const geometry = tuiScrollGeometry(
    screen.length,
    visibleRows,
    state.selection?.dragging && Number.isInteger(state.selection.viewportStart)
      ? state.selection.viewportStart
      : state.bottom ? Number.MAX_SAFE_INTEGER : state.scroll,
    barRows,
  )
  return {
    width, rows, bordered, tabRows, bodyRows, bodyTop, visibleRows, barRows,
    // 标签栏的命中行与每个标签的列跨度；标签栏没画出来时都是空值。
    tabRow: tabRows ? 2 : 0,
    tabSpans: tabRows ? tuiTabSpans(state.tabs, width, now) : [],
    popup, popupStart, questionRows,
    textWidth: box.textWidth,
    barEnabled: box.barEnabled, barColumn: box.barColumn, barStart: box.barStart,
    queueRows, docRows, screen, geometry, start: geometry.start,
  }
}

export function tuiSelectionTextFor(state) {
  const selection = tuiSelectionBounds(state.selection)
  if (!selection) return ''
  const layout = tuiScrollbarLayout(state)
  const lines = layout.screen.map(row => clipTuiLine(row.text, layout.textWidth))
  return tuiSelectionText(selection, lines, sliceTuiCells, GUTTER)
}

export function renderTuiFrame(state, info: any, now = Date.now()) {
  const {
    width, rows, bordered, tabRows, visibleRows, popup, popupStart, questionRows, queueRows,
    docRows, textWidth, barEnabled, screen, geometry, start,
  } = tuiScrollbarLayout(state, now)

  const gutterPad = ' '.repeat(barEnabled ? SCROLL_GUTTER : 0)

  const lines = []
  const header = renderTuiHeaderWithProgress(renderTuiHeader(info, width), width, info.progress, now)
  lines.push(header)
  if (tabRows) lines.push(renderTuiTabBar(state.tabs, state.activeTab, width, now))
  if (bordered) lines.push(renderTuiDivider(width))
  const selection = tuiSelectionBounds(state.selection)
  for (let i = 0; i < visibleRows; i++) {
    const index = start + i
    const line = screen[index]
    const body = renderTuiRow(line, textWidth, selection && tuiSelectionSpan(selection, index))
    const bar = barEnabled ? renderTuiScrollCell(geometry, i, visibleRows) : ''
    lines.push(`${body}${gutterPad}${bar}`)
  }
  const picker = state.picker
  const activeIndex = picker ? picker.index ?? 0 : state.suggestIndex ?? 0
  for (const [offset, item] of popup.entries()) {
    const index = popupStart + offset
    const selected = index === activeIndex
    const marker = selected ? '› ' : '  '
    const label = picker
      ? `${index + 1}. ${item.label}${item.value === picker.current ? ' *' : ''}`
      : item.label ?? `/${item.name}${item.args ? ` ${item.args}` : ''}`
    const detail = item.description ? `  ${item.description}` : ''
    const rendered = `${selected ? COLORS.accent : COLORS.dim}${clipTuiLine(marker + label + detail, textWidth)}${COLORS.reset}`
    const bar = barEnabled ? renderTuiScrollCell(geometry, visibleRows + offset, visibleRows) : ''
    lines.push(`${rendered}${gutterPad}${bar}`)
  }
  // 面板行已经自带颜色与宽度保证，这里只补滚动条槽位，让它和正文对齐。
  for (const [offset, row] of questionRows.entries()) {
    const bar = barEnabled ? renderTuiScrollCell(geometry, visibleRows + popup.length + offset, visibleRows) : ''
    lines.push(`${row}${gutterPad}${bar}`)
  }
  // 待发送临时文档贴着输入框：先文档、再排队消息。
  for (const [offset, row] of docRows.entries()) {
    const slot = visibleRows + popup.length + questionRows.length + offset
    const bar = barEnabled ? renderTuiScrollCell(geometry, slot, visibleRows) : ''
    lines.push(`${row}${gutterPad}${bar}`)
  }
  // 排队消息贴着输入框：提示用户输入已经排上，Ctrl+O 可以插队。
  for (const [offset, row] of queueRows.entries()) {
    const slot = visibleRows + popup.length + questionRows.length + docRows.length + offset
    const bar = barEnabled ? renderTuiScrollCell(geometry, slot, visibleRows) : ''
    lines.push(`${row}${gutterPad}${bar}`)
  }

  if (bordered) lines.push(renderTuiDivider(width))
  const promptFull = tuiInputPrompt(state)
  const prompt = fitTuiText(promptFull, width)
  const fieldWidth = Math.max(0, width - displayWidth(prompt))
  const view = tuiInputView(state, fieldWidth)
  const inputText = view.text + ' '.repeat(Math.max(0, fieldWidth - displayWidth(view.text)))
  const promptColor = state.permission ? COLORS.permission : COLORS.accent
  const inputColor = state.permission ? COLORS.permission : COLORS.input
  lines.push(`${promptColor}${prompt}${COLORS.reset}${inputColor}${inputText}${COLORS.reset}`)
  if (bordered) lines.push(renderTuiDivider(width))

  const meta = stripTuiAnsi(renderStatusMeta(info))
  const metaWidth = displayWidth(meta)
  const hint = stripTuiAnsi(renderStatusBar(state, info, now, start, Math.max(1, width - metaWidth - 1)))
  const gap = Math.max(1, width - displayWidth(hint) - metaWidth)
  const status = clipTuiLine(metaWidth ? `${hint}${' '.repeat(gap)}${meta}` : hint, width)
  const statusColor = state.permission ? COLORS.permission : COLORS.dim
  lines.push(`${statusColor}${status}${COLORS.reset}`)

  const cursorRow = rows - (bordered ? 2 : 1)
  const cursorColumn = Math.min(width - 1, displayWidth(prompt) + view.column)
  return { lines, cursorRow, cursorColumn, scroll: start }
}

export function stripTuiAnsi(text) {
  return String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '')
}
