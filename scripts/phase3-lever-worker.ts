// AI生成
// 逐杠杆 A/B worker：独立 GEINI_HOME / 工作区，复用真实 Agent、Route 与 Verify 路径。
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return acc
}, []))
const runRoot = await mkdtemp(path.join(tmpdir(), 'geini-lever-ab-'))
const geiniHome = path.join(runRoot, 'home')
const cwd = path.join(runRoot, 'ws')
await mkdir(geiniHome, { recursive: true })
await mkdir(cwd, { recursive: true })
process.env.GEINI_HOME = geiniHome
delete process.env.GEINI_CONFIG_FILE
delete process.env.GEINI_MODEL_REGISTRY
const modelConfig = JSON.parse(process.env.AB_MODEL_JSON || '{}')
delete process.env.AB_MODEL_JSON
const rootDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const lever = String(args.lever || '')
const strategy = String(args.strategy || 'legacy')
const seed = Number(args.seed || 1)

const { Agent } = await import('../src/agent.ts')
const { Session } = await import('../src/session.ts')
const { createClient } = await import('../src/llm.ts')
const { resolveLeverConfig } = await import('../core/levers.ts')
const { leverFixture } = await import('./lever-fixtures.ts')
const { insightsCacheFile } = await import('../src/insights.ts')
const { saveHandoffBundle } = await import('../src/assistant-handoff-store.ts')
const { prepareDispatch, runDispatch } = await import('../src/assistant-dispatch.ts')
const { spawnWorker } = await import('../src/assistant-worker.ts')
const { executeRunDispatch } = await import('../src/assistant-run-executor.ts')
const { makeTaskStates } = await import('../src/assistant-run-plans.ts')
const { normalizeStoredRun } = await import('../core/assistant/runs.ts')
const { createTimeline } = await import('../core/assistant/timeline.ts')
const { createVerifyTool } = await import('../src/verify.ts')
const { verifyReportOverall } = await import('../core/completion-gate.ts')
const { gitRun } = await import('../src/assistant-worktree.ts')
const { addUsage, normalizeUsage } = await import('../core/ledger.ts')

const fixture: any = leverFixture(lever)
const selected = resolveLeverConfig(lever, strategy)
const roleModel = 'phase3-role-model'
await writeFile(path.join(geiniHome, 'models.json'), JSON.stringify({
  models: [{ name: roleModel, provider: modelConfig.provider, baseUrl: modelConfig.baseUrl, model: modelConfig.model, apiKey: modelConfig.apiKey }],
}), 'utf8')
if (lever === 'best-of-n') {
  await gitRun(cwd, ['init'])
  await gitRun(cwd, ['config', 'user.name', 'geini A/B'])
  await gitRun(cwd, ['config', 'user.email', 'geini-ab@localhost'])
}
for (const [name, body] of Object.entries(fixture.files ?? {})) {
  const target = path.join(cwd, name)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, String(body), 'utf8')
}
if (fixture.repairCache) {
  const file = insightsCacheFile(cwd)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ version: 1, files: {}, repairs: [fixture.repairCache] }), 'utf8')
}
if (lever === 'best-of-n') {
  await gitRun(cwd, ['add', '-A'])
  await gitRun(cwd, ['commit', '-m', 'fixture baseline'])
}
let initialHandoffs = {}
if (fixture.handoff) {
  const saved = await saveHandoffBundle({
    baseCwd: cwd, keys: ['upstream'],
    manifest: { ...fixture.handoff.manifest, projectPath: cwd }, patchText: fixture.handoff.patch,
  })
  initialHandoffs = { upstream: saved }
}

