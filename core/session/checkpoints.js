// AI生成
const MAX_CHECKPOINTS = 200

// 恢复时只需要最近一批工具检查点；旧事件只作为历史审计留在文件里。
export function checkpointsFromEvents(events = []) {
  const checkpoints = []
  for (const event of events) {
    if (event?.type !== 'checkpoint') continue
    checkpoints.push(event)
    if (checkpoints.length > MAX_CHECKPOINTS) checkpoints.splice(0, checkpoints.length - MAX_CHECKPOINTS)
  }
  return checkpoints
}

export function compactCheckpointProblem(event) {
  if (!Array.isArray(event?.messages) || event.messages.length === 0) return 'messages 不是非空数组'
  if (!event.messages.every(message => message && typeof message === 'object' && typeof message.role === 'string')) {
    return 'messages 中存在缺少 role 的消息'
  }
  if (event.window !== undefined && event.window !== null) {
    const window = Number(event.window)
    if (!Number.isFinite(window) || window <= 0) return 'window 不是正数'
  }
  if (event.prefillInputTotal !== undefined && event.prefillInputTotal !== null) {
    const total = Number(event.prefillInputTotal)
    if (!Number.isFinite(total) || total < 0) return 'prefillInputTotal 不是非负数'
  }
  if (event.tools !== undefined && (!Array.isArray(event.tools) || !event.tools.every(tool => typeof tool === 'string'))) {
    return 'tools 不是字符串数组'
  }
  if (event.grants !== undefined && (!event.grants || typeof event.grants !== 'object' || Array.isArray(event.grants))) {
    return 'grants 不是对象'
  }
  return null
}