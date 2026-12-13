
import './fixtures/temp-home.mjs'

import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { Agent } from '../src/agent.js'
import { executeTool } from '../src/tools.js'
import { enterAssistant, runAssistantTurn, uninstallAssistantTools } from '../src/assistant.js'
import { createRouteTool } from '../src/assistant-tools.js'
import { buildTaskBrief } from '../core/assistant/context.js'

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

function assistant(content, stopReason) {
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

uninstallAssistantTools()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
