export function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 4)
}

function blockTokens(block) {
  if (!block) return 0
  if (block.type === 'text') return estimateTokens(block.text)
  if (block.type === 'tool_use') return estimateTokens(JSON.stringify(block.input ?? {})) + 8
  if (block.type === 'tool_result') {
    const body = typeof block.content === 'string' ? block.content : JSON.stringify(block.content)
    return estimateTokens(body)
  }
  if (block.type === 'media') return estimateTokens(`${block.mediaType ?? 'media'} ${block.name ?? ''}`) + 8
  return estimateTokens(JSON.stringify(block))
}

export function messageTokens(message) {
  let total = 4
  if (typeof message?.content === 'string') {
    total += estimateTokens(message.content)
  } else if (Array.isArray(message?.content)) {
    for (const block of message.content) total += blockTokens(block)
  }
  return total
}

export function messagesTokens(messages) {
  let total = 0
  for (const message of messages) total += messageTokens(message)
  return total
}

// 上下文里被工具结果占掉的那部分：状态栏拆分要能说清窗口被谁吃了。
export function toolResultTokens(messages = []) {
  let total = 0
  for (const message of messages) if (isToolResultMessage(message)) total += messageTokens(message)
  return total
}

function isToolResultMessage(message) {
  return (
    message?.role === 'user' &&
    Array.isArray(message.content) &&
    message.content.some(block => block.type === 'tool_result')
  )
}

function isToolUseMessage(message) {
  return (
    message?.role === 'assistant' &&
    Array.isArray(message.content) &&
    message.content.some(block => block.type === 'tool_use')
  )
}

export function findSplitIndex(messages, keepRecent) {
  let index = Math.max(0, messages.length - keepRecent)

  while (index > 0 && isToolResultMessage(messages[index])) {
    index--
  }
  if (index > 0 && !isToolUseMessage(messages[index]) && isToolResultMessage(messages[index + 1])) {
    index--
  }
  return Math.max(0, index)
}

const SUMMARY_PREFIX = '[Earlier conversation summary]'

function isSummaryMessage(message) {
  return (
    message?.role === 'user' &&
    typeof message.content === 'string' &&
    message.content.startsWith(SUMMARY_PREFIX)
  )
}

// 尾部按 token 预算保留。固定条数在 1M 窗口下可能只值几千 token（压完立刻又涨），
// 工具输出大时又可能几十万（等于没压）。
function tailCountForBudget(messages, budgetTokens) {
  let total = 0
  let count = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    total += messageTokens(messages[index])
    if (total > budgetTokens && count > 0) break
    count += 1
  }
  return count
}

function renderForSummary(messages) {
  return messages
    .map(message => {
      if (typeof message.content === 'string') return `${message.role}: ${message.content}`
      const parts = (message.content ?? []).map(block => {
        if (block.type === 'text') return block.text
        if (block.type === 'tool_use') return `[tool ${block.name} ${JSON.stringify(block.input ?? {})}]`
        if (block.type === 'tool_result') return `[result ${String(block.content).slice(0, 400)}]`
        if (block.type === 'media') return `[media ${block.mediaType ?? 'file'}: ${block.name ?? 'attachment'}]`
        return ''
      })
      return `${message.role}: ${parts.filter(Boolean).join(' ')}`
    })
    .join('\n')
}

// 摘要请求自己也可能装不下（历史和窗口一样大时）。按级别逐级删减后重试，
// 最后一级只留最近的尾段；全试完还装不下才退回本地摘要。
export const SUMMARY_STAGES = ['full', 'trim-lines', 'head-tail', 'tail-only']

function clampLines(text, max) {
  return text
    .split('\n')
    .map(line => (line.length > max ? `${line.slice(0, max)}…` : line))
    .join('\n')
}

export function degradeSummary(rendered, stage = 'full') {
  const text = String(rendered ?? '')
  if (stage === 'full') return text
  if (stage === 'trim-lines') return clampLines(text, 400)
  if (stage === 'head-tail') {
    return `${text.slice(0, 12_000)}\n[... 中段已删减 ...]\n${text.slice(-8_000)}`
  }
  if (stage === 'tail-only') return text.slice(-8_000)
  throw new Error(`未知的摘要降级级别：${stage}（可用：${SUMMARY_STAGES.join(' / ')}）`)
}

export function localSummary(messages, maxChars = 1200) {
  const lines = messages.map(message => {
    if (typeof message.content === 'string') return `- ${message.role}: ${message.content.slice(0, 160)}`
    const blocks = (message.content ?? [])
      .map(block => {
        if (block.type === 'text') return block.text.slice(0, 160)
        if (block.type === 'tool_use') return `tool:${block.name}`
        if (block.type === 'tool_result') return 'tool_result'
        if (block.type === 'media') return `media:${block.name ?? block.mediaType ?? 'file'}`
        return ''
      })
      .filter(Boolean)
    return `- ${message.role}: ${blocks.join(' ')}`
  })
  return lines.join('\n').slice(0, maxChars)
}

export async function compactMessages({
  messages,
  summarize,
  threshold = 100_000,
  tailRatio = 0.5,
  decorate = null,
}) {
  const before = messagesTokens(messages)
  if (before <= threshold) {
    return { messages, compacted: false, before, after: before, removed: 0, evicted: [] }
  }

  const tailBudget = Math.max(1, Math.floor(threshold * tailRatio))
  const keepRecent = tailCountForBudget(messages, tailBudget)
  if (messages.length <= keepRecent + 1) {
    return { messages, compacted: false, before, after: before, removed: 0, evicted: [] }
  }

  const split = findSplitIndex(messages, keepRecent)
  const evicted = messages.slice(0, split)
  const recent = messages.slice(split)
  // 上一版摘要当锚：只摘要锚之后新增的消息，再合并回同一套分区。全量重摘要会让
  // "摘要的摘要"在多轮压缩链里逐轮抹平细节。
  const anchor = isSummaryMessage(messages[0])
    ? String(messages[0].content).slice(SUMMARY_PREFIX.length).trim()
    : null
  const older = anchor ? evicted.slice(1) : evicted
  if (older.length === 0) {
    return { messages, compacted: false, before, after: before, removed: 0, evicted: [] }
  }

  const summary = await summarize(older, renderForSummary(older), { anchor })
  const decorated = decorate ? decorate(summary) : summary
  const header = {
    role: 'user',
    content: `${SUMMARY_PREFIX}\n${decorated}`,
  }
  const next = [header, ...recent]
  return {
    messages: next,
    compacted: true,
    before,
    after: messagesTokens(next),
    removed: evicted.length,
    evicted,
    summary: decorated,
  }
}