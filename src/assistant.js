
// 助理模式：把一个 Agent 变成只做编排的 Router，并把任务派发给项目/子 Agent。
// Router 自己不写代码：工具白名单里只有编排类工具；执行 Agent 拿到的是按任务切片后的上下文。

import { Agent } from './agent.js'
import { registerTool, TOOL_BY_NAME } from './tools.js'
import { assertModeForHost } from './permissions.js'
import { Session } from './session.js'
import { loadAssistantRegistry } from './assistant-config.js'
import { createPerceiveTool, createRouteTool } from './assistant-tools.js'
import { createCronTool } from './cron-tool.js'
import { createSpaceTool } from './space-tool.js'
import { createVersionTools } from './versions.js'
import { loadMemory } from './memory.js'
import { applyModelEntry, resolveModelEntry } from './model-registry.js'
import { ROUTER_PROMPT, routerAutonomyBlock, routerRegistryBlock } from '../core/assistant/prompt.js'
import { describeRegistry } from '../core/assistant/registry.js'
import { buildTaskBrief, taskMemoryBlock, workerSystemBlock } from '../core/assistant/context.js'
import { openRoundBudget, observeBatch, roundRefusal } from '../core/assistant/budget.js'
import { renderStateBlock } from '../core/assistant/state.js'
import { recordCarry } from '../core/assistant/task-record.js'
import { loadTaskRecord, saveTaskRecord } from './task-record.js'
import { listSpaces } from './spaces.js'
import { addEntry, badge, createTimeline } from '../core/assistant/timeline.js'
import { resolveWorkerTools } from './worker-tools.js'
import { createSubagentTrace } from './subagent-trace.js'
import { runGoalLoop } from './goal-loop.js'
import {
  DEFAULT_MAX_CYCLES,
  carryCycle,
  createCycle,
  openTodos,
  recordRound,
  renderPerception,
  restoreCycle,
  serializeCycle,
  shouldContinue,
  stopReport,
} from '../core/assistant/loop.js'

export const ROUTER_TOOLS = [
  'Perceive',
  'Route',
  'Space',
  'CronCreate',
  'TodoWrite',
  'Memory',
  'Recall',
  'AskUserQuestion',
  'VersionTrace',
  'VersionRollback',
]

// 助理模式装进全局注册表的工具：普通模式的 Agent 不该看见它们。
export const ROUTER_ONLY_TOOLS = new Set(['Perceive', 'Route', 'Space', 'CronCreate', 'VersionTrace', 'VersionRollback'])

let installed = null

export function installAssistantTools() {
  if (installed) return installed
  const tools = [createPerceiveTool(), createRouteTool(), createCronTool(), createSpaceTool(), ...createVersionTools()]
  for (const tool of tools) registerTool(tool)
  installed = tools
  return tools
}

export function uninstallAssistantTools() {
  if (!installed) return
  for (const tool of installed) {
    if (TOOL_BY_NAME.get(tool.name) === tool) TOOL_BY_NAME.delete(tool.name)
  }
  installed = null
}

// 多个 Agent 的输出汇进同一条时间线：换来源时打一次标识，同一来源内保持流式连续。
// 宿主自己渲染时间线时（浏览器）传 onEntry：条目直接交给宿主，不再往 agent 的输出通道里写，
// 否则同一条输出会在正文和时间线里各出现一次。
function createSink(agent, timeline, onEntry = null) {
  let current = null
  let buffered = null

  const persist = (source, kind, text) => {
    agent.session?.append({ type: 'assistant_timeline', source, kind, text }).catch(() => {
      // 时间线落盘是旁路：会话写不进去不该打断正在执行的任务。
    })
  }

  // 宿主渲染时把同一来源的流式碎片合并成一条再落盘：否则一次回答会在会话文件里留下几百条事件。
  const flush = () => {
    if (!buffered) return
    const { source, text } = buffered
    buffered = null
    if (text.trim()) persist(source, 'output', text)
  }

  const push = (source, kind, text, write) => {
    if (!text) return
    addEntry(timeline, { source, kind, text, at: Date.now() })
    if (onEntry) {
      onEntry({ source, kind, text })
      if (buffered && buffered.source !== source) flush()
      buffered = { source, text: (buffered?.source === source ? buffered.text : '') + text }
      return
    }
    if (current !== source) {
      current = source
      write(`\n${badge(source)} `)
    }
    write(text)
    if (kind === 'output') persist(source, kind, text)
  }

  return {
    line: (source, text) => push(source, 'output', text.endsWith('\n') ? text : `${text}\n`, agent.output),
    delta: (source, text) => push(source, 'stream', text, agent.rawOutput),
    reset: () => {
      flush()
      current = null
    },
  }
}

