// AI生成
// 逐杠杆 A/B worker：独立 GEINI_HOME / 工作区，真实 Agent、Route、Best-of-N 与 Verify 路径。
// - 主轮次、Task 子代理、Route worker、wrap-up、摘要与 critic 模型调用统一经沿 Agent 树共享的 usageTracker 计量，不 monkey-patch client；
// - 验证与返工指标由 core/ab-metrics.ts 从真实账本事件计算，绝不硬编码；
// - taskSuccess 两臂对称，只由外部隐藏 grader 子进程（验证类附加 overall=pass）判定；机制触发情况单独记入 mechanism；
// - 基础设施/模型 API 失败与“模型正常执行完但任务没做对”严格区分：前者 setupValid=false、写 JSON 后非零退出，后者 setupValid=true、退出码 0。
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const initialCwd = process.cwd()
const args: Record<string, string> = Object.fromEntries(process.argv.slice(2).reduce((acc: any[], cur, i, arr) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return acc
}, []))
if (!args.out || args.out === 'true') {
  console.error('phase3-lever-worker 需要 --out <结果JSON路径>；请传入明确的输出文件路径。')
  process.exit(2)
}
const outFile = path.resolve(initialCwd, String(args.out))

const envCopy = { ...process.env }
const runRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'geini-lever-ab-')))
const geiniHome = path.join(runRoot, 'home')
const cwd = path.join(runRoot, 'ws')
await mkdir(geiniHome, { recursive: true })
await mkdir(cwd, { recursive: true })
process.env.GEINI_HOME = geiniHome
for (const key of ['GEINI_CONFIG_FILE', 'GEINI_MODEL_REGISTRY', 'GEINI_MOCK_SCENARIO', 'AB_MODEL_JSON', 'AB_SUMMARIZER_MODEL_JSON', 'AB_VERIFIER_MODEL_JSON']) {
  delete process.env[key]
}

const lever = String(args.lever || '')
const strategy = String(args.strategy || 'legacy')
const seed = Number(args.seed || 1)

const { Agent } = await import('../src/agent.ts')
const { Session } = await import('../src/session.ts')
const { createClient } = await import('../src/llm.ts')
const { resolveLeverConfig, leverById } = await import('../core/levers.ts')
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
const { computeExecutionMetrics, isInfraErrorMessage } = await import('../core/ab-metrics.ts')
const { redactSecrets } = await import('../core/insights/guards.ts')
const { startAbModelServer } = await import('./ab-model-server.ts')
const { createLeverResponder } = await import('./lever-model-scenario.ts')
const { runStrictFixture, runRouteFixture, runVerifyFixture } = await import('./lever-runners.ts')
const {
  gitBaseline, writeExternalGrader, runExternalGrade, runWorkspaceVerify, gradeCandidatePatch, writeJsonAtomicish,
} = await import('./lever-worker-grade.ts')

const SUMMARIZER_ROLE_NAME = 'phase3-summarizer-role'
const VERIFIER_ROLE_NAME = 'phase3-verifier-role'
const GENERIC_ROLE_NAME = 'phase3-role-model'

const modelConfig: any = envCopy.AB_MODEL_JSON ? JSON.parse(envCopy.AB_MODEL_JSON) : null
const summarizerOverride: any = envCopy.AB_SUMMARIZER_MODEL_JSON ? JSON.parse(envCopy.AB_SUMMARIZER_MODEL_JSON) : null
const verifierOverride: any = envCopy.AB_VERIFIER_MODEL_JSON ? JSON.parse(envCopy.AB_VERIFIER_MODEL_JSON) : null
const useExternalMain = Boolean(modelConfig?.baseUrl && modelConfig.baseUrl !== 'mock://' && modelConfig.mock !== true)
const faultStatus = Number(envCopy.AB_FAULT_HTTP_STATUS || 0)
const faultAfter = Number(envCopy.AB_FAULT_AFTER || 0)
const wrongTask = envCopy.AB_MODEL_BEHAVIOR === 'wrong-task'

