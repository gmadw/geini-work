import { clipTuiLine } from '../text/width.ts'
import { COLORS } from './palette.ts'

export const PASTE_START = '\x1b[200~'
export const PASTE_END = '\x1b[201~'
export const MAX_PENDING_DOC_ROWS = 2

export function normalizePastedText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n')
}

// 括号粘贴（bracketed paste）会把整段内容包在标记里；拆出正文，不是括号粘贴就返回 null。
export function bracketedPasteText(key) {
  if (typeof key !== 'string' || !key.startsWith(PASTE_START) || !key.endsWith(PASTE_END)) return null
  return key.slice(PASTE_START.length, -PASTE_END.length)
}

// 带换行的粘贴内容应当变成临时文档，而不是让第一个换行触发提交。
export function pastedDocumentText(text) {
  const normalized = normalizePastedText(text)
  if (!normalized.includes('\n') || !normalized.trim()) return null
  return normalized
}

// 未启用括号粘贴的终端：一块数据里出现换行且后面还有内容，就按多行粘贴处理。
// 只以换行结尾的单行内容仍按回车解，避免把“输入文字 + Enter”误判成粘贴。
export function looksLikeBareMultilinePaste(data) {
  if (typeof data !== 'string' || !data) return false
  if (data.includes(PASTE_START) || data.includes(PASTE_END)) return false
  const normalized = normalizePastedText(data)
  const newline = normalized.indexOf('\n')
  if (newline < 0) return false
  return normalized.slice(newline + 1).trim().length > 0
}

// 提交时把输入框文字和待发送的临时文档拼成一条完整消息，原文一行都不会丢。
export function composeTuiMessage(input, docs = []) {
  const caption = String(input ?? '').trim()
  if (!docs.length) return caption
  const sections = []
  if (caption) sections.push(caption)
  docs.forEach((doc, index) => {
    const text = normalizePastedText(doc.text ?? '')
    const meta = [
      `临时文档 ${index + 1}`,
      doc.name,
      `${doc.lines ?? text.replace(/\n$/, '').split('\n').length} 行`,
      doc.path,
    ].filter(Boolean).join(' · ')
    sections.push(`[${meta}]\n${text.replace(/\n+$/, '')}`)
  })
  return sections.join('\n\n')
}

// 输入坞里的待发送附件摘要：临时文档与图片各最多两行，其余折叠成计数。
export function renderTuiPendingRows(state, width) {
  const docs = state.pendingDocs ?? []
  const media = state.pendingMedia ?? []
  const limit = Math.max(1, width)
  const rows = []
  const shownDocs = docs.slice(0, MAX_PENDING_DOC_ROWS)
  const docOverflow = docs.length - shownDocs.length
  shownDocs.forEach((doc, index) => {
    const last = index === shownDocs.length - 1
    const extra = last && docOverflow > 0 ? ` · 另有 ${docOverflow} 个` : ''
    const hint = last && !media.length ? '  Enter 发送' : ''
    const text = `临时文档 ${index + 1}（待发送）· ${doc.name ?? 'paste'} · ${doc.lines ?? 1} 行${extra}${hint}`
    rows.push(`${COLORS.accent}${clipTuiLine(text, limit)}${COLORS.reset}`)
  })
  const shownMedia = media.slice(0, MAX_PENDING_DOC_ROWS)
  const mediaOverflow = media.length - shownMedia.length
  shownMedia.forEach((item, index) => {
    const last = index === shownMedia.length - 1
    const extra = last && mediaOverflow > 0 ? ` · 另有 ${mediaOverflow} 张` : ''
    const hint = last ? '  Enter 发送' : ''
    const text = `图片 ${index + 1}（待发送）· ${item.name ?? 'pasted-image.png'}${extra}${hint}`
    rows.push(`${COLORS.accent}${clipTuiLine(text, limit)}${COLORS.reset}`)
  })
  return rows
}