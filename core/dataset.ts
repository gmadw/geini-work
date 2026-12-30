// 轨迹 → 评测数据集：把会话账本事件按轮组装成可复核的 JSONL 记录（脱敏、截断、纯函数）。
// 记录以「轮」为单位：提示、模型各步响应、工具调用与结果摘要、终态与用量都在同一条里。
import { redactToolSecrets } from './tool-output.ts'

export const DATASET_VERSION = 1
export const TRAJECTORY_KIND = 'geini.trajectory'
export const DEFAULT_DATASET_MAX_CHARS = 2000
export const MAX_CHILDREN_PER_TURN = 8
export const MAX_CHILD_TRACE_ENTRIES = 40

const NEGATIVE_FEEDBACK_RE = /(?:不对|错了|重做|重新做|别这样|不要这样|撤销|撤回|回滚|返工|没按要求|redo|start over|wrong|not what i asked)/i

function messagePlainText(message) {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) {
    return message.content
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
  }
  return ''
}

function detectHumanSignal(events, endIndex, turn) {
  for (let index = endIndex + 1; index < events.length; index += 1) {
    const next = events[index]
    let text = ''
    if (next?.type === 'message' && next.message?.role === 'user') text = messagePlainText(next.message)
    else if (next?.type === 'ledger' && next.event === 'turn_start') text = String(next.prompt ?? '')
    else if (next?.type === 'rewind') {
      if (Number(next.turn) === Number(turn)) return { label: 'rollback', source: 'session_rewind' }
      continue
    } else continue
    if (NEGATIVE_FEEDBACK_RE.test(text)) {
      return { label: 'negative', source: next.type === 'message' ? 'next_user_message' : 'next_turn_prompt', evidence: text.slice(0, 160) }
    }
    break
  }
  return null
}

function sanitizeChildTrace(trace, opts, stats) {
  const list = Array.isArray(trace) ? trace.slice(0, MAX_CHILD_TRACE_ENTRIES) : []
  return list.map(item => ({
    round: Number.isFinite(Number(item?.round)) ? Number(item.round) : null,
    name: String(item?.name ?? 'unknown'),
    arg: cleanText(item?.arg ?? '', opts, stats).slice(0, 160),
    ok: item?.ok === undefined ? null : item.ok === true,
    blockedBy: item?.blockedBy ?? null,
    preview: item?.preview === undefined || item?.preview === null ? null : cleanText(item.preview, opts, stats).slice(0, 240),
    wrote: item?.wrote === true,
  }))
}

const SENSITIVE_KEY_RE = /^(?:api[-_]?key|authorization|cookie|password|passwd|secret|token|access[-_]?token|refresh[-_]?token)$/i
const MAX_DEPTH = 6
const MAX_KEYS = 60
const MAX_ITEMS = 30

function pathBasename(value) {
  const parts = String(value ?? '').split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

function cleanText(value, opts, stats) {
  const original = String(value ?? '')
  let text = original
  const redactions = [...(opts.redactions ?? [])]
    .filter(item => item && typeof item.from === 'string' && item.from)
    .sort((a, b) => b.from.length - a.from.length)
  for (const { from, to } of redactions) text = text.split(from).join(String(to ?? ''))
  text = redactToolSecrets(text, opts.secrets ?? [])
  if (stats && text !== original) stats.redacted += 1
  const maxChars = Number(opts.maxChars ?? DEFAULT_DATASET_MAX_CHARS)
  if (maxChars > 0 && text.length > maxChars) {
    text = `${text.slice(0, maxChars)}…[+${text.length - maxChars} chars]`
  }
  return text
}

// 文本脱敏：路径替换（home → ~、工作区 → <workspace>）→ 凭据正则与宿主密钥 → 截断。
export function sanitizeDatasetText(value, opts: any = {}): string {
  return cleanText(value, opts, null)
}

// 递归脱敏工具输入等 JSON 值：敏感键整体替换为 <redacted>，过深/过大截断。
export function sanitizeDatasetValue(value, opts: any = {}, depth = 0, stats: any = null): any {
  if (value === null || value === undefined) return value ?? null
  if (typeof value === 'string') return cleanText(value, opts, stats)
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'boolean') return value
  if (depth >= MAX_DEPTH) return '[max depth]'
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map(item => sanitizeDatasetValue(item, opts, depth + 1, stats))
    if (value.length > MAX_ITEMS) items.push(`...[+${value.length - MAX_ITEMS} items]`)
    return items
  }
  if (typeof value === 'object') {
    const out: any = {}
    const entries = Object.entries(value)
    for (const [key, item] of entries.slice(0, MAX_KEYS)) {
      if (SENSITIVE_KEY_RE.test(key) && item !== null && item !== undefined && item !== '') {
        out[key] = '<redacted>'
        if (stats) stats.redacted += 1
      } else {
        out[key] = sanitizeDatasetValue(item, opts, depth + 1, stats)
      }
    }
    if (entries.length > MAX_KEYS) out._truncatedKeys = entries.length - MAX_KEYS
    return out
  }
  return String(value)
}

