import { apiUrl } from '../api-url.ts'
import { sseMessages } from '../sse.ts'
import { isTransientStreamError } from '../stream-errors.ts'
import { dashScopeThinkingFields } from '../thinking.ts'
import { parseToolArguments } from './tool-args.ts'

// 千问 MaaS 与阿里云百炼共用 DashScope 原生协议，只是 host 不同。
// 两种端点按这一轮是否带媒体自动选择，用户只需要把 baseUrl 指到 /api/v1。
const TEXT_PATH = '/services/aigc/text-generation/generation'
const MULTIMODAL_PATH = '/services/aigc/multimodal-generation/generation'
const GENERATION_RE = /\/services\/aigc\/(?:text-generation|multimodal-generation)\/generation\/?$/

function mapFinish(reason) {
  if (reason === 'tool_calls') return 'tool_use'
  if (reason === 'length') return 'max_tokens'
  return reason || 'end_turn'
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(part => (typeof part === 'string' ? part : part?.text ?? ''))
    .filter(Boolean)
    .join('\n')
}

function mediaDataUrl(block) {
  const { media_type, data } = block.source ?? {}
  if (!media_type || !data) throw new Error('DashScope 图片输入需要 base64 数据与 media type')
  return `data:${media_type};base64,${data}`
}

function audioDataUrl(block) {
  if (!block?.data || !['mp3', 'wav'].includes(block.format)) {
    throw new Error('DashScope 音频输入需要 base64 MP3 或 WAV 数据')
  }
  return `data:audio/${block.format === 'wav' ? 'wav' : 'mpeg'};base64,${block.data}`
}

function toContent(blocks) {
  const parts = []
  for (const block of blocks ?? []) {
    if (block?.type === 'text') parts.push({ text: block.text })
    else if (block?.type === 'image') parts.push({ image: mediaDataUrl(block) })
    else if (block?.type === 'audio') parts.push({ audio: audioDataUrl(block) })
  }
  return parts
}

function assistantReasoning(blocks) {
  const parts = []
  const encrypted = []
  for (const block of blocks ?? []) {
    if (block?.type === 'thinking') parts.push(String(block.thinking ?? ''))
    if (typeof block?.encrypted === 'string') encrypted.push(block.encrypted)
  }
  return { reasoning: parts.join(''), encrypted: encrypted.join('') }
}

// DashScope 的 preserve_thinking 只在开启思考时发送；Kimi K3 系列不支持，不能把它当通用字段发给所有模型。
function preservesThinking(config) {
  if (config?.thinkingMode !== 'on') return false
  const id = String(config?.model ?? '').trim().toLowerCase()
  if (/kimi[-_.]?k3(?:[.-]|$)/.test(id)) return false
  return /qwen(?:3|4)|qwq|qvq|kimi[-_.]?k2[.-]?[67]/.test(id)
}

export function hasMediaBlocks(messages) {
  return (messages ?? []).some(message => Array.isArray(message.content) &&
    message.content.some(block => block?.type === 'image' || block?.type === 'audio' || block?.type === 'video'))
}

export function toDashScopeMessages(messages, system) {
  const out = []
  const systemText = typeof system === 'string'
    ? system
    : (Array.isArray(system) ? system.map(block => contentText(block?.text ?? block?.content)).join('\n') : '')
  if (systemText.trim()) out.push({ role: 'system', content: systemText })

  for (const message of messages ?? []) {
    if (typeof message.content === 'string') {
      out.push({ role: message.role, content: message.content })
      continue
    }
    if (message.role === 'assistant') {
      const text = contentText(message.content)
      const { reasoning, encrypted } = assistantReasoning(message.content)
      const toolCalls = (message.content ?? [])
        .filter(block => block?.type === 'tool_use')
        .map(block => ({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        }))
      out.push({
        role: 'assistant',
        content: text,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(encrypted ? { encrypted_content: encrypted } : {}),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      })
      continue
    }

    const parts = []
    for (const block of message.content ?? []) {
      if (block?.type === 'tool_result') {
        out.push({
          role: 'tool',
          tool_call_id: block.tool_use_id,
          content: typeof block.content === 'string' ? block.content : JSON.stringify(block.content),
        })
      } else if (block?.type === 'text') parts.push({ text: block.text })
      else if (block?.type === 'image') parts.push({ image: mediaDataUrl(block) })
      else if (block?.type === 'audio') parts.push({ audio: audioDataUrl(block) })
    }
    if (parts.length) out.push({ role: 'user', content: parts.length === 1 && parts[0].text !== undefined ? parts[0].text : parts })
  }
  return out
}

