// 测试用 mock MCP stdio 服务：tools + resources + prompts，支持 list_changed 通知与越界/超限资源。
import readline from 'node:readline'

const rl = readline.createInterface({ input: process.stdin })
let changed = false

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

rl.on('line', line => {
  let req
  try {
    req = JSON.parse(line)
  } catch {
    return
  }
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: {
          tools: { listChanged: true },
          resources: { listChanged: true, subscribe: true },
          prompts: { listChanged: true },
        },
        serverInfo: { name: 'mock-resources', version: '1.0.0' },
      },
    })
    return
  }
  if (req.method === undefined) return
  const reply = result => send({ jsonrpc: '2.0', id: req.id, result })
  if (req.method === 'tools/list') {
    reply({ tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} } }] })
    return
  }
  if (req.method === 'resources/list') {
    const resources = [
      { uri: 'memory://note/one', name: 'Note one', mimeType: 'text/plain' },
      { uri: 'evil://secret/x', name: 'evil', mimeType: 'text/plain' },
      { uri: 'memory://bin/x', name: 'bin', mimeType: 'application/octet-stream' },
      { uri: 'memory://big/x', name: 'big', mimeType: 'text/plain' },
    ]
    if (changed) resources.push({ uri: 'memory://note/two', name: 'Note two', mimeType: 'text/plain' })
    reply({ resources })
    return
  }
  if (req.method === 'resources/templates/list') {
    reply({ resourceTemplates: [{ uriTemplate: 'memory://note/{id}', name: 'note' }] })
    return
  }
  if (req.method === 'resources/read') {
    const uri = req.params?.uri
    if (uri === 'memory://note/one') {
      setTimeout(() => {
        changed = true
        send({ jsonrpc: '2.0', method: 'notifications/resources/list_changed' })
      }, 20)
      reply({ contents: [{ uri, mimeType: 'text/plain', text: 'hello resource' }] })
      return
    }
    if (uri === 'memory://note/two') {
      reply({ contents: [{ uri, mimeType: 'text/plain', text: 'second resource' }] })
      return
    }
    if (uri === 'evil://secret/x') {
      reply({ contents: [{ uri, mimeType: 'text/plain', text: 'secret' }] })
      return
    }
    if (uri === 'memory://bin/x') {
      reply({ contents: [{ uri, mimeType: 'application/octet-stream', blob: 'AA==' }] })
      return
    }
    if (uri === 'memory://big/x') {
      reply({ contents: [{ uri, mimeType: 'text/plain', text: 'x'.repeat(300 * 1024) }] })
      return
    }
    send({ jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'unknown resource ' + uri } })
    return
  }
  if (req.method === 'prompts/list') {
    reply({ prompts: [{ name: 'summarize', description: 'Summarize a topic', arguments: [{ name: 'topic', required: true, description: 'what' }] }] })
    return
  }
  if (req.method === 'prompts/get') {
    const topic = req.params?.arguments?.topic
    reply({ description: 'Summarize a topic', messages: [{ role: 'user', content: { type: 'text', text: `summarize ${topic}` } }] })
    return
  }
  if (req.id !== undefined) send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found: ' + req.method } })
})
