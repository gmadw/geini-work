export const WEB_EVENTS = Object.freeze({
  META: 'meta',
  TEXT: 'text',
  LOG: 'log',
  TOOL_START: 'tool_start',
  TOOL_END: 'tool_end',
  FILES: 'files',
  PROGRESS: 'progress',
  // 本轮用量：最近一次请求的输入决定上下文占比，合计决定词元与缓存命中率。
  USAGE: 'usage',
  // 顾问咨询的起止（含 startedAt / timeoutMs）；前端据此显示“咨询中 · 12s”。
  ADVISOR: 'advisor',
  PERMISSION: 'permission',
  QUESTION: 'question',
  // 待答条目已经结束（用户作答、停止、任务收尾）：重放时据此收起过期的确认/提问卡片。
  PENDING_END: 'pending_end',
  TIMELINE: 'timeline',
  // 任务运行中追加的消息：user 是排队项开始执行，interject 是插队送达，queue 是队列快照。
  USER: 'user',
  INTERJECT: 'interject',
  QUEUE: 'queue',
  BOARD: 'board',
  BOARD_NOTICE: 'board_notice',
  DONE: 'done',
  ERROR: 'error',
  // 环形帧缓冲淘汰区间与客户端游标不连续时显式告知缺口，客户端据此重新对齐权威快照。
  TRUNCATED: 'truncated',
})

export function sseFrame(event, data, id = undefined) {
  const safeId = id === undefined || id === null || id === '' ? '' : String(id).replace(/[\r\n]/g, '')
  return `event: ${event}\n${safeId ? `id: ${safeId}\n` : ''}data: ${JSON.stringify(data ?? {})}\n\n`
}

export function normalizePermissionAnswer(value) {
  const answer = String(value ?? '').trim().toLowerCase()
  if (answer === 'a' || answer === 'always') return 'a'
  return answer === 'y' || answer === 'yes' ? 'y' : 'n'
}
