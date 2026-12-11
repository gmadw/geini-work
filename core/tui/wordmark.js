import { COLORS } from './palette.js'
import { displayWidth } from '../text/width.js'

const GLYPHS = {
  ' ': [
    '    ',
    '    ',
    '    ',
    '    ',
    '    ',
    '    ',
  ],
  G: [
    ' ██████╗ ',
    '██╔════╝ ',
    '██║  ███╗',
    '██║   ██║',
    '╚██████╔╝',
    ' ╚═════╝ ',
  ],
  E: [
    '███████╗',
    '██╔════╝',
    '█████╗  ',
    '██╔══╝  ',
    '███████╗',
    '╚══════╝',
  ],
  I: [
    '██╗',
    '██║',
    '██║',
    '██║',
    '██║',
    '╚═╝',
  ],
  N: [
    '███╗   ██╗',
    '████╗  ██║',
    '██╔██╗ ██║',
    '██║╚██╗██║',
    '██║ ╚████║',
    '╚═╝  ╚═══╝',
  ],
  W: [
    '██╗    ██╗',
    '██║    ██║',
    '██║ █╗ ██║',
    '██║███╗██║',
    '╚███╔███╔╝',
    ' ╚══╝╚══╝ ',
  ],
  O: [
    ' ██████╗ ',
    '██╔═══██╗',
    '██║   ██║',
    '██║   ██║',
    '╚██████╔╝',
    ' ╚═════╝ ',
  ],
  R: [
    '██████╗ ',
    '██╔══██╗',
    '██████╔╝',
    '██╔══██╗',
    '██║  ██║',
    '╚═╝  ╚═╝',
  ],
  K: [
    '██╗  ██╗',
    '██║ ██╔╝',
    '█████╔╝ ',
    '██╔═██╗ ',
    '██║  ██╗',
    '╚═╝  ╚═╝',
  ],
}

const ROWS = 6

function compose(text) {
  const rows = new Array(ROWS).fill('')
  for (const char of text) {
    const glyph = GLYPHS[char]
    if (!glyph) continue
    for (let row = 0; row < ROWS; row++) rows[row] += glyph[row]
  }
  return rows
}

export const WORDMARK_FULL = compose('GEINI WORK')
export const WORDMARK_MEDIUM = compose('GEINI')

const FULL_WIDTH = displayWidth(WORDMARK_FULL[0])
const MEDIUM_WIDTH = displayWidth(WORDMARK_MEDIUM[0])

const TONES = [
  COLORS.wordmarkTop,
  COLORS.wordmarkTop,
  COLORS.wordmarkMid,
  COLORS.wordmarkMid,
  COLORS.wordmarkLow,
  COLORS.wordmarkLow,
]

export function tuiWordmarkLines(width) {
  const cols = Math.max(0, width)
  if (cols >= FULL_WIDTH) return WORDMARK_FULL
  if (cols >= MEDIUM_WIDTH) return WORDMARK_MEDIUM
  return null
}

export function renderTuiWordmark(width) {
  const lines = tuiWordmarkLines(width)
  if (!lines) return []
  const artWidth = displayWidth(lines[0])
  const left = Math.max(0, Math.floor((width - artWidth) / 2))
  const pad = ' '.repeat(left)
  return lines.map((line, index) => `${pad}${TONES[index] ?? COLORS.wordmarkMid}${line}${COLORS.reset}`)
}