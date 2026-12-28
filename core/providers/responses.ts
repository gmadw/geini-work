
import { apiUrl, providerHeaders } from '../api-url.ts'
import { sseMessages } from '../sse.ts'
import { isTransientStreamError } from '../stream-errors.ts'
import { responsesThinkingFields } from '../thinking.ts'
import { thinkingProfile } from '../thinking-profiles.ts'
import { parseToolArguments } from './tool-args.ts'
import { LlmError } from './anthropic.ts'

// response.failed / status:"failed" 是服务端明确的失败终态，不能当空内容的正常 end_turn 返回。
function responseFailure(json) {
  if (!json || typeof json !== 'object') return null
  if (json.status === 'failed') return json.error && typeof json.error === 'object' ? json.error : { message: 'status failed' }
  if (json.error && typeof json.error === 'object') return json.error
  return null
}

function failureMessage(failure) {
  return `${failure?.code ? `${failure.code}: ` : ''}${failure?.message ?? 'unknown error'}`
}

function keepsReasoning(config: any) {
  return thinkingProfile('responses', config?.model).family === 'deepseek'
}

function textBlockType(role) {
  return role === 'assistant' ? 'output_text' : 'input_text'
}

export function toResponsesInput(messages: any, system?: any, { includeReasoning = true }: any = {}) {
  const input = []

  for (const message of messages) {
    if (typeof message.content === 'string') {
      input.push({
        role: message.role,
        content: [{ type: textBlockType(message.role), text: message.content }],
      })
      continue
    }

    if (message.role === 'assistant') {
      const texts = []
      const calls = []
      const reasoning = []
      for (const block of message.content ?? []) {
        if (block.type === 'text') {
          texts.push(block.text)
        } else if (block.type === 'thinking') {
          reasoning.push(String(block.thinking ?? ''))
        } else if (block.type === 'tool_use') {
          calls.push({
            type: 'function_call',
            call_id: block.id,
            name: block.name,
            arguments: JSON.stringify(block.input ?? {}),
          })
        }
      }
      // DeepSeek Responses 思考模式下继续工具调用要回传明文 reasoning item；其他模型不支持这种纯文本格式。
      if (includeReasoning && reasoning.length) {
        input.push({ type: 'reasoning', content: [{ type: 'reasoning_text', text: reasoning.join('') }] })
      }
      if (texts.length) {
        input.push({ role: 'assistant', content: [{ type: 'output_text', text: texts.join('') }] })
      }
      input.push(...calls)
      continue
    }

    const parts = []
    for (const block of message.content ?? []) {
      if (block.type === 'text') {
        parts.push({ type: 'input_text', text: block.text })
      } else if (block.type === 'image') {
        const { media_type, data } = block.source ?? {}
        if (!media_type || !data) throw new Error('Responses image input needs base64 image data and a media type')
        parts.push({ type: 'input_image', image_url: `data:${media_type};base64,${data}` })
      } else if (block.type === 'audio') {
        if (!block.data || !['mp3', 'wav'].includes(block.format)) {
          throw new Error('Responses audio input supports base64 MP3 or WAV data')
        }
        parts.push({ type: 'input_audio', input_audio: { data: block.data, format: block.format } })
      } else if (block.type === 'media') {
        throw new Error('Unresolved media attachment; use the geini media loader before sending a request')
      } else if (block.type === 'tool_result') {
        input.push({
          type: 'function_call_output',
          call_id: block.tool_use_id,
          output: typeof block.content === 'string' ? block.content : JSON.stringify(block.content),
        })
      }
    }
    if (parts.length) {
      input.push({ role: 'user', content: parts })
    }
  }

  return { instructions: system || undefined, input }
}

export function toResponsesTools(tools) {
  return (tools ?? []).map(tool => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.input_schema ?? { type: 'object', properties: {} },
  }))
}

function fromOutputItems(output, { keepReasoning = true } = {}) {
  const content = []
  for (const item of output ?? []) {
    if (item?.type === 'reasoning') {
      if (!keepReasoning) continue
      const parts = Array.isArray(item.content)
        ? item.content
        : typeof item.content === 'string' ? [{ type: 'reasoning_text', text: item.content }] : []
      const text = parts
        .filter(part => part?.type === 'reasoning_text' || part?.type === 'text')
        .map(part => String(part.text ?? ''))
        .join('')
      if (text) content.push({ type: 'thinking', thinking: text })
    } else if (item?.type === 'message') {
      const text = (item.content ?? [])
        .filter(part => part.type === 'output_text' || part.type === 'text')
        .map(part => part.text)
        .join('')
      if (text) content.push({ type: 'text', text })
    } else if (item?.type === 'function_call') {
      // 坏 JSON / 数组等非对象参数不能被静默当成 {} 执行。
      content.push({
        type: 'tool_use',
        id: item.call_id ?? item.id ?? `call_${content.length}`,
        name: item.name,
        ...parseToolArguments(item.arguments),
      })
    }
  }
  return content
}

export function fromResponsesResponse(json, options = {}) {
  const failure = responseFailure(json)
  if (failure) throw new LlmError(`Responses API failed: ${failureMessage(failure)}`, { body: json?.error ?? failure })
  const content = fromOutputItems(json?.output, options)
  const hasTool = content.some(block => block.type === 'tool_use')
  const incomplete = Boolean(json?.incomplete_details)
  return {
    id: json?.id ?? 'resp',
    role: 'assistant',
    model: json?.model,
    content,
    stop_reason: hasTool ? 'tool_use' : incomplete ? 'max_tokens' : 'end_turn',
    usage: json?.usage ?? {},
  }
}

