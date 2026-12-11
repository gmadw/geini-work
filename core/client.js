
import { callAnthropic, callAnthropicStream, LlmError } from './providers/anthropic.js'
import { callChatCompletions, callChatCompletionsStream } from './providers/openai.js'
import { callResponses, callResponsesStream } from './providers/responses.js'
import { callDashScope, callDashScopeStream } from './providers/dashscope.js'
import { callZaiAgent, callZaiAgentStream } from './providers/zai-agent.js'
import { createMockBackend } from './mock.js'

export { LlmError }

// 只识别上游明确表示“输入上下文过长”的错误；max_tokens 配置错误或普通 400 不能触发压缩重试。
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

export function createClient(config, { scenario } = {}) {
  const mock = Boolean(config.mock)
  const mockBackend = mock ? createMockBackend(scenario) : null
  const provider = ['openai', 'responses', 'dashscope', 'zai-agent'].includes(config.provider)
    ? config.provider
    : 'anthropic'

  return {
    mock,
    provider,
    setScenario: nextScenario => mockBackend?.setScenario(nextScenario),
    async createMessage({ system, messages, tools, signal }) {
      if (mock) return mockBackend.call(config)
      if (provider === 'openai') return callChatCompletions(config, { system, messages, tools }, { signal })
      if (provider === 'responses') return callResponses(config, { system, messages, tools }, { signal })
      if (provider === 'dashscope') return callDashScope(config, { system, messages, tools }, { signal })
      if (provider === 'zai-agent') return callZaiAgent(config, { system, messages, tools }, { signal })
      return callAnthropic(config, { system, messages, tools }, signal)
    },
    async createMessageStream({ system, messages, tools, onDelta, signal }) {
      if (mock) return mockBackend.callStream(config, onDelta)
      if (provider === 'openai') return callChatCompletionsStream(config, { system, messages, tools }, onDelta, { signal })
      if (provider === 'responses') return callResponsesStream(config, { system, messages, tools }, onDelta, { signal })
      if (provider === 'dashscope') return callDashScopeStream(config, { system, messages, tools }, onDelta, { signal })
      if (provider === 'zai-agent') return callZaiAgentStream(config, { system, messages, tools }, onDelta, { signal })
      return callAnthropicStream(config, { system, messages, tools }, onDelta, signal)
    },
  }
}
