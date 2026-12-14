// AI生成

import './fixtures/temp-home.mjs'

import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { Agent } from '../src/agent.js'
import { loadConfig } from '../src/config.js'

const root = await mkdtemp(path.join(tmpdir(), 'geini-round-continuation-'))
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

async function createAgent(config, respond) {
  const printed = []
  const agent = new Agent({
    config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions', ...config },
    cwd: root,
    session: null,
    mode: 'bypassPermissions',
    output: text => printed.push(text),
    rawOutput: () => {},
    ask: async () => 'y',
    runtime: { hooks: {}, skills: new Map() },
  })
  await agent.init()
  let calls = 0
  agent.client.createMessageStream = async () => respond(++calls)
  return { agent, printed, calls: () => calls }
}

function text(value, stopReason = 'end_turn') {
  return { content: [{ type: 'text', text: value }], stop_reason: stopReason }
}

function glob(id) {
  return {
    content: [{ type: 'tool_use', id: `glob-${id}`, name: 'Glob', input: { pattern: `pattern-${id}` } }],
    stop_reason: 'tool_use',
  }
}

await check('max_tokens continuations do not consume the tool-round budget', async () => {
  const { agent, calls } = await createAgent({ maxRounds: 2, maxRoundWindows: 1 }, call => {
    if (call <= 2) return text(`截断 ${call}`, 'max_tokens')
    if (call === 3) return glob('after-truncation')
    return text('全部完成')
  })
  await agent.send('截断续跑后仍要执行工具')
  assert.equal(calls(), 4)
  assert.equal(agent.lastTurn.status, 'completed')
  assert.equal(agent.lastTurn.endReason, 'completed')
})

await check('productive work automatically continues into a new round window', async () => {
  const { agent, printed, calls } = await createAgent({ maxRounds: 2, maxRoundWindows: 2 }, call => {
    if (call <= 3) return glob(call)
    return text('第三个工具步骤和最终验收都完成')
  })
  await agent.send('执行超过两个工具步骤的长任务')
  assert.equal(calls(), 4)
  assert.equal(agent.lastTurn.status, 'completed')
  assert.equal(agent.lastTurn.roundWindow, 2)
  assert.match(printed.join('\n'), /自动进入第 2\/2 个窗口/)
})

await check('zero window cap allows productive work beyond three windows', async () => {
  assert.equal((await loadConfig({ maxRoundWindows: 0 })).maxRoundWindows, 0)
  await assert.rejects(() => loadConfig({ maxRoundWindows: -1 }), /非负整数/)
  await assert.rejects(() => loadConfig({ maxRoundWindows: 1.5 }), /非负整数/)

  const { agent, printed, calls } = await createAgent({ maxRounds: 2, maxRoundWindows: 0 }, call => {
    if (call <= 7) return glob(call)
    return text('第四个窗口的任务也已完成')
  })
  await agent.send('执行需要四个窗口的长任务')
  assert.equal(calls(), 8)
  assert.equal(agent.lastTurn.status, 'completed')
  assert.equal(agent.lastTurn.roundWindow, 4)
  assert.match(printed.join('\n'), /第 4 个窗口（不限窗口数）/)
})

await check('alternating repeated tool batches stop early instead of consuming 40 rounds', async () => {
  const { agent, printed, calls } = await createAgent({ maxRounds: 40, maxRoundWindows: 3 }, call => {
    const id = call % 2 === 1 ? 'a' : 'b'
    return glob(id)
  })
  await agent.send('交替重复两个没有新结果的操作')
  assert.equal(calls(), 4, 'A→B→A→B：第一次回访提醒，第二次连续回访直接停滞')
  assert.equal(agent.lastTurn.status, 'stopped')
  assert.equal(agent.lastTurn.endReason, 'stalled')
  assert.equal(agent.lastTurn.roundWindow, 1)
  assert.match(printed.join('\n'), /repeated tool call/)
  assert.doesNotMatch(printed.join('\n'), /exceeded 40 rounds/)
})

await check('the same polling call with changing results counts as progress', async () => {
  const { agent, calls } = await createAgent({ maxRounds: 4, maxRoundWindows: 1 }, call => {
    if (call <= 3) {
      return {
        content: [{ type: 'tool_use', id: `poll-${call}`, name: 'Bash', input: { command: 'check-status' } }],
        stop_reason: 'tool_use',
      }
    }
    return text('状态已变化，任务完成')
  })
  let polls = 0
  agent.runToolBatch = async toolUses => toolUses.map(use => ({
    type: 'tool_result',
    tool_use_id: use.id,
    content: `status-${++polls}`,
    is_error: false,
  }))
  await agent.send('持续轮询直到状态变化')
  assert.equal(calls(), 4)
  assert.equal(polls, 3)
  assert.equal(agent.lastTurn.status, 'completed')
  assert.equal(agent.lastTurn.endReason, 'completed')
})

