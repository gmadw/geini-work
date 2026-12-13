import http from 'node:http'

function hasToolOutput(body) {
  return (body.input ?? []).some(item => item.type === 'function_call_output')
}

const TOOL_OUTPUT = [
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello from responses' }] },
  { type: 'function_call', call_id: 'call_r1', name: 'Bash', arguments: '{"command":"echo hi"}' },
]

const USAGE = {
  input_tokens: 100,
  output_tokens: 20,
  total_tokens: 120,
  input_tokens_details: { cached_tokens: 60 },
}

export function startResponsesServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || !req.url.includes('/v1/responses')) {
        res.writeHead(404).end('not found')
        return
      }

      let raw = ''
      req.on('data', chunk => {
        raw += chunk
      })
      req.on('end', () => {
        let body = {}
        try {
          body = JSON.parse(raw)
        } catch {
          body = {}
        }

        if (hasToolOutput(body)) {
          const done = {
            id: 'resp_done',
            model: 'fixture-model',
            status: 'completed',
            output: [
              { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Tool finished.' }] },
            ],
            usage: USAGE,
          }
          if (!body.stream) {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify(done))
            return
          }
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
          res.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_done', model: 'fixture-model' } })}\n\n`)
          res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', output_index: 0, delta: 'Tool finished.' })}\n\n`)
          res.write(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: done })}\n\n`)
          res.end()
          return
        }

        if (!body.stream) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ id: 'resp_fixture', model: 'fixture-model', status: 'completed', output: TOOL_OUTPUT, usage: USAGE }))
          return
        }

        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        const emit = (type, payload) => {
          res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`)
        }

        emit('response.created', { type: 'response.created', response: { id: 'resp_stream', model: 'fixture-model' } })
        emit('response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { type: 'message', role: 'assistant', content: [] },
        })
        emit('response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: 'Hello ' })
        emit('response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta: 'responses' })
        emit('response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello responses' }] },
        })
        emit('response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 1,
          item: { type: 'function_call', call_id: 'call_r2', name: 'Bash', arguments: '' },
        })
        emit('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          output_index: 1,
          item_id: 'call_r2',
          delta: '{"command":',
        })
        emit('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          output_index: 1,
          item_id: 'call_r2',
          delta: '"echo hi"}',
        })
        emit('response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 1,
          item: { type: 'function_call', call_id: 'call_r2', name: 'Bash', arguments: '{"command":"echo hi"}' },
        })
        emit('response.completed', {
          type: 'response.completed',
          response: {
            id: 'resp_stream',
            model: 'fixture-model',
            status: 'completed',
            output: [
              { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello responses' }] },
              { type: 'function_call', call_id: 'call_r2', name: 'Bash', arguments: '{"command":"echo hi"}' },
            ],
            usage: USAGE,
          },
        })
        res.end()
      })
    })

    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise(done => server.close(done)),
      })
    })
  })
}