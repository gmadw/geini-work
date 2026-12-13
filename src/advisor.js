
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { createClient } from './llm.js'
import { loadModelRegistry } from './model-registry.js'
import { resolveInside } from './path-guard.js'
import { entryConfigPatch } from '../core/model-registry.js'
import { gitArgs } from './git-args.js'
import {
  ADVISOR_DEFAULTS,
  advisorSystemPrompt,
  buildAdvisorPrompt,
  normalizeAdvisorInput,
  parseAdvisorReport,
  renderAdvisorReport,
} from '../core/advisor.js'
import { estimateCost, normalizeUsage, resolvePricing } from '../core/ledger.js'

const execFileAsync = promisify(execFile)
const MAX_FILE_CHARS = 16_000
const MAX_DIFF_CHARS = 16_000
const MAX_WEB_CHARS = 8_000

export function createAdvisorTool() {
  return {
    name: 'Advisor',
    readOnly: true,
    description:
      'Consult the configured read-only advisor model at a key decision point. Use for plan review, repeated-failure recovery, or final diff review. '
      + 'Send a bounded question and relevant files; the host independently adds transcript/tool evidence and optional git diff. '
      + 'The advisor has no tools and cannot approve actions or replace tests. It may ask the host for more raw evidence once, and that follow-up round shares this turn\'s call budget. '
      + 'Do not call for simple tasks or repeatedly.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'the specific decision or risk to review' },
        phase: { type: 'string', enum: ['plan', 'recover', 'review'] },
        objective: { type: 'string', description: 'user goal; defaults to the latest user request' },
        acceptance: { type: 'string', description: 'verifiable completion conditions' },
        constraints: { type: 'array', items: { type: 'string' } },
        files: { type: 'array', items: { type: 'string' }, description: 'up to 8 workspace files worth reading' },
        workerClaims: { type: 'array', items: { type: 'string' }, description: 'executor claims, clearly marked as unverified' },
        includeDiff: { type: 'boolean', description: 'include host-generated git diff; defaults true for review' },
      },
      required: ['question'],
    },
    run: async (input, ctx) => {
      if (typeof ctx.consultAdvisor !== 'function') throw new Error('当前会话没有启用顾问协作')
      const result = await ctx.consultAdvisor(input)
      return result.rendered
    },
  }
}

export function resolveAdvisorEntry(config, models) {
  const name = String(config.advisorModel ?? '').trim()
  if (!name) throw new Error('还没有选择顾问模型：先用 /advisor model <登记名称>，或在 Web 输入区选择')
  const entry = models.find(item => item.name === name)
  if (!entry) throw new Error(`顾问模型「${name}」不在模型登记表里，请重新选择`)
  return entry
}

export function advisorConfig(config, entry) {
  const patch = entryConfigPatch(entry)
  const pricing = entry.pricing
    ? { ...(config.pricing ?? {}), [entry.model]: entry.pricing }
    : config.pricing
  return {
    ...config,
    ...patch,
    maxTokens: Math.min(entry.maxTokens ?? ADVISOR_DEFAULTS.maxTokens, ADVISOR_DEFAULTS.maxTokens),
    maxContextTokens: entry.maxContextTokens ?? config.maxContextTokens,
    pricing,
    // mock 是整机离线模式：测试与离线演示不能因为开了顾问就访问网络。
    mock: config.mock === true,
  }
}

function blockText(block) {
  if (block.type === 'text') return String(block.text ?? '')
  if (block.type === 'tool_use') return `[tool_use ${block.name} id=${block.id}]\n${JSON.stringify(block.input ?? {})}`
  if (block.type === 'tool_result') return `[tool_result id=${block.tool_use_id} error=${Boolean(block.is_error)}]\n${String(block.content ?? '')}`
  return ''
}

