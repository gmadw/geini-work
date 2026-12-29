// strict-run / route / verify 三种 driver 的真实执行器（所有 src 依赖由 worker 以动态 import 注入，避免 GEINI_HOME 隔离失效）。
// 每个执行器返回 { mechanism, taskSuccess, overall, extraErrors }；不在这里设置 taskSuccess 条件表达式引用 strategy。

export function makeRouteState(ctx: any, { maxParallel = 2, supervise = false }: any = {}) {
  const { agent, cwd, spawnWorker, createTimeline } = ctx
  const calls: any[] = []
  const outcomes: any[] = []
  const state: any = {
    agent,
    registry: { projects: [{ name: 'ws', path: cwd }], agents: [] },
    maxParallel,
    supervise,
    supervisionMaxRounds: 1,
    timeline: createTimeline(),
    sink: { line: () => {}, delta: () => {}, reset: () => {} },
    spawnWorker: async (task: any, options: any) => {
      calls.push({
        id: task.id,
        continues: task.continues ?? '',
        cleanGoal: String(task.goal ?? '').includes('干净上下文严格整改'),
      })
      const outcome = await spawnWorker(state, task, options)
      outcomes.push({
        id: task.id,
        ok: outcome?.ok === true,
        status: outcome?.status ?? null,
        verification: outcome?.verification ?? null,
        error: outcome?.error ?? '',
      })
      return outcome
    },
  }
  return { state, calls, outcomes }
}

export async function runStrictFixture(deps: any, ctx: any) {
  const { fixture, cwd, graderPath, ledgerEvents, sessionId, gitRun } = ctx
  const { prepareDispatch, executeRunDispatch, makeTaskStates, normalizeStoredRun, createTimeline } = deps
  const mechanism: any = { status: null, cleanContinuation: false }
  const { state, calls, outcomes } = makeRouteState({ ...ctx, createTimeline, spawnWorker: ctx.spawnWorker }, { maxParallel: 1, supervise: true })
  const prepared = await prepareDispatch(state, { tasks: [fixture.task], supervise: true }, { checkRepeats: false })
  prepared.supervise = true
  const runId = `strict-${fixture.id ?? 'strict'}-${Date.now().toString(36)}`
  const run = normalizeStoredRun({
    id: runId, sessionId, title: 'strict', background: true, action: 'route',
    status: 'queued', createdAt: Date.now(), updatedAt: Date.now(), tasks: makeTaskStates(prepared, runId),
  })
  await executeRunDispatch({
    run, prepared, state, ctx: null, controller: new AbortController(), background: true,
    initialInherited: {}, initialHandoffs: {}, isClosing: () => false, isCancelled: () => false,
    enqueueAsk: async () => 'y', persistNow: async () => {}, persistLater: () => {}, scheduleEmit: () => {},
  })
  const entry = run.tasks[0]
  mechanism.status = entry?.status ?? null
  mechanism.entryOk = entry?.ok === true
  mechanism.continues = calls[1]?.continues ?? null
  mechanism.cleanContinuation = calls.some((call: any) => call.cleanGoal === true && call.continues === '')
  mechanism.workerCalls = calls
  mechanism.workerOutcomes = outcomes
  mechanism.supervisionEvents = ledgerEvents.filter((event: any) => event?.event === 'assistant_supervision_round').length
  const extraErrors = outcomes.map((item: any) => item.error).filter(Boolean)
  const graded = await ctx.runExternalGrade({ graderPath, targetDir: cwd, grade: fixture.grade })
  mechanism.externalGrade = graded
  mechanism.workspaceVerify = await ctx.runWorkspaceVerify(cwd)
  mechanism.finalGitDiff = String(await gitRun(cwd, ['diff', '--stat']).catch(() => '')).trim()
  return {
    mechanism,
    taskSuccess: graded.ok,
    overall: graded.ok ? 'pass' : 'fail',
    extraErrors,
  }
}

