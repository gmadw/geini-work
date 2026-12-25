// 统一时间线：多个 Agent 同时工作时，所有输出汇进同一条时间线，靠 source 区分来源。
// 纯数据结构与渲染，不写终端、不落盘；宿主决定怎么输出与持久化。

export function createTimeline({ limit = 2000 }: any = {}) {
  return { limit, entries: [], dropped: 0 }
}

export function addEntry(timeline, { source = 'router', kind = 'output', text = '', at = 0 }: any = {}) {
  const body = String(text ?? '')
  if (!body) return null
  const entry = { source: String(source), kind, text: body, at }
  timeline.entries.push(entry)
  // 时间线是过程视图，不是审计日志：超限时丢最旧的，账本里另有完整记录。
  while (timeline.entries.length > timeline.limit) {
    timeline.entries.shift()
    timeline.dropped += 1
  }
  return entry
}

export function timelineEntries(timeline) {
  return timeline?.entries ?? []
}

export function clearTimeline(timeline) {
  timeline.entries = []
  timeline.dropped = 0
}

// 来源标识直接写在正文里：多个 Agent 的输出交错时，用户不看颜色也能分清谁说的。
export function badge(source) {
  const label = String(source ?? 'router').trim() || 'router'
  return `[${label}]`
}

export function renderEntry(entry) {
  return `${badge(entry.source)} ${entry.text}`
}

export function sources(timeline) {
  return [...new Set(timelineEntries(timeline).map(entry => entry.source))]
}

export function entriesOf(timeline, source) {
  return timelineEntries(timeline).filter(entry => entry.source === source)
}

export function renderTimeline(timeline, { limit = 0 }: any = {}) {
  const list = timelineEntries(timeline)
  const shown = limit > 0 ? list.slice(-limit) : list
  const lines = shown.map(renderEntry)
  if (timeline?.dropped) lines.unshift(`[timeline] 已省略最早的 ${timeline.dropped} 条`)
  return lines.join('\n')
}