function transcriptEvidence(messages) {
  const items = []
  const start = Math.max(0, messages.length - 12)
  for (let index = start; index < messages.length; index += 1) {
    const message = messages[index]
    const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
    const value = blocks.map(blockText).filter(Boolean).join('\n').trim()
    if (!value) continue
    items.push({ source: message.role === 'user' ? 'transcript_user' : 'transcript_assistant', ref: `message:${index + 1}`, text: value.slice(0, 6000) })
  }
  return items
}

function subagentSummaryEvidence(subagents = []) {
  return subagents.map(item => ({
    source: 'subagent_summary',
    ref: `subagent:${item.id}`,
    text: [
      `子代理 ${item.kind ?? 'task'} ${item.id}`,
      `状态：${item.endReason ?? (item.ok ? 'completed' : 'error')}；轮次：${item.rounds ?? '未知'}`,
      `用量：${item.usage?.total ?? '未知'} tokens；费用：${item.cost?.total ?? '未知'}`,
      `工具轨迹：${item.trace?.length ?? 0} 条；需要原始调用时请用 needMore { kind: 'subagent', id: '${item.id}' }。`,
    ].join('\n'),
  }))
}

function subagentTraceEvidence(subagents = [], id) {
  const item = subagents.find(candidate => String(candidate?.id ?? '') === String(id))
  if (!item) return null
  const lines = (item.trace ?? []).map(entry =>
    `round ${entry.round ?? '-'} ${entry.name ?? ''} ${entry.arg ?? ''} → ${entry.ok === false ? 'error' : entry.ok === true ? 'ok' : 'pending'}`
      + (entry.preview ? `\n${entry.preview}` : ''),
  )
  return {
    source: 'subagent_trace',
    ref: `subagent:${item.id}`,
    text: `子代理 ${item.kind ?? 'task'} ${item.id} 的工具轨迹：\n${lines.join('\n') || '（没有工具调用）'}`,
  }
}

function evictedSummaryEvidence(messages = []) {
  return messages.map((message, index) => ({
    source: 'evicted_summary',
    ref: `evicted:${index + 1}`,
    text: blockText({ type: 'text', text: typeof message.content === 'string' ? message.content : '' }).slice(0, 600)
      || (message.content ?? []).map(blockText).filter(Boolean).join('\n').slice(0, 600),
  }))
}

function evictedMessageEvidence(messages = [], id) {
  const message = messages[id - 1]
  if (!message) return null
  const text = typeof message.content === 'string'
    ? message.content
    : (message.content ?? []).map(blockText).filter(Boolean).join('\n')
  return { source: 'evicted_message', ref: `evicted:${id}`, text }
}

// 下钻取的是原文而不是摘要，所以这里不再截断：截断统一由 buildAdvisorPrompt 的字符预算负责。
function messageEvidence(messages, id) {
  const message = messages[id - 1]
  if (!message) return null
  const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
  const value = blocks.map(blockText).filter(Boolean).join('\n').trim()
  if (!value) return null
  return { source: message.role === 'user' ? 'transcript_user' : 'transcript_assistant', ref: `message:${id}`, text: value }
}

async function fileEvidence(cwd, files) {
  const items = []
  // Windows 的 cwd 可能是 8.3 短名，而 resolveInside 返回真实长路径；引用必须基于同一真实根目录。
  const realCwd = await realpath(cwd).catch(() => path.resolve(cwd))
  for (const name of files) {
    const resolved = await resolveInside(cwd, name)
    const body = await readFile(resolved, 'utf8')
    const clipped = body.slice(0, MAX_FILE_CHARS)
    const lines = clipped.split('\n')
    const numbered = lines.map((line, index) => `${index + 1}\t${line}`).join('\n')
    items.push({
      source: 'file',
      ref: `${path.relative(realCwd, resolved).split(path.sep).join('/')}:1-${lines.length}`,
      text: numbered + (body.length > clipped.length ? `\n[... ${body.length - clipped.length} more chars not read ...]` : ''),
    })
  }
  return items
}