export function toDashScopeTools(tools) {
  return (tools ?? []).map(tool => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema ?? { type: 'object', properties: {} },
    },
  }))
}

export function buildDashScopeBody(config, { system, messages, tools }, stream) {
  const parameters: any = { result_format: 'message' }
  if (config.maxTokens) parameters.max_tokens = config.maxTokens
  if (stream) parameters.incremental_output = true
  Object.assign(parameters, dashScopeThinkingFields(config))
  if (preservesThinking(config)) parameters.preserve_thinking = true
  if (tools?.length) {
    parameters.tools = toDashScopeTools(tools)
    parameters.tool_choice = 'auto'
  }
  return JSON.stringify({
    model: config.model,
    input: { messages: toDashScopeMessages(messages, system) },
    parameters,
  })
}

export function dashScopeEndpoint(config, multimodal = false) {
  const base = String(config?.baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('API 基础 URL 不能为空')
  const target = multimodal ? MULTIMODAL_PATH : TEXT_PATH
  if (GENERATION_RE.test(base)) {
    return multimodal ? base.replace('/text-generation/', '/multimodal-generation/') : base
  }
  return apiUrl(base, target)
}

export function fromDashScopeResponse(json) {
  const output = json?.output ?? {}
  const choice = output.choices?.[0] ?? {}
  const message = choice.message ?? {}
  const content = []
  const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : ''
  const encrypted = typeof message.encrypted_content === 'string' ? message.encrypted_content : ''
  if (reasoning || encrypted) {
    content.push({ type: 'thinking', thinking: reasoning, ...(encrypted ? { encrypted } : {}) })
  }
  const text = contentText(message.content)
  if (text) content.push({ type: 'text', text })
  for (const call of message.tool_calls ?? []) {
    content.push({
      type: 'tool_use',
      id: call.id ?? `call_${content.length}`,
      name: call.function?.name,
      ...parseToolArguments(call.function?.arguments),
    })
  }
  return {
    id: json?.request_id ?? 'dashscope',
    role: 'assistant',
    content,
    stop_reason: mapFinish(choice.finish_reason ?? output.finish_reason),
    usage: json?.usage ?? {},
  }
}

function headers(config, stream) {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
    ...(stream ? { 'X-DashScope-SSE': 'enable' } : {}),
    ...(config.workspaceId ? { 'X-DashScope-WorkSpace': String(config.workspaceId) } : {}),
  }
}

async function readError(response, label) {
  const text = await response.text()
  let detail = text.slice(0, 500)
  try {
    const parsed = JSON.parse(text)
    detail = parsed?.error?.message || parsed?.message || detail
  } catch {
  }
  return new Error(`${label} ${response.status}: ${detail}`)
}

// 有些网关忽略 incremental_output，仍然回传累计文本；用前缀判断同时兼容两种。
function appendText(state, text, onDelta) {
  if (!text) return state
  if (state && text.startsWith(state)) {
    const tail = text.slice(state.length)
    if (tail) onDelta({ type: 'text', text: tail })
    return text
  }
  onDelta({ type: 'text', text })
  return state + text
}

function eventText(event) {
  return contentText(event?.output?.choices?.[0]?.message?.content ?? event?.output?.text ?? '')
}

