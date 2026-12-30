// F005 第 3 层：滚动状态卡与请求投影纯函数内核（平台无关、确定性、不调模型、不碰 IO）。
// 状态卡只承载目标、最新要求与宿主可核实的结构化事实；更早对话原文仍在会话记录里，可用 Recall 回取。

import { estimateTokens, isUserIntentMessage } from './compact.ts'

export const STATE_CARD_VERSION = 1
export const STATE_CARD_PREFIX = '[working state]'
export const STATE_ANCHOR_PREFIX = '[working state anchor]'

export const STATE_CARD_DEFAULTS = Object.freeze({
  goalTokens: 120,
  intentTokens: 80,
  maxFacts: 10,
  maxFactCommands: 3,
  maxFactData: 4,
  maxOpen: 6,
  maxNext: 4,
})

export type StateCardFact = { kind: string; text: string; round: number }
export type StateCardState = { version: number; goal: string; userIntent: string; facts: StateCardFact[]; round: number }
export type StateCardView = { goal: string; userIntent: string; facts: string[]; open: string[]; next: string[] }

const CARD_HEADER = `${STATE_CARD_PREFIX} 宿主维护的工作记忆（不是用户发言；更早的对话已不在上下文里，只信这里与上一轮工具结果）`
const CARD_FOOTER = '需要旧信息：Recall（会话原文）或重新读取；推断必须标注为未验证。'
const FACT_LIMIT = 30
const COMMAND_KINDS = new Set(['command', 'verification'])
const DATA_KINDS = new Set(['data_map', 'digest'])

export function createStateCardState(): StateCardState {
  return { version: STATE_CARD_VERSION, goal: '', userIntent: '', facts: [], round: 0 }
}

export function clipText(text, maxChars): string {
  const source = String(text ?? '').trim()
  const limit = Math.floor(Number(maxChars))
  if (!Number.isFinite(limit) || limit <= 0) return ''
  if (source.length <= limit) return source
  if (limit === 1) return '…'
  return `${source.slice(0, limit - 1)}…`
}

// 纯 reducer：不修改入参 state 或 facts 元素，所有变更返回新对象。
export function applyStateCardEvent(state, event: any = {}): StateCardState {
  const base = state && typeof state === 'object' ? state : createStateCardState()
  let goal = typeof base.goal === 'string' ? base.goal : ''
  let userIntent = typeof base.userIntent === 'string' ? base.userIntent : ''
  let facts = Array.isArray(base.facts) ? base.facts.map(item => ({ ...item })) : []
  let round = Number.isFinite(Number(base.round)) ? Number(base.round) : 0

  if (event.type === 'goal') {
    const text = typeof event.text === 'string' ? event.text.trim() : ''
    if (!goal && text) goal = clipText(text, STATE_CARD_DEFAULTS.goalTokens * 4)
  } else if (event.type === 'user_intent') {
    userIntent = clipText(event.text, STATE_CARD_DEFAULTS.intentTokens * 4)
  } else if (event.type === 'fact') {
    const text = String(event.text ?? '').trim()
    if (text) {
      const kind = String(event.kind ?? 'fact') || 'fact'
      const factRound = Number.isFinite(Number(event.round)) ? Number(event.round) : round
      facts = facts.filter(item => !(item.kind === kind && item.text === text))
      facts.push({ kind, text, round: factRound })
      if (facts.length > FACT_LIMIT) facts = facts.slice(facts.length - FACT_LIMIT)
    }
  } else if (event.type === 'round') {
    if (Number.isFinite(Number(event.round))) round = Number(event.round)
  }
  return { ...base, version: STATE_CARD_VERSION, goal, userIntent, facts, round }
}

// 按桶限额保留最近的事实（command/verification 与 data_map/digest 各自独立计数，不互相挤占）。
export function capStateCardFactBuckets(facts, { maxFactCommands = STATE_CARD_DEFAULTS.maxFactCommands, maxFactData = STATE_CARD_DEFAULTS.maxFactData }: any = {}) {
  const list = Array.isArray(facts) ? facts : []
  const keep = new Array(list.length).fill(true)
  let commandLeft = Math.max(0, Number(maxFactCommands) || 0)
  let dataLeft = Math.max(0, Number(maxFactData) || 0)
  for (let i = list.length - 1; i >= 0; i--) {
    const kind = list[i]?.kind
    if (COMMAND_KINDS.has(kind)) {
      if (commandLeft > 0) commandLeft -= 1
      else keep[i] = false
    } else if (DATA_KINDS.has(kind)) {
      if (dataLeft > 0) dataLeft -= 1
      else keep[i] = false
    }
  }
  return list.filter((_, index) => keep[index])
}

function asEntries(value) {
  if (value instanceof Map) return [...value.values()]
  return Array.isArray(value) ? value : []
}

