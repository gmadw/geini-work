// 测试用最小 ACP stdio runner：走真实换行分隔 JSON-RPC 与客户端交互。
// 收到 session/prompt 后按 GEINI_ACP_FIXTURE_SCENARIO_FILE 中的步骤列表依次向客户端发起
// fs/write_text_file、fs/read_text_file、session/request_permission，记录客户端真实回包（或错误码），
// 最后把结果作为 agent_message_chunk 发给客户端并以 stopReason=end_turn 结束。

import readline from 'node:readline'
import { readFileSync } from 'node:fs'

const scenarioFile = process.env.GEINI_ACP_FIXTURE_SCENARIO_FILE
const scenario = scenarioFile ? JSON.parse(readFileSync(scenarioFile, 'utf8')) : []
const sessionId = 'fixture-session-1'
const pending = new Map()
const results = []
let seq = 0
let clientCaps = null

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function requestClient(method, params) {
  const id = `fx-req-${++seq}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      resolve({ timeout: true })
    }, 15_000)
    timer.unref?.()
    pending.set(id, {
      resolve: value => {
        clearTimeout(timer)
        pending.delete(id)
        resolve(value)
      },
    })
    send({ jsonrpc: '2.0', id, method, params })
  })
}

async function runScenario(prompt) {
  for (const step of scenario) {
    if (step.delayMs) await new Promise(resolve => setTimeout(resolve, step.delayMs))
    const response = await requestClient(step.method, step.params)
    if (response.timeout) {
      results.push({ method: step.method, timeout: true })
      continue
    }
    if (response.error) {
      results.push({ method: step.method, ok: false, code: response.error.code, message: response.error.message })
    } else {
      const result = response.result
      const summary = step.method === 'fs/read_text_file'
        ? { content: result?.content ?? '' }
        : step.method === 'session/request_permission'
          ? (result?.outcome ?? result)
          : result ?? null
      results.push({ method: step.method, ok: true, result: summary })
    }
  }
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: `\nFIXTURE_RESULTS:${JSON.stringify(results)}\nCAP_FS:${JSON.stringify(clientCaps?.fs ?? {})}\n`,
        },
      },
    },
  })
  send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } })
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch {
    return
  }
  if (msg.id !== undefined && msg.method === undefined) {
    const entry = pending.get(msg.id)
    if (entry) entry.resolve(msg)
    return
  }
  if (msg.method === 'session/cancel') return
  if (msg.method === 'initialize') {
    clientCaps = msg.params?.clientCapabilities ?? null
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fixture-acp-runner', version: '1.0.0' } } })
    return
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } })
    return
  }
  if (msg.method === 'session/prompt') {
    runScenario(msg).catch(error => {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: String(error?.message ?? error) } })
    })
    return
  }
  if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } })
  }
})
process.stdin.on('end', () => {
  rl.close()
  process.exit(0)
})
