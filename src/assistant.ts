
// 助理模式：把一个 Agent 变成只做编排的 Router，并把任务派发给项目/子 Agent。
// Router 自己不写代码：工具白名单里只有编排类工具；执行 Agent 拿到的是按任务切片后的上下文。

import { registerTool, TOOL_BY_NAME } from './tools.ts'
import { t } from '../core/i18n.ts'
import { Session } from './session.ts'
import { loadAssistantRegistry } from './assistant-config.ts'
import { readUserConfig } from './config.ts'
import { createPerceiveTool, createRouteTool } from './assistant-tools.ts'
import { createRouteManageTool } from './route-manage-tool.ts'
import { createSuperviseTool } from './supervise-tool.ts'
import { createCronTool } from './cron-tool.ts'
import { createSpaceTool } from './space-tool.ts'
import { createSopTool } from './sop-tool.ts'
import { createVersionTools } from './versions.ts'
import { createAskGate, spawnWorker } from './assistant-worker.ts'
import { boardForAgent } from './assistant-run-hub.ts'
import { ROUTER_PROMPT, routerAutonomyBlock, routerGlobalModeBlock, routerRegistryBlock, routerUnassignedBlock } from '../core/assistant/prompt.ts'
import { describeRegistry } from '../core/assistant/registry.ts'
import { openRoundBudget, observeBatch, roundRefusal } from '../core/assistant/budget.ts'
import { renderStateBlock } from '../core/assistant/state.ts'
import { listSpaces } from './spaces.ts'
import { ensureUnassignedOutputsDir, isUnassignedWorkspace, unassignedOutputsDir } from './unassigned-workspace.ts'
import { listSops } from './sop-store.ts'
import { addEntry, badge, createTimeline } from '../core/assistant/timeline.ts'
import { runGoalLoop } from './goal-loop.ts'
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
} from '../core/assistant/loop.ts'

export const ROUTER_TOOLS = [
  'Perceive',
  'Route',
  'RouteManage',
  'Supervise',
  'Space',
  'Sop',
  'CronCreate',
  'TodoWrite',
  'Memory',
  'Recall',
  'AskUserQuestion',
  'VersionTrace',
  'VersionRollback',
]

// 未指定项目会话是“直接助理模式”：附件直接读、交付文件写到会话 outputs/，不再为了读文件强制派 Worker。
export const UNASSIGNED_DIRECT_TOOLS = ['Read', 'Glob', 'Grep', 'ViewMedia', 'Write', 'Edit']

// 助理模式装进全局注册表的工具：普通模式的 Agent 不该看见它们。
export const ROUTER_ONLY_TOOLS = new Set(['Perceive', 'Route', 'RouteManage', 'Supervise', 'Space', 'Sop', 'CronCreate', 'VersionTrace', 'VersionRollback'])

let installed = null

