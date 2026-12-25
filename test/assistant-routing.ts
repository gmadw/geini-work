
import './fixtures/temp-home.mjs'

import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { Agent } from '../src/agent.ts'
import { executeTool } from '../src/tools.ts'
import { enterAssistant, runAssistantTurn, uninstallAssistantTools } from '../src/assistant.ts'
import { createRouteTool } from '../src/assistant-tools.ts'
import { buildTaskBrief } from '../core/assistant/context.ts'

const root = await mkdtemp(path.join(tmpdir(), 'geini-assistant-routing-'))
let passed = 0
let failed = 0
let scenarioSequence = 0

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

async function createRouter(config = {}) {
  const printed = []
  const agent = new Agent({
    config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions', ...config },
    cwd: root,
    session: null,
    mode: 'bypassPermissions',
    output: text => printed.push(text),
    rawOutput: text => printed.push(text),
    ask: async () => 'y',
    runtime: { hooks: {}, skills: new Map() },
  })
  await agent.init()
  const state = await enterAssistant(agent)
  return { agent, state, printed }
}

async function withWorkerScenario(scenario, run) {
  const file = path.join(root, `worker-scenario-${++scenarioSequence}.json`)
  await writeFile(file, JSON.stringify(scenario))
  const previous = process.env.GEINI_MOCK_SCRIPT
  process.env.GEINI_MOCK_SCRIPT = file
  try {
    return await run()
  } finally {
    if (previous === undefined) delete process.env.GEINI_MOCK_SCRIPT
    else process.env.GEINI_MOCK_SCRIPT = previous
  }
}

function assistant(content, stopReason = undefined) {
  return {
    role: 'assistant',
    content,
    ...(stopReason ? { stop_reason: stopReason } : {}),
  }
}