function workerEvents(agent, source) {
  const host = agent.events ?? {}
  return {
    onToolStart: (name, input, id) => host.onToolStart?.(name, input, `${source}:${id ?? name}`),
    onToolEnd: (id, result) => host.onToolEnd?.(`${source}:${id}`, result),
  }
}

function assistantText(agent) {
  return agent.messages
    .filter(message => message.role === 'assistant' && Array.isArray(message.content))
    .flatMap(message => message.content)
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()
}

// 并行的执行 Agent 会同时撞上权限确认：排队，让宿主一次只处理一个提问。
function createAskGate(agent) {
  let gate = Promise.resolve()
  return question => {
    const run = gate.then(() => agent.ask(question))
    gate = run.catch(() => {})
    return run
  }
}

async function spawnWorker(state, task, { project, agent: profile, model = '', timeoutMs: requestedTimeout = 0, attempt = 1, results = {}, todos = [], memory: providedMemory = null, space = '' }) {
  const router = state.agent
  const source = `agent:${task.id}`
  // 任务级 model > 画像 model > Router 自身模型；换模型只影响这个 worker 自己的 client，
  // 绝不修改 router.config（并发的其他 worker 还在共用它）。
  const wantedModel = String(model || profile?.model || '').trim()
  let workerConfig = router.config
  let resolvedModel = null
  if (wantedModel) {
    const entry = await resolveModelEntry(wantedModel)
    workerConfig = applyModelEntry(router.config, entry)
    resolvedModel = entry.name
  }
  // Route 已经按项目读过一遍记忆就复用：同一批任务并发时各读一次只是重复 IO。
  const memory = providedMemory ?? (await loadMemory(project.path).catch(() => []))
  // 执行 Agent 只拿"这个任务用得上的记忆"：全量记忆既稀释注意力又烧 token。
  // 任务级筛选结果作为提示补丁下发，Agent 自己的记忆块留空，避免同一份记忆出现两次。
  const taskMemory = taskMemoryBlock(memory, task, { now: Date.now(), mode: router.config?.memoryRankingMode === 'legacy' ? 'legacy' : 'bm25' })
  // 执行 Agent 用自己的记忆与技能视图：别的项目的扩展状态不该渗进来。
  const runtime = { ...router.runtime, memory: [], extensions: undefined, skills: new Map() }
  const allowed = resolveWorkerTools(profile, router.registry)
  // 续用：同一个任务再来一次时接上上一次的对话与判断，而不是重读一遍材料、再问一遍已经定好的事。
  const record = task.continues ? await loadTaskRecord(project.path, task.continues) : null
  const carry = recordCarry(record)
  // 执行 Agent 是 Router 的子代理：权限只能继承，不能自己扩大。
  // 无人值守宿主下必须再过一道闸，否则 Router 拿到的自动批准会在子代理里悄悄生效且不留痕。
  const mode = assertModeForHost(router.mode, {
    interactive: !router.unattended,
    host: 'Route 执行 Agent（子代理）',
    allow: router.unattendedGrant,
  })
  const { trace, sink: traceSink } = createSubagentTrace()
  const worker = new Agent({
    config: workerConfig,
    cwd: project.path,
    session: null,
    ledgerSink: traceSink,
    runtime,
    mode,
    unattended: router.unattended,
    unattendedGrant: router.unattendedGrant,
    allowedTools: allowed,
    promptRole: 'worker',
    artifactsDir: router.artifactsDir,
    output: text => state.sink.line(source, text),
    rawOutput: text => state.sink.delta(source, text),
    ask: state.askGate,
    events: workerEvents(router, source),
    signal: router.signal,
    promptOverrides: {
      extraBlocks: [
        {
          name: 'Dispatched task',
          // 画像限制了工具时把边界写进提示：执行 Agent 不该规划自己拿不到的能力。
          content: workerSystemBlock({
            project,
            agent: profile,
            tools: profile?.tools?.length ? [...allowed] : [],
          }),
        },
        ...(taskMemory ? [{ name: 'Task memory', content: taskMemory }] : []),
      ],
    },
  })
  // 单个任务也要有上限：卡死的执行 Agent 会把整批派发拖成永远等不到结果。
  // 任务级 timeout_ms 优先于全局 assistantWorkerTimeoutMs。
  const timeoutMs = Number(requestedTimeout) || Number(state.workerTimeoutMs) || 0
  let timedOut = false
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true
        worker.abort()
      }, timeoutMs)
    : null
  // 执行 Agent 没有自己的会话：授权在它里面生效时，Router 的账本是唯一证据。
  const startedAt = Date.now()
  await router.logLedger('subagent_start', {
    kind: 'route',
    id: task.id,
    project: project.name,
    agent: profile?.name ?? null,
    ...(resolvedModel ? { model: resolvedModel } : {}),
    attempt,
    mode,
    unattended: router.unattended,
    unattendedGrant: router.unattended ? router.unattendedGrant : [],
  })
  let ok = false
  try {
    await worker.init()
    if (record?.messages?.length) {
      // 直接接上上次的对话：工具调用与结果原样保留，工具配对不会被拆开。
      worker.messages = record.messages.map(message => ({ ...message }))
      await worker.logLedger('task_resume', { from: record.id, messages: worker.messages.length })
    }
    await worker.send(buildTaskBrief(task, { project, agent: profile, todos, results, space, carry }))
    const text = assistantText(worker)
    const turn = worker.lastTurn
    const open = openTodos(worker.ctx.todos)
    const stopped = turn?.status !== 'completed' || turn?.endReason !== 'completed'
    if (stopped || open.length) {
      const reason = open.length
        ? `执行 Agent 仍有 ${open.length} 项未完成待办：${open.map(todo => todo.content).join('；')}`
        : `执行 Agent 未正常完成（${turn?.endReason ?? 'unknown'}）`
      return {
        ok: false,
        text,
        error: reason,
        status: turn?.status ?? 'unknown',
        endReason: turn?.endReason ?? 'unknown',
        openTodos: open.map(todo => todo.content),
        verification: worker.lastTurn?.gate ?? null,
      }
    }
    ok = true
    return {
      ok: true,
      text,
      status: turn.status,
      endReason: turn.endReason,
      openTodos: [],
      // 交给 Route 的结论必须带验证状态：否则"改完没验证"与"改完已验证"在 Router 眼里一样。
      verification: worker.lastTurn?.gate ?? null,
      resumed: Boolean(record),
    }
  } catch (error) {
    if (router.signal.aborted) throw error
    if (timedOut) {
      return { ok: false, text: '', error: `执行超过 ${timeoutMs}ms 上限，已中止`, status: 'timeout', endReason: 'timeout' }
    }
    return { ok: false, text: '', error: error.message }
  } finally {
    if (timer) clearTimeout(timer)
    state.sink.reset()
    // 记录这次做到哪：同一任务 id 的返工靠它接上上次的对话，而不是重新读一遍材料。
    // 记录是旁路：写不进去只影响下次返工的起点，不能改变这次派发的结果。
    try {
      await saveTaskRecord(project.path, {
        id: task.id,
        project: project.name,
        goal: task.goal,
        previous: task.continues || null,
        updatedAt: Date.now(),
        verification: worker.lastTurn?.gate ?? null,
        conclusion: assistantText(worker),
        files: [...worker.artifactTrace.keys()],
        openTodos: openTodos(worker.ctx.todos).map(todo => todo.content),
        rounds: worker.lastTurn?.rounds ?? 0,
        messages: worker.messages,
      })
    } catch {
      // 记录失败不影响这次结论：下一次返工会按"没有历史"处理。
    }
    const result = {
      kind: 'route',
      id: task.id,
      ...(resolvedModel ? { model: resolvedModel } : {}),
      attempt,
      ok,
      endReason: worker.lastTurn?.endReason ?? (timedOut ? 'timeout' : null),
      // 完成闸门的结论：verified / unverified / null。Router 不能把"派了任务"当成"结论已核对"。
      verification: worker.lastTurn?.gate ?? null,
      resumed: Boolean(record),
      rounds: worker.lastTurn?.rounds ?? null,
      usage: worker.turnUsage,
      cost: worker.turnCost,
      durationMs: Date.now() - startedAt,
      trace,
    }
    router.subagentResults.set(task.id, result)
    await router.logLedger('subagent_end', result)
  }
}