const apiKeys = new Set<string>()
const collectKey = (value: any) => { if (typeof value === 'string' && value.length >= 4) apiKeys.add(value) }
collectKey(modelConfig?.apiKey)
collectKey(summarizerOverride?.apiKey)
collectKey(verifierOverride?.apiKey)
const redactText = (value: any) => {
  let text = String(value ?? '')
  for (const key of apiKeys) text = text.split(key).join('<redacted-key>')
  return redactSecrets(text)
}
const redactJson = (payload: any) => JSON.parse(JSON.stringify(payload, (_key, value) => typeof value === 'string' ? redactText(value) : value))

const fixture: any = leverFixture(lever, { seed })
const roleModelForConfig = lever === 'summarizer-model' ? SUMMARIZER_ROLE_NAME : lever === 'verifier-model' ? VERIFIER_ROLE_NAME : GENERIC_ROLE_NAME
const selected = resolveLeverConfig(lever, strategy, { roleModel: roleModelForConfig })
if (args['best-of'] !== undefined && lever === 'best-of-n') selected.task = { ...(selected.task ?? {}), bestOf: Number(args['best-of']), worktree: true, worktreeAutoMerge: false }

const servers: any[] = []
let summarizerServer: any = null
let verifierServer: any = null
let mainServer: any = null
let realSession: any = null
const ledgerEvents: any[] = []
let exitCode = 0
const startedAt = Date.now()
let setupFinishedAt = startedAt

function toolEntriesFromMessages(messages: any[]) {
  const results = new Map()
  for (const message of messages) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type === 'tool_result') results.set(block.tool_use_id, block)
    }
  }
  const texts: string[] = []
  const entries: any[] = []
  for (const message of messages) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type !== 'tool_use') continue
      const res: any = results.get(block.id)
      const content = typeof res?.content === 'string' ? res.content : JSON.stringify(res?.content ?? '')
      entries.push({ name: block.name, input: block.input ?? {}, ok: res ? res.is_error !== true : null, content })
      if (res) texts.push(content)
    }
  }
  return { entries, texts }
}