function summarizeUsage(usage) {
  const source = usage && typeof usage === 'object' ? usage : {}
  const input = Number(source.input ?? source.input_tokens ?? source.prompt_tokens ?? 0) || 0
  const output = Number(source.output ?? source.output_tokens ?? source.completion_tokens ?? 0) || 0
  const total = Number(source.total ?? source.total_tokens ?? 0) || input + output
  return { input, output, total }
}

// 从账本事件里组装轨迹记录。输入只读，不改 events；损坏或缺失字段用 null / 空值占位。
export function buildTrajectoryRecords(events, options: any = {}): any[] {
  const { sessionId = '', workspace = '', now = new Date().toISOString() } = options
  const baseOpts = {
    secrets: options.secrets ?? [],
    redactions: options.redactions ?? [],
    maxChars: options.maxChars ?? DEFAULT_DATASET_MAX_CHARS,
  }
  const records = []
  const eventList = Array.isArray(events) ? events : []
  let current = null

  const createState = (event, implicit = false): any => {
    const state: any = {
      turn: event.turn ?? (records.length + 1),
      prompt: '',
      model: event.model ?? null,
      mode: event.mode ?? null,
      router: Object.prototype.hasOwnProperty.call(event, 'assistantAutonomy'),
      startedAt: event.ts ?? null,
      implicit,
      steps: [],
      tools: new Set(),
      skills: new Set(),
      pending: new Map(),
      pendingArchives: new Map(),
      children: [],
      childByKey: new Map(),
      stats: { redacted: 0 },
      end: null,
    }
    state.opts = { ...baseOpts, stats: state.stats }
    return state
  }

  const ensureStep = (state, round) => {
    const key = Number.isFinite(Number(round)) ? Number(round) : state.steps.length + 1
    let step = state.steps.find(item => item.round === key)
    if (!step) {
      step = { round: key, assistant: '', stopReason: null, usage: null, cost: null, toolCalls: [] }
      state.steps.push(step)
    }
    return step
  }

  const finalize = (state, endEvent = null, endIndex = -1) => {
    const end = endEvent ?? state.end ?? {}
    const status = endEvent ? (end.status ?? 'incomplete') : 'incomplete'
    const usage = summarizeUsage(end.usage)
    const outcome = {
      status,
      endReason: end.endReason ?? null,
      rounds: Number.isFinite(Number(end.rounds)) ? Number(end.rounds) : state.steps.length,
      gate: end.gate === undefined || end.gate === null ? null : sanitizeDatasetValue(end.gate, state.opts, 0, state.stats),
      durationMs: Number.isFinite(Number(end.durationMs)) ? Number(end.durationMs) : null,
      usage,
      cost: typeof end.cost === 'number' ? end.cost : null,
      ...(end.externalPassed !== undefined ? { externalPassed: end.externalPassed === true } : {}),
      ...(end.grader !== undefined ? { grader: sanitizeDatasetValue(end.grader, state.opts, 0, state.stats) } : {}),
    }
    const signal = endEvent && endIndex >= 0 ? detectHumanSignal(eventList, endIndex, state.turn) : null
    records.push({
      kind: TRAJECTORY_KIND,
      version: DATASET_VERSION,
      id: `${sessionId}:${state.turn}`,
      sessionId,
      workspace,
      turn: state.turn,
      model: state.model,
      mode: state.mode,
      router: state.router,
      prompt: state.prompt,
      startedAt: state.startedAt,
      steps: state.steps,
      tools: [...state.tools].sort(),
      skills: [...state.skills].sort(),
      ...(state.children.length ? { children: state.children } : {}),
      ...(signal ? { humanSignal: signal } : {}),
      outcome,
      redacted: state.stats.redacted,
      exportedAt: now,
    })
    current = null
  }

  for (let eventIndex = 0; eventIndex < eventList.length; eventIndex += 1) {
    const event = eventList[eventIndex]
    if (!event || event.type !== 'ledger') continue
    const kind = event.event
    if (kind === 'turn_start') {
      if (current) finalize(current, null)
      current = createState(event)
      current.prompt = cleanText(event.prompt ?? '', current.opts, current.stats)
      continue
    }
    if (!current) {
      // 会话可能从轮中间开始被截取（压缩/回滚）：用现有事件补齐一个隐式轮。
      if (!['model_response', 'tool_call', 'tool_result', 'turn_end', 'subagent_start', 'subagent_end', 'tool_result_archived'].includes(kind)) continue
      current = createState(event, true)
    }
    if (kind === 'subagent_start') {
      if (current.children.length >= MAX_CHILDREN_PER_TURN) continue
      const key = String(event.id ?? event.runId ?? `child-${current.children.length + 1}`)
      if (current.childByKey.has(key)) continue
      const child: any = {
        id: key,
        runId: event.runId ?? null,
        kind: event.kind ?? 'task',
        role: event.role ?? null,
        agent: event.agent ?? event.profile ?? null,
        model: event.model ?? null,
        mode: event.mode ?? null,
        startedAt: event.ts ?? null,
        status: 'running',
        ok: null,
        endReason: null,
        rounds: null,
        usage: null,
        cost: null,
        durationMs: null,
        trace: [],
      }
      current.childByKey.set(key, child)
      current.children.push(child)
      continue
    }
    if (kind === 'subagent_end') {
      const key = String(event.id ?? event.runId ?? `child-${current.children.length + 1}`)
      let child = current.childByKey.get(key)
      if (!child) {
        if (current.children.length >= MAX_CHILDREN_PER_TURN) continue
        child = {
          id: key,
          runId: event.runId ?? null,
          kind: event.kind ?? 'task',
          role: event.role ?? null,
          agent: event.agent ?? event.profile ?? null,
          model: event.model ?? null,
          mode: event.mode ?? null,
          startedAt: null,
          status: 'running',
          ok: null,
          endReason: null,
          rounds: null,
          usage: null,
          cost: null,
          durationMs: null,
          trace: [],
        }
        current.childByKey.set(key, child)
        current.children.push(child)
      }
      child.ok = event.ok === true
      child.status = event.ok === true ? 'ok' : 'failed'
      child.endReason = event.endReason ?? null
      child.rounds = Number.isFinite(Number(event.rounds)) ? Number(event.rounds) : null
      child.verification = event.verification === undefined ? null : sanitizeDatasetValue(event.verification, current.opts, 0, current.stats)
      child.usage = event.usage ? summarizeUsage(event.usage) : null
      child.cost = typeof event.cost === 'number' ? event.cost : null
      child.durationMs = Number.isFinite(Number(event.durationMs)) ? Number(event.durationMs) : null
      child.trace = sanitizeChildTrace(event.trace, current.opts, current.stats)
      if (event.error) child.error = cleanText(event.error, current.opts, current.stats).slice(0, 240)
      continue
    }
    if (kind === 'tool_result_archived') {
      const name = String(event.name ?? 'unknown')
      const queue = current.pendingArchives.get(name) ?? []
      queue.push({
        name,
        chars: Number.isFinite(Number(event.chars)) ? Number(event.chars) : null,
        ref: event.path ? pathBasename(String(event.path)) : null,
      })
      current.pendingArchives.set(name, queue)
      continue
    }
    if (kind === 'model_response') {
      const step = ensureStep(current, event.round)
      step.assistant = cleanText(event.said ?? '', current.opts, current.stats)
      step.stopReason = event.stopReason ?? null
      step.usage = event.usage ? summarizeUsage(event.usage) : null
      step.cost = typeof event.cost === 'number' ? event.cost : null
      continue
    }
    if (kind === 'tool_call') {
      const step = ensureStep(current, event.round)
      const name = String(event.name ?? 'unknown')
      const input = sanitizeDatasetValue(event.input ?? {}, current.opts, 0, current.stats)
      const call = { id: event.id ?? null, name, input, ok: null, blockedBy: null, durationMs: null, resultPreview: '' }
      step.toolCalls.push(call)
      if (event.id) current.pending.set(event.id, call)
      current.tools.add(name)
      if (name === 'Skill' && typeof input?.name === 'string' && input.name) current.skills.add(input.name)
      continue
    }
    if (kind === 'tool_result') {
      let call = event.id ? current.pending.get(event.id) : null
      if (!call) {
        const step = ensureStep(current, event.round)
        call = step.toolCalls.find(item => item.id === event.id) ?? null
      }
      if (!call) continue
      call.ok = event.ok === undefined ? !event.error : event.ok === true
      call.blockedBy = event.blockedBy ?? null
      call.durationMs = Number.isFinite(Number(event.durationMs)) ? Number(event.durationMs) : null
      call.resultPreview = cleanText(event.preview ?? event.error ?? '', current.opts, current.stats)
      // 条件附带结构化结果与四段耗时：旧事件未携带时保持原有对象键集合不变。
      if (event.structuredContent !== undefined) {
        call.structuredContent = sanitizeDatasetValue(event.structuredContent, current.opts, 0, current.stats)
      }
      for (const field of ['wallDurationMs', 'execDurationMs', 'approvalWaitMs', 'hookDurationMs']) {
        if (Number.isFinite(Number(event[field]))) call[field] = Number(event[field])
      }
      // 归档大结果只挂引用 ID / 大小，不把全文塞进 JSONL；评测导出可用 --resolve-artifacts 按句柄回读。
      const archiveQueue = current.pendingArchives.get(call.name) ?? []
      const archived = archiveQueue.shift()
      if (archived?.ref) {
        call.artifactRef = archived.ref
        if (archived.chars !== null) call.artifactChars = archived.chars
      }
      if (event.id) current.pending.delete(event.id)
      continue
    }
    if (kind === 'turn_end') {
      finalize(current, event, eventIndex)
      continue
    }
  }
  if (current) finalize(current, null)
  return records
}

