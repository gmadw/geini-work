// 录制会话回放：把一次真实跑出来的会话留成 fixture，再用 mock 模型重跑同一串输入，
// 比对 transcript、工具调用顺序与账本事件序列。
// 它抓的是"单测全绿、产品却坏了"那一类：消息顺序、工具结果配对、会话落盘、transcript 渲染。
// 与函数级断言的分工：这里不关心某个函数返回什么，只关心用户最终看到的那串文字。
//
//   node test/session-replay.js            回放并比对
//   node test/session-replay.js --record   重新录制 fixture（模型或行为有意的变更后用）
import './fixtures/temp-home.mjs'

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

import { Agent } from '../src/agent.js'
import { Session } from '../src/session.js'
import { transcriptText } from '../core/transcript.ts'
import { projectStateDir } from '../src/config.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CASE = 'inspect-workspace'
const FIXTURE = path.join(HERE, 'fixtures', 'replay', `${CASE}.jsonl`)
const EXPECTED = path.join(HERE, 'fixtures', 'replay', `${CASE}.expected.json`)

const PROMPT = '看一下 src 下有哪些文件，再读一下 app.js'

// 录制时用的脚本化模型；回放时不用它，改从 fixture 里读回来的 assistant 消息。
const SCENARIO = [
  {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'replay_1', name: 'Glob', input: { pattern: 'src/*.js' } }],
  },
  {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'replay_2', name: 'Read', input: { file_path: 'src/app.js' } }],
  },
  {
    role: 'assistant',
    content: [{ type: 'text', text: 'src 下有 2 个文件，app.js 导出 answer = 42。' }],
  },
]

// 工作区必须由代码确定性建出来：录像与回放看到的文件系统一样，工具输出才可比。
async function buildWorkspace(dir) {
  await mkdir(path.join(dir, 'src'), { recursive: true })
  await writeFile(path.join(dir, 'src', 'app.js'), 'export const answer = 42\n')
  await writeFile(path.join(dir, 'src', 'util.js'), 'export function id(value) { return value }\n')
}

// 录像只留 message 事件：ts、耗时、费用、会话 id 都是噪声，留在 fixture 里只会制造假 diff。
function messageEventsOf(raw) {
  return raw
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .filter(event => event?.type === 'message')
}

function scenarioFrom(events) {
  return events.filter(event => event.message?.role === 'assistant').map(event => event.message)
}

function inputsFrom(events) {
  return events
    .filter(event => event.message?.role === 'user' && typeof event.message.content === 'string')
    .map(event => event.message.content)
}

// 快照只收"用户能感知"的部分：谁说了什么、调了哪些工具、账本记了哪些事件。
function snapshotOf(messages, events) {
  const toolCalls = []
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) if (block.type === 'tool_use') toolCalls.push(block.name)
  }
  const ledgerEvents = []
  for (const event of events) {
    if (event?.type !== 'ledger' || ledgerEvents.includes(event.event)) continue
    // 工作区快照的成败取决于宿主有没有 git / 能否 stat，同一份录像在别的机器上会假 diff。
    if (event.event === 'workspace_snapshot_degraded') continue
    ledgerEvents.push(event.event)
  }
  return {
    transcript: transcriptText(messages),
    roles: messages.map(message => message.role),
    toolCalls,
    ledgerEvents,
  }
}

async function runOnce(dir, { scenario = null, inputs = [PROMPT] } = {}) {
  const session = new Session(dir)
  const agent = new Agent({
    config: { model: 'mock', mock: true, permissionMode: 'default' },
    cwd: dir,
    session,
    mode: 'default',
    output: () => {},
    ask: async () => 'y',
  })
  await agent.init()
  if (scenario) agent.client.setScenario(scenario)
  const events = []
  const originalAppend = session.append.bind(session)
  session.append = async event => {
    events.push(event)
    return originalAppend(event)
  }
  for (const input of inputs) await agent.send(input)
  return { agent, events }
}

async function readFixture() {
  return messageEventsOf(await readFile(FIXTURE, 'utf8'))
}

async function withWorkspace(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), `geini-replay-${CASE}-`))
  try {
    await buildWorkspace(dir)
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    await rm(projectStateDir(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

async function record() {
  const result = await withWorkspace(async dir => {
    const { agent, events } = await runOnce(dir, { scenario: SCENARIO })
    return { snapshot: snapshotOf(agent.messages, events), events }
  })
  const messages = result.events.filter(event => event?.type === 'message')
  await mkdir(path.dirname(FIXTURE), { recursive: true })
  // 保持会话文件的形状（type + message），这样 fixture 也能被 Session.load 直接读回。
  await writeFile(FIXTURE, `${messages.map(event => JSON.stringify({ type: 'message', message: event.message })).join('\n')}\n`)
  await writeFile(EXPECTED, `${JSON.stringify(result.snapshot, null, 2)}\n`)
  return result.snapshot
}

export async function runReplay() {
  const fixture = await readFixture()
  const expected = JSON.parse(await readFile(EXPECTED, 'utf8'))
  return withWorkspace(async dir => {
    const { agent, events } = await runOnce(dir, {
      scenario: scenarioFrom(fixture),
      inputs: inputsFrom(fixture),
    })
    const actual = snapshotOf(agent.messages, events)
    try {
      assert.deepEqual(actual, expected)
    } catch (error) {
      throw new Error(
        `录制会话回放与 ${CASE}.expected.json 不一致：\n${error.message}\n` +
        '如果是行为的有意变更，跑 node test/session-replay.js --record 重新录制并评审 diff。',
      )
    }
    return actual
  })
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const recording = process.argv.includes('--record')
  const result = recording ? await record() : await runReplay()
  console.log(recording ? `recorded ${CASE}` : `replay ok: ${CASE}`)
  console.log(result.transcript)
}
