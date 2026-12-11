export function repairInterruptedToolUses(messages) {
  const repaired = []
  let pending = []
  const interrupted = id => ({
    type: 'tool_result',
    tool_use_id: id,
    content: '执行中断',
    is_error: true,
  })
  const flush = () => {
    if (pending.length === 0) return
    repaired.push({ role: 'user', content: pending.map(interrupted) })
    pending = []
  }

  for (const message of messages) {
    if (pending.length > 0 && message.role !== 'user') flush()
    let next = message
    if (pending.length > 0 && message.role === 'user' && Array.isArray(message.content)) {
      const resultIds = new Set(
        message.content.filter(block => block.type === 'tool_result').map(block => block.tool_use_id),
      )
      if (resultIds.size > 0) {
        const missing = pending.filter(id => !resultIds.has(id))
        if (missing.length > 0) {
          next = { ...message, content: [...message.content, ...missing.map(interrupted)] }
        }
        pending = []
      } else {
        flush()
      }
    } else if (pending.length > 0) {
      flush()
    }
    repaired.push(next)
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      pending = [...new Set(message.content.filter(block => block.type === 'tool_use').map(block => block.id))]
    }
  }
  flush()
  return repaired
}
