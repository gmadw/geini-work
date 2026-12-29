
import { apiUrl, providerHeaders } from '../api-url.ts'
import { sseMessages } from '../sse.ts'
import { isTransientStreamError } from '../stream-errors.ts'
import { chatThinkingFields } from '../thinking.ts'
import { parseToolArguments } from './tool-args.ts'

export function toChatMessages(messages: any, system?: any, { includeReasoning = true }: any = {}) {
  const out = []
  if (system) out.push({ role: 'system', content: system })

  for (const message of messages) {
    if (typeof message.content === 'string') {
      out.push({ role: message.role, content: message.content })
      continue
    }

    if (message.role === 'assistant') {
      const texts = []
      const calls = []
      const reasoning = []
      const encrypted = []
      for (const block of message.content ?? []) {
        if (block.type === 'text') texts.push(block.text)
        else if (block.type === 'thinking') {
          reasoning.push(String(block.thinking ?? ''))
          if (typeof block.encrypted === 'string' && block.encrypted) encrypted.push(block.encrypted)
        } else if (block.type === 'tool_use') {
          calls.push({
            id: block.id,
            type: 'function',
            function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
          })
        }
      }
      const converted: any = { role: 'assistant', content: texts.join('') || null }
      // 思考模式带 tools 时必须原样回传历史 reasoning_content；豆包等返回 encrypted_content 的模型也要一并回传。
      const reasoningText = reasoning.join('')
      if (includeReasoning && reasoningText) converted.reasoning_content = reasoningText
      if (includeReasoning && encrypted.length) converted.encrypted_content = encrypted.join('')
      if (calls.length) converted.tool_calls = calls
      out.push(converted)
      continue
    }

    const parts = []
    const toolMessages = []
    for (const block of message.content ?? []) {
      if (block.type === 'text') parts.push({ type: 'text', text: block.text })
      else if (block.type === 'image') {
        const { media_type, data } = block.source ?? {}
        if (!media_type || !data) throw new Error('OpenAI image input needs base64 image data and a media type')
        parts.push({ type: 'image_url', image_url: { url: `data:${media_type};base64,${data}` } })
      } else if (block.type === 'audio') {
        if (!block.data || !['mp3', 'wav'].includes(block.format)) {
          throw new Error('OpenAI Chat audio input supports base64 MP3 or WAV data')
        }
        parts.push({ type: 'input_audio', input_audio: { data: block.data, format: block.format } })
      } else if (block.type === 'media') {
        throw new Error('Unresolved media attachment; use the geini media loader before sending a request')
      } else if (block.type === 'tool_result') {
        toolMessages.push({
          role: 'tool',
          tool_call_id: block.tool_use_id,
          content: typeof block.content === 'string' ? block.content : JSON.stringify(block.content),
        })
      }
    }
    if (parts.length) {
      const textOnly = parts.every(part => part.type === 'text')
      const content = textOnly
        ? parts.map(part => part.text).join('\n')
        : parts
      out.push({ role: 'user', content })
    }
    out.push(...toolMessages)
  }

  return out
}

export function toChatTools(tools) {
  return (tools ?? []).map(tool => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema ?? { type: 'object', properties: {} },
    },
  }))
}

function mapFinish(reason) {
  if (reason === 'tool_calls') return 'tool_use'
  if (reason === 'length') return 'max_tokens'
  if (reason === 'stop') return 'end_turn'
  return reason ?? 'end_turn'
}

export function fromChatResponse(json) {
  const choice = json?.choices?.[0] ?? {}
  const message = choice.message ?? {}
  const content = []

  const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : ''
  const encrypted = typeof message.encrypted_content === 'string' ? message.encrypted_content : ''
  if (reasoning || encrypted) {
    content.push({ type: 'thinking', thinking: reasoning, ...(encrypted ? { encrypted } : {}) })
  }
  if (message.content) content.push({ type: 'text', text: message.content })
  for (const call of message.tool_calls ?? []) {
    content.push({
      type: 'tool_use',
      id: call.id ?? `call_${content.length}`,
      name: call.function?.name,
      ...parseToolArguments(call.function?.arguments),
    })
  }

  return {
    id: json?.id ?? 'chatcmpl',
    role: 'assistant',
    model: json?.model,
    content,
    stop_reason: mapFinish(choice.finish_reason),
    usage: json?.usage ?? {},
  }
}

function buildBody(config, payload, stream, { includeUsage = true }: any = {}) {
  const body: any = {
    model: config.model,
    stream,
    messages: toChatMessages(payload.messages, payload.system),
    max_tokens: config.maxTokens,
  }
  if (payload.tools?.length) body.tools = toChatTools(payload.tools)
  // 思考字段按模型族折算：effort 档位为主，只有 Qwen 填了预算时才发送 thinking_budget。
  Object.assign(body, chatThinkingFields(config))
  // 兼容 SiliconFlow / vLLM / Gemini 等私有字段（如 thinking、extra_body.google）：
  // 默认不传不改请求体，避免向只认标准 Chat Completions 的端点发送额外字段。
  if (config.extraBody && typeof config.extraBody === 'object' && !Array.isArray(config.extraBody)) {
    Object.assign(body, config.extraBody)
  }
  // 流式默认不带 usage：不显式要求的话，缓存命中与成本永远是空的。
  if (stream && includeUsage && config.streamUsage !== false) {
    body.stream_options = { include_usage: true }
  }
  return JSON.stringify(body)
}