const realSession = new Session(cwd)
const ledgerEvents = []
const session = new Proxy(realSession, {
  get(target, prop) {
    if (prop === 'append') return event => { ledgerEvents.push(event); return target.append(event) }
    const value = target[prop]
    return typeof value === 'function' ? value.bind(target) : value
  },
})
const newMeter = () => ({ calls: 0, usage: null })
const mainMeter = newMeter()
const roleMeter = newMeter()
const track = (client, meter) => {
  const create = client.createMessage.bind(client)
  const stream = client.createMessageStream.bind(client)
  const note = response => {
    meter.calls += 1
    const usage = normalizeUsage(response?.usage ?? {})
    meter.usage = meter.usage ? addUsage(meter.usage, usage) : { ...usage }
    return response
  }
  client.createMessage = async payload => note(await create(payload))
  client.createMessageStream = async payload => note(await stream(payload))
  return client
}
const config = {
  ...modelConfig, thinkingMode: 'off', maxTokens: 8192, maxRounds: 14,
  permissionMode: 'bypassPermissions', ...selected.agent,
}
const agent = new Agent({
  config, cwd, session, mode: 'bypassPermissions', output: () => {}, rawOutput: () => {}, ask: async () => 'y',
  runtime: { hooks: {}, skills: new Map(), memory: [] },
  advisorClientFactory: roleConfig => {
    const client = createClient(roleConfig)
    if (modelConfig.mock) client.mock = false
    return track(client, roleMeter)
  },
})
track(agent.client, mainMeter)
await agent.init()

const mechanism: any = {}
let taskSuccess = false
let sendError = null
let overall = 'unknown'
const startedAt = Date.now()

async function runAgentFixture() {
  if (fixture.preflightEdit) {
    const result = await agent.runTool({ type: 'tool_use', id: 'preflight-edit', name: 'Edit', input: fixture.preflightEdit })
    mechanism.onlineHint = String(result.content ?? '').includes('[verified repair history]')
    mechanism.editFeedback = String(result.content ?? '').includes('[closest 1:')
    mechanism.strictUnreadBlock = String(result.content ?? '').includes('has not been Read')
  }
  for (let index = 0; index < (fixture.preflightFailures ?? 0); index += 1) {
    await agent.runTool({ type: 'tool_use', id: `failure-${index}`, name: 'Edit', input: { file_path: 'answer.ts', old_string: `missing-${index}`, new_string: 'x' } })
  }
  if (fixture.compactMessages) {
    agent.messages = fixture.compactMessages.map(message => ({ ...message }))
    for (const message of agent.messages) await realSession.append({ type: 'message', message })
    await agent.maybeCompact({ force: true })
  }
  await agent.send(fixture.prompt)
  const grade = fixture.grade
  if (grade?.file) {
    const text = await readFile(path.join(cwd, grade.file), 'utf8').catch(() => '')
    taskSuccess = text.includes(grade.includes)
  }
  mechanism.staticDiagnostics = agent.messages.some(message => JSON.stringify(message).includes('[static diagnostics:'))
  mechanism.symbolCalls = agent.messages.reduce((count, message) => count + (Array.isArray(message.content)
    ? message.content.filter(block => ['RepoOutline', 'FindSymbol'].includes(block?.name)).length : 0), 0)
  mechanism.summarizerModelCalls = roleMeter.calls
  overall = taskSuccess ? 'pass' : 'fail'
}

async function runStrictFixture() {
  agent.unattended = true
  agent.unattendedGrant = ['bypassPermissions']
  const patchPath = path.join(cwd, 'current.diff')
  await writeFile(patchPath, 'diff --git a/answer.ts b/answer.ts\n+++ b/answer.ts\n+export const answer = 42\n', 'utf8')
  const calls = []
  const state = {
    agent, registry: { projects: [{ name: 'ws', path: cwd }], agents: [] }, maxParallel: 1,
    supervise: false, supervisionMaxRounds: 1, timeline: createTimeline(),
    spawnWorker: async (task, options) => {
      calls.push({ continues: task.continues, goal: task.goal })
      if (calls.length === 1) return { ...fixture.firstOutcome, handoff: { patchPath, files: ['answer.ts'] } }
      return spawnWorker(state, task, options)
    },
  }
  const prepared = await prepareDispatch(state, { tasks: [fixture.task] }, { checkRepeats: false })
  const run = normalizeStoredRun({
    id: `strict-${seed}`, sessionId: realSession.id, title: 'strict', background: true, action: 'route',
    status: 'queued', createdAt: Date.now(), updatedAt: Date.now(), tasks: makeTaskStates(prepared, `strict-${seed}`),
  })
  await executeRunDispatch({
    run, prepared, state, ctx: null, controller: new AbortController(), background: true,
    initialInherited: {}, initialHandoffs: {}, isClosing: () => false, isCancelled: () => false,
    enqueueAsk: async () => 'y', persistNow: async () => {}, persistLater: () => {}, scheduleEmit: () => {},
  })
  const entry = run.tasks[0]
  mechanism.status = entry.status
  mechanism.continues = calls[1]?.continues ?? null
  mechanism.cleanContinuation = calls[1]?.continues === '' && calls[1]?.goal.includes('干净上下文严格整改')
  taskSuccess = entry.status === fixture.grade.status
    && (strategy === 'next' ? mechanism.cleanContinuation : !mechanism.cleanContinuation)
  overall = entry.status === 'completed' ? 'pass' : 'fail'
}

