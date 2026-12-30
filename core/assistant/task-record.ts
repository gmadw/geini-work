
// 执行 Agent 的任务记录：一次派发的对话、结论与验证状态，按任务 id 落在工作区里。
// 目的是"返工发回原任务"：同一个任务再来一次时接上上次的会话与判断，
// 而不是重读一遍材料、再问一遍已经定好的事。纯逻辑：裁剪与摘录，不碰文件。

// 记录上限：超过就按安全切点裁掉最早的对话，保留第一条任务说明。
export const MAX_RECORD_CHARS = 120_000

function isPlainUser(message) {
  if (!message || message.role !== 'user') return false
  if (typeof message.content === 'string') return true
  if (!Array.isArray(message.content)) return false
  // 带 tool_result 的 user 消息是工具回执，从它下刀会打断 tool_use / tool_result 配对。
  return !message.content.some(block => block?.type === 'tool_result')
}

function sizeOf(message) {
  return typeof message?.content === 'string'
    ? message.content.length
    : JSON.stringify(message?.content ?? '').length
}

export function trimConversation(messages, { maxChars = MAX_RECORD_CHARS }: any = {}) {
  const list = Array.isArray(messages) ? messages.filter(Boolean) : []
  if (list.length === 0) return []
  let total = 0
  let start = list.length
  for (let index = list.length - 1; index >= 0; index -= 1) {
    total += sizeOf(list[index])
    if (total > maxChars) break
    if (isPlainUser(list[index])) start = index
  }
  if (start === list.length) {
    // 连一条都装不下：至少保住最后一条普通 user 消息之后的内容，别把工具配对切坏。
    const fallback = list.findLastIndex(isPlainUser)
    start = fallback >= 0 ? fallback : 0
  }
  const tail = list.slice(start)
  const head = list[0]
  if (start === 0 || tail[0] === head || !isPlainUser(head)) return tail
  // 第一条任务说明是"这件事是什么"的唯一来源，单独保住它；后面从安全切点继续。
  return [head, ...tail]
}

function line(label, value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text ? `${label}：${text}` : ''
}

// 给下一次派发看的"上次做到哪"：结论、验证状态、改过的文件、没做完的部分。
export function recordCarry(record, { maxChars = 1500 }: any = {}) {
  if (!record) return ''
  const lines = [
    `这件事上一次（任务 ${record.id ?? '?'}，${record.updatedAt ? new Date(Number(record.updatedAt)).toLocaleString() : '时间未知'}）已经推进过：`,
    line('目标', record.goal),
    line('结论', record.conclusion),
    line('验证', record.verification === 'verified' ? '已验证' : record.verification === 'unverified' ? '未验证（改了东西但没跑验证）' : ''),
    line('改过的文件', (record.files ?? []).join('、')),
    line('没做完', record.openTodos?.length ? record.openTodos.join('；') : ''),
    '在这个基础上继续：不要重复已经做完的事，也不要为了确认这些事重读整份材料；有冲突以现状为准。',
  ].filter(Boolean)
  const body = lines.join('\n')
  return body.length <= maxChars ? body : `${body.slice(0, maxChars)}\n[... 省略 ${body.length - maxChars} 字 ...]`
}

// 落盘形状：会话按安全切点裁剪，元数据保持确定性，便于事后按 id 查"这件事做过几次"。
export function serializeTaskRecord(record) {
  if (!record || typeof record !== 'object') return null
  return {
    id: String(record.id ?? ''),
    project: String(record.project ?? ''),
    goal: String(record.goal ?? ''),
    previous: record.previous ? String(record.previous) : null,
    updatedAt: Number(record.updatedAt ?? 0),
    verification: record.verification ?? null,
    conclusion: String(record.conclusion ?? '').slice(0, 2000),
    files: Array.isArray(record.files) ? record.files.map(String).slice(0, 50) : [],
    openTodos: Array.isArray(record.openTodos) ? record.openTodos.map(String).slice(0, 20) : [],
    rounds: Number(record.rounds ?? 0),
    messages: trimConversation(record.messages ?? []),
    // 外部 ACP runner 的续会话凭据与用量证据：只在存在时写入，旧记录 JSON 形状保持不变。
    ...(record.runtime ? { runtime: String(record.runtime).slice(0, 120) } : {}),
    ...(record.acp && typeof record.acp === 'object' ? {
      acp: {
        runner: String(record.acp.runner ?? '').slice(0, 80),
        sessionId: String(record.acp.sessionId ?? '').slice(0, 200),
        pid: Math.max(0, Math.floor(Number(record.acp.pid) || 0)),
        worktreePath: String(record.acp.worktreePath ?? '').slice(0, 500),
        stopReason: String(record.acp.stopReason ?? '').slice(0, 60),
        resumed: record.acp.resumed === true,
      },
    } : {}),
    ...(record.usageKnown === true || record.usageKnown === false ? { usageKnown: record.usageKnown } : {}),
    ...(record.usage && typeof record.usage === 'object' ? { usage: record.usage } : {}),
    ...(typeof record.cost === 'number' && Number.isFinite(record.cost) ? { cost: record.cost } : {}),
  }
}

export function restoreTaskRecord(raw) {
  const record = serializeTaskRecord(raw)
  if (!record || !record.id) return null
  return record
}
