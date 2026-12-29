// 本地回环 OpenAI 兼容模型服务（仅监听 127.0.0.1 临时端口）：
// 让可控杠杆评测跑真实的非 mock HTTP provider、SSE 流解析、usage 归一化与 thinking 字段，不访问外网、不消耗 API 费用。
// 支持故障注入（faultStatus/faultAfter），用于验证评测脚本对基础设施失败的真实暴露与非零退出。
import http from 'node:http'
import type { AddressInfo } from 'node:net'

let toolSeq = 0

function messageContentText(content: any): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => (typeof part === 'string' ? part : part?.text ?? part?.content ?? '')).join('\n')
}

export function chatRequestTexts(messages = []) {
  const list = Array.isArray(messages) ? messages : []
  const system = list.filter(m => m?.role === 'system').map(m => messageContentText(m.content)).join('\n')
  const users = list.filter(m => m?.role === 'user').map(m => messageContentText(m.content))
  const tools = list.filter(m => m?.role === 'tool').map(m => messageContentText(m.content))
  return {
    system,
    users,
    userText: users.join('\n'),
    lastUserText: users[users.length - 1] ?? '',
    lastMessage: list[list.length - 1] ?? null,
    allText: list.map(m => messageContentText(m?.content)).join('\n'),
    tools,
  }
}

// 从 OpenAI wire messages 重建有序的 (tool_call, tool_result) 历史，供可控模型按真实工具反馈做下一步决策。
export function chatToolHistory(messages = []) {
  const history = []
  const byId = new Map()
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role === 'assistant' && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        let input = {}
        try { input = JSON.parse(call.function?.arguments || '{}') } catch { input = {} }
        const entry = { id: String(call.id ?? ''), name: String(call.function?.name ?? ''), input, result: null }
        history.push(entry)
        if (entry.id) byId.set(entry.id, entry)
      }
    } else if (message?.role === 'tool') {
      const target = byId.get(String(message.tool_call_id ?? ''))
      if (target) target.result = messageContentText(message.content)
    }
  }
  return history
}

function estimateTokensFromChars(chars) {
  return Math.max(1, Math.ceil(chars / 4))
}

function usageFor(body: any, text: string, toolCalls: any[]) {
  const promptChars = JSON.stringify(body?.messages ?? []).length + JSON.stringify(body?.tools ?? []).length
  const completionChars = String(text ?? '').length + JSON.stringify(toolCalls ?? []).length
  const promptTokens = estimateTokensFromChars(promptChars)
  const completionTokens = estimateTokensFromChars(completionChars)
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    prompt_tokens_details: { cached_tokens: 0 },
  }
}

function buildToolCalls(toolCalls: any[] = []) {
  return toolCalls.map(call => {
    toolSeq += 1
    return {
      id: call.id ?? `call_local_${Date.now().toString(36)}_${toolSeq}`,
      type: 'function',
      function: { name: String(call.name), arguments: JSON.stringify(call.input ?? {}) },
    }
  })
}

function sendSse(res: any, body: any, model: string, decision: any, usage: any) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const id = `chatcmpl-local-${Date.now().toString(36)}-${++toolSeq}`
  const frame = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  if (decision.text) {
    frame({ id, model, choices: [{ index: 0, delta: { role: 'assistant', content: String(decision.text) }, finish_reason: null }] })
  }
  const calls = decision.toolCalls ?? []
  calls.forEach((call, index) => {
    frame({
      id,
      model,
      choices: [{
        index: 0,
        delta: { tool_calls: [{ index, id: call.id, type: 'function', function: call.function }] },
        finish_reason: null,
      }],
    })
  })
  frame({
    id,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : (decision.finishReason ?? 'stop') }],
  })
  if (body?.stream_options?.include_usage !== false) {
    frame({ id, model, choices: [], usage })
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

function sendJson(res: any, status: number, payload: any) {
  const text = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

export async function startAbModelServer(options: any = {}) {
  const {
    kind = 'main',
    model = 'local-ab-main',
    apiKey = 'local-ab-key',
    respond,
    faultStatus = 0,
    faultAfter = 0,
  } = options ?? {}
  if (typeof respond !== 'function') throw new Error(`本地模型服务 ${kind} 缺少 respond 函数`)
  const requests = []
  let hits = 0
  let closed = false

  const respondFn: (ctx: any) => any = respond
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !String(req.url ?? '').endsWith('/chat/completions')) {
      sendJson(res, 404, { error: { message: `unsupported path ${req.method} ${req.url}` } })
      return
    }
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { raw += chunk })
    req.on('end', async () => {
      if (closed) return
      hits += 1
      let body: any = {}
      try { body = JSON.parse(raw || '{}') } catch {
        sendJson(res, 400, { error: { message: 'invalid JSON body' } })
        return
      }
      const texts = chatRequestTexts(body.messages)
      const record: any = {
        index: hits - 1,
        kind,
        model: String(body.model ?? model),
        stream: body.stream === true,
        reasoningEffort: body.reasoning_effort ?? body.reasoning?.effort ?? null,
        thinking: body.thinking ?? null,
        toolsCount: Array.isArray(body.tools) ? body.tools.length : 0,
        systemHead: texts.system.slice(0, 80),
        lastUserHead: texts.lastUserText.slice(0, 120),
      }
      requests.push(record)

      // 显式故障注入：返回真实 HTTP 状态码与错误体（不泄露 apiKey），用于验证失败 worker 非零退出与父进程剔除。
      if (faultStatus > 0 && record.index >= Math.max(0, Number(faultAfter) || 0)) {
        sendJson(res, faultStatus, { error: { message: `injected HTTP ${faultStatus} on ${kind} model server`, type: 'injected_http_error' } })
        return
      }

      try {
        const decision = (await respondFn({ body, kind, model, texts, history: chatToolHistory(body.messages), requestIndex: record.index })) ?? {}
        const text = decision.text ? String(decision.text) : ''
        const toolCalls = buildToolCalls(decision.toolCalls ?? [])
        const usage = usageFor(body, text, toolCalls)
        record.usage = usage
        record.toolNames = toolCalls.map(call => call.function.name)
        record.textHead = text.slice(0, 80)
        if (body.stream === true) {
          sendSse(res, body, String(body.model ?? model), { text, toolCalls, finishReason: decision.finishReason }, usage)
          return
        }
        sendJson(res, 200, {
          id: `chatcmpl-local-${++toolSeq}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: String(body.model ?? model),
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: text || null,
              ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls.length ? 'tool_calls' : (decision.finishReason ?? 'stop'),
          }],
          usage,
        })
      } catch (error) {
        sendJson(res, 500, { error: { message: `local responder failed: ${String(error?.message ?? error).slice(0, 300)}` } })
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? (address as AddressInfo).port : 0
  return {
    kind,
    model,
    apiKey,
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: async () => {
      closed = true
      server.closeAllConnections?.()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}