async function runRouteFixture() {
  const state = {
    agent, registry: { projects: [{ name: 'ws', path: cwd }], agents: [] }, maxParallel: 2,
    sink: { line: () => {}, delta: () => {}, reset: () => {} },
    spawnWorker: (task, options) => spawnWorker(state, task, options),
  }
  const task = { ...fixture.task, ...selected.task }
  const prepared = await prepareDispatch(state, { tasks: [task] }, { checkRepeats: false })
  const result = await runDispatch(state, prepared, {
    ctx: agent.ctx, runId: `lever-${seed}`, todos: [], initialHandoffs,
  })
  const record = result.summaries[0]
  if (lever === 'handoff-audit') {
    mechanism.handoffAudit = agent.config.handoffAudit
    mechanism.recordOk = record?.ok ?? false
    mechanism.recordError = record?.error ?? ''
    mechanism.auditBlocked = Boolean(record?.error?.includes('handoff 核验失败'))
    taskSuccess = strategy === 'next' ? mechanism.auditBlocked : record?.ok === true
  } else {
    mechanism.bestOfWinner = record?.text?.includes('Best-of-N 选择') ?? false
    taskSuccess = strategy === 'next' ? mechanism.bestOfWinner : record?.ok === true
  }
  overall = record?.ok ? 'pass' : 'fail'
}

async function runVerifyFixture() {
  const tool = createVerifyTool()
  const report = await tool.run(fixture.input, agent.ctx)
  overall = verifyReportOverall(report)
  mechanism.aspectsPresent = report.includes('dynamic=')
  mechanism.criticModelCalls = roleMeter.calls
  taskSuccess = strategy === 'next' && lever === 'verifier-model'
    ? mechanism.aspectsPresent && roleMeter.calls > 0 && overall === 'pass'
    : strategy === 'next' ? mechanism.aspectsPresent && overall === 'pass' : overall === 'pass'
}

try {
  if (fixture.driver === 'agent') await runAgentFixture()
  else if (fixture.driver === 'strict-run') await runStrictFixture()
  else if (fixture.driver === 'route') await runRouteFixture()
  else if (fixture.driver === 'verify') await runVerifyFixture()
} catch (error) {
  sendError = error?.message ?? String(error)
}

mechanism.computeLevels = ledgerEvents.filter(event => event.event === 'compute_policy').map(event => event.level)
mechanism.summarizerModel = config.summarizerModel
mechanism.summarizerFallbacks = ledgerEvents.filter(event => event.event === 'summarizer_model_fallback').map(event => event.error)
mechanism.compactionEvents = ledgerEvents.filter(event => String(event.event ?? '').startsWith('compaction')).map(event => ({ event: event.event, stage: event.stage, reason: event.reason }))
const mainUsage = mainMeter.usage ?? {}
const roleUsage = roleMeter.usage ?? {}
const report = {
  scenario: `lever:${lever}`, lever, strategy, seed, model: modelConfig.model,
  setupValid: true, taskSuccess, mechanism, gradeNote: sendError ?? '',
  verifyAttempted: true, verifyAttempts: 1, passedFirstVerify: overall === 'pass',
  verifiedAtLeastOnce: overall === 'pass', reworkAfterVerify: false,
  tokensTotal: (mainUsage.total ?? 0) + (roleUsage.total ?? 0),
  inputTokens: (mainUsage.input ?? 0) + (roleUsage.input ?? 0),
  outputTokens: (mainUsage.output ?? 0) + (roleUsage.output ?? 0),
  inputTokensAll: (mainUsage.inputTotal ?? mainUsage.input ?? 0) + (roleUsage.inputTotal ?? roleUsage.input ?? 0),
  modelCalls: mainMeter.calls + roleMeter.calls, roleModelCalls: roleMeter.calls,
  wallMs: Date.now() - startedAt, toolCalls: 0, toolErrors: 0, sendError,
}
if (args.out) await writeFile(path.resolve(rootDir, args.out), JSON.stringify(report, null, 2))
