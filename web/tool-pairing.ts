// 历史消息里的 tool_use / tool_result 配对：恢复界面时让工具卡保留错误状态与可展开预览。
// 纯函数、不碰 DOM，方便在 verify 与浏览器中复用同一份映射。

const MAX_PREVIEW_CHARS = 4000

function textFromContent(content: any): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : String(content)
  return content.map(block => {
    if (typeof block === 'string') return block
    if (block && typeof block.text === 'string') return block.text
    return ''
  }).filter(Boolean).join('\n')
}

function clipPreview(text: string): string {
  return text.length > MAX_PREVIEW_CHARS ? `${text.slice(0, MAX_PREVIEW_CHARS - 1)}…` : text
}

export function collectToolResults(messages: any): Map<string, { isError: boolean, preview: string }> {
  const map = new Map<string, { isError: boolean, preview: string }>()
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(message?.content)) continue
    for (const block of message.content) {
      if (block?.type !== 'tool_result' || !block.tool_use_id) continue
      map.set(String(block.tool_use_id), {
        isError: block.is_error === true,
        preview: clipPreview(textFromContent(block.content)),
      })
    }
  }
  return map
}

// 有结果时展示结果文本；结果缺失（如上下文压缩省略）时退回参数 JSON，避免展开按钮被禁用。
export function restoredToolCardFinish(block: any, results: Map<string, { isError: boolean, preview: string }>) {
  const hit = results?.get(String(block?.id ?? ''))
  if (hit) {
    return { isError: hit.isError, preview: hit.preview || '（工具返回空内容）' }
  }
  let fallback = ''
  try {
    fallback = block?.input === undefined ? '' : JSON.stringify(block.input)
  } catch {
    fallback = String(block?.input ?? '')
  }
  return { isError: false, preview: fallback || '（无工具参数）' }
}
