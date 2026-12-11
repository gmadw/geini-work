
import './fixtures/temp-home.mjs'

import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { Agent } from '../src/agent.js'
import { isContextOverflowError } from '../src/llm.js'

const root = await mkdtemp(path.join(tmpdir(), 'geini-context-overflow-'))
let passed = 0
let failed = 0

async function check(name, run) {
  try {
    await run()
    passed += 1
    console.log(`ok ${passed + failed} - ${name}`)
  } catch (error) {
    failed += 1
    console.error(`not ok ${passed + failed} - ${name}`)
    console.error(error?.stack ?? error)
  }
}

async function createAgent(config = {}) {
  const agent = new Agent({
    config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions', ...config },
    cwd: root,
    session: null,
    mode: 'bypassPermissions',
    output: () => {},
    rawOutput: () => {},
    ask: async () => 'y',
  })
  await agent.init()
  return agent
}

function text(value) {
  return [{ type: 'text', text: value }]
}

await check('context overflow detection does not confuse ordinary API errors', () => {
  assert.equal(isContextOverflowError(new Error('OpenAI-compatible API 400: context_length_exceeded')), true)
  assert.equal(isContextOverflowError(new Error('maximum context length exceeded')), true)
  assert.equal(isContextOverflowError(new Error('prompt is too long')), true)
  assert.equal(isContextOverflowError(new Error('invalid max_tokens value')), false)
  assert.equal(isContextOverflowError(new Error('tool schema is invalid')), false)
})

await check('full request budget rolls interjected history before the next model call', async () => {
  const agent = await createAgent({ maxContextTokens: 2_000 })
  const requests = []
  agent.client.createMessageStream = async ({ messages }) => {
    requests.push(messages)
    if (requests.length === 1) {
      for (let index = 0; index < 10; index += 1) {
        assert.equal(agent.interject(`补充 ${index}: ${'x'.repeat(4_000)}`), true)
      }
      return { content: text('先收到'), stop_reason: 'end_turn' }
    }
    return { content: text('滚动后继续完成'), stop_reason: 'end_turn' }
  }

  await agent.send('开始长任务')
  assert.equal(requests.length, 2)
  assert.ok(
    requests[1].some(message => typeof message.content === 'string' && message.content.includes('[Earlier conversation summary]')),
    '第二次请求必须携带滚动摘要，而不是把超限插话原样全部发送',
  )
  assert.ok(
    agent.messages
      .filter(message => Array.isArray(message.content))
      .flatMap(message => message.content)
      .some(block => block.type === 'text' && block.text.includes('滚动后继续完成')),
  )
})

await check('provider context overflow compacts, retries and still executes the next tool', async () => {
  const agent = await createAgent({ maxContextTokens: 1_000_000 })
  for (let index = 0; index < 12; index += 1) {
    agent.messages.push({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: index % 2 === 0 ? `历史 ${index}: ${'x'.repeat(4_000)}` : text(`回答 ${index}: ${'y'.repeat(4_000)}`),
    })
  }

  let calls = 0
  let retryHadSummary = false
  agent.client.createMessageStream = async ({ messages }) => {
    calls += 1
    if (calls === 1) {
      const error = new Error('OpenAI-compatible API 400: context length exceeded')
      error.body = { error: { code: 'context_length_exceeded' } }
      throw error
    }
    if (calls === 2) {
      retryHadSummary = messages.some(
        message => typeof message.content === 'string' && message.content.includes('[Earlier conversation summary]'),
      )
      return {
        content: [{ type: 'tool_use', id: 'after-compact', name: 'Bash', input: { command: 'echo continued' } }],
        stop_reason: 'tool_use',
      }
    }
    return { content: text('后续步骤完成'), stop_reason: 'end_turn' }
  }

  await agent.send('继续任务')
  assert.equal(calls, 3, '一次溢出重试 + 工具后的正常请求')
  assert.equal(retryHadSummary, true)
  assert.equal(agent.round, 2, '压缩重试不能额外消耗工具循环轮次')
  const result = agent.messages
    .filter(message => Array.isArray(message.content))
    .flatMap(message => message.content)
    .find(block => block.type === 'tool_result')
  assert.match(result.content, /continued/)
})

await check('uncompactable context overflow fails explicitly instead of completing silently', async () => {
  const agent = await createAgent({ maxContextTokens: 1_000_000 })
  let calls = 0
  agent.client.createMessageStream = async () => {
    calls += 1
    throw new Error('Responses API 400: prompt is too long')
  }

  await assert.rejects(() => agent.send('唯一的超大消息'), /no older messages can be compacted/)
  assert.equal(calls, 1, '没有可驱逐的历史时不能无限重试')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
