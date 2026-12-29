
import { apiUrl, providerHeaders } from '../api-url.ts'
import { sseMessages } from '../sse.ts'
import { isTransientStreamError } from '../stream-errors.ts'
import { anthropicThinkingFields } from '../thinking.ts'
import { parseToolArguments } from './tool-args.ts'

const DEFAULT_MAX_TOKENS = 8192

export class LlmError extends Error {
  declare status: any
  declare body: any
  constructor(message, { status, body }: any = {}) {
    super(message)
    this.name = 'LlmError'
    this.status = status
    this.body = body
  }
}

function toApiMessage(message) {
  if (Array.isArray(message.content)) {
    if (message.content.some(block => block?.type === 'audio')) {
      throw new LlmError('当前 Anthropic Messages 协议不支持音频输入；请切换到支持音频输入的 OpenAI Chat/Responses 模型。')
    }
    if (message.content.some(block => block?.type === 'media')) {
      throw new LlmError('多媒体附件尚未转换为模型输入；请通过 geini 的 CLI 或 Web 附件入口发送。')
    }
  }
  return { role: message.role, content: message.content }
}

// 会话档案（meta.kind === 'recall'）是"接着说"的前置上下文，不是独立的一轮发言。
// Anthropic 要求 user/assistant 交替，所以把它并入紧随其后的那条 user 消息：
// 只改请求体，agent 的 this.messages 里两条记录保持原样。
function asBlocks(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return Array.isArray(content) ? content : []
}

function mergedContent(left, right) {
  if (typeof left === 'string' && typeof right === 'string') return `${left}\n\n${right}`
  return [...asBlocks(left), ...asBlocks(right)]
}

export function apiMessages(messages) {
  const out = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    const next = messages[index + 1]
    if (message.meta?.kind === 'recall' && next?.role === 'user' && next.meta?.kind !== 'recall') {
      out.push({ role: 'user', content: mergedContent(message.content, next.content) })
      index += 1
      continue
    }
    out.push(toApiMessage(message))
  }
  return out
}

// 显式 prompt caching：断点最多 4 个，这里用 3 个（system / tools / 最后一条消息）。
// 不打断点时 Anthropic 只会做隐式缓存，命中率和可缓存前缀都不可控。
const CACHE_CONTROL = { type: 'ephemeral' }
const CACHEABLE_BLOCKS = new Set(['text', 'tool_result'])

// 只有官方端点保证认 cache_control；代理网关默认不发，避免直接 400。
// promptCaching: 'auto'（默认，仅官方域名）| 'on' | 'off'。
export function shouldCachePrompt(config: any = {}) {
  const mode = config.promptCaching ?? 'auto'
  if (mode === 'on') return true
  if (mode === 'off') return false
  const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : ''
  if (!baseUrl) return true
  try {
    return new URL(baseUrl).hostname.endsWith('anthropic.com')
  } catch {
    // baseUrl 不合法时按不开处理：让请求照旧发出，错误交给上游去报。
    return false
  }
}

function cachedSystem(system) {
  if (!system) return system
  if (typeof system === 'string') return [{ type: 'text', text: system, cache_control: CACHE_CONTROL }]
  if (!Array.isArray(system) || system.length === 0) return system
  const last = system[system.length - 1]
  if (last?.type !== 'text') return system
  return [...system.slice(0, -1), { ...last, cache_control: CACHE_CONTROL }]
}

function cachedTools(tools) {
  const list = tools.map(tool => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
  }))
  if (!list.length) return list
  list[list.length - 1] = { ...list[list.length - 1], cache_control: CACHE_CONTROL }
  return list
}

// 只标记最后一条消息：前缀每轮增长，断点跟着尾部走才能逐轮续上缓存。
// 不改原对象：agent 的 this.messages 会一直持有这些消息。
function cachedMessages(messages) {
  const out = apiMessages(messages)
  const last = out[out.length - 1]
  if (!last) return out
  if (typeof last.content === 'string') {
    if (!last.content) return out
    out[out.length - 1] = {
      ...last,
      content: [{ type: 'text', text: last.content, cache_control: CACHE_CONTROL }],
    }
    return out
  }
  if (!Array.isArray(last.content) || last.content.length === 0) return out
  const tail = last.content[last.content.length - 1]
  if (!CACHEABLE_BLOCKS.has(tail?.type)) return out
  const content = [...last.content]
  content[content.length - 1] = { ...tail, cache_control: CACHE_CONTROL }
  out[out.length - 1] = { ...last, content }
  return out
}