function eventCalls(event) {
  return event?.output?.choices?.[0]?.message?.tool_calls ?? []
}

function eventReasoning(event) {
  return event?.output?.choices?.[0]?.message?.reasoning_content ?? ''
}

function eventEncrypted(event) {
  return event?.output?.choices?.[0]?.message?.encrypted_content ?? ''
}

// 兼容增量输出与忽略 incremental_output 的累计输出，避免连续帧重复拼接同一段思考。
function appendReasoning(state, chunk) {
  if (!chunk) return state
  if (state && chunk.startsWith(state)) return chunk
  return state + chunk
}

function eventFinish(event) {
  const reason = event?.output?.choices?.[0]?.finish_reason ?? event?.output?.finish_reason
  return reason && reason !== 'null' ? reason : null
}

export async function callDashScope(config, payload, { signal }: any = {}) {
  const multimodal = hasMediaBlocks(payload.messages)
  const response = await fetch(dashScopeEndpoint(config, multimodal), {
    method: 'POST',
    headers: headers(config, false),
    body: buildDashScopeBody(config, payload, false),
    signal,
  })
  if (!response.ok) throw await readError(response, 'DashScope API')
  return fromDashScopeResponse(await response.json())
}

export async function callDashScopeStream(config, payload, onDelta, { signal }: any = {}) {
  const multimodal = hasMediaBlocks(payload.messages)
  const response = await fetch(dashScopeEndpoint(config, multimodal), {
    method: 'POST',
    headers: { ...headers(config, true), accept: 'text/event-stream' },
    body: buildDashScopeBody(config, payload, true),
    signal,
  })
  if (!response.ok) throw await readError(response, 'DashScope API')
  if (!response.body) return fromDashScopeResponse(await response.json())

  const emit = delta => {
    try {
      onDelta?.(delta)
    } catch {
    }
  }
  const blocks = []
  const calls = new Map()
  let text = ''
  let reasoning = ''
  let encrypted = ''
  let usage = {}
  let stopReason = null
  let done = false
  let interrupted = false

  try {
    for await (const { data } of sseMessages(response.body, { signal })) {
      if (!data || data === '[DONE]') {
        done = true
        break
      }
      let event
      try {
        event = JSON.parse(data)
      } catch {
        continue
      }
      text = appendText(text, eventText(event), emit)
      reasoning = appendReasoning(reasoning, eventReasoning(event))
      encrypted = appendReasoning(encrypted, eventEncrypted(event))
      for (const [index, call] of eventCalls(event).entries()) {
        const slot = calls.get(index) ?? { id: call.id, name: call.function?.name ?? '', _json: '' }
        if (call.id) slot.id = call.id
        if (call.function?.name) slot.name = call.function.name
        slot._json += call.function?.arguments ?? ''
        calls.set(index, slot)
      }
      if (event.usage) usage = event.usage
      const finish = eventFinish(event)
      if (finish) stopReason = finish
    }
  } catch (error) {
    if (!isTransientStreamError(error, { signal })) throw error
    interrupted = true
  }

  if (reasoning || encrypted) {
    blocks.push({ type: 'thinking', thinking: reasoning, ...(encrypted ? { encrypted } : {}) })
  }
  if (text) {
    const existing = blocks.find(block => block.type === 'text')
    if (existing) existing.text = text
    else blocks.push({ type: 'text', text })
  }
  for (const slot of calls.values()) {
    const parsed = parseToolArguments(slot._json)
    blocks.push({ type: 'tool_use', id: slot.id, name: slot.name, ...parsed })
    emit({ type: 'tool_use', name: slot.name, input: parsed.input })
  }
  return {
    id: 'dashscope_stream',
    role: 'assistant',
    content: blocks,
    stop_reason: interrupted || !(done || stopReason) ? 'stream_interrupted' : mapFinish(stopReason),
    usage,
  }
}
