import http from 'node:http'

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo the given text back',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
]

export function startMcpHttpServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', chunk => {
        body += chunk
      })
      req.on('end', () => {
        let message = {}
        try {
          message = JSON.parse(body)
        } catch {
          message = {}
        }

        const useSse = req.url.includes('sse')
        const reply = payload => {
          if (useSse) {
            res.writeHead(200, {
              'content-type': 'text/event-stream',
              'mcp-session-id': 'sess-1',
              'cache-control': 'no-cache',
            })
            res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
            res.end()
          } else {
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 'sess-1',
            })
            res.end(JSON.stringify(payload))
          }
        }

        if (message.id === undefined) {
          res.writeHead(202, { 'mcp-session-id': 'sess-1' })
          res.end()
          return
        }

        switch (message.method) {
          case 'initialize':
            reply({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: '2025-06-18',
                capabilities: { tools: {} },
                serverInfo: { name: 'http-fixture', version: '0.0.1' },
              },
            })
            break
          case 'tools/list':
            reply({ jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } })
            break
          case 'tools/call': {
            const text = message.params?.arguments?.text ?? ''
            reply({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: `echo:${text}` }] } })
            break
          }
          default:
            reply({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'method not found' } })
        }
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