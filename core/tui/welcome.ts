import { displayWidth, fitTuiText } from '../text/width.ts'
import { COLORS } from './palette.ts'
import { renderTuiWordmark } from './wordmark.ts'
import { t } from '../i18n.ts'

function fill(segments, inner) {
  let used = 0
  let out = ''
  for (const segment of segments) {
    const room = inner - used
    if (room <= 0) break
    const text = fitTuiText(segment.text, room)
    if (!text) continue
    const clipped = text !== segment.text && room > 1 ? `${fitTuiText(segment.text, room - 1)}…` : text
    out += `${segment.color}${clipped}${COLORS.reset}`
    used += displayWidth(clipped)
  }
  return `${out}${' '.repeat(Math.max(0, inner - used))}`
}

function boxRow(segments, boxWidth) {
  const inner = Math.max(0, boxWidth - 4)
  return `${COLORS.border}│${COLORS.reset} ${fill(segments, inner)} ${COLORS.border}│${COLORS.reset}`
}

function boxEdge(boxWidth, left, right) {
  return `${COLORS.border}${left}${'─'.repeat(Math.max(0, boxWidth - 2))}${right}${COLORS.reset}`
}

function plain(text, color = COLORS.dim) {
  return [{ text, color }]
}

function tipsFor(inner) {
  const all = [
    'Say what you want and how to verify it.',
    'Type /help for commands, /mode to pick a permission mode.',
    'Ctrl+G hands the mouse back to the terminal for selection.',
    'Ctrl+V or /paste attaches a clipboard image to the next message.',
  ]
  if (inner >= 60) return all
  if (inner >= 40) return [all[0], 'Ctrl+V pastes a clipboard image.', 'Type /help for commands.']
  return ['Type /help for commands.']
}

export function renderTuiWelcome(info: any = {}, width = 80, version = '', mode = 'document') {
  const cols = Math.max(1, width)
  if (cols < 12) return ['', `${COLORS.accent}geini${COLORS.reset}`, '']
  const boxWidth = cols
  const inner = Math.max(1, boxWidth - 4)
  const rows = []

  const wordmark = renderTuiWordmark(cols)
  rows.push('')
  if (wordmark.length) rows.push(...wordmark)
  else rows.push(`${COLORS.accent}geini${COLORS.reset}`)
  rows.push('')

  rows.push(boxEdge(boxWidth, '╭', '╮'))
  rows.push(boxRow([
    { text: 'geini', color: COLORS.accent },
    { text: version ? ` v${version}` : '', color: COLORS.accent },
    { text: info.model ? ` · ${info.model}` : '', color: COLORS.model },
    { text: info.provider ? ` · ${info.provider}` : '', color: COLORS.provider },
  ], boxWidth))
  if (info.cwd || info.branch || info.subDirs?.length) {
    const workspace = [{ text: info.cwd ?? '', color: COLORS.cwd }]
    if (info.branch) {
      workspace.push({ text: ' · ', color: COLORS.border })
      workspace.push({ text: info.branch, color: COLORS.branch })
    }
    if (info.subDirs?.length) {
      workspace.push({ text: ` · ${t('子目录 {count}', { count: info.subDirs.length })}`, color: COLORS.branch })
    }
    rows.push(boxRow(workspace, boxWidth))
  }
  rows.push(boxRow(plain(''), boxWidth))
  rows.push(boxRow(plain('Tips for getting started', COLORS.accent), boxWidth))
  for (const tip of tipsFor(inner)) {
    rows.push(boxRow([
      { text: '› ', color: COLORS.accent },
      { text: tip, color: COLORS.dim },
    ], boxWidth))
  }
  rows.push(boxEdge(boxWidth, '├', '┤'))
  rows.push(boxRow(plain(mode === 'fullscreen' ? 'fullscreen mode' : 'document mode', COLORS.accent), boxWidth))
  rows.push(boxRow([
    { text: '› ', color: COLORS.accent },
    {
      text: mode === 'fullscreen'
        ? 'Drag to select and copy; the app owns its own scrollbar.'
        : 'The terminal owns scrolling, so its own scrollbar has a thumb.',
      color: COLORS.dim,
    },
  ], boxWidth))
  rows.push(boxEdge(boxWidth, '╰', '╯'))
  return rows
}