await check('task brief requires verifiable acceptance and evidence', async () => {
  const route = createRouteTool()
  assert.deepEqual(route.input_schema.properties.tasks.items.required, ['goal', 'acceptance'])
  const brief = buildTaskBrief({
    id: 't1',
    goal: '检查当前项目状态',
    files: [],
    constraints: [],
    dependsOn: [],
  })
  assert.match(brief, /验收标准/)
  assert.match(brief, /开始执行前先根据目标补出具体、可验证的完成条件/)
  assert.match(brief, /收尾前逐项核对验收标准/)
  assert.match(brief, /不能用“已完成”掩盖/)
  // 事项摘录与续用块都要进 brief：执行 Agent 看不到 Router 的对话，只能从这两块拿到跨任务背景。
  const carried = buildTaskBrief(
    { id: 't2', goal: '按新要求改文档', files: [], constraints: [], dependsOn: [] },
    { space: '事项：发布检查\n约定：只在周二发版', carry: '上一次：已经改完正文' },
  )
  assert.match(carried, /## 事项简报/)
  assert.match(carried, /只在周二发版/)
  assert.match(carried, /## 这件事之前做到哪了/)
  assert.match(carried, /已经改完正文/)
})

await check('Route accepts only a worker that actually completed', async () => {
  const { agent, state } = await createRouter()
  await withWorkerScenario([
    assistant([{ type: 'text', text: '已检查，证据为 TEST-OK' }]),
  ], async () => {
    const report = await executeTool('Route', {
      tasks: [{ id: 'ok', goal: '独立检查工作区', acceptance: '结论中包含 TEST-OK 证据' }],
    }, agent.ctx)
    assert.match(report, /1 个完成/)
    assert.match(report, /TEST-OK/)
  })
  assert.equal(state.round.results[0].ok, true)
  assert.equal(state.round.results[0].status, 'completed')
  assert.equal(state.round.results[0].endReason, 'completed')
})

await check('Route reports round_cap instead of silently accepting a stopped worker', async () => {
  const { agent, state } = await createRouter({ maxRounds: 1, maxRoundWindows: 1 })
  await withWorkerScenario([
    assistant([{ type: 'tool_use', id: 'scan', name: 'Glob', input: { pattern: '**/*' } }]),
    assistant([{ type: 'text', text: '不应被当成完成' }]),
  ], async () => {
    const report = await executeTool('Route', {
      tasks: [{ id: 'capped', goal: '检查并验证整个工作区', acceptance: '完成检查并输出验证结果' }],
    }, agent.ctx)
    assert.match(report, /0 个完成/)
    assert.match(report, /未正常完成（round_cap）/)
  })
  assert.equal(state.round.results[0].ok, false)
  assert.equal(state.round.results[0].status, 'stopped')
  assert.equal(state.round.results[0].endReason, 'round_cap')
})

await check('Route does not accept a completed reply with open worker todos', async () => {
  const { agent, state } = await createRouter()
  await withWorkerScenario([
    assistant([{
      type: 'tool_use',
      id: 'todo-open',
      name: 'TodoWrite',
      input: { todos: [{ id: 'verify', content: '运行完整验证', activeForm: '正在运行完整验证', status: 'pending' }] },
    }]),
    assistant([{ type: 'text', text: '代码已改，但验证尚未执行' }]),
  ], async () => {
    const report = await executeTool('Route', {
      tasks: [{ id: 'unfinished', goal: '修改并完整验证', acceptance: '完整测试通过' }],
    }, agent.ctx)
    assert.match(report, /0 个完成/)
    assert.match(report, /仍有 1 项未完成待办/)
    assert.match(report, /运行完整验证/)
  })
  assert.equal(state.round.results[0].ok, false)
  assert.deepEqual(state.round.results[0].openTodos, ['运行完整验证'])
})

await check('assistant turn carries a detailed brief through a real worker and summarizes', async () => {
  const { agent, state, printed } = await createRouter()
  agent.client.setScenario([
    assistant([{
      type: 'tool_use',
      id: 'route-detailed',
      name: 'Route',
      input: {
        tasks: [{
          id: 'inspect',
          goal: '独立检查当前工作区并汇报关键事实',
          context: '用户需要项目现状，不要修改文件',
          acceptance: '返回检查结论和可核对证据',
          constraints: ['只读，不写文件'],
        }],
      },
    }]),
    assistant([{ type: 'text', text: '汇总：子代理已交付检查结果和证据' }]),
  ])
  await withWorkerScenario([
    assistant([{ type: 'text', text: '检查完成，证据为 WORKER-EVIDENCE' }]),
  ], () => runAssistantTurn(agent, '帮我看看项目现状，只要只读检查'))
  assert.equal(state.cycle.dispatched, 1)
  assert.equal(state.cycle.history[0].ok, 1)
  assert.equal(state.cycle.history[0].failed, 0)
  assert.ok(state.timeline.entries.some(entry => entry.source === 'agent:inspect' && entry.text.includes('WORKER-EVIDENCE')))
  assert.match(printed.join(''), /汇总：子代理已交付检查结果和证据/)
})

await check('router round budget stops investigation but keeps dispatch free', async () => {
  const { agent, state, printed } = await createRouter()
  const scenario = []
  for (let index = 0; index < 7; index += 1) {
    scenario.push(assistant([{ type: 'tool_use', id: `look-${index}`, name: 'Perceive', input: { query: `look-${index}` } }]))
  }
  scenario.push(assistant([{ type: 'text', text: '调查够了，直接给结论' }]))
  agent.client.setScenario(scenario)
  await agent.send('看看现在有什么可做的')
  assert.equal(state.budget.rounds, 7, '七批调查各算一轮')
  assert.equal(state.budget.blocked, 1, '第 7 轮调查被宿主拒绝')
  assert.match(printed.join(''), /router round budget/, '提醒只写一行旁注，不冒充用户可见答复')
})

await check('the first assistant round receives a host state block instead of a Perceive round trip', async () => {
  const { agent, state } = await createRouter()
  agent.ctx.todos = [{ content: '补状态块', status: 'pending', activeForm: '' }]
  agent.client.setScenario([assistant([{ type: 'text', text: '好' }])])
  await runAssistantTurn(agent, '把缺口补上')
  const injected = agent.messages.find(
    message => message.role === 'user' && typeof message.content === 'string' && message.content.startsWith('<router-state>'),
  )
  assert.ok(injected, '第一轮要先收到宿主状态块')
  assert.match(injected.content, /本块由宿主生成/)
  assert.match(injected.content, /补状态块/)
  assert.equal(state.budget.rounds, 0, '模型没有为了看状态多花一轮工具')
})

await check('a system-woken turn with nothing to say is recorded silent', async () => {
  const printed = []
  const agent = new Agent({
    config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions' },
    cwd: root,
    session: null,
    mode: 'bypassPermissions',
    output: text => printed.push(text),
    rawOutput: text => printed.push(text),
    ask: async () => 'y',
    runtime: { hooks: {}, skills: new Map() },
    wakeReason: 'cron',
  })
  await agent.init()
  agent.client.setScenario([assistant([{ type: 'text', text: '   ' }])])
  await agent.send('[System CronTask] 检查发布状态')
  assert.equal(agent.lastTurn.silent, true)
  assert.equal(agent.lastTurn.silentReason, 'nothing_to_report')
  assert.equal(printed.join('').trim(), '', '静默轮不往输出通道写任何东西')
})

await check('Route marks a worker that changed files without verification', async () => {
  const { agent, state } = await createRouter()
  await withWorkerScenario([
    assistant([{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 'gate.txt', content: 'x' } }]),
    assistant([{ type: 'text', text: '改完了' }]),
  ], async () => {
    const report = await executeTool('Route', {
      tasks: [{ id: 'edit', goal: '写一个 gate.txt 文件', acceptance: '文件存在' }],
    }, agent.ctx)
    assert.match(report, /未验证/, `派发结果第一行就要标出未验证：${JSON.stringify(state.round.results[0])}\n${report}`)
  })
  assert.equal(state.round.results[0].verification, 'unverified')
})

await check('the injected state block is recorded in the session and the ledger', async () => {
  const { Session } = await import('../src/session.ts')
  const { readFile } = await import('node:fs/promises')
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-state-block-'))
  const session = new Session(dir, { id: 'state-block' })
  const agent = new Agent({
    config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions' },
    cwd: dir,
    session,
    mode: 'bypassPermissions',
    output: () => {},
    rawOutput: () => {},
    ask: async () => 'y',
    runtime: { hooks: {}, skills: new Map() },
  })
  await agent.init()
  await enterAssistant(agent)
  agent.client.setScenario([assistant([{ type: 'text', text: '收到' }])])
  await runAssistantTurn(agent, '看一下项目')

  const raw = await readFile(session.file, 'utf8')
  // 硬约束：进入模型请求的内容都要能溯源。状态块既要在会话里，也要有一笔 injection 账本。
  assert.match(raw, /<router-state>/, '状态块必须落进会话文件')
  const ledger = raw
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .filter(event => event.type === 'ledger')
  const injected = ledger.find(event => event.event === 'injection' && event.reason === 'state_block')
  assert.ok(injected, '状态块要能在账本里溯源')
  assert.equal(injected.chars, agent.messages[0].content.length, '账本记的字符数与会话里那条消息一致')
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

await check('Route writes a resumable task record and a follow-up continues it', async () => {
  const { readFile } = await import('node:fs/promises')
  const { agent } = await createRouter()
  const recordFile = id => path.join(root, '.geini', 'assistant', 'tasks', `${id}.json`)

  await withWorkerScenario([assistant([{ type: 'text', text: '第一版完成，证据 FIRST' }])], async () => {
    await executeTool('Route', { tasks: [{ id: 'doc', goal: '写文档', acceptance: '有文档' }] }, agent.ctx)
  })
  const first = JSON.parse(await readFile(recordFile('doc'), 'utf8'))
  assert.equal(first.id, 'doc')
  assert.ok(first.messages.length >= 2, '任务记录要能续用对话')
  assert.match(first.conclusion, /FIRST/)

  await withWorkerScenario([assistant([{ type: 'text', text: '第二版完成' }])], async () => {
    const report = await executeTool('Route', {
      tasks: [{ id: 'doc-2', goal: '按新要求改文档', acceptance: '有更新', continues: 'doc' }],
    }, agent.ctx)
    assert.match(report, /续用上次对话/, '派出结果要标出这是续用')
  })
  const second = JSON.parse(await readFile(recordFile('doc-2'), 'utf8'))
  assert.equal(second.previous, 'doc')
  const brief = second.messages.find(
    message => typeof message.content === 'string' && message.content.includes('这件事之前做到哪了'),
  )
  assert.ok(brief, '续用的 brief 里要有"之前做到哪"')
  assert.match(brief.content, /FIRST/, '续用块带上上次的结论')
  assert.ok(
    second.messages.some(message => JSON.stringify(message.content).includes('第一版完成')),
    '上次的对话被接到了新一版里',
  )
})

uninstallAssistantTools()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