function headers(config) {
  return {
    'content-type': 'application/json',
    ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
    ...providerHeaders(config),
  }
}

async function readError(response, label) {
  const text = await response.text()
  return new Error(`${label} ${response.status}: ${text.slice(0, 500)}`)
}

export async function callChatCompletions(config, payload, { signal }: any = {}) {
  const response = await fetch(apiUrl(config.baseUrl, '/v1/chat/completions'), {
    method: 'POST',
    headers: headers(config),
    body: buildBody(config, payload, false),
    signal,
  })
  if (!response.ok) throw await readError(response, 'OpenAI-compatible API')
  return fromChatResponse(await response.json())
}

export async function callChatCompletionsStream(config, payload, onDelta, { signal }: any = {}) {
  const url = apiUrl(config.baseUrl, '/v1/chat/completions')
  const requestHeaders = { ...headers(config), accept: 'text/event-stream' }
  let response = await fetch(url, {
    method: 'POST',
    headers: requestHeaders,
    body: buildBody(config, payload, true),
    signal,
  })
  // 部分网关不认 stream_options，会直接 400。usage 只是观测，退一步比整轮失败好。
  if (!response.ok && response.status === 400 && config.streamUsage !== false) {
    const text = await response.text()
    if (/stream_options|include_usage/i.test(text)) {
      response = await fetch(url, {
        method: 'POST',
        headers: requestHeaders,
        body: buildBody(config, payload, true, { includeUsage: false }),
        signal,
      })
    } else {
      throw new Error(`OpenAI-compatible API 400: ${text.slice(0, 500)}`)
    }
  }
  if (!response.ok) throw await readError(response, 'OpenAI-compatible API')
  if (!response.body) return fromChatResponse(await response.json())

  const blocks: any[] = []
  let stopReason = 'end_turn'
  let done = false
  let interrupted = false
  let id = 'chatcmpl'
  let model
  let usage = {}

  const emit = delta => {
    try {
      onDelta?.(delta)
    } catch {
    }
  }

  try {
    for await (const { data: payload } of sseMessages(response.body, { signal })) {
      if (payload === '[DONE]') {
        done = true
        break
      }
      let event
      try {
        event = JSON.parse(payload)
      } catch {
        continue
      }
      id = event.id ?? id
      model = event.model ?? model
      // 开启 include_usage 后，最后一帧只有 usage、choices 为空，必须在 continue 之前取。
      if (event.usage) usage = event.usage

      const choice = event.choices?.[0]
      if (!choice) continue
      const delta = choice.delta ?? {}

      // 只收集思维链与加密思考，不通过 onDelta 当正文输出：它们是回传历史用的内部块。
      if (delta.reasoning_content || delta.encrypted_content) {
        let thinkingBlock = blocks.find(block => block.type === 'thinking')
        if (!thinkingBlock) {
          thinkingBlock = { type: 'thinking', thinking: '' }
          blocks.push(thinkingBlock)
        }
        if (delta.reasoning_content) thinkingBlock.thinking += delta.reasoning_content
        if (typeof delta.encrypted_content === 'string' && delta.encrypted_content) {
          thinkingBlock.encrypted = (thinkingBlock.encrypted ?? '') + delta.encrypted_content
        }
      }

      if (delta.content) {
        let textBlock = blocks.find(block => block.type === 'text')
        if (!textBlock) {
          textBlock = { type: 'text', text: '' }
          blocks.push(textBlock)
        }
        textBlock.text += delta.content
        emit({ type: 'text', text: delta.content })
      }

      for (const call of delta.tool_calls ?? []) {
        const index = call.index ?? 0
        let toolBlock = blocks.find(block => block.type === 'tool_use' && block._index === index)
        if (!toolBlock) {
          toolBlock = { type: 'tool_use', id: call.id, name: '', input: {}, _index: index, _json: '' }
          blocks.push(toolBlock)
        }
        if (call.id) toolBlock.id = call.id
        if (call.function?.name) toolBlock.name = call.function.name
        if (call.function?.arguments) toolBlock._json += call.function.arguments
      }

      if (choice.finish_reason) stopReason = mapFinish(choice.finish_reason)
    }
  } catch (error) {
    if (!isTransientStreamError(error, { signal })) throw error
    interrupted = true
  }

  if (interrupted) done = false
  if (!done) stopReason = 'stream_interrupted'
  const content: any[] = blocks.map(block => {
    if (block.type === 'tool_use') return { type: 'tool_use', id: block.id, name: block.name, ...parseToolArguments(block._json) }
    if (block.type === 'thinking') return { type: 'thinking', thinking: block.thinking }
    return { type: 'text', text: block.text }
  })
  for (const block of content) {
    if (block.type === 'tool_use') emit({ type: 'tool_use', name: block.name, input: block.input })
  }

  return { id, role: 'assistant', model, content, stop_reason: stopReason, usage }
}
