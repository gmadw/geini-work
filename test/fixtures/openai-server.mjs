import http from 'node:http'

export function startOpenAiServer() {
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

        if (!parsed.stream) {
          const hasToolResult = (parsed.messages ?? []).some(message => message.role === 'tool')
          if (hasToolResult) {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(
              JSON.stringify({
                id: 'chatcmpl_fixture_done',
                model: 'fixture-model',
                choices: [{ index: 0, message: { role: 'assistant', content: 'Tool finished.' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 5, completion_tokens: 2 },
              }),
            )
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              id: 'chatcmpl_fixture',
              model: 'fixture-model',
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: 'Hello from chat completions',
                    tool_calls: [
                      {
                        id: 'call_1',
                        type: 'function',
                        function: { name: 'Bash', arguments: '{"command":"echo hi"}' },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage: { prompt_tokens: 5, completion_tokens: 7 },
            }),
          )
          return
        }

        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })

        const chunk = payload => {
          res.write(`data: ${JSON.stringify(payload)}\n\n`)
        }

        // 真实网关在 include_usage 时会在 [DONE] 前补一帧只有 usage 的 chunk。
        const usageChunk = () => {
          if (!parsed.stream_options?.include_usage) return
          chunk({
            id: 'chatcmpl_stream',
            model: 'fixture-model',
            choices: [],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 60 } },
          })
        }

        if ((parsed.messages ?? []).some(message => message.role === 'tool')) {
          chunk({ id: 'chatcmpl_stream_done', model: 'fixture-model', choices: [{ index: 0, delta: { content: 'Tool finished.' } }] })
          chunk({ id: 'chatcmpl_stream_done', model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
          usageChunk()
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }

        chunk({ id: 'chatcmpl_stream', model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello ' } }] })
        chunk({ id: 'chatcmpl_stream', model: 'fixture-model', choices: [{ index: 0, delta: { content: 'stream' } }] })
        chunk({
          id: 'chatcmpl_stream',
          model: 'fixture-model',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_s1', type: 'function', function: { name: 'Bash', arguments: '{"command":' } },
                ],
              },
            },
          ],
        })
        chunk({
          id: 'chatcmpl_stream',
          model: 'fixture-model',
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"echo hi"}' } }] } }],
        })
        chunk({ id: 'chatcmpl_stream', model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        usageChunk()
        res.write('data: [DONE]\n\n')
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