function createState(agent, registry, { maxCycles, onTimeline = null } = {}) {
  const timeline = createTimeline()
  const config = agent.config ?? {}
  const state = {
    agent,
    registry,
    timeline,
    cycle: null,
    // 上一轮没跑完时留在这里：下一条用户消息接着同一个闭环继续，而不是从第 1 轮重来。
    pendingCycle: null,
    round: { dispatched: 0, results: [] },
    // 工具轮次预算按"一次 Route 派发之前的调查"计：每轮 send 前重置。
    budget: openRoundBudget(),
    maxCycles: maxCycles ?? config.assistantMaxCycles ?? DEFAULT_MAX_CYCLES,
    maxParallel: config.assistantMaxParallel ?? 3,
    workerTimeoutMs: config.assistantWorkerTimeoutMs ?? 0,
    autonomy: config.assistantAutonomy === true,
    sink: createSink(agent, timeline, onTimeline),
    askGate: createAskGate(agent),
    previous: { allowedTools: agent.allowedTools, promptOverrides: agent.promptOverrides ?? null },
  }
  state.spawnWorker = (task, options) => spawnWorker(state, task, options)
  return state
}

// 闭环落盘：只记"还有没有未完成的闭环"和当时的待办。
// 会话恢复后（--resume / 浏览器切回会话）靠它把长任务接上，而不是从第 1 轮重来。
async function persistCycle(agent, cycle) {
  if (!agent.session?.append) return
  try {
    await agent.session.append({
      type: 'assistant_cycle',
      cycle: cycle ? serializeCycle(cycle) : null,
      todos: (agent.ctx.todos ?? []).map(todo => ({
        content: String(todo?.content ?? ''),
        status: String(todo?.status ?? 'pending'),
        activeForm: String(todo?.activeForm ?? ''),
      })),
    })
  } catch {
    // 落盘是尽力而为：写不进去只影响跨会话续跑，不能因此打断这一轮。
  }
}