export function installAssistantTools() {
  if (installed) return installed
  const tools = [createPerceiveTool(), createRouteTool(), createRouteManageTool(), createSuperviseTool(), createCronTool(), createSpaceTool(), createSopTool(), ...createVersionTools()]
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

function createState(agent, registry, { maxCycles, onTimeline = null, createWorkerRuntime }: any = {}) {
  const timeline = createTimeline()
  const config = agent.config ?? {}
  const state: any = {
    agent,
    registry,
    timeline,
    cycle: null,
    pendingCycle: null,
    round: { dispatched: 0, results: [] },
    budget: openRoundBudget(),
    maxCycles: maxCycles ?? config.assistantMaxCycles ?? DEFAULT_MAX_CYCLES,
    maxParallel: config.assistantMaxParallel ?? 3,
    workerTimeoutMs: config.assistantWorkerTimeoutMs ?? 0,
    autonomy: config.assistantAutonomy === true,
    supervise: config.assistantSupervise === true,
    supervisionMaxRounds: config.assistantSupervisionMaxRounds ?? 2,
    globalMode: false,
    workerInbox: new Map(),
    sink: createSink(agent, timeline, onTimeline),
    askGate: createAskGate(question => agent.ask(question)),
    runs: boardForAgent(agent),
    createWorkerRuntime,
    previous: {
      allowedTools: agent.allowedTools,
      promptOverrides: agent.promptOverrides ?? null,
      workspaceBoundary: agent.workspaceBoundary ?? null,
    },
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

export async function enterAssistant(agent, { registry = null, maxCycles, onTimeline = null, runHost = undefined, createWorkerRuntime = undefined, includeCwd = true, global: globalMode = false, supervise = undefined }: any = {}) {
  installAssistantTools()
  const userConfig = await readUserConfig().catch(() => ({}))
  const unassignedSession = isUnassignedWorkspace(agent.cwd)
  // 未指定项目会话固定按全局模式加载路由表：会话锚点不能作为默认可写项目，同时保留跨工作区监督能力。
  const globalAssistant = unassignedSession || globalMode === true || includeCwd === false || agent.config?.assistantGlobal === true || userConfig.assistantGlobal === true
  if (unassignedSession) await ensureUnassignedOutputsDir()
  const resolved = registry ?? (await loadAssistantRegistry({ cwd: agent.cwd, includeCwd: !globalAssistant }))
  const state = createState(agent, resolved, { maxCycles, onTimeline, createWorkerRuntime })
  state.globalMode = globalAssistant
  state.unassigned = unassignedSession
  if (unassignedSession) {
    // 读写边界：附件/产物可读，只有 outputs/ 可写；其它目录的 Write/Edit 由宿主在 authorize 之前拦住。
    agent.workspaceBoundary = {
      workspaceRoot: unassignedOutputsDir(),
      readRoots: [agent.cwd, agent.artifactsDir].filter(Boolean),
      writeHint: t('未指定项目会话只能把交付文件写到 outputs/ 目录（例如 outputs/报告.md）。'),
    }
  }
  if (supervise !== undefined) state.supervise = supervise === true
  else if (agent.config?.assistantSupervise === undefined && userConfig.assistantSupervise === true) state.supervise = true
  if (agent.config?.assistantSupervisionMaxRounds === undefined && Number.isInteger(userConfig.assistantSupervisionMaxRounds)) {
    state.supervisionMaxRounds = Math.max(0, Math.min(10, userConfig.assistantSupervisionMaxRounds))
  }
  await state.runs?.attach({ agent, state, registry: resolved, ...(runHost !== undefined ? { host: runHost } : {}) })
  const restored = await restorePendingCycle(agent)
  if (restored) {
    state.pendingCycle = restored.cycle
    // 待办跟着闭环一起回来：没有待办的话"继续"就没有依据，跨会话续跑会立刻收尾。
    if (!(agent.ctx.todos ?? []).length) agent.ctx.todos = restored.todos
  }
  agent.ctx.assistant = state
  agent.role = 'router'
  agent.allowedTools = new Set([...ROUTER_TOOLS, ...(unassignedSession ? UNASSIGNED_DIRECT_TOOLS : [])])
  // 轮次预算装在 Agent 上：拒绝发生在 runTool 里，模型拿到的是配对的 tool_result 而不是抛错。
  // 预算只拒调查类调用；Route / TodoWrite / Memory / AskUserQuestion / CronCreate 永远放行。
  const directTools = unassignedSession ? new Set(UNASSIGNED_DIRECT_TOOLS) : null
  agent.toolBudget = {
    // Agent 在每轮开头调 reset：预算的语义是"这一轮"，不是整个会话。
    reset: () => {
      state.budget = openRoundBudget()
    },
    observe: calls => observeBatch(state.budget, directTools ? (calls ?? []).filter(call => !directTools.has(call?.name)) : calls),
    refuse: name => {
      if (directTools?.has(name)) return ''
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
      ...(unassignedSession ? [{ name: 'Unassigned project session', content: routerUnassignedBlock() }] : []),
      { name: 'Delegated authority', content: routerAutonomyBlock(state.autonomy) },
      { name: 'Routing table', content: routerRegistryBlock(describeRegistry(resolved)) },
      ...(globalAssistant ? [{ name: 'Global supervision', content: routerGlobalModeBlock({ unassigned: unassignedSession }) }] : []),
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
  agent.workspaceBoundary = state?.previous.workspaceBoundary ?? null
  agent.promptOverrides = state?.previous.promptOverrides ?? null
  await agent.syncSystem(true)
}

export async function setAssistantAutonomy(agent, { enabled }: any = {}) {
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
      ? t('全权代理已开启：我会自主选方案并做安全审查；工具权限与高危操作授权不变。')
      : t('全权代理已关闭：需求或方案不明确时，我会给你 2–3 个建议再选择。'),
  }
}

export async function toggleAssistant(agent, { on }: any = {}) {
  const active = agent.role === 'router'
  const next = on === undefined ? !active : on === true
  if (next === active) {
    return { on: active, changed: false, text: active ? t('已经在助理模式。') : t('当前是普通模式。') }
  }
  if (next) {
    const state = await enterAssistant(agent)
    const projects = state.registry.projects.length
    const agents = state.registry.agents.length
    return {
      on: true,
      changed: true,
      text: t('助理模式已开启：{projects} 个项目、{agents} 个画像可路由。我只做编排，写代码交给执行 Agent。', { projects, agents }),
    }
  }
  await leaveAssistant(agent)
  return { on: false, changed: true, text: t('已回到普通模式。') }
}

// Router 收到的媒体只在用户消息里可见；把路径整理成上下文，派给执行 Agent 时才能转交。
function renderMediaBlock(media) {
  const labels = { image: '图片', audio: '音频', video: '视频' }
  const lines = media.map((item, index) => {
    const label = labels[item.kind] ?? '媒体'
    return `- ${label} ${index + 1}：${item.name}（${item.mediaType}）· 路径：${item.path}`
  })
  return [
    '## 本轮用户附件',
    '这些媒体随用户消息一起发来，你可以直接看到。执行 Agent 看不到本次对话和附件内容；需要它查看附件时，把对应路径写进 Route 任务的 files 或 context，并要求它用 ViewMedia 按路径载入。',
    ...lines,
  ].join('\n')
}

export async function runAssistantTurn(agent, input, { maxCycles, onStop = null, media = [] }: any = {}) {
  const state = agent.ctx.assistant
  const attachments = Array.isArray(media) ? media : []
  if (!state) return attachments.length ? agent.send(input, { media: attachments }) : agent.send(input)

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
  // 媒体只跟第一轮用户消息一起入模；后续轮次用感知结果续跑，不重复发送同一张图片。
  let nextMedia = attachments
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
    const sopNames = cycle.history.length === 0
      ? await listSops(agent.cwd).then(items => items.map(item => item.name)).catch(() => null)
      : undefined
    const contextBlock = [
      cycle.history.length === 0
        ? renderStateBlock({
            registry: state.registry,
            todos: agent.ctx.todos,
            spaces: spaceNames,
            sops: sopNames,
            pendingCycle: carried ? incoming : null,
            runs: state.runs?.runs ?? [],
          })
        : '',
      nextMedia.length ? renderMediaBlock(nextMedia) : '',
    ].filter(Boolean).join('\n\n')
    await agent.send(next, { contextBlock, media: nextMedia })
    nextMedia = []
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

export async function sendTurn(agent, input, options: any = {}) {
  if (agent.role === 'router') {
    return runAssistantTurn(agent, input, {
      maxCycles: options.maxCycles,
      onStop: options.onStop,
      media: options.media,
    })
  }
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
      media: options.media,
    })
    return result.outcome
  }
  return options.media?.length ? agent.send(input, { media: options.media }) : agent.send(input)
}
