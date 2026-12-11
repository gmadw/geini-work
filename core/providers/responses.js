
import { apiUrl } from '../api-url.js'
import { sseMessages } from '../sse.js'

function safeJson(text) {
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

function textBlockType(role) {
  return role === 'assistant' ? 'output_text' : 'input_text'
}

export function toResponsesInput(messages, system) {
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
      for (const block of message.content ?? []) {
        if (block.type === 'text') {
          texts.push(block.text)
        } else if (block.type === 'tool_use') {
          calls.push({
            type: 'function_call',
            call_id: block.id,
            name: block.name,
            arguments: JSON.stringify(block.input ?? {}),
          })
        }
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

function fromOutputItems(output) {
  const content = []
  for (const item of output ?? []) {
    if (item?.type === 'message') {
      const text = (item.content ?? [])
        .filter(part => part.type === 'output_text' || part.type === 'text')
        .map(part => part.text)
        .join('')
      if (text) content.push({ type: 'text', text })
    } else if (item?.type === 'function_call') {
      content.push({
        type: 'tool_use',
        id: item.call_id ?? item.id ?? `call_${content.length}`,
        name: item.name,
        input: safeJson(item.arguments),
      })
    }
  }
  return content
}

export function fromResponsesResponse(json) {
  const content = fromOutputItems(json?.output)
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
  const { instructions, input } = toResponsesInput(payload.messages, payload.system)
  const body = { model: config.model, input, stream }
  if (instructions) body.instructions = instructions
  if (payload.tools?.length) body.tools = toResponsesTools(payload.tools)
  if (config.maxTokens) body.max_output_tokens = config.maxTokens
  if (config.thinkingMode === 'on') body.reasoning_effort = config.reasoningEffort
  return JSON.stringify(body)
}

function headers(config) {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
  }
}

async function readError(response) {
  const text = await response.text()
  return new Error(`Responses API ${response.status}: ${text.slice(0, 500)}`)
}

export async function callResponses(config, payload, { signal } = {}) {
  const response = await fetch(apiUrl(config.baseUrl, '/v1/responses'), {
    method: 'POST',
    headers: headers(config),
    body: buildBody(config, payload, false),
    signal,
  })
  if (!response.ok) throw await readError(response)
  return fromResponsesResponse(await response.json())
}

export async function callResponsesStream(config, payload, onDelta, { signal } = {}) {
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

  const emit = delta => {
    try {
      onDelta?.(delta)
    } catch {
    }
  }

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
      case 'response.incomplete':
      case 'response.failed':
        completed = event.response
        terminal = true
        break

      default:
        break
    }
  }

  const finalOutput = completed?.output ?? items.filter(Boolean)
  // completed 里带 usage（含 input_tokens_details.cached_tokens），丢了就再也拿不到缓存命中。
  const message = fromResponsesResponse({
    id,
    model,
    output: finalOutput,
    usage: completed?.usage,
    incomplete_details: completed?.incomplete_details,
  })
  if (!terminal) message.stop_reason = 'stream_interrupted'
  for (const block of message.content) {
    if (block.type === 'tool_use') emit({ type: 'tool_use', name: block.name, input: block.input })
  }
  return message
}