await check('continuous output truncation has an independent safety cap', async () => {
  const { agent, calls } = await createAgent({
    maxRounds: 2,
    maxRoundWindows: 1,
    maxOutputContinuations: 2,
  }, call => text(`永远截断 ${call}`, 'max_tokens'))
  await agent.send('模拟模型始终无法完成输出')
  assert.equal(calls(), 3)
  assert.equal(agent.lastTurn.status, 'stopped')
  assert.equal(agent.lastTurn.endReason, 'continuation_cap')
})

await check('missing stop reason is retried as an interrupted stream', async () => {
  const { agent, calls } = await createAgent({ maxRounds: 4, maxRoundWindows: 1 }, call => {
    if (call === 1) return { content: [] }
    return text('断流重试后完成任务')
  })
  await agent.send('模拟上游未返回 stop_reason 和 usage 就结束响应')
  assert.equal(calls(), 2, '缺失终止原因不能直接记为完成')
  assert.equal(agent.lastTurn.status, 'completed')
  assert.equal(agent.lastTurn.endReason, 'completed')
})

await check('unfinished todos reject a premature end_turn and continue the same task', async () => {
  const contents = ['完成第一步', '完成剩余步骤', '验证全部结果']
  const todo = (id, complete) => ({
    content: [{
      type: 'tool_use',
      id,
      name: 'TodoWrite',
      input: {
        todos: contents.map((content, index) => ({
          content,
          activeForm: content,
          status: complete || index === 0 ? 'completed' : index === 1 ? 'in_progress' : 'pending',
        })),
      },
    }],
    stop_reason: 'tool_use',
  })
  const { agent, calls } = await createAgent({ maxRounds: 8, maxRoundWindows: 1 }, call => {
    if (call === 1) return todo('todo-start', false)
    if (call === 2) return text('第一步已完成，剩余步骤稍后继续')
    if (call === 3) return glob('finish-remaining-work')
    if (call === 4) return todo('todo-complete', true)
    return text('所有待办和验证均已完成')
  })
  await agent.send('一次完成清单中的所有任务')
  assert.equal(calls(), 5, '进度汇报不能提前结束仍有两项待办的任务')
  assert.equal(agent.lastTurn.status, 'completed')
  assert.equal(agent.lastTurn.endReason, 'completed')
  assert.ok((agent.ctx.todos ?? []).every(todo => todo.status === 'completed'))
})

await check('repeated progress reports stop as unfinished instead of completed', async () => {
  const initialTodo = {
    content: [{
      type: 'tool_use',
      id: 'todo-stuck',
      name: 'TodoWrite',
      input: { todos: [{ content: '仍未执行的任务', activeForm: '正在执行', status: 'in_progress' }] },
    }],
    stop_reason: 'tool_use',
  }
  const { agent, calls } = await createAgent({ maxRounds: 8, maxRoundWindows: 1 }, call => {
    if (call === 1) return initialTodo
    return text('还没有完成，稍后继续')
  })
  await agent.send('模拟模型只汇报进度但不采取动作')
  assert.equal(calls(), 4, '两次续跑提醒后应明确停下，不能无限请求')
  assert.equal(agent.lastTurn.status, 'stopped')
  assert.equal(agent.lastTurn.endReason, 'unfinished_todos')
})

