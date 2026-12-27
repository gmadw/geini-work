// 媒体块发给模型前才编码成 base64 图片/音频/帧序列；只按文件名文本估算（约 15 token）会让压缩阈值和上下文预算严重偏低。
// 按实际载荷类型给保守下限：单张图约 1600 token，视频最多 12 帧，音频按单张图量级起步。
const MEDIA_BLOCK_TOKENS = { image: 1600, audio: 1600, video: 1600 * 12 }

export function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 4)
}

function mediaBlockTokens(block) {
  const header = estimateTokens(`${block.mediaType ?? 'media'} ${block.name ?? ''}`) + 8
  const kind = String(block.mediaType ?? '').split('/')[0]
  return header + (MEDIA_BLOCK_TOKENS[kind] ?? MEDIA_BLOCK_TOKENS.image)
}

function blockTokens(block) {
  if (!block) return 0
  if (block.type === 'text') return estimateTokens(block.text)
  if (block.type === 'tool_use') return estimateTokens(JSON.stringify(block.input ?? {})) + 8
  if (block.type === 'tool_result') {
    const body = typeof block.content === 'string' ? block.content : JSON.stringify(block.content)
    return estimateTokens(body)
  }
  if (block.type === 'media') return mediaBlockTokens(block)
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

export const SUMMARY_PREFIX = '[Earlier conversation summary]'

function isSummaryMessage(message) {
  return (
    message?.role === 'user' &&
    typeof message.content === 'string' &&
    message.content.startsWith(SUMMARY_PREFIX)
  )
}

// 宿主/协议注入的上下文（续跑指令、状态块、后台回注、会话档案等）不是用户原话：
// 有的带 meta.kind，有的历史消息只有 [harness] 前缀；两者都不能占用户原话保留预算。
function isInjectedUserMessage(message) {
  if (message?.role !== 'user') return false
  if (typeof message?.meta?.kind === 'string' && message.meta.kind.trim()) return true
  return typeof message.content === 'string' && message.content.startsWith('[harness]')
}

// 真正的“用户原话”：排除工具结果、旧摘要与宿主注入消息。压缩时这些消息要按预算保留原文，
// 不能被模型摘要吞掉——中途补充的约束、纠正和验收标准往往只在其中一条里。
export function isUserIntentMessage(message) {
  return message?.role === 'user' && !isToolResultMessage(message) && !isSummaryMessage(message) && !isInjectedUserMessage(message)
}

const USER_MESSAGE_TRUNCATED = '\n[... 用户原话超出保留预算，已截断 ...]'
const USER_MEDIA_OMITTED = '[... 媒体附件已省略；原文仍在会话记录里 ...]'

function truncateUserMessage(message, budgetTokens) {
  const maxChars = Math.max(40, Math.floor(budgetTokens * 4) - USER_MESSAGE_TRUNCATED.length)
  if (typeof message.content === 'string') {
    if (message.content.length <= maxChars) return message
    return { ...message, content: message.content.slice(0, maxChars) + USER_MESSAGE_TRUNCATED }
  }
  const blocks = []
  let left = Math.max(1, Math.floor(budgetTokens * 4))
  for (const block of message.content ?? []) {
    if (block?.type === 'text' && left > 40) {
      const text = String(block.text ?? '')
      blocks.push({ ...block, text: text.length > left ? text.slice(0, left) : text })
      left = Math.max(0, left - text.length)
    } else if (block?.type === 'media') {
      blocks.push({ type: 'text', text: USER_MEDIA_OMITTED })
    }
  }
  blocks.push({ type: 'text', text: USER_MESSAGE_TRUNCATED.trim() })
  return { ...message, content: blocks }
}

// 从最近往前选，直到保留预算用完。超出单条预算时截断并打标，而不是整条丢掉。
export function selectRetainedUserMessages(messages, budgetTokens) {
  const budget = Math.max(0, Number(budgetTokens) || 0)
  if (budget <= 0) return { messages: [], sources: [], entries: [], tokens: 0 }
  let remaining = budget
  const picked = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const source = messages[index]
    if (!isUserIntentMessage(source)) continue
    const cost = messageTokens(source)
    if (cost <= remaining) {
      picked.push({ source, message: source, tokens: cost, truncated: false })
      remaining -= cost
    } else if (remaining >= 20) {
      const message = truncateUserMessage(source, remaining)
      picked.push({ source, message, tokens: messageTokens(message), truncated: true })
      remaining = 0
      break
    } else {
      break
    }
  }
  picked.reverse()
  return {
    messages: picked.map(entry => entry.message),
    sources: picked.map(entry => entry.source),
    entries: picked,
    tokens: picked.reduce((total, entry) => total + entry.tokens, 0),
  }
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

export function planCompaction({ messages, threshold = 100_000, tailRatio = 0.5, userMessageBudget = 0 }: any = {}) {
  const before = messagesTokens(messages)
  if (before <= threshold) return { compactable: false, before }
  const tailBudget = Math.max(1, Math.floor(threshold * tailRatio))
  const keepRecent = tailCountForBudget(messages, tailBudget)
  if (messages.length <= keepRecent + 1) return { compactable: false, before }
  const split = findSplitIndex(messages, keepRecent)
  const evicted = messages.slice(0, split)
  const recent = messages.slice(split)
  // 上一版摘要当锚：只摘要锚之后新增的消息，再合并回同一套分区。全量重摘要会让
  // "摘要的摘要"在多轮压缩链里逐轮抹平细节。
  const anchor = isSummaryMessage(messages[0])
    ? String(messages[0].content).slice(SUMMARY_PREFIX.length).trim()
    : null
  const older = anchor ? evicted.slice(1) : evicted
  if (older.length === 0) return { compactable: false, before }
  const retained = userMessageBudget > 0
    ? selectRetainedUserMessages(older, userMessageBudget)
    : { messages: [], sources: [], entries: [], tokens: 0 }
  const retainedSources = new Set(retained.sources)
  const summaryInput = retained.sources.length > 0
    ? older.filter(message => !retainedSources.has(message))
    : older
  return {
    compactable: summaryInput.length > 0,
    before,
    tailBudget,
    keepRecent,
    split,
    evicted,
    recent,
    anchor,
    older,
    retained,
    summaryInput,
    rendered: renderForSummary(summaryInput),
  }
}

export async function compactMessages({
  messages,
  summarize,
  threshold = 100_000,
  tailRatio = 0.5,
  decorate = null,
  // 0 表示不保留（保持旧行为）；宿主传预算后，用户原话会先被挑出来，摘要只看其余消息。
  userMessageBudget = 0,
  prepared = null,
}) {
  const plan = prepared ?? planCompaction({ messages, threshold, tailRatio, userMessageBudget })
  const before = messagesTokens(messages)
  if (!plan.compactable) {
    return { messages, compacted: false, before, after: before, removed: 0, evicted: [] }
  }
  const { older, anchor, retained, summaryInput, recent, evicted } = plan
  const summary = await summarize(older, plan.rendered, {
    anchor,
    summarizable: summaryInput,
    retainedUserMessages: retained.messages,
  })
  const decorated = decorate ? decorate(summary) : summary
  const header = {
    role: 'user',
    content: `${SUMMARY_PREFIX}\n${decorated}`,
  }
  const next = [header, ...retained.messages, ...recent]
  return {
    messages: next,
    compacted: true,
    before,
    after: messagesTokens(next),
    removed: evicted.length,
    summarized: Math.max(0, evicted.length - retained.messages.length),
    evicted,
    retainedUserMessages: retained.messages,
    summary: decorated,
  }
}
