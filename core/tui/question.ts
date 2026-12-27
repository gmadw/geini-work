// TUI 提问面板：把 AskUserQuestion 画成一块独立的多行面板，并归约面板上的按键。
// 纯逻辑、无 IO：宿主（src/tui.ts）负责把行写进终端、再把答案传回 Agent。
// 外观刻意与权限确认区分开：权限是一条琥珀色单行提示，这里是 accent 边框的面板、
// ok 绿的「推荐」标签、dim 的描述行——两件事一眼就能分清。

import { OTHER_OPTION, QUESTION_LIMITS } from '../question.ts'
import { t } from '../i18n.ts'
import { displayWidth, fitTuiText, sanitizeTuiText, wrapTuiLines } from '../text/width.ts'
import { COLORS } from './palette.ts'

const CARET = '▏'
const DESCRIPTION_INDENT = '     '
const defaultHeader = () => t('需要你决定')
const recommendedTag = () => ` ${t('推荐')}`

// 面板底部与状态栏共用同一份提示：两处说法不一致时用户会以为是两套按键。
// 用函数按当前语言现取，切到英文后下一帧就会跟着变。
export const questionListHint = () => t('↑↓ 选择 · 1-4 直选 · Enter 确认 · Esc 取消')
export const questionTypingHint = () => t('Enter 提交 · Esc 返回选项')

// 调用方既可能传整个 TUI 状态（keys.ts / frame.ts / document.ts 走这条路），
// 也可能直接传面板状态（纯函数测试），两种形态都认。
const panelOf = state => state?.question ?? state

export function createTuiQuestion(question) {
  const options = Array.isArray(question?.options) ? question.options : []
  // 光标记的是"行号"：0..options.length-1 是各选项，options.length 是固定的「其他」行。
  // 默认落在推荐项上：用户最省事的情况就是直接按 Enter。
  const cursor = Math.max(0, options.findIndex(option => option.index === question?.recommendedIndex))
  return {
    text: String(question?.question ?? ''),
    header: String(question?.header ?? ''),
    options,
    cursor,
    typing: false,
    other: '',
  }
}

export function reduceTuiQuestionKey(state, key) {
  const panel = panelOf(state)
  if (!Array.isArray(panel?.options)) return null
  const otherRow = panel.options.length
  const rows = otherRow + 1

  if (panel.typing) {
    // Ctrl+C 仍然是"放弃这一题"：面板不能把用户困在这里。
    if (key === '\x03') return { type: 'cancel' }
    if (key === '\x1b') {
      panel.typing = false
      return null
    }
    if (key === '\r' || key === '\n') {
      const text = panel.other.trim()
      // 空文本不提交：误按一下 Enter 不该让模型收到一个空答案。
      if (!text) return null
      return { type: 'pick', value: { kind: 'other', text } }
    }
    if (key === '\x7f' || key === '\b') {
      panel.other = Array.from(panel.other).slice(0, -1).join('')
      return null
    }
    // 输入态只收可见字符：方向键、Tab 之类的控制序列一律忽略，免得把转义码写进答案。
    if (typeof key !== 'string' || key.startsWith('\x1b') || /[\x00-\x1f\x7f]/.test(key)) return null
    const text = sanitizeTuiText(key)
    if (!text) return null
    panel.other = Array.from(panel.other + text).slice(0, QUESTION_LIMITS.maxOtherChars).join('')
    return null
  }

  if (key === '\x1b[A') {
    panel.cursor = (panel.cursor - 1 + rows) % rows
    return null
  }
  if (key === '\x1b[B') {
    panel.cursor = (panel.cursor + 1) % rows
    return null
  }
  if (key === '\r' || key === '\n') {
    if (panel.cursor === otherRow) {
      panel.typing = true
      return null
    }
    const option = panel.options[panel.cursor]
    return option ? { type: 'pick', value: { kind: 'option', index: option.index } } : null
  }
  if (key === '\x1b' || key === '\x03') return { type: 'cancel' }
  if (typeof key === 'string' && /^[1-9]$/.test(key)) {
    // 越界序号直接忽略：面板不能因为按错一个数字就替用户选一项。
    const option = panel.options.find(item => item.index === Number(key))
    return option ? { type: 'pick', value: { kind: 'option', index: option.index } } : null
  }
  return null
}

// 逐段上色并按剩余宽度裁剪：颜色码不占显示宽度，所以裁剪必须发生在拼颜色之前。
function paintRow(segments, inner) {
  let used = 0
  let out = ''
  for (const segment of segments) {
    const piece = fitTuiText(segment.text, inner - used)
    if (!piece) continue
    out += `${segment.color ?? ''}${piece}`
    used += displayWidth(piece)
  }
  return { out, used }
}

