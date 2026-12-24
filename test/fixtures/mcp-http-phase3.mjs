import http from 'node:http'

const makeTool = name => ({ name, description: `http ${name}`, inputSchema: { type: 'object', properties: {} } })

export function startMcpHttpPhase3Server() {
  const state = {
    tools: [makeTool('echo'), makeTool('structured'), makeTool('slow'), makeTool('bump')],
    cancellations: [],
    closedAborts: 0,
    sseClients: new Set(),
  }
  const slowTimers = new Map()
  const slowResponses = new Map()

  const pushListChangedToGetStreams = () => {
    const frame = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed', params: {} })}\n\n`
    for (const res of state.sseClients) res.write(frame)
  }

  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      if (!String(req.headers.accept ?? '').includes('text/event-stream')) {
        res.writeHead(405).end()
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        'mcp-session-id': 'p3-http-session',
      })
      state.sseClients.add(res)
      req.on('close', () => state.sseClients.delete(res))
      return
    }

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

      const jsonReply = result => {
        slowTimers.delete(message.id)
        slowResponses.delete(String(message.id))
        if (res.writableEnded) return
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'p3-http-session' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
      }

      if (message.id === undefined) {
        if (message.method === 'notifications/cancelled') {
          const requestId = message.params?.requestId
          state.cancellations.push({ requestId, reason: message.params?.reason ?? '' })
          const timer = slowTimers.get(requestId)
          if (timer) clearTimeout(timer)
          slowTimers.delete(requestId)
        }
        res.writeHead(202, { 'mcp-session-id': 'p3-http-session' })
        res.end()
        return
      }

      switch (message.method) {
        case 'initialize':
          jsonReply({
            protocolVersion: '2025-06-18',
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: 'phase3-http', version: '1.0.0' },
          })
          return
        case 'tools/list':
          jsonReply({ tools: state.tools })
          return
        case 'tools/call': {
          const name = message.params?.name
          if (name === 'slow') {
            slowResponses.set(String(message.id), true)
            res.on('close', () => {
              if (!res.writableEnded) state.closedAborts += 1
            })
            slowTimers.set(message.id, setTimeout(() => jsonReply({ content: [{ type: 'text', text: 'finished slow' }] }), 5_000))
            return
          }
          if (name === 'structured') {
            jsonReply({
              content: [{ type: 'text', text: 'http summary' }],
              structuredContent: { transport: 'http', value: 42 },
            })
            return
          }
          if (name === 'bump') {
            state.tools = [...state.tools, makeTool('fresh')]
            pushListChangedToGetStreams()
            jsonReply({ content: [{ type: 'text', text: 'bumped http' }] })
            return
          }
          jsonReply({ content: [{ type: 'text', text: `http:${name}` }] })
          return
        }
        default:
          jsonReply({ error: { code: -32601, message: 'method not found' } })
      }
    })
  })

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        state,
        close: () => new Promise(done => {
          for (const res of state.sseClients) res.destroy()
          state.sseClients.clear()
          for (const timer of slowTimers.values()) clearTimeout(timer)
          server.closeAllConnections?.()
          server.close(done)
        }),
      })
    })
  })
}