// 纯函数：拼请求体，不发网络。导出给测试断言断点与"不改原对象"。
export function buildAnthropicBody(config: any, { system, messages, tools }, stream) {
  const caching = shouldCachePrompt(config)
  const body = {
    model: config.model,
    max_tokens: config.maxTokens ?? DEFAULT_MAX_TOKENS,
    system: caching ? cachedSystem(system) : system,
    stream,
    tools: caching
      ? cachedTools(tools)
      : tools.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.input_schema,
      })),
    messages: caching ? cachedMessages(messages) : apiMessages(messages),
  }
  // Claude 4.7+ 走 adaptive + output_config.effort；旧版/未知端点沿用 budget_tokens。
  Object.assign(body, anthropicThinkingFields(config))
  return JSON.stringify(body)
}

function requestHeaders(config: any) {
  return {
    'content-type': 'application/json',
    'x-api-key': config.apiKey,
    'anthropic-version': '2023-06-01',
    ...providerHeaders(config),
  }
}

function requireKey(config: any) {
  if (!config.apiKey) {
    throw new LlmError(
      'No API key. Set ANTHROPIC_API_KEY, or run `geini --mock` for the offline backend.',
    )
  }
}

// 网关对 cache_control 的拒绝要能自动降级：断点是优化不是功能，不认它的端点去掉断点重试一次，
// 可用性优先。400/422 是"请求被拒、无副作用"，重试安全；超时 / 限流 / 认证错误不重试。
// 只有重试成功才记住：那说明 400 就是断点引起的，该 config 之后不再重发断点，退回隐式前缀缓存。
const cacheControlRejected = new WeakSet()

async function sendMessages(config: any, { payload, stream, headers, signal }) {
  const caching = shouldCachePrompt(config) && !cacheControlRejected.has(config)
  const body = withCache =>
    buildAnthropicBody(withCache ? config : { ...config, promptCaching: 'off' }, payload, stream)
  const url = apiUrl(config.baseUrl, '/v1/messages')
  const response = await fetch(url, { method: 'POST', headers, body: body(caching), signal })
  if (response.ok || !caching || (response.status !== 400 && response.status !== 422)) return response
  await response.text() // 错误体必须消费掉，连接才可复用
  const retry = await fetch(url, { method: 'POST', headers, body: body(false), signal })
  if (retry.ok) cacheControlRejected.add(config)
  return retry
}

export async function callAnthropic(config: any, payload, signal = undefined) {
  requireKey(config)
  const response = await sendMessages(config, { payload, stream: false, headers: requestHeaders(config), signal })
  if (!response.ok) {
    const text = await response.text()
    throw new LlmError(`Anthropic API ${response.status}: ${text.slice(0, 500)}`, {
      status: response.status,
      body: text,
    })
  }
  return normalizeAnthropicToolUseInputs(await response.json())
}

// 与流式 assembler 对齐：非流式 JSON（或流式无 body 回退 JSON）不能直接透出字符串/缺失的 tool_use input。
function normalizeAnthropicToolUseInputs(json) {
  if (Array.isArray(json?.content)) {
    json.content = json.content.map(block => {
      if (block?.type !== 'tool_use') return block
      const raw = block.input
      const text = typeof raw === 'string' ? raw : (raw === undefined ? '' : JSON.stringify(raw))
      return { ...block, ...parseToolArguments(text) }
    })
  }
  return json
}

