
import './fixtures/temp-home.mjs'

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { groupTurns } from '../core/ledger.ts'
import { Agent } from '../src/agent.ts'
import { renderReplay } from '../core/ledger-render.ts'
import { runAdvisor } from '../src/advisor.ts'
import { parseAdvisorReport } from '../core/advisor.ts'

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

const usage = (input, output) => ({
  input,
  output,
  total: input + output,
  cacheRead: 0,
  cacheWrite: 0,
  inputTotal: input,
  known: true,
})

const cost = total => ({ input: 0, output: 0, cache: 0, total, currency: 'CNY' })

await check('ledger totals include delegated usage and replay exposes the child trace', async () => {
  const entries = [
    { type: 'ledger', event: 'turn_start', turn: 1, prompt: '长任务' },
    { type: 'ledger', event: 'model_response', turn: 1, round: 1, usage: usage(10, 2), cost: cost(1) },
    {
      type: 'ledger',
      event: 'subagent_end',
      turn: 1,
      kind: 'task',
      id: '探查子任务',
      ok: true,
      endReason: 'completed',
      rounds: 2,
      usage: usage(7, 3),
      cost: cost(0.5),
      durationMs: 20,
      trace: [{ round: 1, name: 'Read', arg: 'README.md', ok: true, preview: 'geini work' }],
    },
    { type: 'ledger', event: 'turn_end', turn: 1, usage: usage(10, 2), cost: cost(1) },
  ]
  const [turn] = groupTurns(entries)
  assert.equal(turn.usage.total, 22, '父代理 12 + 子代理 10，完整任务成本不能漏掉子代理')
  assert.equal(turn.cost.total, 1.5)
  assert.equal(turn.subagents.length, 1)

  const replay = renderReplay(entries, { full: true })
  assert.match(replay, /探查子任务/)
  assert.match(replay, /Read/)
  assert.match(replay, /README\.md/)
  assert.match(replay, /geini work/)
})

await check('advisor can drill down a subagent trace by id', async () => {
  const entry = {
    name: 'Flagship', provider: 'openai', baseUrl: 'http://advisor.example/v1', apiKey: '',
    model: 'flagship-id', maxContextTokens: 200000, maxTokens: 16000, thinking: 'high',
  }
  const subagents = [{
    kind: 'task', id: '探查子任务', ok: true, endReason: 'completed', rounds: 1,
    usage: usage(7, 3), cost: cost(0.5),
    trace: [{ round: 1, name: 'Read', arg: 'README.md', ok: true, preview: 'child evidence' }],
  }]
  const prompts = []
  const replies = [
    JSON.stringify({
      verdict: 'need_more_evidence', summary: '需要子代理原始轨迹', evidence: [], issues: [],
      suggestions: [], assumptions: [], evidenceRequests: [], confidence: 'low',
      needMore: [{ kind: 'subagent', id: '探查子任务' }],
    }),
    JSON.stringify({
      verdict: 'agree', summary: '子代理证据已核对', evidence: ['D1'], issues: [],
      suggestions: [], assumptions: [], evidenceRequests: [], confidence: 'high', needMore: [],
    }),
  ]
  const result = await runAdvisor({
    config: {
      advisorModel: 'Flagship',
      advisorModelKey: { name: 'Flagship', provider: 'openai', baseUrl: 'http://advisor.example/v1', model: 'flagship-id' },
      advisorEvidenceMaxChars: 20000,
    },
    cwd: process.cwd(),
    messages: [],
    subagents,
    input: { question: '子代理实际做了什么？', includeDiff: false },
    followUp: true,
    loadRegistry: async () => ({ models: [entry] }),
    clientFactory: () => ({
      createMessage: async request => {
        prompts.push(request.messages[0].content)
        return { content: [{ type: 'text', text: replies[prompts.length - 1] }], usage: {} }
      },
    }),
  })
  assert.equal(result.attempts, 2)
  assert.match(prompts[0], /subagent_summary/)
  assert.match(prompts[1], /subagent_trace/)
  assert.match(prompts[1], /README\.md/)
  assert.match(prompts[1], /child evidence/)
  assert.equal(result.report.verdict, 'agree')
})

await check('advisor downgrades an unsupported block verdict', () => {
  const report = parseAdvisorReport(JSON.stringify({
    verdict: 'block', summary: '没有证据却要求停止', issues: [], confidence: 'high', needMore: [],
  }), [])
  assert.equal(report.verdict, 'need_more_evidence')
  assert.match(report.formatWarning, /没有引用任何证据/)
})

await check('resume enforces a read-only restatement phase before execution', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-resume-p0-'))
  const blocked = path.join(dir, 'blocked-before-restate.txt')
  const executed = path.join(dir, 'executed-after-restate.txt')
  try {
    const agent = new Agent({
      config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions' },
      cwd: dir,
      session: null,
      mode: 'bypassPermissions',
      output: () => {},
      rawOutput: () => {},
      ask: async () => 'y',
      runtime: { hooks: {}, skills: new Map() },
    })
    await agent.init()
    agent.restoreMessages([
      { role: 'user', content: '原始目标：继续长任务' },
      { role: 'assistant', content: [{ type: 'text', text: '历史执行到一半' }] },
    ])
    const scenario = [
      { content: [{ type: 'tool_use', id: 'early-write', name: 'Write', input: { file_path: blocked, content: 'bad' } }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: '已核对：原始目标是继续长任务；历史只恢复了一半，下一步先验证现状再执行。' }], stop_reason: 'end_turn' },
      { content: [{ type: 'tool_use', id: 'after-restate', name: 'Write', input: { file_path: executed, content: 'ok' } }], stop_reason: 'tool_use' },
      { content: [{ type: 'tool_use', id: 'after-write-test', name: 'Bash', input: { command: 'echo test' } }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: '复述完成后再执行，续跑完成' }], stop_reason: 'end_turn' },
      // echo test 不是真实验证：宿主会在写后追问一次验证状态，模型如实说明即可收尾。
      { content: [{ type: 'text', text: '已复核：executed-after-restate.txt 已写出，但 echo test 不算真实验证，尚未运行完整测试。' }], stop_reason: 'end_turn' },
    ]
    const requested = []
    agent.client.createMessageStream = async ({ tools }) => {
      requested.push(tools.map(tool => tool.name))
      return scenario[requested.length - 1]
    }
    await agent.send('继续')
    assert.equal(requested.length, 6, '复述文本不能直接结束用户请求，必须进入第二阶段继续执行；写完还要有一次验证，伪验证会触发一次追问')
    assert.equal(requested[0].includes('Write'), false, '复述阶段只暴露只读工具')
    assert.equal(requested[2].includes('Write'), true, '复述完成后恢复执行工具')
    assert.equal(requested[4].includes('Write'), true, '验证轮之后工具表不收缩')
    assert.equal(requested[5].includes('Write'), true, '追问验证状态的提醒轮也不收缩工具表')
    await assert.rejects(() => readFile(blocked, 'utf8'), /ENOENT/)
    assert.equal(await readFile(executed, 'utf8'), 'ok')
    const early = agent.messages
      .filter(message => Array.isArray(message.content))
      .flatMap(message => message.content)
      .find(block => block.type === 'tool_result' && block.tool_use_id === 'early-write')
    assert.equal(early.is_error, true)
    assert.match(String(early.content), /复述/)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
