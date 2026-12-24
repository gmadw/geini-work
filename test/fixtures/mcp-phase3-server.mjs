import { appendFileSync } from 'node:fs'
import readline from 'node:readline'

const markerFile = process.env.P3_MARKER_FILE ?? ''
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`)
const record = text => {
  if (markerFile) appendFileSync(markerFile, `${text}\n`, 'utf8')
}

const baseProps = { type: 'object', properties: {} }
const makeTool = (name, description) => ({ name, description, inputSchema: baseProps })
const toolsV1 = [makeTool('echo', 'v1 echo'), makeTool('obsolete', 'only in v1'), makeTool('bump', 'add fresh and notify'), makeTool('structured', 'returns structuredContent'), makeTool('structured_only', 'structuredContent only'), makeTool('slow', 'never finishes until cancelled'), makeTool('ping_client', 'sends a server ping request')]
const toolsV2 = [makeTool('echo', 'v2 echo updated'), makeTool('fresh', 'added after list_changed'), makeTool('bump', 'add fresh and notify'), makeTool('structured', 'returns structuredContent'), makeTool('structured_only', 'structuredContent only'), makeTool('slow', 'never finishes until cancelled'), makeTool('ping_client', 'sends a server ping request')]
let currentTools = toolsV1
let pendingPingToolCallId = null
const slowTimers = new Map()

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }

  if (message.method === 'notifications/cancelled') {
    const targetId = message.params?.requestId
    record(`cancel:${targetId}:${message.params?.reason ?? ''}`)
    const timer = slowTimers.get(targetId)
    if (timer) {
      clearTimeout(timer)
      slowTimers.delete(targetId)
    }
    // 故意发一个迟到的响应：客户端 pending 已移除，应静默忽略而不出错。
    if (typeof targetId === 'number') {
      setTimeout(() => send({ jsonrpc: '2.0', id: targetId, result: { content: [{ type: 'text', text: 'late response' }] } }), 20)
    }
    return
  }

  // 服务端响应客户端发起的 ping 回包（ping_client 测试用）。
  if (message.id === 99999 && message.method === undefined) {
    record(`ping-reply:${message.result ? 'ok' : 'error'}`)
    send({ jsonrpc: '2.0', id: pendingPingToolCallId, result: { content: [{ type: 'text', text: 'ping-client-ok' }] } })
    return
  }

  if (message.id === undefined) return
  const respond = result => send({ jsonrpc: '2.0', id: message.id, result })

  switch (message.method) {
    case 'initialize':
      respond({
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'phase3-stdio', version: '1.0.0' },
      })
      break
    case 'tools/list':
      respond({ tools: currentTools })
      break
    case 'tools/call': {
      const name = message.params?.name
      if (name === 'slow') {
        slowTimers.set(message.id, setTimeout(() => {
          slowTimers.delete(message.id)
          respond({ content: [{ type: 'text', text: 'too late finished' }] })
        }, 5_000))
        return
      }
      if (name === 'ping_client') {
        pendingPingToolCallId = message.id
        send({ jsonrpc: '2.0', id: 99999, method: 'ping' })
        return
      }
      if (name === 'structured') {
        respond({
          content: [{ type: 'text', text: 'summary text' }],
          structuredContent: { port: 8765, ok: true },
        })
        return
      }
      if (name === 'structured_only') {
        respond({ content: [], structuredContent: { items: [3, 1, 4], cursor: 'page-2' } })
        return
      }
      if (name === 'bump') {
        currentTools = toolsV2
        respond({ content: [{ type: 'text', text: 'bumped' }] })
        send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed', params: {} })
        return
      }
      respond({ content: [{ type: 'text', text: `v${currentTools === toolsV2 ? 2 : 1}:${name}` }] })
      break
    }
    default:
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'method not found' } })
  }
})