await check('ledger-shaped run continues after 40 model calls and 59 tool calls', async () => {
  const todo = (first, complete = false) => ({
    content: [{
      type: 'tool_use',
      id: complete ? 'todo-complete' : first ? 'todo-initial' : 'todo-status',
      name: 'TodoWrite',
      input: {
        todos: ['安装 GraalVM', '准备 native-image', '补充配置', '编译 exe', '验证产物'].map((content, index) => ({
          content,
          activeForm: content,
          status: complete ? 'completed' : first && index > 0 ? undefined : index === 0 ? 'in_progress' : 'pending',
        })),
      },
    }],
    stop_reason: 'tool_use',
  })
  const bash = id => ({
    type: 'tool_use',
    id: `bash-${id}`,
    name: 'Bash',
    input: { command: `echo ledger-${id}` },
  })
  const { agent, printed, calls } = await createAgent({ maxRounds: 40, maxRoundWindows: 2 }, call => {
    if (call === 21) return todo(true)
    if (call === 22) return todo(false)
    if (call <= 41) {
      const content = [bash(call)]
      // 前 19 轮各多一个工具：前 40 次模型调用正好对应账本中的 59 次工具调用。
      if (call <= 19) content.push(bash(`${call}-extra`))
      if (call === 41) {
        content[0].input.command = 'echo verify-after-40'
        content.push(...todo(false, true).content)
      }
      return { content, stop_reason: 'tool_use' }
    }
    return text('已跨过第 40 轮并执行后续验证')
  })

  await agent.send('按账本节奏重放长时间原生构建任务')
  assert.equal(calls(), 42, '第 40 轮后必须继续请求，而不是直接 round_cap')
  assert.equal(agent.lastTurn.status, 'completed')
  assert.equal(agent.lastTurn.roundWindow, 2)
  const results = agent.messages
    .filter(message => Array.isArray(message.content))
    .flatMap(message => message.content)
    .filter(block => block.type === 'tool_result')
  assert.equal(results.length, 61, '账本中的 59 次工具调用，加上跨窗口验证与完成待办')
  assert.ok(results.some(result => String(result.content).includes('verify-after-40')))
  assert.doesNotMatch(printed.join('\n'), /exceeded 40 rounds/)
})

await check('one long user turn restates the goal by tool round', async () => {
  const { agent, calls } = await createAgent({ maxRounds: 8, maxRoundWindows: 1 }, call => {
    if (call <= 6) return glob(`goal-${call}`)
    return text('长回合执行完成')
  })
  await agent.send('在单个长回合里持续执行并守住原始目标')
  assert.equal(calls(), 7)
  const results = agent.messages
    .filter(message => Array.isArray(message.content))
    .flatMap(message => message.content)
    .filter(block => block.type === 'tool_result')
  assert.ok(
    results.some(result => String(result.content).includes('## 会话目标') && String(result.content).includes('守住原始目标')),
    '第六次工具往返后必须把首条用户目标重新推到上下文近端',
  )
  assert.equal(agent.lastTurn.endReason, 'completed')
})

await check('budget wrap-up continues after TodoWrite until a summary is produced', async () => {
  const { agent, calls } = await createAgent({ turnTokenBudget: 1 }, call => {
    if (call === 1) return { ...glob('budget-tool'), usage: { input_tokens: 2, output_tokens: 1 } }
    if (call === 2) {
      return {
        content: [{
          type: 'tool_use',
          id: 'wrap-todo',
          name: 'TodoWrite',
          input: { todos: [{ content: '下一轮从预算收尾处继续', status: 'pending', activeForm: '正在记录后续步骤' }] },
        }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 1, output_tokens: 1 },
      }
    }
    return text('预算收尾：已记录剩余步骤，下一轮先验证当前状态')
  })
  await agent.send('执行一个会撞 token 预算的任务')
  assert.equal(calls(), 3, 'TodoWrite 后必须再请求一次无工具总结，不能停在 tool_result')
  assert.equal(agent.lastTurn.endReason, 'budget')
  const assistantText = agent.messages
    .filter(message => message.role === 'assistant' && Array.isArray(message.content))
    .flatMap(message => message.content)
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  assert.match(assistantText, /预算收尾：已记录剩余步骤/)
})

await check('wall-clock budget aborts an in-flight model request and still wraps up', async () => {
  const { agent } = await createAgent({ turnTimeBudgetMs: 10 }, () => text('不应走到这里'))
  let calls = 0
  agent.client.createMessageStream = async ({ signal }) => {
    calls += 1
    if (calls > 1) return text('超时收尾：已保存会话，下一步从待办继续')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(text('这个迟到响应不能算正常完成')), 60)
      signal.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(signal.reason ?? new Error('aborted'))
      }, { once: true })
    })
  }
  await agent.send('执行一个模型请求会超过墙钟预算的任务')
  assert.equal(calls, 2, '第一次请求被预算中止后，只再发有界的收尾请求')
  assert.equal(agent.lastTurn.endReason, 'budget')
  assert.equal(agent.lastTurn.status, 'stopped')
  const assistantText = agent.messages
    .filter(message => message.role === 'assistant' && Array.isArray(message.content))
    .flatMap(message => message.content)
    .map(block => block.text ?? '')
    .join('\n')
  assert.match(assistantText, /超时收尾：已保存会话/)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
