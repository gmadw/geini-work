// AI生成
// 模型请求协作者：一次请求的预算流式读取、流中断重试与上下文溢出压缩重试都在这里。
// 记账仍由 send() 在拿到响应后完成；这里只负责把响应与请求前的 token 基线交回去。

import { isContextOverflowError } from '../llm.ts'
import { estimateTokens, messageTokens, messagesTokens, toolResultTokens } from '../compact.ts'
import { usableBudget } from '../../core/budget.ts'
import { preview } from '../../core/ledger.ts'
import { redactOutputSecrets } from '../../core/policy.ts'
import { isTransientStreamError } from '../../core/stream-errors.ts'
import { prepareComputePolicy } from '../../core/compute-policy.ts'
import { normalizeResponseTextToolCalls } from '../../core/text-tool-fallback.ts'

function transportErrorDetail(error) {
  const own = String(error?.message ?? error ?? '').trim()
  const cause = String(error?.cause?.message ?? '').trim()
  return cause && cause !== own ? `${own || cause}（${cause}）` : own || cause || 'unknown error'
}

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
  const compute = prepareComputePolicy(agent)
  if (compute.changed) {
    Object.assign(agent.config, compute.patch)
    await agent.logLedger('compute_policy', { round: rounds, level: compute.level, reason: compute.reason, signals: compute.signals })
  }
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
  let transientAttempts = 0
  // 凭据与 URL token 可能跨多个 SSE delta：在原始未发射文本上保留尾部缓冲，只发射与全文脱敏结果
  // 前缀一致的部分，避免半截密钥先上屏、剩余半截再拼成完整密钥（流式凭据实时脱敏契约）。
  let streamRawTail = ''
  const redactStream = text => redactOutputSecrets(text, agent.toolSecretValues ?? []).text
  const flushStreamTail = force => {
    if (!streamRawTail) return
    const fullRedacted = redactStream(streamRawTail)
    // 普通正文按最近的空白边界即时放行（只留最后一个未闭合词），长 URL/密钥串则最多保留 2048 字符回看窗。
    const floor = Math.max(0, streamRawTail.length - 2048)
    let cut = force ? streamRawTail.length : floor
    if (!force) {
      for (let i = streamRawTail.length - 1; i >= floor; i -= 1) {
        if (/\s/.test(streamRawTail[i])) {
          cut = i + 1
          break
        }
      }
    }
    let out = ''
    while (cut > 0) {
      const candidate = redactStream(streamRawTail.slice(0, cut))
      if (fullRedacted.startsWith(candidate)) {
        out = candidate
        break
      }
      cut = Math.max(0, cut - 256)
    }
    streamRawTail = streamRawTail.slice(cut)
    if (out) agent.rawOutput(out)
  }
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
            if (!streamed) agent.rawOutput('\n')
            streamed = true
            streamRawTail += delta.text
            flushStreamTail(false)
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
      // 传输层断连（undici 的 terminated / fetch failed / socket closed 等）与断流同等处理：
      // 未输出正文时自动重试；已输出正文不重放，并给用户可读的错误，而不是裸的 "terminated"。
      if (isTransientStreamError(error, { signal: agent.signal })) {
        transientAttempts += 1
        const detail = transportErrorDetail(error)
        if (transientAttempts <= 2 && !streamed) {
          await agent.logLedger('model_stream_retry', {
            round: rounds,
            attempt: transientAttempts,
            error: preview(detail, 300),
          })
          agent.print('\n\x1b[33m[model stream interrupted: retrying]\x1b[0m')
          await new Promise(resolve => setTimeout(resolve, 100 * transientAttempts))
          continue
        }
        await agent.logLedger('model_stream_failed', {
          round: rounds,
          attempts: transientAttempts,
          streamed,
          error: preview(detail, 300),
        })
        throw new Error(
          streamed
            ? `模型连接中断：已输出部分内容后流式响应断开（${detail}）。请重试，或检查网络/代理后继续。`
            : `模型连接中断：连续 ${transientAttempts} 次未能完成流式响应（${detail}）。已自动重试 ${transientAttempts - 1} 次，请检查网络或代理后重试。`,
          { cause: error },
        )
      }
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
    } finally {
      flushStreamTail(true)
    }
    agent.throwIfAborted()
    // 第三方网关可能在网络中断时不给 stop_reason / usage；缺失终止原因与显式断流同等处理。
    if (response && !response.budgetBreach && !response.stop_reason) {
      response = { ...response, stop_reason: 'stream_interrupted' }
    }
    // 已吐过正文 delta 再重试会把同一段回答在终端/UI 上重复拼一遍：和上下文溢出同一原则，已输出的不盲目重放。
    if (response?.stop_reason !== 'stream_interrupted' || attempt >= 2 || streamed) break
    agent.print('\n\x1b[33m[model stream interrupted: retrying]\x1b[0m')
  }
  const normalizedResponse = normalizeResponseTextToolCalls(response, { tools: agent.availableTools?.() ?? [], enabled: agent.config?.textToolFallback !== false })
  if (normalizedResponse !== response) {
    const calls = normalizedResponse.content.filter(block => block?.type === 'tool_use')
    await agent.logLedger?.('text_tool_fallback', { count: calls.length, tools: calls.map(call => call.name) })
    response = normalizedResponse
  }
  return { response, streamed, requestMessageTokens, requestToolTokens }
}