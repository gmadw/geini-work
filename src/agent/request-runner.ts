// 模型请求协作者：一次请求的预算流式读取、流中断重试与上下文溢出压缩重试都在这里。
// 记账仍由 send() 在拿到响应后完成；这里只负责把响应与请求前的 token 基线交回去。

import { isContextOverflowError } from '../llm.ts'
import { estimateTokens, messageTokens, messagesTokens, toolResultTokens } from '../compact.ts'
import { usableBudget } from '../../core/budget.ts'
import { preview } from '../../core/ledger.ts'
import { redactToolSecrets } from '../../core/tool-output.ts'

// 每次模型请求使用独立的 AbortController：预算超时不能污染父会话的取消信号，
// 否则执行预算一撞墙，连最后的收尾请求也会被一起取消。
export async function createBoundedStream(client, request, parentSignal, timeoutMs, timeoutError) {
  if (!(timeoutMs > 0)) return client.createMessageStream({ ...request, signal: parentSignal })
  const controller = new AbortController()
  const error = timeoutError()
  let timedOut = false
  const onAbort = () => controller.abort(parentSignal?.reason)
  if (parentSignal?.aborted) onAbort()
  else parentSignal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(error)
  }, timeoutMs)
  try {
    return await client.createMessageStream({
      ...request,
      signal: controller.signal,
      onDelta: delta => {
        if (!controller.signal.aborted) request.onDelta?.(delta)
      },
    })
  } catch (cause) {
    if (timedOut) throw error
    throw cause
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onAbort)
  }
}

export async function runModelRequest(agent, { tools, rounds, roundWindow, windowRounds, turnStarted }) {
  let streamed = false
  // 这一请求真正发出去的消息估算：响应里的 usage 回来时，用它标记“真实 input 对应的消息基线”。
  // 三项都在这里量一次：下面 attempt 循环只在压缩改写 messages 后才需要重算。
  const contextMessageTokens = agent.contextMessage ? messageTokens(agent.contextMessage) : 0
  let requestMessageTokens = messagesTokens(agent.requestMessages())
  // 本次请求里工具结果占多少 token：状态栏悬停拆分要用，先量一次再发请求。
  let requestToolTokens = toolResultTokens(agent.messages)
  await agent.logLedger('model_request', {
    round: rounds,
    roundWindow,
    windowRound: windowRounds,
    model: agent.config.model,
    provider: agent.config.provider ?? null,
    messages: agent.messages.length,
    messageTokens: Math.max(0, requestMessageTokens - contextMessageTokens),
    toolResultTokens: requestToolTokens,
    systemTokens: estimateTokens(agent.system),
    contextTokens: agent.contextMessage ? estimateTokens(agent.contextMessage.content) : 0,
    toolCount: tools.length,
    tools: tools.map(tool => tool.name),
    maxContextTokens: agent.config.maxContextTokens ?? null,
  })
  let response
  let contextRetryUsed = false
  const timeLimit = Number(agent.config?.turnTimeBudgetMs) > 0
    ? usableBudget(Number(agent.config.turnTimeBudgetMs), agent.config?.wrapUpReserve)
    : 0
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await createBoundedStream(agent.client, {
        system: agent.system,
        messages: agent.requestMessages(),
        tools,
        onDelta: delta => {
          if (agent.signal.aborted) return
          if (delta.type === 'text' && delta.text) {
            // 流式增量先过凭据脱敏再落终端：持久化文本随后还会走完整的输出护栏，
            // 但已经打到屏幕上的密钥收不回来，所以这里至少把单块内的凭据先抹掉。
            const safe = redactToolSecrets(delta.text, agent.toolSecretValues ?? [])
            if (!streamed) agent.rawOutput('\n')
            agent.rawOutput(safe)
            streamed = true
          }
        },
      }, agent.signal, timeLimit > 0 ? Math.max(1, timeLimit - (Date.now() - turnStarted)) : 0, () => {
        const error: any = new Error(`模型请求超过本轮墙钟预算 ${timeLimit}ms`)
        error.name = 'TurnTimeBudgetError'
        error.breach = { wall: 'time', limit: timeLimit, used: Date.now() - turnStarted, unit: 'ms' }
        return error
      })
    } catch (error) {
      if (error?.name === 'TurnTimeBudgetError' && error?.breach) {
        response = { budgetBreach: error.breach }
        break
      }
      // 显式配额耗尽：记下恢复时间，别让下一次启动（或下一个 cron 任务）再白撞一次。
      await agent.turnGates.noteUsageLimit(error)
      // 上游拒绝超长请求时，滚动摘要旧消息并在同一轮重试；已输出正文则不盲目重放。
      if (contextRetryUsed || streamed || !isContextOverflowError(error)) throw error
      contextRetryUsed = true
      const compacted = await agent.maybeCompact({ force: true, tools })
      await agent.logLedger('context_overflow', {
        round: rounds,
        compacted: compacted.compacted,
        error: preview(error?.message ?? String(error), 600),
      })
      if (!compacted.compacted) {
        throw new Error('Model context is full and no older messages can be compacted', { cause: error })
      }
      // 上下文溢出后 maybeCompact 改写了 messages：重试前必须重算基线，否则真实 usage 会对到旧数组。
      requestMessageTokens = messagesTokens(agent.requestMessages())
      requestToolTokens = toolResultTokens(agent.messages)
      agent.print('\n\x1b[33m[model context full: older messages compacted; retrying]\x1b[0m')
      attempt = -1
      continue
    }
    agent.throwIfAborted()
    // 第三方网关可能在网络中断时不给 stop_reason / usage；缺失终止原因与显式断流同等处理。
    if (response && !response.budgetBreach && !response.stop_reason) {
      response = { ...response, stop_reason: 'stream_interrupted' }
    }
    if (response?.stop_reason !== 'stream_interrupted' || attempt >= 2) break
    agent.print('\n\x1b[33m[model stream interrupted: retrying]\x1b[0m')
  }
  return { response, streamed, requestMessageTokens, requestToolTokens }
}