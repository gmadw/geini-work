// AI生成

import './fixtures/temp-home.mjs'

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { Agent } from '../src/agent.ts'
import { Session } from '../src/session.ts'
import { runAdvisor } from '../src/advisor.ts'
import { addJob, BUSY_QUEUE_TTL_MS, loadCron, runDueJobs, saveCron } from '../src/cron.ts'
import { workspaceSignature, workspaceSnapshot } from '../src/workspace-signature.ts'

const execFileAsync = promisify(execFile)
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

async function makeAgent(cwd, events, prompt = '执行任务', config = {}) {
  const agent = new Agent({
    config: { model: 'mock', mock: true, permissionMode: 'bypassPermissions', ...config },
    cwd,
    session: null,
    mode: 'bypassPermissions',
    output: () => {},
    rawOutput: () => {},
    ask: async () => 'y',
    runtime: { hooks: {}, skills: new Map() },
    ledgerSink: (event, data) => events.push({ event, ...data }),
  })
  await agent.init()
  return agent
}

await check('workspace signature hashes file contents even when size and mtime are unchanged', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-workspace-hash-'))
  const file = path.join(dir, 'same.txt')
  try {
    await execFileAsync('git', ['init'], { cwd: dir })
    await writeFile(file, 'aaaa')
    const before = new Date('2026-01-01T00:00:00Z')
    await utimes(file, before, before)
    const first = await workspaceSignature(dir, [file])
    await writeFile(file, 'bbbb')
    await utimes(file, before, before)
    const second = await workspaceSignature(dir, [file])
    assert.notEqual(first, second, '内容变化不能藏在相同的 size:mtimeMs 后面')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('read-only research does not emit a workspace-stall nudge', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-read-progress-'))
  const events = []
  try {
    const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt']
    for (const file of files) await writeFile(path.join(dir, file), `${file}\n`)
    const agent = await makeAgent(dir, events, '只读调研四个文件')
    agent.client.setScenario([
      ...files.map((file, index) => ({
        role: 'assistant',
        content: [{ type: 'tool_use', id: `read-${index}`, name: 'Read', input: { file_path: path.join(dir, file) } }],
      })),
      { role: 'assistant', content: [{ type: 'text', text: '只读调研完成' }] },
    ])
    await agent.send('只读调研四个文件')
    assert.equal(events.some(event => event.event === 'workspace_stall'), false)
    assert.equal(agent.lastTurn.endReason, 'completed')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('execution rounds without any progress still emit a multi-signal nudge', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-exec-stall-'))
  const events = []
  try {
    const agent = await makeAgent(dir, events, '执行命令但没有任何新进展')
    agent.client.setScenario([
      ...Array.from({ length: 4 }, (_, index) => ({
        role: 'assistant',
        content: [{
          type: 'tool_use', id: `bash-${index}`, name: 'Bash',
          input: { command: 'echo same-result', description: `第 ${index} 次执行` },
        }],
      })),
      { role: 'assistant', content: [{ type: 'text', text: '执行收尾' }] },
    ])
    await agent.send('执行命令但没有任何新进展')
    const stall = events.find(event => event.event === 'workspace_stall')
    assert.ok(stall, '执行型任务没有新信息、测试、待办或工作区变化时仍应提醒')
    assert.equal(stall.rounds, 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('workspace snapshot reports degradation instead of silently returning an empty signature', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-workspace-degraded-'))
  try {
    const snapshot = await workspaceSnapshot(dir)
    assert.ok(snapshot.degraded.length > 0)
    assert.match(snapshot.degraded.join('\n'), /git/i)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('sidecar WAL recovers a real process crash and clears after the repaired commit', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-real-crash-wal-'))
  const script = path.join(dir, 'crash-wal.mjs')
  const sessionUrl = new URL('../src/session.ts', import.meta.url).href
  const done = { type: 'tool_result', tool_use_id: 'crash-done', content: '崩溃前已完成', is_error: false }
  await writeFile(script, `import { Session } from ${JSON.stringify(sessionUrl)}
const session = new Session(process.argv[2], { id: 'real-crash-wal' })
await session.appendMessage({ role: 'assistant', content: [
  { type: 'tool_use', id: 'crash-done', name: 'Read', input: { file_path: 'a' } },
  { type: 'tool_use', id: 'crash-pending', name: 'Bash', input: { command: 'sleep 10' } },
] })
await session.appendCheckpoint({ type: 'checkpoint', turn: 1, round: 1, completedToolUseIds: ['crash-done'], result: ${JSON.stringify(done)}, messagesVersion: 1 })
await session.append({ type: 'tool_started', id: 'crash-pending', name: 'Bash' })
process.exit(23)
`)
  try {
    let crash = null
    try {
      await execFileAsync(process.execPath, [script, dir])
    } catch (error) {
      crash = error
    }
    assert.equal(crash?.code, 23, '子进程必须在 tool_result 落盘前自行退出')

    const pending = await Session.load(dir, 'real-crash-wal')
    assert.equal(pending.events.some(event => event.type === 'checkpoint'), false)
    assert.equal(pending.walEvents.length, 1)
    const resumed = await Session.resumeMessages(dir, 'real-crash-wal')
    assert.deepEqual(
      resumed[1].content.map(block => [block.tool_use_id, block.is_error]),
      [['crash-done', false], ['crash-pending', true]],
    )
    assert.equal(resumed[1].content[0].content, '崩溃前已完成', 'WAL 结果优先于中断文案')
    assert.match(resumed[1].content[1].content, /uncertain/, '崩溃前已记录 tool_started 的未完工具必须提示副作用不确定')

    const session = new Session(dir, { id: 'real-crash-wal' })
    await session.appendMessage({ role: 'user', content: [done] })
    const committed = await Session.load(dir, 'real-crash-wal')
    assert.equal(committed.walEvents.length, 0)
    assert.equal(committed.events.some(event => event.type === 'checkpoint'), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('summary merges model sections deterministically without reprocessing host state', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-summary-merge-'))
  try {
    const agent = await makeAgent(dir, [])
    agent.client.mock = false
    agent.client.createMessage = async () => ({
      content: [{ type: 'text', text: [
        '## 会话意图', '新目标补充',
        '## 关键决策与发现', '新事实',
        '## 未解决的问题', '新问题',
        '## 下一步', '新下一步',
        '## 需保留的约束', '新约束',
      ].join('\n') }],
    })
    const anchor = [
      '## 会话目标（宿主从首条用户消息记录，权威，勿改写）', '宿主目标',
      '## 改过的文件（宿主从工具调用记录生成，权威，勿改写）', '- src/old.js',
      '## 会话意图', '旧目标',
      '## 关键决策与发现', '旧事实',
      '## 未解决的问题', '旧问题',
      '## 下一步', '旧下一步',
      '## 需保留的约束', '旧约束',
      '被压缩驱逐的原文仍留在会话记录里：需要细节时用 Recall 工具按关键词回取（scope="evicted"）。',
    ].join('\n')
    const merged = await agent.summarizeOlder([], '新增片段', { anchor })
    assert.match(merged, /旧事实/)
    assert.match(merged, /新事实/)
    assert.doesNotMatch(merged, /宿主目标|src\/old\.js|## 改过的文件/)
    assert.equal((merged.match(/## 会话意图/g) ?? []).length, 1)
    assert.equal((merged.match(/## 下一步/g) ?? []).length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('resume reconstructs artifact and failure traces from the session ledger', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-trace-resume-'))
  try {
    const session = new Session(dir, { id: 'trace-resume' })
    await session.ready
    await session.append({ type: 'ledger', event: 'tool_call', turn: 1, round: 1, id: 'w1', name: 'Write', input: { file_path: 'src/changed.js', content: 'x' } })
    await session.append({ type: 'ledger', event: 'tool_result', turn: 1, round: 1, id: 'w1', name: 'Write', ok: true })
    await session.append({ type: 'ledger', event: 'tool_call', turn: 1, round: 2, id: 'r1', name: 'Read', input: { file_path: 'missing.txt' } })
    await session.append({ type: 'ledger', event: 'tool_result', turn: 1, round: 2, id: 'r1', name: 'Read', ok: false, blockedBy: 'error' })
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
    agent.restoreMessages([{ role: 'user', content: '恢复历史轨迹后继续' }])
    agent.client.setScenario([
      { role: 'assistant', content: [{ type: 'text', text: '已核对：目标是恢复历史轨迹，当前工件和失败记录已恢复，下一步继续验证。' }] },
      { role: 'assistant', content: [{ type: 'text', text: '恢复完成' }] },
    ])
    await agent.send('继续')
    assert.match(agent.artifactSection(), /src\/changed\.js/)
    assert.match(agent.failureSection(), /missing\.txt/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('advisor can drill down an evicted original message', async () => {
  const entry = {
    name: 'Flagship', provider: 'openai', baseUrl: 'http://advisor.example/v1', apiKey: '',
    model: 'flagship-id', maxContextTokens: 200000, maxTokens: 16000, thinking: 'high',
  }
  const prompts = []
  const replies = [
    JSON.stringify({
      verdict: 'need_more_evidence', summary: '需要被驱逐的原文', evidence: [], issues: [],
      suggestions: [], assumptions: [], evidenceRequests: [], confidence: 'low',
      needMore: [{ kind: 'evicted', id: 1 }],
    }),
    JSON.stringify({
      verdict: 'agree', summary: '原文已核对', evidence: ['D1'], issues: [],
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
    evictedMessages: [{ role: 'user', content: '被压缩驱逐的关键原始需求：必须保留验收证据' }],
    input: { question: '被压缩的原始要求是什么？', includeDiff: false },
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
  assert.match(prompts[0], /evicted_summary/)
  assert.match(prompts[1], /被压缩驱逐的关键原始需求：必须保留验收证据/)
  assert.equal(result.report.verdict, 'agree')
})

await check('wall-clock budget terminates a long Bash tool and wraps up', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-tool-budget-'))
  const events = []
  try {
    const agent = await makeAgent(dir, events, '执行长工具', { turnTimeBudgetMs: 50 })
    agent.client.setScenario([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'long-bash', name: 'Bash', input: { command: 'sleep 5', timeout: 5000 } }] },
      { role: 'assistant', content: [{ type: 'text', text: '工具预算收尾：已保存当前状态，下一步从待办继续' }] },
    ])
    const started = Date.now()
    await agent.send('执行长工具')
    assert.ok(Date.now() - started < 2000, '不能让 5 秒工具绕过 50ms 墙钟预算')
    assert.equal(agent.lastTurn.endReason, 'budget')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('wall-clock budget kills a Bash command that omitted timeout instead of backgrounding it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geini-tool-budget-default-'))
  const events = []
  try {
    const agent = await makeAgent(dir, events, '执行长工具', { turnTimeBudgetMs: 50 })
    agent.client.setScenario([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'long-bash-default', name: 'Bash', input: { command: 'sleep 5' } }] },
      { role: 'assistant', content: [{ type: 'text', text: '工具预算收尾：已保存当前状态，下一步从待办继续' }] },
    ])
    const started = Date.now()
    await agent.send('执行长工具')
    assert.ok(Date.now() - started < 2000, '没写 timeout 的 5 秒命令不能绕过 50ms 墙钟预算')
    assert.equal(agent.lastTurn.endReason, 'budget')
    assert.equal(agent.backgroundJobs.size, 0, '墙钟掐断的命令必须当场结束，不能转后台继续改工作区')
    assert.equal(events.filter(event => event.event === 'background_start').length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

await check('cron model jobs have finite default token and time budgets with explicit cost overrides', async () => {
  const job = await addJob({ id: 'cron-budget-default', schedule: 'every 1h', prompt: '检查长任务' })
  assert.ok(job.turnTokenBudget > 0)
  assert.ok(job.turnTimeBudgetMs > 0)
  assert.equal(job.turnCostBudget, 0, '费用单价未知时明确记为不限，而不是静默使用全局默认')
  const custom = await addJob({
    id: 'cron-budget-custom', schedule: 'every 1h', prompt: '检查长任务',
    turnTokenBudget: 12345, turnCostBudget: 0.5, turnTimeBudgetMs: 6789,
  })
  assert.equal(custom.turnTokenBudget, 12345)
  assert.equal(custom.turnCostBudget, 0.5)
  assert.equal(custom.turnTimeBudgetMs, 6789)
  await assert.rejects(() => addJob({ schedule: 'every 1h', prompt: 'bad', turnTimeBudgetMs: -1 }), /turnTimeBudgetMs/)
})

await check('a busy cron job queues one follow-up run instead of running in parallel', async () => {
  await addJob({ id: 'cron-busy-queue', schedule: 'at 2020-01-01T00:00:00Z', prompt: '不要重入' })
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
  const [first, second] = await Promise.all([
    runDueJobs({ run }),
    runDueJobs({ run }),
  ])
  assert.equal(maxActive, 1, '同一个任务永远不能并行执行')
  assert.equal(runs, 1, '并发触发时只有拿到锁的那次真的跑')
  assert.ok([...first, ...second].some(result => result.queued === 'busy'), '另一次进队列而不是被直接丢掉')

  // 下一次轮询发现排队的那条：补跑一次，然后队列清空（latest-wins）。
  const third = await runDueJobs({ run })
  assert.equal(runs, 2, '忙时入队的那次在锁释放后补跑，且只补一次')
  assert.ok(third.some(result => result.queued === true))
  const fourth = await runDueJobs({ run })
  assert.equal(fourth.length, 0, '补跑完成后队列必须清空')
})

await check('an expired cron queue entry is dropped instead of being replayed', async () => {
  await addJob({ id: 'cron-queue-ttl', schedule: 'at 2020-01-01T00:00:00Z', prompt: '过期就别跑' })
  const data = await loadCron()
  const job = data.jobs.find(item => item.id === 'cron-queue-ttl')
  job.enabled = false
  job.nextRun = null
  const now = Date.now()
  job.pendingRun = { requestedAt: now - BUSY_QUEUE_TTL_MS - 1_000, expiresAt: now - 1_000 }
  await saveCron(data)
  const results = await runDueJobs({ run: async () => 'should-not-run' })
  assert.ok(results.some(result => result.skipped === 'queue_expired'))
  assert.equal(results.some(result => result.ok === true), false)
  const after = await loadCron()
  assert.equal(after.jobs.find(item => item.id === 'cron-queue-ttl')?.pendingRun, undefined)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