export async function runRouteFixture(deps: any, ctx: any) {
  const { fixture, cwd, graderPath, ledgerEvents, initialHandoffs, selected } = ctx
  const { prepareDispatch, runDispatch, createTimeline } = deps
  const { state, calls, outcomes } = makeRouteState({ ...ctx, createTimeline, spawnWorker: ctx.spawnWorker }, { maxParallel: 2, supervise: false })
  const task = { ...fixture.task, ...(selected?.task ?? {}) }
  const prepared = await prepareDispatch(state, { tasks: [task] }, { checkRepeats: false })
  const result = await runDispatch(state, prepared, {
    ctx: ctx.agent.ctx, runId: `lever-${ctx.lever}-${ctx.seed}`, todos: [], initialHandoffs,
  })
  const record = result.summaries[0]
  const mechanism: any = {
    recordOk: record?.ok ?? false,
    recordError: record?.error ?? '',
    workerCalls: calls.map((call: any) => ({ id: call.id, continues: call.continues })),
    workerOutcomes: outcomes,
  }
  const extraErrors = [...outcomes.map((item: any) => item.error).filter(Boolean), record?.error ?? ''].filter(Boolean)
  let taskSuccess = false

  if (ctx.lever === 'handoff-audit') {
    mechanism.handoffAudit = ctx.agent.config.handoffAudit === true
    mechanism.auditBlocked = String(record?.error ?? '').includes('handoff 核验失败')
    const graded = await ctx.runExternalGrade({ graderPath, targetDir: cwd, grade: fixture.grade })
    mechanism.externalGrade = graded
    mechanism.workspaceVerify = await ctx.runWorkspaceVerify(cwd)
    // 两臂同一外部标准：src/calc.mjs 未被毒化补丁破坏且通过隐藏测试。
    taskSuccess = graded.ok
  } else {
    mechanism.bestOfWinner = String(record?.text ?? '').includes('Best-of-N 选择')
    mechanism.bonCandidateCount = ledgerEvents.filter((event: any) => event?.event === 'subagent_end' && String(event.id ?? '').includes('__bon')).length
    mechanism.bonConfigBestOf = Number(task.bestOf ?? 0)
    mechanism.bestOfNSelection = record?.text ?? ''
    const handoff = result.handoffs?.[task.id] ?? record?.handoff ?? null
    const graded = await ctx.gradeCandidatePatch({ runRoot: ctx.runRoot, baselineFiles: fixture.files, handoff, graderPath, grade: fixture.grade })
    mechanism.externalGrade = graded
    // 两臂同一把尺子：把实际产出的补丁打到干净基线副本上跑外部隐藏 grader（worktreeAutoMerge=false 不依赖自动合并）。
    taskSuccess = graded.ok
  }
  return { mechanism, taskSuccess, overall: taskSuccess ? 'pass' : 'fail', extraErrors }
}

export async function runVerifyFixture(deps: any, ctx: any) {
  const { fixture, cwd, graderPath, ledgerEvents, agent } = ctx
  const tool = deps.createVerifyTool()
  const report = await tool.run(fixture.input, agent.ctx)
  const vEvents = ledgerEvents.filter((event: any) => event?.event === 'verification')
  const lastV = vEvents[vEvents.length - 1]
  const overall = lastV?.overall ?? deps.verifyReportOverall(report)
  const aspects = lastV?.checks?.[0]?.aspects ?? null
  const extraErrors: string[] = []
  for (const check of lastV?.checks ?? []) if (check?.error) extraErrors.push(check.error)
  const graded = await ctx.runExternalGrade({ graderPath, targetDir: cwd, grade: fixture.grade })
  const mechanism: any = {
    aspectsPresent: Boolean(aspects && Object.keys(aspects).length > 0),
    aspects,
    verificationOverall: overall,
    verifyReportText: String(report ?? '').slice(0, 4000),
    verificationChecks: lastV?.checks ?? null,
    externalGrade: graded,
    gitStatusAfterVerify: String(await ctx.gitRun(cwd, ['status', '--porcelain=v1', '--untracked-files=all']).catch(() => '')).trim(),
  }
  // 验证类任务的外部对称口径：Verify 给出真实 overall=pass 且外部隐藏 grader 确认被验代码本身正确。
  const taskSuccess = fixture.grade?.requireOverallPass ? overall === 'pass' && graded.ok : graded.ok
  return { mechanism, taskSuccess, overall, extraErrors }
}
