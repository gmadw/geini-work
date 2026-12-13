
import { createClient, isContextOverflowError } from './llm.js'
import { loadModelRegistry } from './model-registry.js'
import { entryConfigPatch } from '../core/model-registry.js'
import {
  ADVISOR_DEFAULTS,
  ADVISOR_TIMEOUT_REASON,
  advisorGuidance,
  advisorIdentity,
  advisorIdentityMatches,
  advisorSystemPrompt,
  buildAdvisorPrompt,
  isAdvisorSteer,
  parseAdvisorReport,
  renderAdvisorOutcome,
  renderAdvisorReport,
} from '../core/advisor.js'
import { estimateCost, normalizeUsage, resolvePricing } from '../core/ledger.js'
import { collectAdvisorEvidence, collectDrillDownEvidence } from './advisor-evidence.js'

export { collectAdvisorEvidence, collectDrillDownEvidence }
export { advisorGuidance }

export function createAdvisorTool() {
  return {
    name: 'Advisor',
    readOnly: true,
    description:
      'Consult the configured read-only advisor model at a key decision point. Use for plan review, repeated-failure recovery, or final diff review. '
      + 'Send a bounded question and relevant files; the host independently adds transcript/tool evidence and optional git diff. '
      + 'The advisor has no tools and cannot approve actions or replace tests. It may ask the host for more raw evidence once, and that follow-up round shares this turn\'s call budget. '
      + 'If it times out, is cancelled, or cannot answer, the host returns a neutral note and the turn continues. '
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

function advisorSelectionError(message, code) {
  const error = new Error(message)
  error.code = code
  return error
}

export function resolveAdvisorEntry(config, models, { checkIdentity = true } = {}) {
  const name = String(config.advisorModel ?? '').trim()
  if (!name) {
    throw advisorSelectionError('还没有选择顾问模型：先用 /advisor model <登记名称>，或在 Web 输入区选择', 'ADVISOR_NO_MODEL')
  }
  const entry = models.find(item => item.name === name)
  if (!entry) {
    throw advisorSelectionError(`顾问模型「${name}」不在模型登记表里，请重新选择`, 'ADVISOR_MODEL_NOT_FOUND')
  }
  if (!checkIdentity) return entry
  if (!config.advisorModelKey) {
    throw advisorSelectionError(`顾问模型「${name}」尚未锁定身份，请重新选择`, 'ADVISOR_MODEL_UNPINNED')
  }
  if (!advisorIdentityMatches(config.advisorModelKey, entry)) {
    throw advisorSelectionError(`顾问登记项已变化，请重新选择：${name} 的名称、协议、端点或模型 ID 与已保存身份不一致`, 'ADVISOR_MODEL_CHANGED')
  }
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

function timeoutSignal(parent, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(parent.reason)
  if (parent?.aborted) onAbort()
  else parent?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    const reason = new Error(`顾问咨询超过 ${timeoutMs}ms`)
    reason.name = ADVISOR_TIMEOUT_REASON
    controller.abort(reason)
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

function shortReason(error, max = 200) {
  const firstLine = String(error?.message ?? error ?? '')
    .split(/\r?\n/u)
    .find(line => line.trim())
    ?.trim()
  const text = firstLine || '未知错误'
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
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
    previousAdvice = [],
    onRequest = async () => {},
    onResponse = async () => {},
  } = options
  const startedAt = Date.now()

  async function failureOutcome(outcome, detail, { attempt = 0 } = {}) {
    const rendered = renderAdvisorOutcome(outcome, detail)
    const durationMs = Date.now() - startedAt
    await onResponse({
      ok: false,
      outcome,
      attempt,
      modelName: entry?.name ?? String(config.advisorModel ?? ''),
      model: entry?.model ?? '',
      provider: entry?.provider ?? '',
      error: detail || rendered,
      durationMs,
    })
    return {
      outcome,
      report: null,
      rendered,
      evidence: [],
      omitted: 0,
      omittedMessages: 0,
      modelName: entry?.name ?? String(config.advisorModel ?? ''),
      model: entry?.model ?? '',
      provider: entry?.provider ?? '',
      usage: null,
      cost: null,
      durationMs,
      attempts: attempt,
      unfulfilled: false,
      truncated: false,
      error: detail || null,
    }
  }

  let entry
  try {
    const registry = await loadRegistry()
    entry = resolveAdvisorEntry(config, registry.models)
  } catch (error) {
    // 没选模型是使用错误，交给上层提示；登记项消失是运行期不可用，按 outcome 收尾。
    if (error?.code === 'ADVISOR_NO_MODEL') throw error
    return failureOutcome('model_unavailable', shortReason(error))
  }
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
    const packed = buildAdvisorPrompt(evidence.input, {
      items,
      omittedMessages: evidence.omittedMessages,
      originalUserRequest: evidence.originalUserRequest,
    }, {
      maxChars: config.advisorEvidenceMaxChars,
      previousReport,
      previousAdvice,
    })
    const requestStartedAt = Date.now()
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
      omittedMessages: packed.omittedMessages,
      previousAdvice: packed.adviceIds,
    })
    const bounded = timeoutSignal(signal, timeoutMs)
    try {
      // 取消/插话可能发生在证据收集期间：不要在已中止的信号上再发一次请求。
      if (bounded.signal.aborted) throw bounded.signal.reason ?? new Error('Operation aborted')
      const response = await client.createMessage({
        system: advisorSystemPrompt(),
        messages: [{ role: 'user', content: packed.prompt }],
        tools: [],
        signal: bounded.signal,
      })
      if (bounded.signal.aborted) throw bounded.signal.reason ?? new Error('Operation aborted')
      const raw = (response.content ?? []).filter(block => block.type === 'text').map(block => block.text ?? '').join('\n').trim()
      const report = parseAdvisorReport(raw, packed.evidence, { adviceIds: packed.adviceIds })
      const usage = normalizeUsage(response.usage ?? {})
      const pricing = resolvePricing(resolvedConfig, resolvedConfig.model, process.env)
      const cost = estimateCost(usage, pricing)
      last = {
        report,
        evidence: packed.evidence,
        omitted: packed.omitted,
        omittedMessages: packed.omittedMessages,
        usage,
        cost,
        durationMs: Date.now() - requestStartedAt,
        truncated: response.stop_reason === 'max_tokens',
      }
      await onResponse({
        ok: true,
        outcome: last.truncated ? 'truncated' : 'advice',
        attempt,
        ...last,
        modelName: entry.name,
        model: entry.model,
        provider: entry.provider,
      })
    } catch (error) {
      if (bounded.timedOut()) return failureOutcome('timed_out', `超过 ${timeoutMs}ms`, { attempt })
      if (isAdvisorSteer(bounded.signal.reason) || isAdvisorSteer(signal?.reason)) {
        return failureOutcome('steered', '', { attempt })
      }
      if (signal?.aborted) return failureOutcome('cancelled', '', { attempt })
      if (isContextOverflowError(error)) return failureOutcome('context_overflow', shortReason(error), { attempt })
      return failureOutcome('provider_error', shortReason(error), { attempt })
    } finally {
      bounded.dispose()
    }
    if (!followUp || attempt > 1 || last.truncated || last.report.needMore.length === 0) break
    // 补证排在原证据之前：预算不够时先被截断的应该是顾问已经看过的那部分。
    const drill = await collectDrillDownEvidence({ cwd, messages, requests: last.report.needMore, subagents, evictedMessages, webSearch })
    // 首条任务与最新消息是顾问理解任务的锚点，补证再多也不能把它们挤出预算。
    const anchors = evidence.items.filter(item => item.anchor)
    const rest = evidence.items.filter(item => !item.anchor)
    items = [...anchors, ...drill.items, ...rest]
    previousReport = JSON.stringify(last.report)
  }

  let rendered = renderAdvisorReport(last.report)
  if (last.truncated) rendered += '\n\nwarning: 顾问输出达到模型上限，以上意见可能不完整。'
  if (last.omitted > 0 || last.omittedMessages > 0) {
    const omitted = []
    if (last.omitted > 0) omitted.push(`${last.omitted} 条宿主证据`)
    if (last.omittedMessages > 0) omitted.push(`${last.omittedMessages} 条中间会话消息`)
    rendered += `\n\nwarning: 证据包省略了 ${omitted.join('、')}；首条用户任务和最新消息优先保留，未附证据不能当作已看过或支持结论。`
  }
  if (last.report.needMore.length > 0) {
    rendered += '\n\nwarning: 顾问要求的补证没有再发一轮请求（额度或轮次已用尽），以上裁决建立在未满足的证据上。'
  }
  return {
    outcome: last.truncated ? 'truncated' : 'advice',
    report: last.report,
    rendered,
    evidence: last.evidence,
    omitted: last.omitted,
    omittedMessages: last.omittedMessages,
    modelName: entry.name,
    model: entry.model,
    provider: entry.provider,
    usage: last.usage,
    cost: last.cost,
    durationMs: last.durationMs,
    attempts: attempt,
    unfulfilled: last.report.needMore.length > 0,
    truncated: last.truncated,
  }
}
