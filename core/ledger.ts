
// 决策账本的数据模型：纯函数，不碰 node:*，Web / 安卓外壳可以直接复用。
// 事件由 src/agent.ts 通过 Session 追加，本轮只负责度量、归一和分轮聚合。

import { estimateTokens, messageTokens } from './compact.ts'

export const LEDGER_VERSION = 1
// v1 内只做加法：下面这些字段是后补的，老会话里没有，读取方必须容忍缺失而不是报错。
export const LEDGER_FEATURES = ['endReason', 'blockedBy', 'lessons', 'memoryRanked']

// 工具耗时四段瀑布：只在事件带 wallDurationMs 时返回文本，旧账本返回 null 由调用方回退原单值格式。
export function formatToolTimingSegments(result, fmt = (v: number) => `${Math.round(Number(v) || 0)}ms`) {
  if (!result || !Number.isFinite(Number(result.wallDurationMs))) return null
  const wall = Math.max(0, Number(result.wallDurationMs) || 0)
  const exec = Math.max(0, Number(result.execDurationMs) || 0)
  const wait = Math.max(0, Number(result.approvalWaitMs) || 0)
  const hook = Math.max(0, Number(result.hookDurationMs) || 0)
  return `总 ${fmt(wall)}（执行 ${fmt(exec)} · 权限 ${fmt(wait)} · 钩子 ${fmt(hook)}）`
}

const round6 = value => Math.round(value * 1e6) / 1e6

export function preview(text, max = 160) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export function messageKind(message) {
  if (typeof message?.content === 'string') return 'text'
  const types = new Set((message?.content ?? []).map(block => block?.type).filter(Boolean))
  if (types.size === 0) return 'empty'
  if (types.size === 1) return [...types][0]
  return 'mixed'
}

export function messageText(message) {
  if (typeof message?.content === 'string') return message.content
  return (message?.content ?? [])
    .filter(block => block?.type === 'text')
    .map(block => block.text ?? '')
    .join('\n')
}

export function messagePreview(message, max = 160) {
  const text = messageText(message)
  if (text.trim()) return preview(text, max)
  const blocks = message?.content ?? []
  const use = blocks.find(block => block?.type === 'tool_use')
  if (use) return preview(`${use.name} ${JSON.stringify(use.input ?? {})}`, max)
  const result = blocks.find(block => block?.type === 'tool_result')
  if (result) {
    return preview(typeof result.content === 'string' ? result.content : JSON.stringify(result.content), max)
  }
  return ''
}