// 汇总统计：评测与报告看这些计数器就够了，不必再扫原始轨迹。
export function isVerifiedOutcome(outcome: any): boolean {
  const gate = outcome?.gate
  return gate === 'verified' || gate === true || gate?.verified === true || outcome?.externalPassed === true || outcome?.grader?.pass === true || outcome?.grader?.passed === true
}

export function datasetStats(records): any {
  const list = Array.isArray(records) ? records : []
  const sessions = new Set()
  const toolCounts = new Map()
  const skillCounts = new Map()
  const counts = { success: 0, failed: 0, other: 0 }
  let turnCompleted = 0
  let verifiedSuccess = 0
  let unverifiedCompleted = 0
  let negativeSignals = 0
  let childrenCount = 0
  let archivedRefs = 0
  let toolCalls = 0
  let blocked = 0
  let redacted = 0
  for (const record of list) {
    sessions.add(record.sessionId)
    redacted += Number(record.redacted ?? 0) || 0
    const status = record.outcome?.status
    if (status === 'completed') {
      counts.success += 1
      turnCompleted += 1
      if (isVerifiedOutcome(record.outcome)) verifiedSuccess += 1
      else unverifiedCompleted += 1
    } else if (status === 'error') counts.failed += 1
    else counts.other += 1
    if (record.humanSignal?.label === 'negative' || record.humanSignal?.label === 'rollback') negativeSignals += 1
    childrenCount += Array.isArray(record.children) ? record.children.length : 0
    for (const skill of record.skills ?? []) skillCounts.set(skill, (skillCounts.get(skill) ?? 0) + 1)
    for (const step of record.steps ?? []) {
      for (const call of step.toolCalls ?? []) {
        toolCalls += 1
        if (call.ok === false || call.blockedBy) blocked += 1
        if (call.artifactRef) archivedRefs += 1
        toolCounts.set(call.name, (toolCounts.get(call.name) ?? 0) + 1)
      }
    }
  }
  const ranked = map => [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  return {
    records: list.length,
    sessions: sessions.size,
    turns: list.length,
    success: counts.success,
    failed: counts.failed,
    other: counts.other,
    turnCompleted,
    verifiedSuccess,
    unverifiedCompleted,
    negativeSignals,
    children: childrenCount,
    archivedRefs,
    toolCalls,
    blocked,
    redacted,
    tools: ranked(toolCounts),
    skills: ranked(skillCounts),
  }
}

// 面向终端的中文摘要，不含任何轨迹正文（可安全贴进 issue / 日报）。
export function renderDatasetSummary(summary: any): string {
  const lines = [`轨迹数据集：${summary.records} 条记录（${summary.sessions} 个会话）`]
  lines.push(`- 完成 ${summary.success} · 失败 ${summary.failed} · 其他 ${summary.other}`)
  lines.push(`- 回合完成 ${summary.turnCompleted ?? summary.success} · 已验证成功 ${summary.verifiedSuccess ?? 0}（仅跑完未验证 ${summary.unverifiedCompleted ?? 0}）`)
  if (summary.children || summary.negativeSignals || summary.archivedRefs) {
    lines.push(`- 子代理记录 ${summary.children ?? 0} 个 · 弱反馈标签 ${summary.negativeSignals ?? 0} 条 · 归档引用 ${summary.archivedRefs ?? 0} 个`)
  }
  lines.push(`- 工具调用 ${summary.toolCalls} 次（被拦截 ${summary.blocked} 次）· 脱敏 ${summary.redacted} 处`)
  const skills = summary.skills?.length ? summary.skills.map(item => `${item.name}（${item.count}）`).join('、') : '（无）'
  lines.push(`- 涉及技能：${skills}`)
  const tools = summary.tools?.length
    ? summary.tools.slice(0, 8).map(item => `${item.name} ${item.count}`).join('、')
    : '（无）'
  lines.push(`- 常用工具：${tools}`)
  return lines.join('\n')
}