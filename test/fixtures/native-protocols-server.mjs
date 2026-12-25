import http from 'node:http'

// 覆盖 DashScope 原生 text/multimodal generation 与 Z.AI Agent Chat。
// 响应结构按两家公开文档构造，测试只断言协议适配，不访问真实服务。
export function startNativeProtocolsServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname.includes('/text-generation/generation')) {
        handleDashScope(req, res, 'text')
        return
      }
      if (url.pathname.includes('/multimodal-generation/generation')) {
        handleDashScope(req, res, 'multimodal')
        return
      }
      if (url.pathname.endsWith('/v1/agents')) {
        handleZaiAgent(req, res)
        return
      }
      res.writeHead(404).end('not found')
    })
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ port, close: () => new Promise(done => server.close(done)) })
    })
  })
}

function readBody(req) {
  return new Promise(resolve => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      try {
        resolve(JSON.parse(body))
      } catch {
        resolve({})
      }
    })
  })
}

function sse(res, event) {
  res.write(`id:1\nevent:result\n:HTTP_STATUS/200\ndata: ${JSON.stringify(event)}\n\n`)
}

function dashScopeText(parsed, mode) {
  const messages = parsed.input?.messages ?? []
  if (messages.some(message => message.role === 'tool')) return 'Tool finished.'
  const hasMedia = messages.some(message => Array.isArray(message.content) &&
    message.content.some(part => part?.image || part?.audio))
  if (hasMedia) return ` multimodal:${mode}:${parsed.model}`
  return `Hello from ${mode} generation`
}

async function handleDashScope(req, res, mode) {
  const parsed = await readBody(req)
  const stream = req.headers['x-dashscope-sse'] === 'enable'
  const usage = { input_tokens: 5, output_tokens: 7, total_tokens: 12 }
  if (!stream) {
    const message = { role: 'assistant', content: dashScopeText(parsed, mode) }
    if (parsed.parameters?.enable_thinking === true) message.reasoning_content = '先想再做'
    if (parsed.parameters?.tools && !parsed.input?.messages?.some(item => item.role === 'tool')) {
      message.tool_calls = [{ id: 'call_ds1', type: 'function', function: { name: 'Bash', arguments: '{"command":"echo hi"}' } }]
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      output: {
        choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      },
      usage,
      request_id: 'ds_fixture',
    }))
    return
  }

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  if (parsed.parameters?.enable_thinking === true) {
    for (const part of ['先思考', '再回答']) {
      sse(res, {
        output: { choices: [{ message: { role: 'assistant', content: '', reasoning_content: part }, finish_reason: 'null' }] },
        usage: {},
        request_id: 'ds_stream',
      })
    }
  }
  for (const part of ['Hello ', 'from ', mode]) {
    sse(res, {
      output: { choices: [{ message: { role: 'assistant', content: part }, finish_reason: 'null' }] },
      usage: {},
      request_id: 'ds_stream',
    })
  }
  sse(res, {
    output: { choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }] },
    usage,
    request_id: 'ds_stream',
  })
  res.write('data: [DONE]\n\n')
  res.end()
}

function agentText(parsed) {
  const messages = parsed.messages ?? []
  if (messages.some(message => message.role === 'user' &&
    typeof message.content === 'string' && message.content.includes('[工具结果]'))) return 'Tool finished.'
  return `Hello from ${parsed.agent_id}`
}

async function handleZaiAgent(req, res) {
  const parsed = await readBody(req)
  const usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
  if (!parsed.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'zai_fixture',
      agent_id: parsed.agent_id,
      conversation_id: 'zai_conv',
      choices: [{ index: 0, messages: [{ role: 'assistant', content: agentText(parsed) }], finish_reason: 'stop' }],
      usage,
    }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const part of ['Hello ', 'from ', String(parsed.agent_id)]) {
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, messages: [{ role: 'assistant', content: part }] }] })}\n\n`)
  }
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, messages: [{ role: 'assistant', content: '' }], finish_reason: 'stop' }], usage })}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}
