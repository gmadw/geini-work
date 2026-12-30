// F005 Agent 工作记忆协作者：压缩网关 + 本轮证据（Phase 1），滚动状态卡 / 请求投影 / 状态卡压缩与持久化（Phase 2）。
// 成块逻辑放这里，agent.ts 只留开关判断与调用点；workingMemoryMode='off' 与 role='router' 返回 null，
// 保证关闭态零开销、零行为变化，且状态卡压缩全程不调用摘要模型。

import { estimateTokens, isUserIntentMessage, messagesTokens } from '../../core/compact.ts'
import { isVerificationCommand } from '../../core/completion-gate.ts'
import { evictionRecord } from '../../core/ledger.ts'
import { lastExitCode } from '../../core/tool-output.ts'
import { questionDepth, resolveWorkingMemory, supportRetryBudget } from '../../core/working-memory.ts'
import { checkSupport as verifySupport, supportCheckReminder } from '../../core/support-verifier.ts'
import {
  applyStateCardEvent,
  buildStateCardView,
  buildWorkingRequestMessages,
  capStateCardFactBuckets,
  clipText,
  createStateCardState,
  renderStateCard,
  selectWorkingTail,
  STATE_ANCHOR_PREFIX,
  STATE_CARD_DEFAULTS,
  trimStateCardView,
} from '../../core/state-card.ts'
import { createRetrievalGateway } from '../retrieval-gateway.ts'
import { loadStateCardState, saveStateCardState, stateCardFilePath } from '../state-card.ts'
import { probeAutoToolCalling } from '../working-memory-probe.ts'

const MAX_TURN_EVIDENCE_ITEMS = 12
const MAX_TURN_EVIDENCE_CHARS = 60_000
const STATE_ANCHOR_CONTENT = `${STATE_ANCHOR_PREFIX} 更早的历史已折叠进状态卡，原文在会话记录里可用 Recall 回取。`

