
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = await mkdtemp(path.join(tmpdir(), 'geini-long-quality-'))
process.env.GEINI_HOME = path.join(root, 'home')
process.env.GEINI_CONFIG_FILE = path.join(root, 'config.json')
process.env.GEINI_MODEL_REGISTRY = path.join(root, 'models.json')
process.env.GEINI_AGENTS_HOME = path.join(root, 'agents')

const { Agent } = await import('../src/agent.js')
const { addJob, runDueJobs } = await import('../src/cron.js')

const results = []
const usage = () => ({ input_tokens: 10, output_tokens: 1 })
const text = value => ({ role: 'assistant', content: [{ type: 'text', text: value }], usage: usage() })
const glob = index => ({
  role: 'assistant',
  content: [{ type: 'tool_use', id: `quality-${index}`, name: 'Glob', input: { pattern: `quality-${index}` } }],
  usage: usage(),
})

async function makeAgent(config = {}) {
  const agent = new Agent({
    config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions', ...config },
    cwd: root,
    session: null,
    mode: 'bypassPermissions',
    output: () => {},
    rawOutput: () => {},
    ask: async () => 'y',
    runtime: { hooks: {}, skills: new Map() },
  })
  await agent.init()
  return agent
}

async function scenario(name, run) {
  try {
    const result = await run()
    results.push({ name, success: true, tokens: 0, evidenceExpected: 0, evidenceFound: 0, ...result })
  } catch (error) {
    results.push({ name, success: false, tokens: 0, evidenceExpected: 0, evidenceFound: 0, error: error.message })
  }
}

await scenario('55 个工具轮与跨窗口续跑', async () => {
  const agent = await makeAgent({ maxRounds: 40, maxRoundWindows: 2 })
  agent.client.setScenario([...Array.from({ length: 55 }, (_, index) => glob(index)), text('55 个工具轮完成')])
  await agent.send('质量基准：连续执行 55 个工具轮')
  assert.equal(agent.lastTurn.endReason, 'completed')
  assert.equal(agent.lastTurn.roundWindow, 2)
  assert.equal(agent.lastTurn.rounds, 56)
  return { tokens: agent.turnUsage.total, rounds: agent.lastTurn.rounds }
})

await scenario('连续四次压缩的证据完整率', async () => {
  const agent = await makeAgent({ maxContextTokens: 2000 })
  agent.goal = '质量基准：连续压缩仍保留工件与历史锚点'
  agent.round = 1
  await agent.runTool({
    id: 'quality-write', name: 'Write',
    input: { file_path: path.join(root, 'evidence.txt'), content: 'evidence' },
  })
  for (let round = 0; round < 4; round += 1) {
    agent.messages.push({ role: 'user', content: `marker-${round} ${'x'.repeat(400)}` })
    for (let index = 0; index < 8; index += 1) {
      agent.messages.push({ role: index % 2 ? 'assistant' : 'user', content: `delta-${round}-${index} ${'y'.repeat(300)}` })
    }
    const compacted = await agent.maybeCompact({ force: true })
    assert.equal(compacted.compacted, true)
  }
  const summary = agent.messages[0].content
  const expected = ['evidence.txt', 'marker-0', 'marker-1', 'marker-2', 'marker-3']
  const found = expected.filter(value => summary.includes(value)).length
  assert.equal((summary.match(/## 改过的文件/g) ?? []).length, 1, '宿主分区不能在压缩链中重复')
  assert.equal(found, expected.length, `压缩证据缺失：${expected.filter(value => !summary.includes(value)).join(', ')}`)
  return { evidenceExpected: expected.length, evidenceFound: found }
})

await scenario('墙钟预算在长时间工具中触发', async () => {
  const agent = await makeAgent({ turnTimeBudgetMs: 50 })
  agent.client.setScenario([
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'quality-long-bash', name: 'Bash', input: { command: 'sleep 5', timeout: 5000 } }],
      usage: usage(),
    },
    text('工具预算收尾：已保存状态'),
  ])
  await agent.send('质量基准：工具中触发墙钟预算')
  assert.equal(agent.lastTurn.endReason, 'budget')
  return { tokens: agent.turnUsage.total }
})

await scenario('cron 并发触发只跑一次并入队一次', async () => {
  await addJob({ id: `quality-no-reentry-${Date.now()}`, schedule: 'at 2020-01-01T00:00:00Z', prompt: '质量基准' })
  let runs = 0
  let active = 0
  let maxActive = 0
  const run = async () => {
    runs += 1
    active += 1
    maxActive = Math.max(maxActive, active)
    await new Promise(resolve => setTimeout(resolve, 50))
    active -= 1
    return 'done'
  }
  const [first, second] = await Promise.all([runDueJobs({ run, persist: false }), runDueJobs({ run, persist: false })])
  assert.equal(maxActive, 1, '同一个任务不能并行执行')
  assert.equal(runs, 1)
  assert.ok([...first, ...second].some(result => result.queued === 'busy'), '忙时那次要入队而不是被丢掉')
  return {}
})

const succeeded = results.filter(result => result.success).length
const totalTokens = results.reduce((sum, result) => sum + result.tokens, 0)
const evidenceExpected = results.reduce((sum, result) => sum + result.evidenceExpected, 0)
const evidenceFound = results.reduce((sum, result) => sum + result.evidenceFound, 0)
const report = {
  generatedAt: new Date().toISOString(),
  summary: {
    successRate: results.length ? succeeded / results.length : 0,
    succeeded,
    scenarios: results.length,
    tokensPerTask: results.length ? totalTokens / results.length : 0,
    totalTokens,
    evidenceCompleteness: evidenceExpected ? evidenceFound / evidenceExpected : 1,
    evidenceFound,
    evidenceExpected,
  },
  scenarios: results,
}
const percent = value => `${(value * 100).toFixed(1)}%`
const markdown = [
  '# geini 长任务质量基准',
  '',
  `生成时间：${report.generatedAt}`,
  '',
  `- 场景成功率：${succeeded}/${results.length}（${percent(report.summary.successRate)}）`,
  `- Tokens per task（含 cron 场景的平均值）：${report.summary.tokensPerTask.toFixed(1)}`,
  `- 压缩后证据完整率：${evidenceFound}/${evidenceExpected}（${percent(report.summary.evidenceCompleteness)}）`,
  '',
  '| 场景 | 结果 | Tokens | 证据 | 备注 |',
  '| --- | --- | ---: | ---: | --- |',
  ...results.map(result => `| ${result.name} | ${result.success ? '通过' : '失败'} | ${result.tokens} | ${result.evidenceFound}/${result.evidenceExpected} | ${result.error ?? '—'} |`),
  '',
  '```json',
  JSON.stringify(report, null, 2),
  '```',
  '',
].join('\n')

const outIndex = process.argv.indexOf('--out')
if (outIndex >= 0 && process.argv[outIndex + 1]) {
  await writeFile(process.argv[outIndex + 1], markdown, 'utf8')
  console.log(`wrote ${process.argv[outIndex + 1]}`)
} else {
  console.log(markdown)
}
if (succeeded !== results.length || report.summary.evidenceCompleteness < 1) process.exitCode = 1