async function diffEvidence(cwd) {
  try {
    const { stdout } = await execFileAsync('git', gitArgs(cwd, ['diff', '--no-ext-diff', '--unified=3', '--']), {
      cwd,
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
    })
    if (!stdout.trim()) return []
    return [{ source: 'git_diff', ref: 'git diff --no-ext-diff --unified=3 --', text: stdout.slice(0, MAX_DIFF_CHARS) }]
  } catch (error) {
    return [{ source: 'git_diff_unavailable', ref: 'git diff', text: `Unable to collect git diff: ${error.message}` }]
  }
}

export async function collectAdvisorEvidence({ cwd, messages, input, subagents = [], evictedMessages = [] }) {
  const latestUser = [...messages].reverse().find(message => message.role === 'user' && typeof message.content === 'string')
  const normalized = normalizeAdvisorInput({ ...input, objective: input.objective || latestUser?.content || '' })
  const collected = [
    ...transcriptEvidence(messages),
    ...subagentSummaryEvidence(subagents),
    ...evictedSummaryEvidence(evictedMessages),
    ...await fileEvidence(cwd, normalized.files),
    ...(normalized.includeDiff ? await diffEvidence(cwd) : []),
  ]
  return {
    input: normalized,
    items: collected.map((item, index) => ({ ...item, id: `E${index + 1}` })),
  }
}

function refusedItem(request, reason) {
  const target = request.kind === 'message'
    ? `message:${request.id}`
    : request.kind === 'file'
      ? request.path
      : request.kind === 'subagent'
        ? `subagent:${request.id}`
        : request.kind === 'evicted'
          ? `evicted:${request.id}`
          : request.kind === 'web'
            ? `web:${request.query}`
            : 'git diff'
  return { source: 'drill_down_refused', ref: target, text: `宿主没能补上这份证据：${reason}` }
}

// 顾问点名要什么就取什么。取不到也要如实告诉它：静默少给一份，顾问会以为已经看过了。
async function resolveDrillDown(cwd, messages, request, subagents = [], evictedMessages = [], webSearch = null) {
  if (request.kind === 'web') {
    if (typeof webSearch !== 'function') return refusedItem(request, '当前会话没有宿主联网通道')
    try {
      const body = String(await webSearch(request.query) ?? '').trim()
      if (!body) return refusedItem(request, '联网检索没有返回内容')
      return {
        source: 'web',
        ref: `web:${request.query}`,
        text: body.slice(0, MAX_WEB_CHARS) + (body.length > MAX_WEB_CHARS
          ? `\n[... ${body.length - MAX_WEB_CHARS} more chars not read ...]`
          : ''),
      }
    } catch (error) {
      return refusedItem(request, error.message)
    }
  }
  if (request.kind === 'evicted') {
    return evictedMessageEvidence(evictedMessages, request.id) ?? refusedItem(request, `没有找到 evicted:${request.id} 的原文`)
  }
  if (request.kind === 'subagent') {
    return subagentTraceEvidence(subagents, request.id) ?? refusedItem(request, `没有找到子代理 ${request.id} 的工具轨迹`)
  }
  if (request.kind === 'message') {
    return messageEvidence(messages, request.id) ?? refusedItem(request, `会话里没有 ${request.id} 号消息`)
  }
  if (request.kind === 'file') {
    try {
      const [item] = await fileEvidence(cwd, [request.path])
      return item
    } catch (error) {
      return refusedItem(request, error.message)
    }
  }
  const [item] = await diffEvidence(cwd)
  return item ?? refusedItem(request, '工作区没有未提交的改动（git diff 为空）')
}

export async function collectDrillDownEvidence({ cwd, messages = [], requests = [], subagents = [], evictedMessages = [], webSearch = null }) {
  const items = []
  for (const request of requests) {
    items.push(await resolveDrillDown(cwd, messages, request, subagents, evictedMessages, webSearch))
  }
  return { items: items.map((item, index) => ({ ...item, id: `D${index + 1}` })) }
}

function timeoutSignal(parent, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(parent.reason)
  if (parent?.aborted) onAbort()
  else parent?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('advisor timeout'))
  }, timeoutMs)
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onAbort)
    },
  }
}