function formatFactLine(fact) {
  const text = String(fact?.text ?? '').trim()
  if (!text) return ''
  if (fact.kind === 'command' || fact.kind === 'verification') {
    return text.includes('（第 ') ? text : `${text}（第 ${fact.round ?? 0} 轮）`
  }
  return text
}

export function buildStateCardView({ state, artifacts = [], failures = [], todos = [], commands }: any = {}): StateCardView {
  const current = state && typeof state === 'object' ? state : createStateCardState()
  const defaults = STATE_CARD_DEFAULTS
  const rawFacts = Array.isArray(current.facts) ? current.facts : []
  const scopedFacts = Array.isArray(commands)
    ? capStateCardFactBuckets([
        ...rawFacts.filter(f => !COMMAND_KINDS.has(f?.kind)),
        ...commands.map(item => ({ kind: 'command', text: String(item?.text ?? item ?? ''), round: Number(item?.round) || 0 })),
      ])
    : capStateCardFactBuckets(rawFacts)

  // facts 按时间从旧到新排列：裁剪从 index 0 删除时删掉的确实是最旧事实，随后保留最新 maxFacts 条。
  const factLines = scopedFacts.map(formatFactLine).filter(Boolean)
  const fileEntries = asEntries(artifacts).slice(-8)
  const fileLines = fileEntries.map(entry => {
    const first = entry?.firstRound ?? entry?.lastRound ?? '?'
    const last = entry?.lastRound ?? entry?.firstRound ?? '?'
    return `文件 ${entry?.target ?? ''} 已改（${entry?.tool ?? 'Write'} ×${entry?.count ?? 1}，第 ${first}–${last} 轮）`
  })
  const facts = [...factLines, ...fileLines]

  const failureLines = asEntries(failures).slice(-4).map(entry => {
    const label = [entry?.tool, entry?.arg ?? entry?.target ?? '']
      .filter(value => value !== undefined && value !== null && String(value).trim() !== '')
      .map(value => String(value).trim())
      .join(' ')
    const round = entry?.lastRound ?? entry?.firstRound ?? '?'
    return `失败/被拦：${label}（×${entry?.count ?? 1}，第 ${round} 轮）`
  })
  const todoList = Array.isArray(todos) ? todos : []
  const openTodoLines = todoList
    .filter(todo => todo && todo.status !== 'completed')
    .slice(0, 2)
    .map(todo => `待办未完成：${todo.content ?? todo.activeForm ?? ''}`)
  const open = [...failureLines, ...openTodoLines].slice(0, defaults.maxOpen)

  const inProgress = todoList.filter(todo => todo?.status === 'in_progress')
  const pending = todoList.filter(todo => todo?.status === 'pending')
  const next = [...inProgress, ...pending]
    .slice(0, defaults.maxNext)
    .map(todo => `${todo.status === 'in_progress' ? '[进行中]' : '[待办]'} ${todo.content ?? todo.activeForm ?? ''}`)

  return {
    goal: String(current.goal ?? ''),
    userIntent: String(current.userIntent ?? ''),
    facts,
    open,
    next,
  }
}

function renderCardText(view: StateCardView): string {
  const bullets = (items, fallback = '- 无') => (items.length ? items.map(item => `- ${item}`).join('\n') : fallback)
  return [
    CARD_HEADER,
    '## 任务规格',
    `- 目标：${view.goal || '无'}`,
    `- 最新要求：${view.userIntent || '无'}`,
    '## 已确认事实',
    bullets(view.facts),
    '## 未解决问题',
    bullets(view.open),
    '## 下一步',
    bullets(view.next),
    CARD_FOOTER,
  ].join('\n')
}

function budgetTokensOf(options) {
  const value = Number(options?.maxTokens)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 800
}

export function trimStateCardView(view, options: any = {}): StateCardView {
  const maxTokens = budgetTokensOf(options)
  const v: StateCardView = {
    goal: String(view?.goal ?? ''),
    userIntent: String(view?.userIntent ?? ''),
    facts: Array.isArray(view?.facts) ? [...view.facts] : [],
    open: Array.isArray(view?.open) ? [...view.open] : [],
    next: Array.isArray(view?.next) ? [...view.next] : [],
  }
  const over = () => estimateTokens(renderCardText(v)) > maxTokens
  let guard = 0
  while (over() && guard < 5000) {
    guard += 1
    if (v.facts.length > 1) {
      v.facts.shift()
    } else if (v.next.length > 2) {
      v.next.pop()
    } else if (v.open.length > 3) {
      v.open.pop()
    } else if (v.goal.length > 12) {
      v.goal = clipText(v.goal, Math.max(12, v.goal.length - 20))
    } else if (v.userIntent.length > 8) {
      v.userIntent = clipText(v.userIntent, Math.max(8, v.userIntent.length - 20))
    } else if (v.facts.length > 0) {
      v.facts.shift()
    } else if (v.next.length > 0) {
      v.next.pop()
    } else if (v.open.length > 0) {
      v.open.pop()
    } else {
      break
    }
  }
  return v
}