try {
  const respond = createLeverResponder({ lever, fixture, wrongTask })
  if (!useExternalMain) {
    // 三个独立回环端口、三个不同 model id：从网络层即可验证角色模型真的打到独立的 model/baseUrl。
    mainServer = await startAbModelServer({ kind: 'main', model: 'local-ab-main-model', apiKey: 'local-main-key', respond, faultStatus, faultAfter })
    summarizerServer = await startAbModelServer({ kind: 'summarizer-role', model: 'local-ab-summarizer-role-model', apiKey: 'local-sum-key', respond, faultStatus, faultAfter })
    verifierServer = await startAbModelServer({ kind: 'verifier-role', model: 'local-ab-verifier-role-model', apiKey: 'local-ver-key', respond, faultStatus, faultAfter })
    servers.push(mainServer, summarizerServer, verifierServer)
    for (const s of servers) collectKey(s.apiKey)
  }

  const mainEndpoint: any = useExternalMain
    ? {
        provider: modelConfig.provider ?? 'openai', baseUrl: modelConfig.baseUrl, model: modelConfig.model,
        apiKey: modelConfig.apiKey ?? '', mock: modelConfig.mock === true, pricing: modelConfig.pricing,
      }
    : { provider: 'openai', baseUrl: mainServer.baseUrl, model: mainServer.model, apiKey: mainServer.apiKey, mock: false }

  const fallbackRole = (server: any) => useExternalMain
    ? { provider: mainEndpoint.provider, baseUrl: mainEndpoint.baseUrl, model: mainEndpoint.model, apiKey: mainEndpoint.apiKey }
    : { provider: 'openai', baseUrl: server.baseUrl, model: server.model, apiKey: server.apiKey }
  const entryOf = (override: any, fallback: any) => override
    ? { provider: override.provider ?? 'openai', baseUrl: override.baseUrl, model: override.model, apiKey: override.apiKey ?? '' }
    : fallback
  const summarizerEntryEndpoint = entryOf(summarizerOverride, fallbackRole(summarizerServer))
  const verifierEntryEndpoint = entryOf(verifierOverride, fallbackRole(verifierServer))

  await writeFile(path.join(geiniHome, 'models.json'), JSON.stringify({
    models: [
      { name: SUMMARIZER_ROLE_NAME, ...summarizerEntryEndpoint },
      { name: VERIFIER_ROLE_NAME, ...verifierEntryEndpoint },
      { name: GENERIC_ROLE_NAME, ...entryOf(summarizerOverride, fallbackRole(summarizerServer)) },
    ].filter(entry => entry.baseUrl && entry.model),
  }), 'utf8')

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
  let initialHandoffs = {}
  if (fixture.handoff) {
    const saved = await saveHandoffBundle({
      baseCwd: cwd, keys: ['upstream'],
      manifest: { ...fixture.handoff.manifest, projectPath: cwd }, patchText: fixture.handoff.patch,
    })
    initialHandoffs = { upstream: saved }
  }
  const initialGitStatus = await gitBaseline(cwd, gitRun)
  const graderPath = await writeExternalGrader(runRoot)

  const config: any = {
    provider: mainEndpoint.provider, baseUrl: mainEndpoint.baseUrl, model: mainEndpoint.model, apiKey: mainEndpoint.apiKey,
    mock: Boolean(mainEndpoint.mock), thinkingMode: args['thinking-mode'] ? String(args['thinking-mode']) : 'auto', maxTokens: args['max-tokens'] ? Number(args['max-tokens']) : 8192, maxRounds: 24, permissionMode: 'bypassPermissions',
    ...(mainEndpoint.pricing ? { pricing: mainEndpoint.pricing } : {}),
    ...selected.agent, ...(args['max-context-tokens'] ? { maxContextTokens: Number(args['max-context-tokens']) } : {}),
  }

  realSession = new Session(cwd)
  const session = new Proxy(realSession, {
    get(target: any, prop) {
      if (prop === 'append') return (event: any) => { ledgerEvents.push(event); return target.append(event) }
      const value = target[prop]
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const agent: any = new Agent({
    config, cwd, session, mode: 'bypassPermissions',
    unattended: true, unattendedGrant: ['bypassPermissions'],
    output: () => {}, rawOutput: () => {}, ask: async () => 'y',
    runtime: { hooks: {}, skills: new Map(), memory: [] },
    advisorClientFactory: (roleConfig: any) => createClient(roleConfig),
  })
  await agent.init()
  if (lever === 'self-correction') {
    agent.selfCorrectionVerifier = async () => runExternalGrade({ graderPath, targetDir: cwd, grade: fixture.grade })
  }
  setupFinishedAt = Date.now()

  const ctx: any = {
    agent, sessionId: realSession.id, fixture, cwd, graderPath, runRoot, ledgerEvents, initialHandoffs, selected,
    lever, seed, gitRun, runExternalGrade, runWorkspaceVerify, gradeCandidatePatch, spawnWorker,
  }
  const deps: any = {
    prepareDispatch, executeRunDispatch, makeTaskStates, normalizeStoredRun, createTimeline, runDispatch, createVerifyTool, verifyReportOverall,
  }
  let outcome: any = { mechanism: { initialGitStatus, configAgentPatch: selected.agent, taskPatch: selected.task }, taskSuccess: false, overall: 'unknown', extraErrors: [] }
  let sendError: string | null = null
  const execErrors: string[] = []

  try {
    if (fixture.driver === 'agent') {
      if (fixture.compactMessages) {
        agent.messages = fixture.compactMessages.map((message: any) => ({ ...message }))
        for (const message of agent.messages) await realSession.append({ type: 'message', message })
        const compactResult: any = await agent.maybeCompact({ force: true })
        outcome.mechanism.compactResult = { compacted: compactResult?.compacted ?? true, removed: compactResult?.removed ?? null }
        outcome.mechanism.markerInContextAfterCompact = JSON.stringify(agent.messages).includes(fixture.releaseToken)
      }
      await agent.send(fixture.prompt)
      const { entries, texts } = toolEntriesFromMessages(agent.messages)
      outcome.mechanism.editFeedback = texts.some(text => text.includes('[closest 1:'))
      outcome.mechanism.strictUnreadBlock = texts.some(text => text.includes('has not been Read'))
      outcome.mechanism.staticDiagnostics = texts.some(text => text.includes('[static diagnostics:'))
      outcome.mechanism.onlineHint = texts.some(text => text.includes('[verified repair history]'))
      outcome.mechanism.symbolCalls = entries.filter(entry => ['RepoOutline', 'FindSymbol'].includes(entry.name)).length
      outcome.mechanism.symbolToolOk = entries.some(entry => entry.name === 'FindSymbol' && entry.ok === true)
      const graded = await runExternalGrade({ graderPath, targetDir: cwd, grade: fixture.grade })
      outcome.mechanism.externalGrade = graded
      outcome.mechanism.workspaceVerify = await runWorkspaceVerify(cwd)
      outcome.taskSuccess = graded.ok
      outcome.overall = graded.ok ? 'pass' : 'fail'
    } else {
      const runner = fixture.driver === 'strict-run' ? runStrictFixture : fixture.driver === 'route' ? runRouteFixture : runVerifyFixture
      outcome = await runner(deps, ctx)
      outcome.mechanism.initialGitStatus = initialGitStatus
    }
  } catch (error: any) {
    sendError = redactText(error?.message ?? String(error))
  }

  // Route / Task 子代理内部会捕获 API 异常放进 outcome/subagent_end，不向外抛：从账本与 outcome 把基础设施错误捞回来。
  for (const event of ledgerEvents) {
    if (event?.event === 'subagent_end' && event.ok === false && isInfraErrorMessage(event.error)) execErrors.push(String(event.error))
  }
  execErrors.push(...(outcome.extraErrors ?? []))
  if (!sendError) {
    const infraHit = execErrors.find(text => isInfraErrorMessage(text))
    if (infraHit) sendError = redactText(infraHit)
  }

  const execMetrics = computeExecutionMetrics(ledgerEvents)
  const mechanism = outcome.mechanism ?? {}
  mechanism.computeLevels = ledgerEvents.filter(event => event?.event === 'compute_policy').map(event => event.level ?? event.computeLevel ?? null).filter(Boolean)
  mechanism.summarizerModel = config.summarizerModel || ''
  mechanism.workerRuntimeConfig = { maxTokens: agent.config.maxTokens, maxContextTokens: agent.config.maxContextTokens ?? null, thinkingMode: agent.config.thinkingMode }
  mechanism.summarizerFallbacks = ledgerEvents.filter(event => event?.event === 'summarizer_model_fallback').map(event => event.error)
  const usageSnap = agent.usageTracker.snapshot()
  if (lever === 'self-correction') {
    const sc = agent.lastTurn?.selfCorrection ?? {}
    mechanism.selfCorrectionMode = sc.mode ?? config.selfCorrectionMode ?? 'off'
    mechanism.selfCorrectionRounds = Number(sc.rounds ?? 0)
    mechanism.feedbackSteps = Number(sc.feedbackSteps ?? 0)
    mechanism.feedbackCalls = Number(sc.feedbackCalls ?? 0)
    mechanism.feedbackTokens = Number(sc.feedbackTokens ?? 0)
    mechanism.feedbackRoleCalls = Number(usageSnap.byRole?.other?.calls ?? 0)
    mechanism.otherRoleTokens = Number(usageSnap.byRole?.other?.tokensTotal ?? 0)
    mechanism.selfCorrectionExtraTokens = Number(sc.extraTokensTotal ?? 0)
    mechanism.selfCorrectionVerifyCalls = Number(sc.verifyCalls ?? 0)
    mechanism.structuredFeedbackCount = Number(sc.structuredFeedbackCount ?? 0)
    mechanism.initialExternalPass = sc.initialExternalPass ?? null
    mechanism.finalExternalPass = sc.finalExternalPass ?? null
    mechanism.selfCorrectionStoppedBecause = sc.stoppedBecause ?? null
    mechanism.selfCorrectionLedgerCount = ledgerEvents.filter(event => event?.event === 'self_correction').length
    mechanism.selfCorrectionRoleModelEvents = ledgerEvents.filter(event => event?.event === 'role_model_response' && (event.role === 'other' || event.data?.role === 'other')).length
  }
  mechanism.summarizerRoleCalls = usageSnap.byRole.summarizer.calls
  mechanism.computeRequestEfforts = mainServer ? [...new Set(mainServer.requests.map(r => r.reasoningEffort).filter(Boolean))] : []
  mechanism.summarizerModelCalls = usageSnap.byRole.summarizer.dedicatedCalls
  mechanism.criticModelCalls = usageSnap.byRole.verifier.dedicatedCalls
  mechanism.summarizerRoleServerRequests = summarizerServer ? summarizerServer.requests.length : 0
  mechanism.verifierRoleServerRequests = verifierServer ? verifierServer.requests.length : 0
  mechanism.mainServerRequests = mainServer ? mainServer.requests.length : 0
  mechanism.roleModelDiffersFromMain = {
    summarizer: summarizerEntryEndpoint.model !== mainEndpoint.model || summarizerEntryEndpoint.baseUrl !== mainEndpoint.baseUrl,
    verifier: verifierEntryEndpoint.model !== mainEndpoint.model || verifierEntryEndpoint.baseUrl !== mainEndpoint.baseUrl,
  }

  const setupValid = sendError === null
  const report = {
    scenario: String(args.scenario || `lever:${lever}`), lever, strategy, seed, driver: fixture.driver,
    model: config.model, baseUrl: config.baseUrl, provider: config.provider,
    pricing: config.pricing ?? null, thinkingMode: config.thinkingMode,
    setupValid, infraFailure: !setupValid, taskSuccess: outcome.taskSuccess,
    mechanism, gradeNote: sendError ?? mechanism.externalGrade?.output ?? '',
    verifyAttempted: execMetrics.verifyAttempted, verifyAttempts: execMetrics.verifyAttempts,
    verifyRuns: execMetrics.verifyRuns.map(run => ({ pass: run.pass, kind: run.kind })),
    passedFirstVerify: execMetrics.passedFirstVerify, verifiedAtLeastOnce: execMetrics.verifiedAtLeastOnce,
    reworkAfterVerify: execMetrics.reworkAfterVerify,
    tokensTotal: usageSnap.tokensTotal, inputTokens: usageSnap.inputTokens, outputTokens: usageSnap.outputTokens,
    inputTokensAll: usageSnap.inputTokensAll, cacheRead: usageSnap.cacheRead, cost: usageSnap.cost, costTotal: usageSnap.costTotal,
    usageByRole: usageSnap.byRole, modelCalls: usageSnap.calls,
    roleModelCalls: usageSnap.byRole.summarizer.dedicatedCalls + usageSnap.byRole.verifier.dedicatedCalls,
    otherRoleCalls: usageSnap.byRole.other.calls, otherRoleTokens: usageSnap.byRole.other.tokensTotal,
    dedicatedRoleCalls: usageSnap.byRole.summarizer.dedicatedCalls + usageSnap.byRole.verifier.dedicatedCalls,
    wallMs: Date.now() - setupFinishedAt, setupMs: setupFinishedAt - startedAt,
    toolCalls: execMetrics.toolCalls, rootToolCalls: execMetrics.rootToolCalls,
    subagentToolCalls: execMetrics.subagentToolCalls, toolErrors: execMetrics.toolErrors,
    overall: outcome.overall, sendError: setupValid ? null : sendError,
  }
  await writeJsonAtomicish(outFile, redactJson(report))
  if (!setupValid) {
    exitCode = 2
    console.error(`[lever-worker FAILED] ${lever}/${strategy}/seed=${seed} setupValid=false（基础设施/执行失败）: ${sendError}`)
  } else {
    console.log(`[lever-worker] ${lever}/${strategy}/seed=${seed} taskSuccess=${outcome.taskSuccess} tokens=${report.tokensTotal} calls=${report.modelCalls} toolCalls=${report.toolCalls} verifyAttempts=${report.verifyAttempts}`)
  }
} catch (error: any) {
  const message = redactText(error?.message ?? String(error))
  await writeJsonAtomicish(outFile, redactJson({
    scenario: `lever:${lever}`, lever, strategy, seed, driver: leverById(lever)?.driver ?? 'unknown',
    model: modelConfig?.model ?? 'local-ab-main-model',
    setupValid: false, infraFailure: true, taskSuccess: false,
    sendError: message, errorStage: 'setup', mechanism: {}, gradeNote: message,
    tokensTotal: 0, modelCalls: 0, roleModelCalls: 0, verifyAttempted: false, verifyAttempts: 0,
  })).catch(() => {})
  console.error(`[lever-worker SETUP FAILED] ${lever}/${strategy}/seed=${seed}: ${message}`)
  exitCode = 2
} finally {
  for (const server of servers) await server.close().catch(() => {})
  await rm(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: any) => {
    console.error(`[lever-worker] 临时目录清理失败（不影响已写结果）：${error.message}`)
  })
}

process.exitCode = exitCode