function count(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

// 三种协议共用：Messages / Chat Completions / Responses。
// cacheRead 的字段名三种协议各不相同，必须全部认，否则命中率会静默变成 0。
// 网关常见错配：字段名是 Messages 风格（input_tokens / cache_read_input_tokens），语义却是
// Chat 风格——input 已含缓存读、从不报缓存写。只按字段名判口径会把 cacheRead 双计进分母，
// 命中率凭空腰斩。三个信号同时成立才认定"input 已含缓存"：input ≥ cacheRead、cacheWrite 为 0、
// cacheRead 是服务端隐式块缓存的 128 整数倍。真实 Messages 的 cache_read 是精确 token 数、
// 写缓存必报 cache_creation，同一响应很少三条全中。
function looksLikeInputIncludesCache({ input, cacheRead, cacheWrite }) {
  return cacheRead > 0 && cacheWrite === 0 && input >= cacheRead && cacheRead % 128 === 0
}

// 记录上"input 是否已含缓存"的生效口径。落盘标记可能是按字段名判出来的（网关错配时会判错），
// 读取时用同一特征自愈；inputExcludesCacheForced 是配置强制的口径，自愈不许翻回去。
function isLoopbackBaseUrl(baseUrl) {
  try {
    const host = new URL(String(baseUrl ?? '')).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '::1' || host.startsWith('127.')
  } catch {
    return false
  }
}

function inputIncludesCacheOf(usage: any = {}) {
  if (usage.inputExcludesCacheForced) return false
  if (usage.inputExcludesCache !== true) return true
  return looksLikeInputIncludesCache({
    input: count(usage.input),
    cacheRead: count(usage.cacheRead),
    cacheWrite: count(usage.cacheWrite),
  })
}

// options.inputIncludesCache（config usageInputIncludesCache）可强制口径：'auto'（默认）按特征
// 识别；true / false 直接指定，覆盖特征判定。字段名是 Chat / Responses 风格时无需判定：
// prompt_tokens 按协议就已含 cached_tokens。
export function normalizeUsage(usage: any = {}, options: any = {}) {
  const messagesStyle = usage.input_tokens !== undefined && usage.cache_read_input_tokens !== undefined
  const input = count(usage.input_tokens ?? usage.prompt_tokens)
  const output = count(usage.output_tokens ?? usage.completion_tokens)
  const total = count(usage.total_tokens) || input + output
  const cacheRead = count(
    usage.cache_read_input_tokens ??
      usage.prompt_tokens_details?.cached_tokens ??
      usage.input_tokens_details?.cached_tokens,
  )
  // 只有 Messages 单独报告缓存写入量；Chat / Responses 把写入算进 prompt_tokens。
  const cacheWrite = count(usage.cache_creation_input_tokens)
  const override = options.inputIncludesCache
  const forced = override === true || override === false || override === 'true' || override === 'false'
  // LM Studio / llama.cpp 等本地 Anthropic 兼容层把 prompt_tokens 原样写进 input_tokens（已含缓存读），
  // 而缓存 token 数未必是 128 倍数：回环端点且 cacheWrite=0、input>=cacheRead 时直接按已含缓存处理，避免分母双计。
  const loopbackIncludes = messagesStyle && !forced && isLoopbackBaseUrl(options.baseUrl) && cacheWrite === 0 && input >= cacheRead
  const includesCache = !messagesStyle
    ? true
    : forced
      ? override === true || override === 'true'
      : loopbackIncludes || looksLikeInputIncludesCache({ input, cacheRead, cacheWrite })
  const inputExcludesCache = messagesStyle && !includesCache
  // 配置强制出的 Messages 口径留记号：读取侧的特征自愈不许把强制口径再翻回去。
  const forcedExcludes = inputExcludesCache && forced
  return {
    input,
    output,
    total,
    cacheRead,
    cacheWrite,
    inputTotal: inputTotalOf({ input, cacheRead, cacheWrite, inputExcludesCache, inputExcludesCacheForced: forcedExcludes }),
    inputExcludesCache,
    ...(forcedExcludes ? { inputExcludesCacheForced: true } : {}),
    known: input > 0 || output > 0,
  }
}

// 总输入 = 缓存读 + 缓存写 + 未命中部分。
// 协议差异：Messages 的 input_tokens 不含缓存部分（要相加），
// Chat / Responses 的 prompt_tokens 已含 cached_tokens（就是它自己）。
// 旧会话没有 inputTotal，所以这里要能从老字段推出来，不能要求调用方先归一。
export function inputTotalOf(usage: any = {}) {
  if (!usage) return 0
  const input = count(usage.input)
  const cacheRead = count(usage.cacheRead)
  const cacheWrite = count(usage.cacheWrite)
  const includesCache = inputIncludesCacheOf(usage)
  // 老记录的 inputTotal 按旧口径落的盘（网关错配时分母双计了 cacheRead）：口径被自愈翻转就重算，
  // 否则老会话的命中率永远停在腰斩值上；其余情况直接用落盘值，不和写入口径打架。
  const healed = usage.inputExcludesCache === true && includesCache
  if (usage.inputTotal !== undefined && !healed) return count(usage.inputTotal)
  return includesCache ? Math.max(input, cacheRead) : input + cacheRead + cacheWrite
}

// 上下文窗口的拆分：输入 / 输出 / 缓存 / 调用工具四行，各自占上限多少。
// 缓存与工具结果本来就在输入里，这两行回答的是「占窗口多少」，不是互斥的份额。
// toolResultTokens 传 null 表示没量过（老账本没记），这行留空由界面画「—」，不写成 0。
export function contextBreakdown({ last = null, maxContextTokens = 0, toolResultTokens = null }: any = {}) {
  const limit = count(maxContextTokens)
  if (!last || limit <= 0) return []
  const cached = count(last.cacheRead) + count(last.cacheWrite)
  const tools = toolResultTokens === null || toolResultTokens === undefined ? null : count(toolResultTokens)
  const rows = [
    ['输入', Math.max(0, inputTotalOf(last) - cached)],
    ['输出', count(last.output)],
    ['缓存', cached],
    ['调用工具', tools],
  ]
  return rows.map(([label, tokens]) => ({
    label,
    tokens,
    share: tokens === null ? null : Math.min(1, (tokens as number) / limit),
  }))
}

// 缓存命中率 = 缓存读取 / 总输入。
// 无 usage 或无输入时返回 null，显示层据此输出 n/a 而不是 0%。
export function cacheHitRate(usage: any = {}) {
  if (usage?.known === false) return null
  const cacheRead = count(usage.cacheRead)
  const denominator = inputTotalOf(usage)
  if (denominator === 0 && cacheRead === 0) return null
  if (denominator <= 0 || cacheRead <= 0) return 0
  return Math.min(1, cacheRead / denominator)
}

export function formatCacheHit(rate) {
  if (rate === null || rate === undefined) return ''
  return ` hit ${(rate * 100).toFixed(1)}%`
}

export function compactTokens(value) {
  const number = count(value)
  if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(1)}M`
  if (number >= 1000) return `${(number / 1000).toFixed(1)}k`
  return String(Math.round(number))
}

// 状态栏用的单行摘要：in 用总输入（含缓存），没有 usage 时返回空串由调用方跳过。
export function usageBadge(usage: any = {}) {
  if (!usage?.known) return ''
  const rate = cacheHitRate(usage)
  const parts = [`in ${compactTokens(inputTotalOf(usage))}`, `out ${compactTokens(usage.output)}`]
  if (rate !== null) parts.push(`hit ${(rate * 100).toFixed(1)}%`)
  return parts.join(' · ')
}

export function addUsage(left, right) {
  return {
    input: (left?.input ?? 0) + (right?.input ?? 0),
    output: (left?.output ?? 0) + (right?.output ?? 0),
    total: (left?.total ?? 0) + (right?.total ?? 0),
    cacheRead: (left?.cacheRead ?? 0) + (right?.cacheRead ?? 0),
    cacheWrite: (left?.cacheWrite ?? 0) + (right?.cacheWrite ?? 0),
    // 两侧口径可能不同（Messages 与 Chat 混用时），先各自归一再相加，
    // 不能沿用任一侧的 inputExcludesCache，否则会话级命中率会被算错。
    inputTotal: inputTotalOf(left) + inputTotalOf(right),
    inputExcludesCache: false,
    known: Boolean(left?.known || right?.known),
  }
}

export function sumUsage(list = []) {
  return list.reduce((total, usage: any) => (usage ? addUsage(total, usage) : total), {
    input: 0,
    output: 0,
    total: 0,
    cacheRead: 0,
    cacheWrite: 0,
    inputTotal: 0,
    inputExcludesCache: false,
    known: false,
  })
}

function price(value) {
  if (value === undefined || value === null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/

export function parseClock(value) {
  const match = CLOCK.exec(String(value ?? '').trim())
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

// 空闲时段（谷时价）：from / to 都是 HH:MM，允许跨零点（22:00–06:00）。
// 一段就是一个对象，要登记多段时用数组；单段写成对象也认，老配置不用改。
// 判定用本机时钟：单价是给人看的，用户按自己所在时区填时段。
export function inOffPeak(windows, now = Date.now()) {
  return Boolean(matchOffPeak(windows, now))
}

// 多段命中时取登记顺序里的第一段：两段叠在一起时，先写的那条算，结果可预测。
export function matchOffPeak(windows, now = Date.now()) {
  const slots = Array.isArray(windows) ? windows : windows ? [windows] : []
  const clock = new Date(now)
  const current = clock.getHours() * 60 + clock.getMinutes()
  for (const window of slots) {
    if (!window || typeof window !== 'object') continue
    const start = parseClock(window.from)
    const end = parseClock(window.to)
    // start === end 不构成窗口：宁可不用谷时价，也不能整天半价。
    if (start === null || end === null || start === end) continue
    const hit = start < end ? current >= start && current < end : current >= start || current < end
    if (hit) return window
  }
  return null
}

// 一段一张价目：只留有限非负数，坏时段整段丢掉，避免脏配置让费用变成 NaN。
function offPeakSlots(raw) {
  if (!raw) return []
  const slots = []
  for (const item of Array.isArray(raw) ? raw : [raw]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const from = String(item.from ?? '').trim()
    const to = String(item.to ?? '').trim()
    if (parseClock(from) === null || parseClock(to) === null) continue
    const slot = { from, to }
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      const value = price(item[key])
      if (value !== null) slot[key] = value
    }
    slots.push(slot)
  }
  return slots
}

// 一条单价记录：数字字段只留有限非负数，段外字段一律丢掉，避免脏配置让费用变成 NaN。
function priceEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entry: any = {}
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    const value = price(raw[key])
    if (value !== null) entry[key] = value
  }
  if (typeof raw.currency === 'string' && raw.currency.trim()) entry.currency = raw.currency.trim()
  const slots = offPeakSlots(raw.offPeak)
  if (slots.length) entry.offPeak = slots
  return entry
}

// 单价按「每百万 token」计价；配置优先于环境变量。
// config.pricing = { "model-id": { input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2.5 }, default: { ... } }
// 记录里带 offPeak 时，命中的那一段用谷时价，缺的档位仍然回落到正常价。
// cacheRead / cacheWrite 缺省时按协议默认倍数折算（见 estimateCost）。
// 默认计价币种随界面语言：中文人民币，英文美元。显式写了 currency 的地方仍以显式值为准。
export function defaultCurrencyForLanguage(language = 'zh') {
  return String(language ?? '').toLowerCase() === 'en' ? 'USD' : 'CNY'
}

export function resolvePricing(config: any = {}, model = '', env: any = {}, now = Date.now()) {
  const table = config?.pricing && typeof config.pricing === 'object' ? config.pricing : {}
  const entry: any = priceEntry(table[model] ?? table.default ?? {})
  const offPeak = matchOffPeak(entry.offPeak, now)
  const pick = (key, configKey, envKey) =>
    price(offPeak?.[key]) ?? price(entry[key]) ?? price(config[configKey]) ?? price(env[envKey])
  const input = pick('input', 'priceInputPerMTok', 'GEINI_PRICE_INPUT')
  const output = pick('output', 'priceOutputPerMTok', 'GEINI_PRICE_OUTPUT')
  const cacheRead = pick('cacheRead', 'priceCacheReadPerMTok', 'GEINI_PRICE_CACHE_READ')
  const cacheWrite = pick('cacheWrite', 'priceCacheWritePerMTok', 'GEINI_PRICE_CACHE_WRITE')
  if (input === null && output === null) return null
  return {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead,
    cacheWrite,
    per: 1_000_000,
    // 配置/env 里写明的币种优先；未写时随界面语言（中文人民币、英文美元）。
    currency: entry.currency ?? config.currency ?? env.GEINI_PRICE_CURRENCY ?? defaultCurrencyForLanguage(config.language),
    offPeak: Boolean(offPeak),
  }
}

// 没配缓存单价时按协议默认倍数折算：
// Messages（Anthropic）缓存读约 0.1×、写入约 1.25×；
// Chat / Responses（OpenAI 系）缓存读约 0.5×，写入不单独计费。
const CACHE_READ_FACTOR = { messages: 0.1, openai: 0.5 }
const CACHE_WRITE_FACTOR = { messages: 1.25, openai: 1 }

export function estimateCost(usage: any, pricing) {
  if (!pricing || !usage || usage.known === false) return null
  const total = inputTotalOf(usage)
  const cacheRead = count(usage.cacheRead)
  const cacheWrite = count(usage.cacheWrite)
  // 未命中部分按全价；缓存读写按各自单价，避免把缓存读也按全价算。
  const fresh = Math.max(0, total - cacheRead - cacheWrite)
  // 计价跟随生效口径（含老记录自愈）：被判定为"input 已含缓存"的记录按 Chat 系缓存价折算，
  // 不再套 Messages 的 0.1× 读取系数。
  const style = inputIncludesCacheOf(usage) ? 'openai' : 'messages'
  const readPrice = pricing.cacheRead ?? pricing.input * CACHE_READ_FACTOR[style]
  const writePrice = pricing.cacheWrite ?? pricing.input * CACHE_WRITE_FACTOR[style]
  const input = (fresh * pricing.input) / pricing.per
  const cache = (cacheRead * readPrice + cacheWrite * writePrice) / pricing.per
  const output = ((usage.output ?? 0) * pricing.output) / pricing.per
  return {
    input: round6(input),
    output: round6(output),
    cache: round6(cache),
    total: round6(input + cache + output),
    currency: pricing.currency,
  }
}

export function addCost(left, right) {
  if (!left) return right ?? null
  if (!right) return left
  return {
    input: round6(left.input + right.input),
    output: round6(left.output + right.output),
    cache: round6((left.cache ?? 0) + (right.cache ?? 0)),
    total: round6(left.total + right.total),
    currency: left.currency ?? right.currency,
  }
}

export function sumCost(list = []) {
  return list.reduce((total, cost) => addCost(total, cost), null)
}

// 回答末尾那一行：模型名称、平均输出速率、费用、完成时间。
// ms 只算模型真正在生成的时间（model_response 的 durationMs 之和），不把工具执行算进去，
// 否则跑一次长测试就会把速率压成个位数。历史与实时走同一个函数，别在两边各算一套。
export function buildTurnMeta({ model = '', output = 0, ms = 0, cost = null, at = null }: any = {}) {
  const tokens = count(output)
  const spent = count(ms)
  return {
    model: String(model ?? ''),
    output: tokens,
    ms: spent,
    rate: tokens > 0 && spent > 0 ? tokens / (spent / 1000) : null,
    cost: cost ?? null,
    at: at ?? null,
  }
}

// 系统提示按“来源”切段，注入账本记的是每段的真实字符与估算 token。
export function systemSectionStats(parts = []) {
  return parts.map(part => ({
    name: part.name || 'section',
    chars: String(part.content ?? '').length,
    tokens: estimateTokens(part.content),
  }))
}

export function evictionRecord(messages = []) {
  return messages.map((message, index) => ({
    index,
    role: message?.role ?? 'unknown',
    kind: messageKind(message),
    tokens: messageTokens(message),
    preview: messagePreview(message),
    content: message,
  }))
}

function ensureRound(turn, round) {
  const key = Number(round) || 0
  if (!turn.rounds.has(key)) {
    turn.rounds.set(key, { round: key, request: null, response: null, calls: [], orphans: [] })
  }
  return turn.rounds.get(key)
}

// 把扁平的账本事件聚合成 turn → round → tool call，why / replay / Web 共用。
export function groupTurns(entries = []) {
  const turns = []
  let current = null

  for (const entry of entries) {
    if (!entry || entry.type !== 'ledger') continue
    if (entry.event === 'turn_start' || !current || current.turn !== entry.turn) {
      current = {
        turn: entry.turn ?? turns.length + 1,
        start: entry.event === 'turn_start' ? entry : null,
        injection: null,
        rounds: new Map(),
        compactions: [],
        subagents: [],
        guards: [],
        end: null,
        events: [],
      }
      turns.push(current)
      if (entry.event === 'turn_start') continue
    }

    current.events.push(entry)
    if (entry.event === 'injection') {
      current.injection = entry
    } else if (entry.event === 'compaction') {
      current.compactions.push(entry)
    } else if (entry.event === 'subagent_end') {
      current.subagents.push(entry)
    } else if (entry.event === 'guard_verdict' || entry.event === 'acp_permission') {
      // 守卫命中与外部 ACP runner 权限决定：动作、原因、命令摘要都要能在 geini why 回放。
      current.guards.push(entry)
    } else if (entry.event === 'turn_end') {
      current.end = entry
    } else if (
      entry.event === 'model_request' ||
      entry.event === 'model_response' ||
      entry.event === 'tool_call' ||
      entry.event === 'tool_result'
    ) {
      const round = ensureRound(current, entry.round)
      if (entry.event === 'model_request') round.request = entry
      else if (entry.event === 'model_response') round.response = entry
      else if (entry.event === 'tool_call') round.calls.push({ call: entry, result: null })
      else {
        const target = [...round.calls].reverse().find(item => item.call.id === entry.id)
        if (target) target.result = entry
        else round.orphans.push(entry)
      }
    }
  }

  for (const turn of turns) {
    turn.roundList = [...turn.rounds.values()].sort((a, b) => a.round - b.round)
    // 子代理的模型响应在自己的隔离上下文里，不会出现在父账本的 model_response 中；
    // 完整任务用量必须把 subagent_end 的委托用量加回来，否则多智能体越用越算不清。
    turn.ownUsage = sumUsage(turn.roundList.map(round => round.response?.usage).filter(Boolean))
    turn.delegatedUsage = sumUsage(turn.subagents.map(event => event.usage).filter(Boolean))
    turn.usage = sumUsage([turn.ownUsage, turn.delegatedUsage])
    turn.ownCost = sumCost(turn.roundList.map(round => round.response?.cost).filter(Boolean))
    turn.delegatedCost = sumCost(turn.subagents.map(event => event.cost).filter(Boolean))
    turn.cost = sumCost([turn.ownCost, turn.delegatedCost])
    turn.tools = turn.roundList.reduce((total, round) => total + round.calls.length, 0)
  }
  return turns
}

export function sessionTotals(turns = []) {
  return {
    usage: sumUsage(turns.map(turn => turn.usage)),
    cost: sumCost(turns.map(turn => turn.cost)),
    rounds: turns.reduce((total, turn) => total + turn.roundList.length, 0),
    tools: turns.reduce((total, turn) => total + turn.tools, 0),
  }
}

// 导出补丁时只认成功的 Write / Edit，失败或被拒绝的调用不产生补丁。
