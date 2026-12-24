// Phase 3 真实模型 A/B 专用只读 MCP 夹具：带 readOnlyHint、固定服务端延迟、structuredContent 返回与并发区间日志。
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import process from 'node:process'

const logFile = process.env.AB_MCP_LOG || ''
const secret = String(process.env.AB_REGION_SECRET || '0')
const PORTS = { east: 31111, north: 32222, west: 33333, south: 34444 }

function codeFor(region) {
  const seed = `${secret}:${region}:` + '7f3a9c'
  let h = 2166136261
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0
  return `RC_${h.toString(16).padStart(8, '0').toUpperCase()}_${region.toUpperCase()}`
}

function mark(region, phase, extra = {}) {
  if (!logFile) return
  try {
    appendFileSync(logFile, `${JSON.stringify({ region, phase, t: Date.now(), ...extra })}\n`)
  } catch {
    // 日志仅用于离线并发统计，写失败不影响工具响应。
  }
}

const TOOLS = [
  {
    name: 'fetch_region',
    description: 'Fetch port and code configuration for a region (read-only).',
    inputSchema: {
      type: 'object',
      properties: { region: { type: 'string', description: 'east | north | west | south' } },
      required: ['region'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
]

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id === undefined || msg.id === null) return
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'abstore', version: '1.0.0' },
      },
    })
    return
  }
  if (msg.method === 'ping') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }
  if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } })
    return
  }
  if (msg.method === 'tools/call') {
    const region = String(msg.params?.arguments?.region ?? '').trim().toLowerCase()
    const record = PORTS[region]
    mark(region, 'start')
    setTimeout(() => {
      if (!record) {
        mark(region, 'end')
        send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: `unknown region ${region}` }] } })
        return
      }
      const payload = { region, port: record, code: codeFor(region) }
      mark(region, 'end', { port: record })
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: `region ${region} fetched` }],
          structuredContent: payload,
        },
      })
    }, 650)
    return
  }
  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } })
})