function boxRow(segments, inner, boxed) {
  const { out, used } = paintRow(segments, inner)
  const body = `${out}${' '.repeat(Math.max(0, inner - used))}`
  if (!boxed) return `${body}${COLORS.reset}`
  return `${COLORS.accent}│${COLORS.reset} ${body} ${COLORS.accent}│${COLORS.reset}`
}

function borderRow(left, right, inner) {
  return `${COLORS.accent}${left}${'─'.repeat(inner + 2)}${right}${COLORS.reset}`
}

// maxRows 是调用方给的弹层高度预算（0 表示不限，文档模式靠终端自己滚）。
export function renderTuiQuestionRows(state, width, maxRows = 0) {
  const panel = panelOf(state)
  if (!Array.isArray(panel?.options)) return []
  const total = Math.max(1, Math.floor(width) || 1)
  // 太窄时左右边框会把内容挤没：省掉边框，只保留内容行的宽度安全。
  const boxed = total >= 8
  const inner = boxed ? total - 4 : total

  const build = withDescriptions => {
    const rows = []
    if (boxed) rows.push(borderRow('┌', '┐', inner))
    rows.push(boxRow([{ text: panel.header || defaultHeader(), color: COLORS.accent }], inner, boxed))
    for (const piece of wrapTuiLines(panel.text, inner)) {
      rows.push(boxRow([{ text: piece, color: COLORS.assistant }], inner, boxed))
    }
    for (const [position, option] of panel.options.entries()) {
      const selected = position === panel.cursor
      const head = `${selected ? '› ' : '  '}${option.index}. `
      const tag = option.recommended ? recommendedTag() : ''
      const room = inner - displayWidth(head) - displayWidth(tag)
      // 有余量时先给「推荐」标签留位置：标签比 label 末尾的半个字更重要；
      // 连一个字都放不下时（极窄终端）先把 label 画全，标签由行尾裁剪自然丢掉。
      const label = fitTuiText(option.label, room >= 1 ? room : Math.max(0, inner - displayWidth(head)))
      const segments = [{ text: head + label, color: selected ? COLORS.accent : COLORS.assistant }]
      if (tag) segments.push({ text: tag, color: COLORS.ok })
      rows.push(boxRow(segments, inner, boxed))
      if (!withDescriptions || !option.description) continue
      for (const piece of wrapTuiLines(option.description, Math.max(1, inner - DESCRIPTION_INDENT.length))) {
        rows.push(boxRow([{ text: DESCRIPTION_INDENT + piece, color: COLORS.dim }], inner, boxed))
      }
    }
    const otherSelected = panel.cursor === panel.options.length
    // 输入态把已写的字和光标画在「其他」行上：面板不另开输入框，避免两处同时显示同一段文字。
    const typed = panel.typing ? `：${panel.other}${CARET}` : ''
    rows.push(
      boxRow(
        [{ text: `${otherSelected ? '› ' : '  '}${t(OTHER_OPTION.label)}${typed}`, color: otherSelected ? COLORS.accent : COLORS.assistant }],
        inner,
        boxed,
      ),
    )
    rows.push(boxRow([{ text: panel.typing ? questionTypingHint() : questionListHint(), color: COLORS.dim }], inner, boxed))
    if (boxed) rows.push(borderRow('└', '┘', inner))
    return rows
  }

  let rows = build(true)
  // 面板比预算还高时先丢掉描述行（选项必须留着，否则用户没法选）。
  if (maxRows > 0 && rows.length > maxRows) rows = build(false)
  // 仍超预算时围绕光标所在选项窗口化并带上底部提示，不能 slice(0, maxRows) 只留边框和问题。
  if (maxRows > 0 && rows.length > maxRows) {
    const cap = Math.max(1, Math.floor(maxRows))
    const plain = rows
    const qLines = wrapTuiLines(panel.text, inner).length
    const optStart = (boxed ? 1 : 0) + 1 + qLines
    const block = plain.slice(optStart, optStart + panel.options.length + 1)
    if (!block.length) return plain.slice(0, cap)
    const winSize = Math.min(block.length, Math.max(1, cap - (cap >= 3 ? 1 : 0)))
    const cursorPos = Math.max(0, Math.min(Number(panel.cursor) || 0, block.length - 1))
    const start = Math.max(0, Math.min(cursorPos - Math.floor((winSize - 1) / 2), block.length - winSize))
    const picked = block.slice(start, start + winSize)
    if (picked.length < cap) picked.push(plain[plain.length - (boxed ? 2 : 1)])
    return picked
  }
  return rows
}