export async function runAdvisor(options) {
  const {
    config,
    cwd,
    messages = [],
    subagents = [],
    evictedMessages = [],
    signal,
    loadRegistry = loadModelRegistry,
    clientFactory = createClient,
    // 顾问自己没有工具；web 补证由宿主调用自己的联网工具后再编号注入。
    webSearch = null,
    followUp = false,
    onRequest = async () => {},
    onResponse = async () => {},
  } = options
  const registry = await loadRegistry()
  const entry = resolveAdvisorEntry(config, registry.models)
  const resolvedConfig = advisorConfig(config, entry)
  const timeoutMs = Number(config.advisorTimeoutMs) || ADVISOR_DEFAULTS.timeoutMs
  const evidence = await collectAdvisorEvidence({ cwd, messages, input: options.input, subagents, evictedMessages })
  const client = clientFactory(resolvedConfig)

  let items = evidence.items
  let previousReport = ''
  let attempt = 0
  let last = null
  for (;;) {
    attempt += 1
    const packed = buildAdvisorPrompt(evidence.input, { items }, {
      maxChars: config.advisorEvidenceMaxChars,
      previousReport,
    })
    const startedAt = Date.now()
    await onRequest({
      attempt,
      modelName: entry.name,
      model: entry.model,
      provider: entry.provider,
      baseUrl: entry.baseUrl,
      phase: evidence.input.phase,
      question: evidence.input.question,
      promptChars: packed.prompt.length,
      evidence: packed.evidence,
      omitted: packed.omitted,
    })
    const bounded = timeoutSignal(signal, timeoutMs)
    try {
      const response = await client.createMessage({
        system: advisorSystemPrompt(),
        messages: [{ role: 'user', content: packed.prompt }],
        tools: [],
        signal: bounded.signal,
      })
      if (bounded.signal.aborted) throw bounded.signal.reason ?? new Error('Operation aborted')
      const raw = (response.content ?? []).filter(block => block.type === 'text').map(block => block.text ?? '').join('\n').trim()
      const report = parseAdvisorReport(raw, packed.evidence)
      const usage = normalizeUsage(response.usage ?? {})
      const pricing = resolvePricing(resolvedConfig, resolvedConfig.model, process.env)
      const cost = estimateCost(usage, pricing)
      last = { report, evidence: packed.evidence, omitted: packed.omitted, usage, cost, durationMs: Date.now() - startedAt }
      await onResponse({ ok: true, attempt, ...last, modelName: entry.name, model: entry.model, provider: entry.provider })
    } catch (error) {
      const failure = bounded.timedOut() ? new Error(`顾问咨询超过 ${timeoutMs}ms，已中止`) : error
      await onResponse({ ok: false, attempt, modelName: entry.name, model: entry.model, error: failure.message, durationMs: Date.now() - startedAt })
      throw failure
    } finally {
      bounded.dispose()
    }
    if (!followUp || attempt > 1 || last.report.needMore.length === 0) break
    // 补证排在原证据之前：预算不够时先被截断的应该是顾问已经看过的那部分。
    const drill = await collectDrillDownEvidence({ cwd, messages, requests: last.report.needMore, subagents, evictedMessages, webSearch })
    items = [...drill.items, ...evidence.items]
    previousReport = JSON.stringify(last.report)
  }

  let rendered = renderAdvisorReport(last.report)
  if (last.report.needMore.length > 0) {
    rendered += '\n\nwarning: 顾问要求的补证没有再发一轮请求（额度或轮次已用尽），以上裁决建立在未满足的证据上。'
  }
  return {
    report: last.report,
    rendered,
    evidence: last.evidence,
    omitted: last.omitted,
    modelName: entry.name,
    model: entry.model,
    provider: entry.provider,
    usage: last.usage,
    cost: last.cost,
    durationMs: last.durationMs,
    attempts: attempt,
    unfulfilled: last.report.needMore.length > 0,
  }
}
