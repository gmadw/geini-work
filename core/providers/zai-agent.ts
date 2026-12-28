import { apiUrl } from '../api-url.ts'
import { sseMessages } from '../sse.ts'
import { isTransientStreamError } from '../stream-errors.ts'

// Z.AI / 智谱的 Agent Chat：POST /api/v1/agents。
// 这是"预置智能体对话"接口，只有 agent_id + messages + custom_variables，
// 没有 tools / model 字段；作为 provider 接入时只能做纯对话，工具循环会被关闭。
const AGENTS_PATH = '/v1/agents'

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(part => (typeof part === 'string' ? part : part?.type === 'text' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
}

function mapFinish(reason) {
  if (reason === 'length') return 'max_tokens'
  // sensitive / network_error 都按正常收尾处理：错误正文由上游响应给出，这里没有可重试的语义。
  return 'end_turn'
}

export function zaiAgentEndpoint(config) {
  const base = String(config?.baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('API 基础 URL 不能为空')
  if (/\/v1\/agents$/.test(base)) return base
  return apiUrl(base, AGENTS_PATH)
}

function toContent(blocks, role) {
  const parts = []
  for (const block of blocks ?? []) {
    if (block?.type === 'text') parts.push({ type: 'text', text: block.text })
    else if (block?.type === 'image') {
      const { media_type, data } = block.source ?? {}
      if (!media_type || !data) throw new Error('Agent Chat 图片输入需要 base64 数据与 media type')
      parts.push({ type: 'image_url', image_url: `data:${media_type};base64,${data}` })
    } else if (block?.type === 'audio') {
      throw new Error('Agent Chat 接口不支持音频输入；请改用 dashscope 或 OpenAI 兼容协议')
    } else if (block?.type === 'tool_result' && role === 'user') {
      const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content)
      parts.push({ type: 'text', text: `[工具结果] ${text.slice(0, 2000)}` })
    } else if (block?.type === 'tool_use' && role === 'assistant') {
      parts.push({ type: 'text', text: `[工具调用] ${block.name ?? ''}` })
    }
  }
  return parts
}

export function toZaiAgentMessages(messages, system) {
  const out = []
  const systemText = typeof system === 'string'
    ? system
    : (Array.isArray(system) ? system.map(block => block?.text ?? contentText(block?.content)).join('\n') : '')
  if (systemText.trim()) out.push({ role: 'system', content: systemText })

  for (const message of messages ?? []) {
    if (typeof message.content === 'string') {
      out.push({ role: message.role, content: message.content })
      continue
    }
    const parts = toContent(message.content, message.role)
    if (!parts.length) continue
    out.push({ role: message.role, content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts })
  }
  return out
}

export function buildZaiAgentBody(config, { system, messages }, stream) {
  const agentId = String(config?.agentId ?? '').trim()
  if (!agentId) {
    throw new Error('使用 zai-agent 协议必须设置 agentId：geini config --set agentId=<智能体 ID>')
  }
  const body: any = {
    agent_id: agentId,
    messages: toZaiAgentMessages(messages, system),
    stream,
  }
  const variables = config?.customVariables
  if (variables && typeof variables === 'object' && !Array.isArray(variables) && Object.keys(variables).length) {
    body.custom_variables = variables
  }
  return JSON.stringify(body)
}

function messageContentText(value) {
  return contentText(value?.content ?? value?.messages ?? '')
}

export function fromZaiAgentResponse(json) {
  const choices = json?.choices ?? []
  const content = []
  let finish = null
  for (const choice of choices) {
    const messages = Array.isArray(choice.messages) ? choice.messages : [choice.message]
    for (const message of messages) {
      const text = messageContentText(message)
      if (text) content.push({ type: 'text', text })
    }
    if (choice.finish_reason) finish = choice.finish_reason
  }
  return {
    id: json?.id ?? json?.conversation_id ?? 'zai-agent',
    role: 'assistant',
    content,
    stop_reason: mapFinish(finish),
    usage: json?.usage ?? {},
  }
}

function headers(config) {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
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

function choiceText(event) {
  const choice = event?.choices?.[0]
  const messages = Array.isArray(choice?.messages) ? choice.messages : [choice?.message]
  return messages.map(messageContentText).filter(Boolean).join('\n')
}

export async function callZaiAgent(config, payload, { signal }: any = {}) {
  const response = await fetch(zaiAgentEndpoint(config), {
    method: 'POST',
    headers: headers(config),
    body: buildZaiAgentBody(config, payload, false),
    signal,
  })
  if (!response.ok) throw await readError(response, 'Agent Chat API')
  return fromZaiAgentResponse(await response.json())
}

export async function callZaiAgentStream(config, payload, onDelta, { signal }: any = {}) {
  const response = await fetch(zaiAgentEndpoint(config), {
    method: 'POST',
    headers: { ...headers(config), accept: 'text/event-stream' },
    body: buildZaiAgentBody(config, payload, true),
    signal,
  })
  if (!response.ok) throw await readError(response, 'Agent Chat API')
  if (!response.body) return fromZaiAgentResponse(await response.json())

  const emit = delta => {
    try {
      onDelta?.(delta)
    } catch {
    }
  }
  let text = ''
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
      const delta = choiceText(event)
      if (delta) {
        text += delta
        emit({ type: 'text', text: delta })
      }
      if (event.usage) usage = event.usage
      if (event.choices?.[0]?.finish_reason) stopReason = event.choices[0].finish_reason
    }
  } catch (error) {
    if (!isTransientStreamError(error, { signal })) throw error
    interrupted = true
  }

  return {
    id: 'zai-agent_stream',
    role: 'assistant',
    content: text ? [{ type: 'text', text }] : [],
    stop_reason: interrupted || !(done || stopReason) ? 'stream_interrupted' : mapFinish(stopReason),
    usage,
  }
}
