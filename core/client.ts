
import { callAnthropic, callAnthropicStream, LlmError } from './providers/anthropic.ts'
import { callChatCompletions, callChatCompletionsStream } from './providers/openai.ts'
import { callResponses, callResponsesStream } from './providers/responses.ts'
import { callDashScope, callDashScopeStream } from './providers/dashscope.ts'
import { callZaiAgent, callZaiAgentStream } from './providers/zai-agent.ts'
import { createMockBackend } from './mock.ts'

export { LlmError }

// 只识别上游明确表示“输入上下文过长”的错误；max_tokens 配置错误或普通 400 不能触发压缩重试。
// 从上游上下文超限报错里提取服务端真实窗口大小（llama.cpp / LM Studio 的 n_ctx 或文字提示）。
export function parseServerContextLimit(errorOrText) {
  let body = ''
  try { body = typeof errorOrText?.body === 'string' ? errorOrText.body : JSON.stringify(errorOrText?.body ?? '') } catch { body = '' }
  const text = String(typeof errorOrText === 'string' ? errorOrText : `${errorOrText?.message ?? ''}\n${body}`).slice(0, 20_000)
  for (const re of [/"n_ctx"\s*:\s*(\d+)/i, /available context size\s*\((\d+)\s*tokens?\)/i, /maximum context length is\s+(\d+)\s+tokens?/i]) {
    const match = re.exec(text)
    const value = match ? Number(match[1]) : 0
    if (Number.isInteger(value) && value > 0) return value
  }
  return null
}

export function isContextOverflowError(error) {
  let body = ''
  if (typeof error?.body === 'string') body = error.body
  else if (error?.body) {
    try {
      body = JSON.stringify(error.body)
    } catch {
      body = ''
    }
  }
  const text = `${error?.message ?? ''}\n${body}`
  return /context_length_exceeded|context[ _-]?(?:window|length).{0,60}(?:exceed|too long|full|limit)|maximum context|prompt (?:is )?too long|input (?:is )?too long|too many tokens|reduce (?:the )?(?:length|context)|request too large|exceeds?.{0,50}token|token.{0,40}(?:limit|maximum).{0,30}exceed|上下文.{0,20}(?:过长|超出|超过|长度限制)|输入.{0,20}(?:过长|超出|超过)/i.test(text)
}

export function createClient(config, { scenario }: any = {}) {
  const mock = Boolean(config.mock)
  const mockBackend = mock ? createMockBackend(scenario) : null
  const provider = ['openai', 'responses', 'dashscope', 'zai-agent'].includes(config.provider)
    ? config.provider
    : 'anthropic'

  return {
    mock,
    provider,
    setScenario: nextScenario => mockBackend?.setScenario(nextScenario),
    async createMessage({ system, messages, tools, signal }: any) {
      if (mock) return mockBackend.call(config)
      if (provider === 'openai') return callChatCompletions(config, { system, messages, tools }, { signal })
      if (provider === 'responses') return callResponses(config, { system, messages, tools }, { signal })
      if (provider === 'dashscope') return callDashScope(config, { system, messages, tools }, { signal })
      if (provider === 'zai-agent') return callZaiAgent(config, { system, messages, tools }, { signal })
      return callAnthropic(config, { system, messages, tools }, signal)
    },
    async createMessageStream({ system, messages, tools, onDelta, signal }: any) {
      if (mock) return mockBackend.callStream(config, onDelta)
      if (provider === 'openai') return callChatCompletionsStream(config, { system, messages, tools }, onDelta, { signal })
      if (provider === 'responses') return callResponsesStream(config, { system, messages, tools }, onDelta, { signal })
      if (provider === 'dashscope') return callDashScopeStream(config, { system, messages, tools }, onDelta, { signal })
      if (provider === 'zai-agent') return callZaiAgentStream(config, { system, messages, tools }, onDelta, { signal })
      return callAnthropicStream(config, { system, messages, tools }, onDelta, signal)
    },
  }
}
