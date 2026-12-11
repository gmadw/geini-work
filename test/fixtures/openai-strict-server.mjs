import http from 'node:http'

// 不认 stream_options 的网关：带了就 400，不带就正常流式返回。
// 用来验证客户端会降级重试，而不是整轮失败。
export function startStrictOpenAiServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || !req.url.includes('/v1/chat/completions')) {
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

        if (parsed.stream_options) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'unknown field stream_options' } }))
          return
        }

        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write(`data: ${JSON.stringify({ id: 'strict', model: 'fixture-model', choices: [{ index: 0, delta: { content: 'ok' } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ id: 'strict', model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
        res.write('data: [DONE]\n\n')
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
