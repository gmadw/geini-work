// 会话中断修复（纯函数）：为未闭合的 tool_use 补配对的 tool_result。
// 优先级：sidecar WAL 里已完成的结果（真实输出）> 已开始但未返回（uncertain）> 尚未启动（安全重试）。
// - 有 tool_use 但从未记录 tool_started：工具尚未启动执行，未产生副作用，可安全重试；
// - 有 tool_started 但结果未落盘：副作用可能已经发生（uncertain），必须先只读核实状态再决定重试，
//   不能把两种情况都写成“执行中断”诱发模型盲目重发非幂等写命令。
// startedToolUseIds 为 null/undefined 时（调用方未提供历史标记）保留原通用文案以兼容旧会话。

function checkpointResults(checkpoints = []) {
  const byId = new Map()
  for (const event of checkpoints) {
    if (!event || typeof event !== 'object') continue
    const blocks = []
    if (event.result && typeof event.result === 'object') blocks.push(event.result)
    if (Array.isArray(event.results)) blocks.push(...event.results)
    for (const block of blocks) {
      if (!block || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
      byId.set(block.tool_use_id, block)
    }
  }
  return byId
}

export function repairInterruptedToolUses(messages, { checkpoints = [], startedToolUseIds = null }: any = {}) {
  const repaired = []
  const recovered = checkpointResults(checkpoints)
  let pending = []
  const started = startedToolUseIds === null || startedToolUseIds === undefined
    ? null
    : new Set(startedToolUseIds)
  const interrupted = id => {
    if (recovered.has(id)) return recovered.get(id)
    let content = '执行中断'
    if (started !== null) {
      content = started.has(id)
        ? '执行中断（uncertain：工具已开始执行但未返回结果，副作用可能已发生）。先用只读工具检查文件或命令目标的真实状态，确认未完成后再重试；不要盲目重发非幂等写操作。'
        : '执行中断（工具未开始执行：会话在工具启动前中断，未产生副作用，可安全重试）。'
    }
    return {
      type: 'tool_result',
      tool_use_id: id,
      content,
      is_error: true,
    }
  }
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
