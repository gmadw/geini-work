export function summarizeEvents(raw) {
  let messages = 0
  let title = ''
  for (const line of String(raw).split('\n')) {
    if (!line.includes('"type":"message"')) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event?.type !== 'message') continue
    messages++
    if (title) continue
    const message = event.message ?? {}
    // 会话档案是命令读进来的上下文，不是用户说的话：标题要取用户真正问的第一句。
    if (message.meta?.kind === 'recall') continue
    if (message.role !== 'user') continue
    const text =
      typeof message.content === 'string'
        ? message.content
        : (message.content ?? [])
            .filter(block => block.type === 'text' && block.text)
            .map(block => block.text)
            .join(' ')
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
    if (clean) title = clean.length > 60 ? `${clean.slice(0, 59)}…` : clean
  }
  return { messages, title }
}