export function createWorkingMemoryRuntime(agent, { artifactsDir = null }: any = {}) {
  const resolved = resolveWorkingMemory(agent?.config)
  // Router 是编排器不是数据消费者；关闭或路由角色一律不建运行时。
  if (!resolved.enabled || !resolved.knobs || agent?.role === 'router') return null
  // 可变浅拷贝：探测完成后原地更新旋钮并保留同一对象引用，闭包与 ctx.workingMemoryKnobs 同步看到新值。
  const knobs = { ...resolved.knobs }
  const dir = artifactsDir ?? agent.artifactsDir ?? null
  // 子代理没有自己的会话（session=null）却共享父会话的 artifactsDir：状态卡只留内存，
  // 否则子代理 onTurnStart 会把父会话的 state-card.json 覆盖成自己的目标。
  const file = agent.session ? stateCardFilePath(dir) : null
  const makeGateway = () => createRetrievalGateway({
    artifactsDir: dir,
    knobs,
    logLedger: (event, data) => agent.logLedger(event, data),
  })
  let gateway = makeGateway()
  let currentTier = resolved.tier
  agent.turnEvidence = []
  if (agent.ctx) agent.ctx.workingMemoryKnobs = knobs

  let state = createStateCardState()
  let supportRetries = 0
  let lastLoggedCardText = ''
  let cardCacheKey = ''
  let cardCacheText = ''
  // 串行化原子写：同一回合连续 noteFact/onTurnStart 触发多次 save 时，落盘顺序与内存状态顺序严格一致。
  let saveChain = Promise.resolve()

  const save = () => {
    if (!file) return Promise.resolve()
    const snapshot = { ...state, facts: state.facts.map(item => ({ ...item })) }
    saveChain = saveChain.then(async () => {
      try {
        await saveStateCardState(file, snapshot)
      } catch (error) {
        // 状态卡是辅助状态，写盘失败不拖垮任务本身；下一轮 onRoundEnd 会用最新快照重写。
        agent.print?.(`\x1b[33m[状态卡保存失败，将在下次状态更新时重试：${error.message}]\x1b[0m`)
      }
    })
    return saveChain
  }

  const buildView = () => buildStateCardView({
    state,
    artifacts: agent.artifactTrace instanceof Map ? [...agent.artifactTrace.values()] : [],
    failures: agent.failureTrace instanceof Map ? [...agent.failureTrace.values()] : [],
    todos: Array.isArray(agent.ctx?.todos) ? agent.ctx.todos : [],
  })

  const renderCard = () => {
    const view = buildView()
    const key = JSON.stringify(view)
    if (key && key === cardCacheKey && cardCacheText) return cardCacheText
    const text = renderStateCard(trimStateCardView(view, { maxTokens: knobs.stateCardTokens }), { maxTokens: knobs.stateCardTokens })
    cardCacheKey = key
    cardCacheText = text
    return text
  }

  const appendFact = (kind, text, round) => {
    const cleanText = String(text ?? '').trim()
    if (!cleanText) return false
    const r = Number.isFinite(Number(round)) ? Number(round) : (Number(agent.round) || 0)
    const next = applyStateCardEvent(state, { type: 'fact', kind: String(kind || 'fact'), text: cleanText, round: r })
    state = { ...next, facts: capStateCardFactBuckets(next.facts, STATE_CARD_DEFAULTS) }
    return true
  }

  // 支撑验证器的证据 = 模型本轮实际看到的工具结果文本（压缩后的最终形态）+ 检查时的状态卡文本。
  // 统一在 onToolResult 记录而不是 compressToolResult：OutputFetch 结果不经网关压缩，但同样是模型拿到的证据。
  const recordEvidence = text => {
    const clean = String(text ?? '')
    if (!clean.trim()) return
    const evidence = Array.isArray(agent.turnEvidence) ? agent.turnEvidence : []
    evidence.push(clean)
    let totalChars = evidence.reduce((sum, item) => sum + item.length, 0)
    while (evidence.length > MAX_TURN_EVIDENCE_ITEMS || (totalChars > MAX_TURN_EVIDENCE_CHARS && evidence.length > 1)) {
      totalChars -= evidence[0].length
      evidence.shift()
    }
    agent.turnEvidence = evidence
  }

  const applyRestoreFallback = () => {
    let changed = false
    if (!state.goal && agent.goal) {
      state = applyStateCardEvent(state, { type: 'goal', text: agent.goal })
      changed = true
    }
    if (!state.userIntent) {
      const list = Array.isArray(agent.messages) ? agent.messages : []
      for (let i = list.length - 1; i >= 0; i--) {
        if (isUserIntentMessage(list[i]) && typeof list[i].content === 'string' && list[i].content.trim()) {
          state = applyStateCardEvent(state, { type: 'user_intent', text: list[i].content })
          changed = true
          break
        }
      }
    }
    return changed
  }

  const compactWithStateCard = async ({ tools, usedInput }: any) => {
    const beforeMessages = Array.isArray(agent.messages) ? agent.messages : []
    const before = messagesTokens(beforeMessages)
    const tail = selectWorkingTail(beforeMessages, { keepRounds: knobs.historyRounds })
    const tailSet = new Set(tail)
    const dropped = beforeMessages.filter(message => !tailSet.has(message))
    // 全部被保留在 tail 内时折叠是空操作：如实返回未压缩，不虚报一次没有收益的压缩。
    if (dropped.length === 0) return { compacted: false, before, usedInput }

    const anchor = { role: 'user', content: STATE_ANCHOR_CONTENT, meta: { kind: 'state_anchor' } }
    agent.messages = [anchor, ...tail]
    agent.evictedMessages.push(...dropped)
    agent.prefillInputTotal = messagesTokens(agent.messages)
    agent.lastInputTotal = 0
    agent.lastInputMessageTokens = agent.prefillInputTotal
    agent.speculativeCompaction = null

    const after = messagesTokens(agent.messages)
    const stateCardTokens = estimateTokens(renderCard())
    const checkpoint = agent.checkpointMeta(tools)
    agent.checkpoint = checkpoint
    agent.print(`\n\x1b[2m[context compacted by state card: ~${before} → ~${after} tokens, ${dropped.length} messages folded]\x1b[0m`)
    await agent.logLedger('compaction', {
      round: agent.round,
      mode: 'state-card',
      before,
      after,
      removed: dropped.length,
      summarized: 0,
      stateCardTokens,
      usedInput,
      messages: agent.messages.length,
      checkpoint,
      evicted: evictionRecord(dropped),
    })
    await agent.session?.append({
      type: 'compact',
      mode: 'state-card',
      before,
      after,
      messages: agent.messages,
      ...checkpoint,
    })
    return { compacted: true, mode: 'state-card', before, after, removed: dropped.length, evicted: dropped }
  }

  const applyResolved = (next) => {
    const prevToolTokens = knobs.toolOutputTokens
    const prevRoundTokens = knobs.roundEvidenceTokens
    for (const key of Object.keys(knobs)) delete knobs[key]
    Object.assign(knobs, next.knobs)
    currentTier = next.tier
    // 网关创建时快照单次/单轮预算，预算变化必须重建实例才会按新预算压缩；同时清状态卡渲染缓存。
    if (knobs.toolOutputTokens !== prevToolTokens || knobs.roundEvidenceTokens !== prevRoundTokens) {
      gateway = makeGateway()
    }
    cardCacheKey = ''
    cardCacheText = ''
  }

  const runtime = {
    enabled: true,
    mode: resolved.mode,
    get tier() { return currentTier },
    knobs,
    get gateway() { return gateway },
    get state() { return state },
    get facts() { return state.facts },
    get supportRetries() { return supportRetries },

    async init() {
      state = await loadStateCardState(file, {
        onWarn: message => agent.print?.(`\x1b[33m[${message}]\x1b[0m`),
      })
      const changed = applyRestoreFallback()
      agent.ctx.noteFact = fact => runtime.noteFact(fact)
      if (resolved.mode === 'auto') {
        const timeoutMs = Number(agent.workingMemoryProbeTimeoutMs) > 0 ? Number(agent.workingMemoryProbeTimeoutMs) : 5000
        const probeOut = await probeAutoToolCalling(agent.config, {
          timeoutMs,
          probeImpl: agent.workingMemoryProbeImpl ?? null,
        })
        if (probeOut) {
          const next = resolveWorkingMemory(agent.config, { toolCalling: probeOut.supported })
          applyResolved(next)
          await agent.logLedger('working_memory_probe', {
            provider: agent.config.provider ?? '',
            baseUrl: agent.config.baseUrl ?? '',
            model: agent.config.model ?? '',
            toolCalling: probeOut.supported,
            reason: probeOut.reason,
            windowTier: next.baseTier,
            tier: next.tier,
            supportVerifier: knobs.supportVerifier,
            actionSet: knobs.actionSet,
            cached: probeOut.cached === true,
          })
        }
      }
      lastLoggedCardText = renderCard()
      if (changed) await save()
      return state
    },

    // 会话恢复在 init 之后完成（CLI/SDK 先 init 再 restoreMessages）时补齐 goal / userIntent，不覆盖已持久化 facts。
    async onRestored() {
      if (applyRestoreFallback()) await save()
    },

    noteFact(fact) {
      if (!fact || typeof fact.text !== 'string' || !fact.text.trim()) return Promise.resolve()
      if (!appendFact(fact.kind ?? 'fact', fact.text, fact.round ?? agent.round)) return Promise.resolve()
      const tokens = estimateTokens(renderCard())
      const round = state.round
      lastLoggedCardText = renderCard()
      return save().then(() => agent.logLedger('state_card_update', { reason: 'fact', round, tokens })).then(() => {})
    },

    async onTurnStart(promptText) {
      runtime.resetTurn()
      supportRetries = 0
      state = applyStateCardEvent(state, { type: 'user_intent', text: promptText })
      if (!state.goal) state = applyStateCardEvent(state, { type: 'goal', text: promptText })
      state = applyStateCardEvent(state, { type: 'round', round: agent.round ?? 0 })
      lastLoggedCardText = renderCard()
      const tokens = estimateTokens(lastLoggedCardText)
      await save()
      await agent.logLedger('state_card_update', { reason: 'user_input', round: agent.round ?? 0, tokens })
    },

    async onToolResult({ name, input, ok, content, round, exitCode }: any = {}) {
      // 证据先记：所有工具（含 OutputFetch / Task / 媒体占位文本）最终回给模型的文本都算本轮已取证据。
      recordEvidence(content)
      if (name !== 'Bash') return
      const command = String(input?.command ?? '').trim()
      if (!command) return
      const code = Number.isInteger(exitCode) ? exitCode : lastExitCode(String(content ?? ''))
      const codeText = code === null || code === undefined ? '?' : String(code)
      const r = Number.isFinite(Number(round)) ? Number(round) : (agent.round ?? 0)
      // 命令与验证事实分开记：验证命令携带退出码供闸门/模型核对，普通命令带 exit；open 失败由 failureTrace 呈现。
      if (isVerificationCommand(command)) {
        appendFact('verification', `验证命令 ${clipText(command, 80)} 退出码 ${codeText}`, r)
      } else {
        appendFact('command', `命令 ${clipText(command, 80)} → exit ${codeText}`, r)
      }
      // 按工具逐次刷盘太频繁：统一由 onRoundEnd 落盘。
    },

    async onRoundEnd({ round }: any = {}) {
      const r = Number.isFinite(Number(round)) ? Number(round) : (agent.round ?? 0)
      state = applyStateCardEvent(state, { type: 'round', round: r })
      const cardText = renderCard()
      await save()
      if (cardText !== lastLoggedCardText) {
        lastLoggedCardText = cardText
        await agent.logLedger('state_card_update', { reason: 'round', round: r, tokens: estimateTokens(cardText) })
      }
    },

    buildView,
    renderCard,

    requestMessages(baseMessages) {
      const list = Array.isArray(baseMessages) ? baseMessages : (agent.messages ?? [])
      const base = buildWorkingRequestMessages(list, { stateCardText: renderCard(), keepRounds: knobs.historyRounds })
      return agent.contextMessage ? [base[0], agent.contextMessage, ...base.slice(1)] : base
    },

    async maybeCompact({ force = false, tools = null }: any = {}) {
      agent.throwIfAborted?.()
      const window = Number(agent.config.maxContextTokens) > 0 ? Number(agent.config.maxContextTokens) : 100_000
      const ratio = Number(agent.config.compactThresholdRatio) > 0 ? Number(agent.config.compactThresholdRatio) : 0.5
      const postRatio = Number(agent.config.postTurnCompactRatio) > 0 ? Number(agent.config.postTurnCompactRatio) : 0.7
      const threshold = Math.floor(window * ratio)
      const toolList = tools ?? agent.availableTools()
      const overhead =
        estimateTokens(agent.system) +
        (agent.contextMessage ? estimateTokens(agent.contextMessage.content) : 0) +
        estimateTokens(JSON.stringify(toolList))
      // 按实际要发给模型的投影请求估算压力，而不是未投影的完整历史——否则 WM 会因看不见的原文反复误触发。
      const projected = overhead + messagesTokens(agent.requestMessages())
      const usedInput = projected
      const before = messagesTokens(agent.messages)
      const lastInput = Number(agent.lastInputTotal) || 0
      const triggered = force || projected > threshold || (lastInput > 0 && lastInput >= Math.floor(window * postRatio))
      if (!triggered) return { compacted: false, before, usedInput }
      return compactWithStateCard({ tools: toolList, usedInput })
    },

    // 第 5 层：完成闸门通过后的确定性支撑核验（不调模型）。
    async checkSupport({ answer, question, round, systemWake = false }: any = {}) {
      const depth = questionDepth(question)
      const emptySummary = { checked: 0, supported: 0, coverage: 1, unsupported: [], sufficient: true }
      if (systemWake || knobs.supportVerifier === 'off') {
        return { action: 'pass', skipped: true, retry: supportRetries, depth, summary: emptySummary }
      }
      const evidence = Array.isArray(agent.turnEvidence)
        ? agent.turnEvidence.filter(item => typeof item === 'string' && item.trim())
        : []
      if (evidence.length === 0) {
        return { action: 'pass', retry: supportRetries, depth, summary: emptySummary }
      }
      const cardText = renderCard()
      const check = verifySupport({
        answer,
        evidence: cardText ? [...evidence, cardText] : evidence,
        strict: knobs.supportVerifier === 'strict',
      })
      const summary = {
        checked: check.checked,
        supported: check.supported,
        coverage: check.coverage,
        unsupported: check.unsupported.slice(0, 8),
        sufficient: check.sufficient,
      }
      const budget = supportRetryBudget(question, knobs)
      if (!check.sufficient) {
        if (supportRetries < budget) {
          supportRetries += 1
          return {
            action: 'retry',
            retry: supportRetries,
            depth,
            reminder: supportCheckReminder(check.unsupported, Math.max(0, budget - supportRetries)),
            summary,
          }
        }
        return { action: 'exhausted', retry: supportRetries, depth, summary }
      }
      return { action: 'pass', retry: supportRetries, depth, summary }
    },

    resetTurn() {
      gateway.resetRound(0)
      agent.turnEvidence = []
    },

    async compressToolResult(text, { name, round }: any = {}) {
      const r = Number.isFinite(Number(round)) ? Number(round) : (agent.round ?? 0)
      const out = await gateway.compress({ name, text, round: r })
      return out.text
    },
  }
  return runtime
}
