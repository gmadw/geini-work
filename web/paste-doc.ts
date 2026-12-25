// 对话坞里粘贴过长内容时转成临时文档：输入框只留一句说明，原文交给 agent 从文件读取。
// 阈值按“一眼看不过来”定，不按服务端上限定——服务端 20 万字符能收，但输入框里铺满一屏很难写清要问什么。
export const PASTE_DOC_CHARS = 600
export const PASTE_DOC_LINES = 10

export function normalizePastedDocument(raw) {
  // 浏览器剪贴板常带 CRLF；统一成 LF 并与 TUI 的临时文档保持一致，末尾补一个换行。
  const normalized = String(raw ?? '').replace(/\r\n?/g, '\n')
  const body = normalized.replace(/\n+$/, '')
  if (!body.trim()) return { text: '', lines: 0, chars: 0 }
  return {
    text: `${body}\n`,
    lines: body.split('\n').length,
    chars: body.length,
  }
}

export function isLongPaste(raw, { maxChars = PASTE_DOC_CHARS, maxLines = PASTE_DOC_LINES }: any = {}) {
  const normalized = String(raw ?? '').replace(/\r\n?/g, '\n')
  if (!normalized.trim()) return false
  if (normalized.length > maxChars) return true
  return normalized.replace(/\n+$/, '').split('\n').length > maxLines
}

export function pasteDocumentName(seq) {
  return `paste-${Math.max(1, Number(seq) || 1)}.md`
}