function buildBody(config, payload, stream) {
  const includeReasoning = keepsReasoning(config)
  const { instructions, input } = toResponsesInput(payload.messages, payload.system, { includeReasoning })
  const body: any = { model: config.model, input, stream }
  if (instructions) body.instructions = instructions
  if (payload.tools?.length) body.tools = toResponsesTools(payload.tools)
  if (config.maxTokens) body.max_output_tokens = config.maxTokens
  // Responses API 的档位写在 reasoning.effort 里，不是顶层 reasoning_effort。
  Object.assign(body, responsesThinkingFields(config))
  return JSON.stringify(body)
}

function headers(config) {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
    ...providerHeaders(config),
  }
}

async function readError(response) {
  const text = await response.text()
  return new Error(`Responses API ${response.status}: ${text.slice(0, 500)}`)
}

export async function callResponses(config, payload, { signal }: any = {}) {
  const response = await fetch(apiUrl(config.baseUrl, '/v1/responses'), {
    method: 'POST',
    headers: headers(config),
    body: buildBody(config, payload, false),
    signal,
  })
  if (!response.ok) throw await readError(response)
  return fromResponsesResponse(await response.json(), { keepReasoning: keepsReasoning(config) })
}

export async function callResponsesStream(config, payload, onDelta, { signal }: any = {}) {
  const response = await fetch(apiUrl(config.baseUrl, '/v1/responses'), {
    method: 'POST',
    headers: { ...headers(config), accept: 'text/event-stream' },
    body: buildBody(config, payload, true),
    signal,
  })
  if (!response.ok) throw await readError(response)
  if (!response.body) return fromResponsesResponse(await response.json())

  const items = []
  let id = 'resp'
  let model
  let completed = null
  let terminal = false
  let interrupted = false

  const emit = delta => {
    try {
      onDelta?.(delta)
    } catch {
    }
  }

  try {
    for await (const { data: payload } of sseMessages(response.body, { signal })) {
      if (!payload || payload === '[DONE]') continue
      let event
      try {
        event = JSON.parse(payload)
      } catch {
        continue
      }
      const index = event.output_index ?? 0

      switch (event.type) {
        case 'response.created':
          id = event.response?.id ?? id
          model = event.response?.model ?? model
          break

        case 'response.output_item.added':
          items[index] = { ...event.item }
          break

        case 'response.reasoning_text.delta': {
          if (!items[index]) items[index] = { type: 'reasoning', content: [] }
          const item = items[index]
          if (!Array.isArray(item.content)) item.content = []
          if (!item.content[0]) item.content[0] = { type: 'reasoning_text', text: '' }
          item.content[0].text = (item.content[0].text ?? '') + (event.delta ?? '')
          break
        }

        case 'response.output_text.delta': {
          if (!items[index]) items[index] = { type: 'message', content: [] }
          const item = items[index]
          if (!Array.isArray(item.content)) item.content = []
          if (!item.content[0]) item.content[0] = { type: 'output_text', text: '' }
          item.content[0].text = (item.content[0].text ?? '') + (event.delta ?? '')
          emit({ type: 'text', text: event.delta ?? '' })
          break
        }

        case 'response.function_call_arguments.delta': {
          if (!items[index]) {
            items[index] = { type: 'function_call', call_id: event.item_id, name: '', arguments: '' }
          }
          const item = items[index]
          item.arguments = (item.arguments ?? '') + (event.delta ?? '')
          if (!item.call_id && event.item_id) item.call_id = event.item_id
          break
        }

        case 'response.output_item.done':
          items[index] = { ...event.item }
          break

        case 'response.completed':
          completed = event.response
          terminal = true
          break

        case 'response.incomplete':
          completed = event.response
          terminal = true
          // 某些网关只发 response.incomplete、不带 incomplete_details；不能因此回落成正常 end_turn。
          completed = { ...(completed ?? {}), incomplete_details: completed?.incomplete_details ?? { reason: 'incomplete' } }
          break

        case 'response.failed':
          throw new LlmError(`Responses API failed: ${failureMessage(event.response?.error ?? { message: 'response.failed' })}`, { body: event.response ?? event })

        case 'error':
          throw new LlmError(`Responses API error: ${failureMessage(event.error ?? event)}`, { body: event.error ?? event })

        default:
          break
      }
    }
  } catch (error) {
    if (!isTransientStreamError(error, { signal })) throw error
    interrupted = true
  }
  if (interrupted) terminal = false

  const finalOutput = completed?.output ?? items.filter(Boolean)
  // completed 里带 usage（含 input_tokens_details.cached_tokens），丢了就再也拿不到缓存命中。
  const message = fromResponsesResponse({
    id,
    model,
    output: finalOutput,
    usage: completed?.usage,
    incomplete_details: completed?.incomplete_details,
  }, { keepReasoning: keepsReasoning(config) })
  if (!terminal) message.stop_reason = 'stream_interrupted'
  for (const block of message.content) {
    if (block.type === 'tool_use') emit({ type: 'tool_use', name: block.name, input: block.input })
  }
  return message
}
