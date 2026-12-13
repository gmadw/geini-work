// 行内分段着色：代码高亮把一行拆成多个颜色片段，这里负责按显示宽度折行、
// 裁剪到全屏正文宽度，并在选区范围内切开颜色段。纯函数，不碰终端。
import { charWidth } from '../text/width.js'
import { COLORS } from './palette.js'

export const SELECT_ON = '\x1b[7m'
export const SELECT_OFF = '\x1b[27m'

// 宽度算法必须与 wrapSanitizedLines 一致，否则文档模式的光标上移行数会算错。
export function wrapSegments(segments, width) {
  const limit = Math.max(1, width)
  const lines = []
  let current = []
  let used = 0

  const pushChar = (char, color) => {
    const last = current[current.length - 1]
    if (last && last.color === color) last.text += char
    else current.push({ text: char, color })
  }
  const breakLine = () => {
    lines.push(current)
    current = []
    used = 0
  }

  for (const segment of segments) {
    for (const char of segment.text) {
      const size = charWidth(char)
      if (used + size > limit && current.length > 0) breakLine()
      if (size > limit) continue
      pushChar(char, segment.color)
      used += size
    }
  }
  lines.push(current)
  return lines
}

function clipSegments(segments, width) {
  const limit = Math.max(0, width)
  const out = []
  let used = 0
  for (const segment of segments) {
    let text = ''
    for (const char of segment.text) {
      const size = charWidth(char)
      if (used + size > limit) {
        if (text) out.push({ text, color: segment.color })
        return { segments: out, used }
      }
      text += char
      used += size
    }
    if (text) out.push({ text, color: segment.color })
  }
  return { segments: out, used }
}

export function renderTuiSegments(segments, baseColor, width, span) {
  const limit = Math.max(0, width)
  const clipped = clipSegments(segments, limit)
  const padded = clipped.segments.slice()
  if (clipped.used < limit) padded.push({ text: ' '.repeat(limit - clipped.used), color: null })

  const from = span ? Math.max(0, Math.min(span.from, limit)) : 0
  const to = span ? Math.max(from, Math.min(span.to + 1, limit)) : 0

  let out = ''
  let cell = 0
  let groupColor = null
  let groupSelected = false
  let groupText = ''
  let open = false
  let lastSelected = false

  const flush = () => {
    if (!open) return
    const color = groupColor ?? baseColor ?? ''
    out += `${color}${groupSelected ? SELECT_ON : ''}${groupText}${groupSelected ? SELECT_OFF : ''}${COLORS.reset}`
    open = false
    groupText = ''
  }

  for (const segment of padded) {
    const color = segment.color ?? baseColor ?? null
    for (const char of segment.text) {
      const size = charWidth(char)
      const selected = size === 0 ? lastSelected : cell < to && cell + size > from
      lastSelected = selected
      if (!open || color !== groupColor || selected !== groupSelected) {
        flush()
        groupColor = color
        groupSelected = selected
        open = true
      }
      groupText += char
      cell += size
    }
  }
  flush()
  return out || COLORS.reset
}
