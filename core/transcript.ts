export function conversationText(agent) {
  const parts = []
  for (const message of agent?.messages ?? []) {
    const blocks =
      typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
    for (const block of blocks) {
      if (block.type === 'text' && block.text?.trim()) {
        parts.push(`${message.role === 'user' ? 'user' : 'assistant'}: ${block.text.trim()}`)
      } else if (block.type === 'tool_use') {
        parts.push(`[tool] ${block.name}`)
      } else if (block.type === 'media') {
        parts.push(`[media] ${block.name ?? block.mediaType ?? 'attachment'}`)
      }
    }
  }
  return parts.join('\n')
}

export function lastAssistantText(agent) {
  const messages = agent?.messages ?? []
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role !== 'assistant') continue
    const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
    const text = blocks
      .filter(block => block.type === 'text' && block.text?.trim())
      .map(block => block.text.trim())
      .join('\n')
    if (text) return text
  }
  return ''
}

export function transcriptText(messages, { limit = 0 }: any = {}) {
  const all = messages ?? []
  const kept = limit > 0 && all.length > limit ? all.slice(-limit) : all
  const lines = []
  if (kept.length < all.length) lines.push(`[... ${all.length - kept.length} earlier messages ...]`)
  for (const message of kept) {
    const content =
      typeof message.content === 'string'
        ? message.content
        : (message.content ?? [])
            .map(block =>
              block.type === 'text'
                ? block.text
                : block.type === 'tool_use'
                  ? `· ${block.name}`
                  : block.type === 'media'
                    ? `[media] ${block.name ?? block.mediaType ?? 'attachment'}`
                    : block.type === 'thinking' || block.type === 'redacted_thinking'
                      ? ''
                      : `[${block.type}]`,
            )
            .filter(Boolean)
            .join('\n')
    lines.push(`${message.role}: ${content}`)
  }
  return lines.join('\n')
}