export function renderStateCard(view: StateCardView, options: any = {}): string {
  const maxTokens = budgetTokensOf(options)
  const text = renderCardText(trimStateCardView(view, { maxTokens }))
  // 极小预算连固定四分区骨架都放不下时，硬截保证 token 估算绝不越界；正常档位不会走到这里。
  if (estimateTokens(text) > maxTokens) return text.slice(0, Math.max(1, maxTokens * 4))
  return text
}

export function stateCardMessage(text: string): { role: 'user'; content: string; meta: { kind: 'state_card' } } {
  return { role: 'user', content: `${STATE_CARD_PREFIX}\n${String(text ?? '')}`, meta: { kind: 'state_card' } }
}

export function isStateCardMessage(message): boolean {
  if (!message) return false
  if (message.meta?.kind === 'state_card') return true
  return typeof message.content === 'string' && message.content.startsWith(STATE_CARD_PREFIX)
}

function hasToolUseBlock(message) {
  return message?.role === 'assistant'
    && Array.isArray(message.content)
    && message.content.some(block => block?.type === 'tool_use')
}

function hasToolResultBlock(message) {
  return message?.role === 'user'
    && Array.isArray(message.content)
    && message.content.some(block => block?.type === 'tool_result')
}

// 真实用户提问：排除 tool_result、摘要、state_card、state_anchor、[harness] 及任何带 meta.kind 的宿主注入。
function isRealUserPrompt(message) {
  return message?.role === 'user'
    && typeof message.content === 'string'
    && !isStateCardMessage(message)
    && !message.content.startsWith(STATE_ANCHOR_PREFIX)
    && isUserIntentMessage(message)
}

// 任何情况下都不让切片以孤儿 tool_result 开头：优先向前补齐对应 assistant(tool_use)，找不到再剥掉孤儿。
function ensurePairedStart(list, start, end) {
  let from = start
  while (from < end && hasToolResultBlock(list[from])) {
    const ids = list[from].content.filter(block => block?.type === 'tool_result').map(block => block.tool_use_id)
    let owner = -1
    for (let j = from - 1; j >= 0; j--) {
      if (!hasToolUseBlock(list[j])) continue
      const blockIds = list[j].content.filter(block => block?.type === 'tool_use').map(block => block.id)
      if (ids.some(id => blockIds.includes(id))) { owner = j; break }
    }
    if (owner >= 0) {
      from = owner
      break
    }
    from += 1
  }
  return list.slice(from, end)
}

export function selectWorkingTail(messages, { keepRounds = 0 }: any = {}): any[] {
  const list = Array.isArray(messages) ? messages : []
  if (list.length === 0) return []

  let lastUserIdx = -1
  for (let i = list.length - 1; i >= 0; i--) {
    if (isRealUserPrompt(list[i])) { lastUserIdx = i; break }
  }

  // 工具轮组 = 一条含 tool_use 的 assistant 消息 + 到下一条 tool_use assistant 之前的全部消息。
  const groupStarts = []
  for (let i = 0; i < list.length; i++) {
    if (hasToolUseBlock(list[i])) groupStarts.push(i)
  }
  const groups = groupStarts.map((start, index) => [start, index + 1 < groupStarts.length ? groupStarts[index + 1] : list.length])
  const keep = Math.max(1, (Number.isFinite(Number(keepRounds)) ? Math.max(0, Math.floor(Number(keepRounds))) : 0) + 1)

  if (lastUserIdx !== -1) {
    const afterGroups = groups.filter(([start]) => start > lastUserIdx)
    if (afterGroups.length === 0) {
      // 首请求（lastUser 就是最后一条）或 lastUser 之后只有 assistant 文本/提醒：保留 lastUser 起的原文。
      return list.slice(lastUserIdx)
    }
    const chosen = afterGroups.slice(-keep)
    return chosen.flatMap(([start, end]) => list.slice(start, end))
  }

  // 没有任何真实用户消息（罕见：只有 harness 注入）：取最后一个工具轮组，否则取最后一条非 tool_result 消息。
  if (groups.length > 0) {
    const [start, end] = groups[groups.length - 1]
    return ensurePairedStart(list, start, end)
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (!hasToolResultBlock(list[i])) return [list[i]]
  }
  return []
}

export function buildWorkingRequestMessages(messages, { stateCardText, keepRounds = 0 }: any = {}) {
  return [stateCardMessage(stateCardText), ...selectWorkingTail(messages, { keepRounds })]
}