async function restorePendingCycle(agent) {
  const session = agent.session
  if (!session?.id || !session?.cwd) return null
  try {
    const { events } = await Session.load(session.cwd, session.id)
    const last = [...events].reverse().find(event => event.type === 'assistant_cycle')
    if (!last?.cycle) return null
    const cycle = restoreCycle(last.cycle)
    if (!cycle) return null
    return { cycle, todos: Array.isArray(last.todos) ? last.todos : [] }
  } catch {
    // 会话文件读不到或没有闭环事件：按全新闭环处理。
    return null
  }
}

export async function enterAssistant(agent, { registry = null, maxCycles, onTimeline = null } = {}) {
  installAssistantTools()
  const resolved = registry ?? (await loadAssistantRegistry({ cwd: agent.cwd }))
  const state = createState(agent, resolved, { maxCycles, onTimeline })
  const restored = await restorePendingCycle(agent)
  if (restored) {
    state.pendingCycle = restored.cycle
    // 待办跟着闭环一起回来：没有待办的话"继续"就没有依据，跨会话续跑会立刻收尾。
    if (!(agent.ctx.todos ?? []).length) agent.ctx.todos = restored.todos
  }
  agent.ctx.assistant = state
  agent.role = 'router'
  agent.allowedTools = new Set(ROUTER_TOOLS)
  // 轮次预算装在 Agent 上：拒绝发生在 runTool 里，模型拿到的是配对的 tool_result 而不是抛错。
  // 预算只拒调查类调用；Route / TodoWrite / Memory / AskUserQuestion / CronCreate 永远放行。
  agent.toolBudget = {
    // Agent 在每轮开头调 reset：预算的语义是"这一轮"，不是整个会话。
    reset: () => {
      state.budget = openRoundBudget()
    },
    observe: calls => observeBatch(state.budget, calls),
    refuse: name => {
      const refusal = roundRefusal(state.budget, name)
      if (refusal) {
        void agent.logLedger('router_round_budget', { action: 'refuse', tool: name, rounds: state.budget.rounds })
      }
      return refusal
    },
  }
  agent.promptOverrides = {
    extraBlocks: [
      { name: 'Assistant (router)', content: ROUTER_PROMPT },
      { name: 'Delegated authority', content: routerAutonomyBlock(state.autonomy) },
      { name: 'Routing table', content: routerRegistryBlock(describeRegistry(resolved)) },
    ],
  }
  await agent.syncSystem(true)
  return state
}

