import http from 'node:http'

const EVENTS = [
  { type: 'message_start', message: { id: 'msg_sse_1', model: 'fake-model', role: 'assistant', content: [], usage: { input_tokens: 5 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello ' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'stream' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"command":' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"echo hi"}' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 12 } },
  { type: 'message_stop' },
]

export function startSseServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || !req.url.includes('/v1/messages')) {
        res.writeHead(404).end('not found')
        return
      }

      let body = ''
      req.on('data', chunk => {
        body += chunk
      })
      req.on('end', () => {
        let parsed = {}
        try {
          parsed = JSON.parse(body)
        } catch {
          parsed = {}
        }

        if (!parsed.stream) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              id: 'msg_plain',
              role: 'assistant',
              model: 'fake-model',
              content: [{ type: 'text', text: 'Hello stream' }],
              stop_reason: 'end_turn',
              usage: {},
            }),
          )
          return
        }

        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })

        for (const event of EVENTS) {
          res.write(`event: ${event.type}\n`)
          res.write(`data: ${JSON.stringify(event)}\n\n`)
        }
        res.end()
      })
    })

    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        port,
        close: () => new Promise(done => server.close(done)),
      })
    })
  })
}