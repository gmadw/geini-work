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

function workspaceBaseName(cwd) {
  const raw = String(cwd ?? '').trim()
  if (!raw) return ''
  const trimmed = raw.replace(/[\\/]+$/, '')
  if (!trimmed) return raw
  const parts = trimmed.split(/[\\/]/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : trimmed
}

function plain(text, color = COLORS.dim) {
  return [{ text, color }]
}

function tipsFor(inner) {
  const all = [
    t('说清你想要什么，以及怎样算验证通过。'),
    t('输入 /help 查看命令，/mode 选择权限模式。'),
    t('Ctrl+G 把鼠标还给终端用于选择文本。'),
    t('Ctrl+V 或 /paste 把剪贴板图片附到下一条消息。'),
  ]
  if (inner >= 60) return all
  if (inner >= 40) return [all[0], t('Ctrl+V 粘贴剪贴板图片。'), t('输入 /help 查看命令。')]
  return [t('输入 /help 查看命令。')]
}

export function renderTuiWelcome(info: any = {}, width = 80, version = '', mode = 'document') {
  const cols = Math.max(1, width)
  if (cols < 12) return ['', `${COLORS.accent}${fitTuiText('geini work', cols)}${COLORS.reset}`, '']
  const boxWidth = cols
  const inner = Math.max(1, boxWidth - 4)
  const rows = []

  const wordmark = renderTuiWordmark(cols)
  rows.push('')
  if (wordmark.length) rows.push(...wordmark)
  else rows.push(`${COLORS.accent}geini work${COLORS.reset}`)
  rows.push('')

  rows.push(boxEdge(boxWidth, '╭', '╮'))
  rows.push(boxRow([
    { text: 'geini work', color: COLORS.accent },
    { text: version ? ` v${version}` : '', color: COLORS.accent },
    { text: info.modelName || info.model ? ` · ${info.modelName ?? info.model}` : '', color: COLORS.model },
    { text: info.provider ? ` · ${info.provider}` : '', color: COLORS.provider },
  ], boxWidth))
  if (info.cwd || info.branch || info.subDirs?.length) {
    const workspace = [{ text: workspaceBaseName(info.cwd ?? ''), color: COLORS.cwd }]
    if (info.branch) {
      workspace.push({ text: ' · ', color: COLORS.border })
      workspace.push({ text: '⎇ ', color: COLORS.mode })
      workspace.push({ text: info.branch, color: COLORS.provider })
    }
    if (info.subDirs?.length) {
      workspace.push({ text: ` · ${t('子目录 {count}', { count: info.subDirs.length })}`, color: COLORS.branch })
    }
    rows.push(boxRow(workspace, boxWidth))
  }
  rows.push(boxRow(plain(''), boxWidth))
  rows.push(boxRow(plain(t('开始使用提示'), COLORS.accent), boxWidth))
  for (const tip of tipsFor(inner)) {
    rows.push(boxRow([
      { text: '› ', color: COLORS.accent },
      { text: tip, color: COLORS.dim },
    ], boxWidth))
  }
  rows.push(boxEdge(boxWidth, '├', '┤'))
  rows.push(boxRow(plain(t(mode === 'fullscreen' ? '全屏模式' : '文档模式'), COLORS.accent), boxWidth))
  rows.push(boxRow([
    { text: '› ', color: COLORS.accent },
    {
      text: t(mode === 'fullscreen'
        ? '拖动选择并复制；应用自己管理滚动条。'
        : '终端自己负责滚动，保留终端原生滚动条滑块。'),
      color: COLORS.dim,
    },
  ], boxWidth))
  rows.push(boxEdge(boxWidth, '╰', '╯'))
  return rows
}

// 全屏欢迎横幅作为滚动内容的首块：放得下就整块保留；太高时先去掉字标、只留提示卡，
// 再不够才截断，避免横幅比正文区还高、把输入框挤出帧外。
export function renderTuiWelcomeRows(info: any = {}, width = 80, version = '', mode = 'document') {
  return renderTuiWelcome(info, width, version, mode).map(raw => ({
    raw,
    text: raw.replace(/\x1b\[[0-9;]*m/g, ''),
  }))
}

export function fitTuiWelcomeRows(rows, maxRows) {
  if (!Array.isArray(rows) || !rows.length || maxRows <= 0) return []
  if (rows.length <= maxRows) return rows
  const boxTop = rows.findIndex(row => String(row?.text ?? '').trimStart().startsWith('╭'))
  const compact = boxTop > 0 ? [rows[0], ...rows.slice(boxTop)] : rows
  return compact.length <= maxRows ? compact : compact.slice(0, maxRows)
}