export async function leaveAssistant(agent) {
  const state = agent.ctx.assistant
  uninstallAssistantTools()
  agent.ctx.assistant = null
  agent.role = 'coder'
  agent.toolBudget = null
  agent.allowedTools = state?.previous.allowedTools ?? null
  agent.promptOverrides = state?.previous.promptOverrides ?? null
  await agent.syncSystem(true)
}

export async function setAssistantAutonomy(agent, { enabled } = {}) {
  const next = enabled === true
  agent.config.assistantAutonomy = next
  const state = agent.ctx.assistant
  if (state) {
    state.autonomy = next
    const blocks = (agent.promptOverrides?.extraBlocks ?? []).filter(block => block.name !== 'Delegated authority')
    agent.promptOverrides = {
      extraBlocks: [...blocks, { name: 'Delegated authority', content: routerAutonomyBlock(next) }],
    }
    await agent.syncSystem(true)
  }
  return {
    enabled: next,
    text: next
      ? '全权代理已开启：我会自主选方案并做安全审查；工具权限与高危操作授权不变。'
      : '全权代理已关闭：需求或方案不明确时，我会给你 2–3 个建议再选择。',
  }
}

export async function toggleAssistant(agent, { on } = {}) {
  const active = agent.role === 'router'
  const next = on === undefined ? !active : on === true
  if (next === active) {
    return { on: active, changed: false, text: active ? '已经在助理模式。' : '当前是普通模式。' }
  }
  if (next) {
    const state = await enterAssistant(agent)
    const projects = state.registry.projects.length
    const agents = state.registry.agents.length
    return {
      on: true,
      changed: true,
      text: `助理模式已开启：${projects} 个项目、${agents} 个画像可路由。我只做编排，写代码交给执行 Agent。`,
    }
  }
  await leaveAssistant(agent)
  return { on: false, changed: true, text: '已回到普通模式。' }
}

