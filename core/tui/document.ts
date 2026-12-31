import { clipTuiLine, displayWidth, fitTuiText } from '../text/width.ts'
import { COLORS } from './palette.ts'
import { documentRows } from './rows.ts'
import {
  renderStatusBar,
  renderStatusMeta,
  renderTuiDivider,
  renderTuiHeader,
  stripTuiAnsi,
  tuiInputPrompt,
  tuiInputView,
} from './frame.ts'
import { renderTuiWelcome } from './welcome.ts'
import { renderTuiProgressBlock, renderTuiQueueRows } from './progress.ts'
import { renderTuiPendingRows } from './paste.ts'
import { renderTuiQuestionRows } from './question.ts'

function formatRow(row) {
  if (!row.segments?.length) return `${row.color ?? ''}${row.text}${COLORS.reset}`
  let out = ''
  for (const segment of row.segments) {
    out += `${segment.color ?? ''}${segment.text}${COLORS.reset}`
  }
  return out
}

const FOOTER_INPUT_OFFSET = 1

function renderTuiFooter(state, info, now, width) {
  const barWidth = width >= 12 ? 2 : 0
  const bar = barWidth ? `${state.permission ? COLORS.permission : COLORS.accent}▌${COLORS.reset} ` : ''
  const promptFull = tuiInputPrompt(state)
  const prompt = fitTuiText(promptFull, Math.max(0, width - barWidth))
  const fieldWidth = Math.max(0, width - barWidth - displayWidth(prompt))
  const view = tuiInputView(state, fieldWidth)
  const inputText = view.text + ' '.repeat(Math.max(0, fieldWidth - displayWidth(view.text)))
  const promptColor = state.permission ? COLORS.permission : COLORS.accent
  const inputColor = state.permission ? COLORS.permission : COLORS.input
  const inputRow = `${bar}${promptColor}${prompt}${COLORS.reset}${inputColor}${inputText}${COLORS.reset}`

  const meta = stripTuiAnsi(renderStatusMeta(info))
  const metaWidth = width >= displayWidth(meta) + 30 ? displayWidth(meta) : 0
  const hintBudget = metaWidth ? width - metaWidth - 4 : width - 1
  const hint = stripTuiAnsi(renderStatusBar(state, info, now, state.scroll, Math.max(1, hintBudget)))
  const gap = Math.max(1, width - displayWidth(hint) - metaWidth)
  const statusColor = state.permission ? COLORS.permission : COLORS.dim
  const statusText = clipTuiLine(metaWidth ? `${hint}${' '.repeat(gap)}${meta}` : hint, width)
  // 文档模式没有独立页眉/页脚：空闲时把输入框下方那行换成全屏页眉的信息；
  // 权限确认、选择器、忙碌等临时状态仍占用这一行，避免关键提示被顶掉。
  const transient = Boolean(state.readText || state.picker || state.question || state.permission || state.busy || state.selectMode || state.status || !state.bottom)
  const statusRow = transient
    ? `${statusColor}${statusText}${COLORS.reset}`
    : renderTuiHeader(info, width)

  const divider = renderTuiDivider(width)
  // 排队行放在输入框下方：文档模式靠“光标上移行数有界”保证流式重绘不抖动，
  // 可变行数的队列只能放进 footer 的下半部分，不能挤进 body。
  const docRows = renderTuiPendingRows(state, width)
  const queueRows = renderTuiQueueRows(state, width)
  return {
    rows: [divider, inputRow, ...docRows, ...queueRows, divider, statusRow],
    cursorColumn: barWidth + displayWidth(prompt) + view.column,
  }
}

function renderTuiPopup(state, width) {
  // 提问面板与弹层互斥：面板在场时不再画建议列表，否则两块内容会叠在一起。
  if (state.question) return { rows: renderTuiQuestionRows(state, width) }
  const picker = state.picker
  const candidates = picker ? picker.items ?? [] : state.suggestOpen ? state.suggestions ?? [] : []
  if (!candidates.length) return { rows: [] }
  const activeIndex = picker ? picker.index ?? 0 : state.suggestIndex ?? 0
  const maxPopup = Math.min(10, candidates.length)
  const start = Math.max(0, Math.min(activeIndex - maxPopup + 1, candidates.length - maxPopup))
  const rows = []
  for (const [offset, item] of candidates.slice(start, start + maxPopup).entries()) {
    const index = start + offset
    const selected = index === activeIndex
    const marker = selected ? '› ' : '  '
    const label = picker
      ? `${index + 1}. ${item.label}${item.value === picker.current ? ' *' : ''}`
      : item.label ?? `/${item.name}${item.args ? ` ${item.args}` : ''}`
    const detail = item.description ? `  ${item.description}` : ''
    const color = selected ? COLORS.accent : COLORS.dim
    rows.push(`${color}${clipTuiLine(marker + label + detail, width)}${COLORS.reset}`)
  }
  return { rows }
}

export function renderTuiDocument(state, info, now = Date.now()) {
  const width = Math.max(1, state.width)
  const { rows, completeEnd } = documentRows(state, width)
  const newStable = rows.slice(state.printedStable, completeEnd).map(formatRow)
  const live = rows.slice(completeEnd).map(formatRow)
  const popup = renderTuiPopup(state, width)
  const footer = renderTuiFooter(state, info, now, width)
  const header = state.printedHeader ? [] : renderTuiWelcome(info, width, info.version)
  // 文档模式（终端自带滚动条）不画进度块：进度块是尾部固定区，每次重绘都要重画，
  // 会让流式追加时光标上移行数随行数增长，破坏“光标不跳远”契约。
  // 全屏模式没有这个约束（整帧重绘），所以进度在那里显示在顶行右侧。
  const body = [...live, ...popup.rows]
  return {
    header,
    newStable,
    body,
    footer: footer.rows,
    tail: [],
    cursorColumn: footer.cursorColumn,
    bodyCount: body.length,
    footerCount: footer.rows.length,
    inputOffset: FOOTER_INPUT_OFFSET,
  }
}