function createAssembler(onDelta) {
  const blocks = []
  let id = 'msg_stream'
  let model
  let stopReason = null
  let stopped = false
  let usage = {}

  const emit = delta => {
    try {
      onDelta?.(delta)
    } catch {
    }
  }

  return {
    handle(event) {
      switch (event.type) {
        case 'message_start':
          id = event.message?.id ?? id
          model = event.message?.model ?? model
          usage = event.message?.usage ?? usage
          break
        case 'content_block_start': {
          const block = event.content_block
          if (block?.type === 'tool_use') {
            blocks[event.index] = { type: 'tool_use', id: block.id, name: block.name, input: {}, _json: '' }
          } else if (block?.type === 'thinking') {
            // DeepSeek / Claude 思考模式下继续工具调用时要原样回传 thinking 块与 signature。
            const thinking: any = { type: 'thinking', thinking: typeof block.thinking === 'string' ? block.thinking : '' }
            if (typeof block.signature === 'string') thinking.signature = block.signature
            blocks[event.index] = thinking
          } else if (block?.type === 'redacted_thinking') {
            blocks[event.index] = { type: 'redacted_thinking', data: block.data ?? '' }
          } else {
            blocks[event.index] = { type: 'text', text: block?.text ?? '' }
          }
          break
        }
        case 'content_block_delta': {
          const block = blocks[event.index]
          if (!block) break
          if (event.delta?.type === 'text_delta') {
            block.text += event.delta.text ?? ''
            emit({ type: 'text', text: event.delta.text ?? '' })
          } else if (event.delta?.type === 'input_json_delta') {
            block._json += event.delta.partial_json ?? ''
          } else if (event.delta?.type === 'thinking_delta') {
            block.thinking = (block.thinking ?? '') + (event.delta.thinking ?? '')
          } else if (event.delta?.type === 'signature_delta') {
            block.signature = (block.signature ?? '') + (event.delta.signature ?? '')
          }
          break
        }
        case 'content_block_stop': {
          const block = blocks[event.index]
          if (block?.type === 'tool_use') {
            // 坏 JSON / 非对象参数不能被当成空参 {} 去执行工具默认行为：与 OpenAI 路径一致给出 input_error。
            const parsed = parseToolArguments(block._json)
            block.input = parsed.input
            if (parsed.input_error) block.input_error = parsed.input_error
            delete block._json
            emit({ type: 'tool_use', name: block.name, input: block.input })
          }
          break
        }
        case 'message_delta':
          if (event.delta?.stop_reason) stopReason = event.delta.stop_reason
          if (event.usage) usage = { ...usage, ...event.usage }
          break
        case 'message_stop':
          stopped = true
          break
        case 'error':
          throw new LlmError(event.error?.message ?? 'stream error', { body: event })
        default:
          break
      }
    },
    result() {
      const content = blocks.filter(Boolean).map(block => {
        if (block.type === 'tool_use') {
          return { type: 'tool_use', id: block.id, name: block.name, input: block.input, ...(block.input_error ? { input_error: block.input_error } : {}) }
        }
        if (block.type === 'thinking') {
          const thinking: any = { type: 'thinking', thinking: block.thinking ?? '' }
          if (typeof block.signature === 'string') thinking.signature = block.signature
          return thinking
        }
        if (block.type === 'redacted_thinking') return { type: 'redacted_thinking', data: block.data ?? '' }
        return { type: 'text', text: block.text }
      })
      return {
        id,
        role: 'assistant',
        model,
        content,
        stop_reason: stopped ? (stopReason ?? 'end_turn') : 'stream_interrupted',
        usage,
      }
    },
  }
}

export async function callAnthropicStream(config: any, payload, onDelta = undefined, signal = undefined) {
  requireKey(config)
  const response = await sendMessages(config, {
    payload,
    stream: true,
    headers: { ...requestHeaders(config), accept: 'text/event-stream' },
    signal,
  })
  if (!response.ok) {
    const text = await response.text()
    throw new LlmError(`Anthropic API ${response.status}: ${text.slice(0, 500)}`, {
      status: response.status,
      body: text,
    })
  }
  if (!response.body) {
    return normalizeAnthropicToolUseInputs(await response.json())
  }

  const assembler = createAssembler(onDelta)
  let interrupted = false
  try {
    for await (const { data: payload } of sseMessages(response.body, { signal })) {
      if (!payload || payload === '[DONE]') continue
      try {
        assembler.handle(JSON.parse(payload))
      } catch (error) {
        if (error instanceof LlmError) throw error
      }
    }
  } catch (error) {
    if (!isTransientStreamError(error, { signal })) throw error
    interrupted = true
  }
  const result = assembler.result()
  if (interrupted) result.stop_reason = 'stream_interrupted'
  return result
}