export async function runAssistantTurn(agent, input, { maxCycles, onStop = null } = {}) {
  const state = agent.ctx.assistant
  if (!state) return agent.send(input)

  // 上一轮因为提问、停滞或轮次上限停下、待办却没清空时，接着跑同一个闭环：
  // 轮次、失败计数与历史都带过来，长任务不会因为用户多说一句话就从零开始。
  const budget = maxCycles ?? state.maxCycles
  const incoming = state.pendingCycle
  const carried = incoming && openTodos(agent.ctx.todos).length > 0
  const cycle = carried
    ? carryCycle(incoming, { goal: input, maxCycles: budget })
    : createCycle({ goal: input, maxCycles: budget })
  state.pendingCycle = null
  state.cycle = cycle
  let next = input
  for (;;) {
    state.round = { dispatched: 0, results: [] }
    // 一轮里 Router 可能反复 Perceive：git 状态与记忆按项目缓存到本轮结束。
    state.perceiveCache = new Map()
    state.globalMemoryCache = null
    // 闭环第一轮把宿主已知状态推给 Router：至少省掉一次"先 Perceive 看清有什么"的往返。
    // 后续轮次由 renderPerception 承担同样的职责，不重复下发同一份状态。
    // 事项读不出来就写"这一轮读不出"（null），不能让 Router 以为"一件都没有"。
    const spaceNames = cycle.history.length === 0
      ? await listSpaces(agent.cwd).then(items => items.map(item => item.name)).catch(() => null)
      : undefined
    const contextBlock = cycle.history.length === 0
      ? renderStateBlock({
          registry: state.registry,
          todos: agent.ctx.todos,
          spaces: spaceNames,
          pendingCycle: carried ? incoming : null,
        })
      : ''
    await agent.send(next, { contextBlock })
    const open = openTodos(agent.ctx.todos).length
    recordRound(cycle, {
      dispatched: state.round.dispatched,
      results: state.round.results,
      askedUser: agent.questionsAsked > 0,
      openTodoCount: open,
    })
    const verdict = shouldContinue(cycle, { openTodoCount: open })
    if (verdict.done) {
      // 只有"还有活没干完"才留交接：正常收尾的闭环不该在下一条消息里复活。
      state.pendingCycle = open > 0 && !['goal_met', 'nothing_to_do'].includes(verdict.reason) ? cycle : null
      await persistCycle(agent, state.pendingCycle)
      const text = stopReport(cycle, verdict, { todos: agent.ctx.todos })
      // 宿主自己渲染收尾原因时（浏览器）不要再往输出通道里打一遍。
      if (text) {
        if (onStop) onStop({ reason: verdict.reason, text })
        else agent.print(`\n\x1b[33m${text}\x1b[0m`)
      }
      break
    }
    next = renderPerception(cycle, { todos: agent.ctx.todos })
  }
  return agent.messages
}

export async function sendTurn(agent, input, options = {}) {
  if (agent.role === 'router') return runAssistantTurn(agent, input)
  // 目标一旦是 active，续跑就是会话能力，不再是 -p 专属：REPL / TUI 也走同一个 GoalRunner。
  // 即使本轮之前还没有目标，也先交给 Runner：模型可能在这一轮用 Goal 工具创建目标，
  // Runner 在首轮结束后会重新读取 goalObject，再决定要不要续跑。
  // canContinue 让“用户刚排了一条新输入”优先于自动续跑，避免把插话饿死在 20 轮后面。
  if (options.goalContinue !== false) {
    const result = await runGoalLoop({
      send: (prompt, sendOptions) => agent.send(prompt, sendOptions),
      getAgent: () => agent,
      name: options.hostName ?? 'repl',
      canContinue: options.canContinue,
    }, input, {
      maxContinues: options.maxContinues,
      onContinue: options.onContinue,
    })
    return result.outcome
  }
  return agent.send(input)
}
