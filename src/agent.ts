// AI生成
import { toolDefinitions, executeTool, TOOL_BY_NAME, toolIndexForm, isBackgroundToolResult, isMediaToolResult, backgroundToolResult } from './tools.ts'; import { prepareToolInput, resolveSchemaMode } from '../core/tool-schema.ts'; import { buildMissingToolMessage } from '../core/tool-aci.ts'; import { finishSelfCorrectionTurn } from './self-correction.ts'
import { isToolResultEnvelope, sanitizeStructuredContent } from '../core/tool-result.ts'
import { withToolContextFlags } from './tool-context-proxy.ts'
import { authorize, PermissionError, assertModeForHost, parseUnattendedGrant } from './permissions.ts'
import { buildSystemPromptParts, buildStableSystemParts, buildRuntimeContextParts } from './system-prompt.ts'
import { createClient, isContextOverflowError } from './llm.ts'
import { runHooks, loadHooks, mergeHooks } from './hooks.ts'
import { skillsIndex, loadSkills, createSkillTool, skillBaseDirs } from './skills.ts'
import { loadPlugins } from './plugins.ts'
import { compactMessages, degradeSummary, localSummary, messagesTokens, planCompaction, SUMMARY_PREFIX, SUMMARY_STAGES, toolResultTokens, estimateTokens, isUserIntentMessage } from './compact.ts'
import {
  BREAKER_REMIND_AT,
  breakerAction,
  breakerReminder,
  createBreakerState,
} from '../core/breaker.ts'
import { COMPLETION_GATE_NUDGE, gateCompletion, isVerificationCommand, verifyReportOverall } from '../core/completion-gate.ts'
import { summarizeInput, toolFailureKey, updateTurnFailures, hasUnansweredDuplicateUser, pendingWriteEvidence } from '../core/tool-activity.ts'
import { planToolBatches } from '../core/tool-batch.ts'
import { isParallelReadTool, LEGACY_PARALLEL_READ_NAMES, PARALLEL_READ_SCHEDULE_BLOCK } from '../core/tool-policy.ts'
import { recallHintFor, isRecallHintLine } from './recall-hints.ts'
import { collectEnvSecretValues, lastExitCode, sanitizeToolResult } from '../core/tool-output.ts'
import { createWorkingMemoryRuntime } from './agent/working-memory.ts'
import { applyWorkingActionSet, workingMemoryPromptBlock } from '../core/working-memory.ts'
import { createOtelExporter, resolveOtelOptions } from './otel-exporter.ts'
import { workspaceBoundaryError } from './workspace-boundary.ts'
import { canonicalSubDirs, workspaceRootBlocks, applyAgentSubDirs, loadWorkspaceSubDirs } from './workspace-roots.ts'
import { classifyTurn, isSystemWake } from '../core/assistant/silence.ts'
import { mapWithLimit } from '../core/parallel.ts'
import {
  budgetLedgerRemaining,
  budgetPressure,
  budgetWarningText,
  chargeBudgetLedger,
  createBudgetLedger,
  normalizeReserve,
  releaseBudgetLedger,
  reserveBudgetLedger,
  resetBudgetLedger,
  usableBudget,
} from '../core/budget.ts'
import {
  chargeGoalTurn,
  createGoalState,
  goalSummary,
  proposeGoal,
  resumeGoal as resumeGoalState,
  settleGoal,
} from '../core/goal.ts'
import { loadSubagent, saveSubagent } from './subagent-store.ts'
import { memoryBlock, loadMemory, rankedMemoryBlock, selectMemory } from './memory.ts'
import { runBuiltinHooks } from './builtin-hooks.ts'
import { basename, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { sessionArtifactsDir } from './config.ts'
import { workspaceSnapshot, gitStatusSnapshot } from './workspace-signature.ts'
import { loadTodos, renderRecitation, saveTodos, todoFile } from './todos.ts'
import { saveSessionArtifact } from './artifacts.ts'
import { Session } from './session.ts'
import { runAdvisor, resolveAdvisorEntry, resolveAdvisorTimeoutMs } from './advisor.ts'
import { advisorGuidance, advisorIdentity, advisorSteerError, ADVISOR_DEFAULTS } from '../core/advisor.ts'
import { createSubagentTrace } from './subagent-trace.ts'
import { applyModelEntry, loadModelRegistry, resolveModelEntry } from './model-registry.ts'
import { loadAssistantRegistry } from './assistant-config.ts'
import { resolveAgent as resolveProfile } from '../core/assistant/registry.ts'
import { resolveWorkerTools } from './worker-tools.ts'; import { createUsageTracker } from '../core/usage-tracker.ts'; import { accountModelResponse } from './model-call-accounting.ts'
import { lessonContext } from './insights.ts'
import { responseText, summarizerClientFor } from './model-summarizer.ts'
import { noteAgentComputeSignal } from '../core/compute-policy.ts'
import { onlineRepairFeedback } from './online-repairs.ts'
import { lessonsForInjection, renderLessonLine } from '../core/insights/lessons.ts'
import { normalizeAnswer } from '../core/question.ts'
import {
  LEDGER_VERSION,
  addCost,
  addUsage,
  estimateCost,
  evictionRecord,
  normalizeUsage,
  preview,
  resolvePricing,
  systemSectionStats,
} from '../core/ledger.ts'
import { effectiveSandboxStatus, matchNetworkCommand, sandboxSummary } from '../core/sandbox.ts'
import { executionSummary, resolveContainerNetwork } from '../core/exec-backend.ts'
import { applyPostDecision, mergePreDecisions } from '../core/tool-pipeline.ts'
import { announceSandbox, resolveSandbox } from './sandbox.ts'
import { bashPreflight, resolveExecution } from './execution.ts'
import { createTurnGates, consumeSupervisionDirectives } from './agent/turn-gates.ts'
import { createBoundedStream, runModelRequest } from './agent/request-runner.ts'
import { applyOutputPolicy, applyToolPolicy, evaluatePreToolPolicy } from './policy.ts'
import { capSubagentMode } from './agent/mode-control.ts'

// maxRounds 是一个工作窗口的工具往返预算；有真实进展的窗口才允许自动接续。
const MAX_ROUNDS = 40
const MAX_ROUND_WINDOWS = 3
// 截断续跑不占工具预算，但必须有独立上限，避免模型永远输出不完。
const MAX_OUTPUT_CONTINUATIONS = 8
// 有待办时只接受实际行动，不接受重复的进度汇报；连续两次提醒后明确按未完成停止。
const MAX_UNFINISHED_COMPLETION_NUDGES = 2
// 单轮向用户提问的次数上限：问多了就变成把决策成本推给用户，模型该按已有信息自己定。
const MAX_QUESTIONS_PER_TURN = 3
// 收尾轮只留记账工具：模型能把剩余步骤写进待办，但不能再动工作区。
const WRAP_UP_TOOLS = new Set(['TodoWrite'])
// 目标每这么多轮重申一次：比复诵稀疏（复诵每轮都发），否则长会话里目标块会盖过工具输出。
// 3 轮一次实测单会话重申 60+ 次、把历史持续增肥；6 轮足以拦住中后段的目标漂移。
const GOAL_RESTATE_TURNS = 6
// 同一轮内同一调用失败到这个次数就不再放行：模型会陷在"改个参数再试一次"的循环里。
const MAX_SAME_TOOL_FAILURES = 2
// 批次指纹抓不到"换参数重试同一件事"和"读了一堆文件但什么都没动"，工作区状态连续这么多轮
// 没变就提醒换路。只提醒不硬停：只读调研本来就该不动工作区，模型可以说明理由继续。
const WORKSPACE_STALL_ROUNDS = 3
// 工件轨迹只认确定会改文件的工具：Bash 与 MCP 工具是否落盘无法从调用本身判断。
const WRITE_TOOL_NAMES = new Set(['Write', 'Edit'])
// 超大工具结果：全文落会话产物，上下文只留头部 + 指针，细节按路径重读。
const TOOL_RESULT_ARCHIVE_CHARS = 20_000
const TOOL_RESULT_HEAD_CHARS = 4_000
// 后台任务并发上限：再多就不是"把等待摘出去"，而是在后台堆一堆没人看的东西。
const MAX_BACKGROUND_JOBS = 4
const MAX_BACKGROUND_FINISHED = 8
// 子代理续跑（append）：只留最近几个，退出内存不落盘——它是"还能接着问"的缓存，不是会话记录。
const MAX_RETAINED_SUBAGENTS = 4
const SUBAGENT_ROLES = new Set(['worker', 'explore', 'verifier'])
// 同一轮并行 Task 子代理上限：一次发太多会把限流、费用与本机负载一起放大。
const DEFAULT_SUBAGENT_MAX_PARALLEL = 4
// 子代理运行记录（状态视图）上限：运行中的不丢，已结束的按时间淘汰。
const MAX_SUBAGENT_RUNS = 50
// 子代理不能再派发/管理子代理，也不能借验证/消化工具绕开不可递归约束。
const SUBAGENT_EXCLUDED_TOOLS = new Set(['Task', 'TaskManage', 'Verify', 'Digest', 'Goal', 'AcpCall'])
// 连续的无副作用只读工具可以并行：并行读多个文件/搜索不该串行等。
const MAX_PARALLEL_READ_TOOLS = 4
// 子代理的系统提示补丁：它只知道自己的任务，不知道主对话，也不该向用户提问。
const SUBAGENT_SYSTEM_BLOCK = [
  '# 子代理任务',
  '',
  '你是主代理派发的子代理，只负责本次提示里交代的子任务；你没有主对话的记忆，也不能向用户提问或再派发子代理。',
  '任务说明里没写的背景就是不知道：需要时自己用只读工具查文件、搜索或运行检查命令，不要猜测路径或行为。',
  '只做任务范围内的改动；发现范围外的问题在结论里报告，不要顺手改。',
  '只读角色不能修改文件，需要改动时在结论里写清应该改什么。',
  '结论要自足：做了什么、关键证据（文件路径/行号、命令、输出）、验证状态（已验证/未验证）和遗留问题；不要复述任务。',
].join('\n')
// 自带分页或截断的工具不归档：Read 有 offset/limit，Grep / Glob 有 head_limit，Bash 自己截到 30k。
// 对它们再归档一次，只会让模型为了拿到同一段内容反复重读同一份输出。
const PAGED_TOOL_NAMES = new Set(['Read', 'Grep', 'Glob', 'Bash'])
// 固定分区即清单：逐项填写或显式写「无」，杜绝自由摘要的静默遗漏。
// 「改过的文件」与「失败调用」由宿主确定性生成，模型不要重复填写。
const SUMMARY_SYSTEM_PROMPT = [
  '你在为另一个必须接手任务的智能体写续作摘要。',
  '必须严格使用下面五个分区，逐项填写；确实没有内容的分区写「无」。不允许省略分区，也不允许把信息挪到别的分区。',
  '## 会话意图',
  '## 关键决策与发现',
  '## 未解决的问题',
  '## 下一步',
  '## 需保留的约束',
  '不要编造未出现的事实；把「已证实」与「未证实」分开写。',
].join('\n')
// Recall 提示词变体由 recall-hints.ts 统一维护（legacy 关键词 vs 默认句柄两步）。
const MODEL_SUMMARY_SECTIONS = ['会话意图', '关键决策与发现', '未解决的问题', '下一步', '需保留的约束']
const HOST_SUMMARY_HEADING = /^## (?:会话目标|改过的文件|失败与被拦截的调用|当前待办)/
const HOST_STATE_BEGIN = '<<<HOST_STATE>>>'
const HOST_STATE_END = '<<<END_HOST_STATE>>>'
const MODEL_SUMMARY_BEGIN = '<<<MODEL_SUMMARY>>>'
const MODEL_SUMMARY_END = '<<<END_MODEL_SUMMARY>>>'

function stripHostSummary(anchor) {
  const text = String(anchor ?? '')
  const marked = text.match(/<<<MODEL_SUMMARY>>>\n?([\s\S]*?)\n?<<<END_MODEL_SUMMARY>>>/)
  if (marked) return marked[1].trim()
  // 兼容没有边界标记的旧摘要；新摘要一律走上面的结构化通道，不再靠标题猜测边界。
  const kept = []
  let host = false
  for (const line of String(anchor ?? '').split('\n')) {
    if (/^##\s+/.test(line)) host = HOST_SUMMARY_HEADING.test(line)
    if (isRecallHintLine(line)) continue
    if (!host) kept.push(line)
  }
  return kept.join('\n').trim()
}

function parseModelSummary(text) {
  const sections = new Map(MODEL_SUMMARY_SECTIONS.map(name => [name, []]))
  const preamble = []
  let current = null
  for (const line of String(text ?? '').split('\n')) {
    const match = line.match(/^##\s+(.+?)\s*$/)
    if (match && MODEL_SUMMARY_SECTIONS.includes(match[1])) {
      current = match[1]
      continue
    }
    if (current) sections.get(current).push(line)
    else preamble.push(line)
  }
  return { sections, preamble }
}

function uniqueContent(lines) {
  const seen = new Set()
  const out = []
  for (const line of lines) {
    const clean = line.trimEnd()
    if (!clean.trim() || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
  }
  return out
}

// 旧锚逐字保留，新增内容按固定分区追加；模型不再有机会重写宿主状态或抹平旧摘要。
function mergeModelSummary(anchor, delta) {
  const previous = parseModelSummary(anchor)
  const incoming = parseModelSummary(delta)
  const preamble = uniqueContent([...previous.preamble, ...incoming.preamble])
  const out = []
  if (preamble.length) out.push(preamble.join('\n'))
  for (const name of MODEL_SUMMARY_SECTIONS) {
    const lines = uniqueContent([...(previous.sections.get(name) ?? []), ...(incoming.sections.get(name) ?? [])])
    const meaningful = lines.filter(line => line.trim() !== '无')
    out.push(`## ${name}\n${(meaningful.length ? meaningful : lines).join('\n') || '无'}`)
  }
  return out.join('\n\n').trim()
}
// 续跑的第一轮先复述再动手：历史可能不完整，也可能只剩压缩摘要。
const RESTATE_INSTRUCTION = [
  '[harness] 这是一个中断后继续的会话：上面的历史可能不完整，也可能只剩压缩摘要。',
  '动手之前先做一次复述校验：',
  '1. 用工具读一遍当前状态（工作区、相关文件），不要只凭历史推断；',
  '2. 复述：任务目标是什么、已经完成到哪一步、还剩什么、下一步打算做什么；',
  '3. 复述完再继续执行。',
  '如果复述时发现历史与现状不一致，以现状为准，并说明差异。',
].join('\n')

const WRAP_UP_REQUEST_TIMEOUT_MS = 30_000

function firstUserText(messages) {
  for (const message of messages ?? []) {
    if (!isUserIntentMessage(message)) continue
    const text = typeof message.content === 'string'
      ? message.content
      : (message.content ?? [])
          .filter(block => block?.type === 'text')
          .map(block => block.text ?? '')
          .join('\n')
    if (text.trim()) return text.trim()
  }
  return ''
}

// 目标要保留换行（用户贴进来的需求常常是多行清单），所以不用会压平空白的 preview。
function clipGoal(text, max = 800) {
  const clean = String(text ?? '').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export class Agent {
  declare askChoice: any
  declare artifactsDir: any
  declare registry: any
  declare sandbox: any
  declare execution: any
  declare allowedTools: any
  declare role: any
  declare signal: any
  declare memory: any
  declare goal: any
  declare systemVersion: any

  declare config: any
  declare workspaceBoundary: any
  declare cwd: any
  declare snapshotWorkspace: any
  declare output: any
  declare events: any
  declare rawOutput: any
  declare ask: any
  declare unattended: any
  declare unattendedGrant: any
  declare wakeReason: any
  declare toolBudget: any
  declare questionsAsked: any
  declare session: any
  declare todosFile: any
  declare resumed: any
  declare traceRestore: any
  declare evictedMessages: any
  declare resumeCheckPending: any
  declare ledgerSink: any
  declare subagentResults: any
  declare subagentRuns: any
  declare subagentSeq: any
  declare artifactTrace: any
  declare failureTrace: any
  declare turnFailures: any
  declare mode: any
  declare budgetLedger: any
  declare budgetShared: any
  declare budgetOwner: any
  declare runtime: any
  declare hooks: any
  declare sandboxLogged: any
  declare client: any
  declare rootCwd: any
  declare promptRole: any
  declare promptOverrides: any
  declare controller: any
  declare contextRefresh: any
  declare ctx: any
  declare goalObject: any
  declare backgroundJobs: any
  declare toolSecretValues: any
  declare startedToolIds: any
  declare otelExporter: any
  declare messages: any
  declare system: any
  declare systemParts: any
  declare runtimeParts: any
  declare contextMessage: any
  declare autoApprove: any
  declare structuredToolResults: Map<string, any>
  declare aborted: any
  declare turn: any
  declare turnActive: any
  declare pendingInput: any
  declare round: any
  declare currentReason: any
  declare turnUsage: any
  declare todoNudged: any
  declare turnCost: any
  declare lastInputTotal: any
  declare lastInputMessageTokens: any
  declare prefillInputTotal: any
  declare checkpoint: any
  declare speculativeCompaction: any
  declare budgetReminders: any
  declare lastTurn: any
  declare advisorEnabled: any
  declare advisorCalls: any
  declare lastAdvisorResult: any
  declare advisorHistory: any
  declare advisorAbort: any
  declare advisorClientFactory: any; declare usageTracker: any
  declare turnMs: any
  declare mainUsage: any
  declare mainCost: any
  declare mainMs: any
  declare advisorUsage: any
  declare advisorCost: any
  declare advisorMs: any
  declare goalRestatedAt: any
  declare breaker: any
  declare goalBudgetNotified: any
  declare backgroundFinished: any
  declare backgroundSeq: any
  declare pendingBackgroundNotes: any
  declare awaitingToolResults: any
  declare inputAbort: any
  declare subagents: any
  declare usageLimitWarned: any
  declare turnGates: any
  declare memorySelection: any
  declare memorySelectionInitialized: any
  declare contextMessageBuilt: any
  declare contextPromptApplied: any
  declare lessonInjection: any
  declare subagentMeta: any
  declare workingMemoryRuntime: any
  declare workingMemoryProbeImpl: any
  declare workingMemoryProbeTimeoutMs: any
  declare turnEvidence: any

  constructor({ config, cwd, output, rawOutput, ask, askChoice, session, mode, runtime, allowedTools, events, signal = null, promptOverrides = null, role = 'coder', promptRole = null, unattended = false, unattendedGrant = [], artifactsDir = null, advisorEnabled = false, advisorClientFactory = createClient, ledgerSink = null, budgetLedger = null, sandbox = null, execution = null, wakeReason = null, snapshotWorkspace = workspaceSnapshot, otelExporter = null, workspaceBoundary = null, subDirs = null, usageTracker = null }: any) {
    this.config = config
    this.workspaceBoundary = workspaceBoundary ? { ...workspaceBoundary } : null
    this.cwd = cwd
    this.snapshotWorkspace = snapshotWorkspace
    this.output = output
    this.events = events ?? {}
    this.rawOutput = rawOutput ?? output
    this.ask = ask
    // 宿主是否无人值守（管道 / CI / cron / ACP）。子代理继承它，避免父会话的高权限模式
    // 在无人看着的时候变成自动写文件。
    this.unattended = unattended === true
    // 宿主显式给出的无人值守授权（--allow-unattended / cron 任务的 unattendedApproval）。
    // 子代理只能继承，不能自己扩大：Task 是父会话的一部分，父会话没被授权时子代理也不该有。
    this.unattendedGrant = parseUnattendedGrant(unattendedGrant)
    // 这轮是谁唤起的：cron / 定时提醒 / 任务回报属于系统事件，没有可见文本时允许静默收尾。
    // 用户直接输入没有 wakeReason，静默判定因此不会把"用户问了却没答"当成静默。
    this.wakeReason = wakeReason ? String(wakeReason) : null
    // 工具轮次预算（助理模式由宿主安装）：只压调查，不压派发与收尾。
    this.toolBudget = null
    // 宿主的提问能力（可选）：没有它就说明当前无人可问，工具必须立刻返回而不是挂起。
    this.askChoice = askChoice
    this.questionsAsked = 0
    this.session = session
    // 待办跟着会话落盘：resume 后还在，换会话不会把上一个任务的清单带进来。子代理没有会话，不落盘。
    this.todosFile = todoFile(session?.file ?? null)
    this.resumed = false
    this.traceRestore = null
    this.evictedMessages = []
    // 续跑后的第一阶段只读：模型必须先核对并复述状态，宿主再恢复执行工具。
    this.resumeCheckPending = false
    // 没有会话的宿主（Task 子代理）用内存 sink 接住账本事件，父账本才有子代理的证据轨迹。
    this.ledgerSink = ledgerSink
    // 当前 Agent 派出的子代理结果，供 Advisor 按任务 ID 下钻；原始事件仍写父会话账本。
    this.subagentResults = new Map()
    // 子代理运行记录：按 run_id 索引，承载状态查询、取消与同名并行任务的区分。
    this.subagentRuns = new Map()
    this.subagentSeq = 0
    // 跨压缩存活的确定性事实：改过哪些文件、哪些调用失败过。消息被摘要掉之后它们仍然在。
    this.artifactTrace = new Map()
    this.failureTrace = new Map()
    // 本轮内同一调用的失败次数：跨轮不清零会把"用户已经修好环境"的重试也挡掉。
    this.turnFailures = new Map()
    // 大段工具结果落到会话产物目录；子代理继承父会话的目录，避免在临时 cwd 下另建一份。
    this.artifactsDir = artifactsDir ?? session?.artifactsDir ?? (session?.id ? sessionArtifactsDir(cwd, session.id) : null)
    this.mode = mode ?? config.permissionMode ?? 'default'
    // 树级 token 预算：根 Agent 拥有 ledger，子代理共享同一个对象。
    // shared 的 child 不重置 ledger；自己的 turnUsage 仍独立，用来判断 childBudget 的剩余。
    // 构造时就建好根 ledger，保证“还没进入 send 就 spawn”的路径也能看到根额度。
    const ownTreeLimit = Number(config?.turnTokenBudget) > 0 ? Number(config.turnTokenBudget) : 0
    this.budgetLedger = budgetLedger ?? (ownTreeLimit > 0 ? createBudgetLedger(ownTreeLimit) : null); this.usageTracker = usageTracker ?? createUsageTracker()
    this.budgetShared = Boolean(budgetLedger)
    this.budgetOwner = !budgetLedger
    this.runtime = runtime ?? { hooks: {}, skills: new Map() }
    // runtime 自带的工具表：没有它（旧测试里的轻量 runtime）就回退全局表，行为与旧版一致。
    this.registry = this.runtime.registry ?? null
    this.hooks = this.runtime.hooks ?? {}
    // 沙箱状态是"宿主的事实"：探测一次、每轮随 turn_start 落账，子代理继承父会话的同一份。
    this.sandbox = sandbox ?? resolveSandbox(config?.sandbox)
    // Bash 执行后端（local / docker / ssh）：可用性探测结果随 agent 实例固定，子代理继承同一份。
    this.execution = execution ?? resolveExecution(config?.execution)
    this.sandboxLogged = false
    this.client = createClient(config)
    this.rootCwd = cwd
    this.allowedTools = allowedTools ?? null
    // 角色与提示补丁：助理模式下由 /assistant 切换，普通模式保持 null（行为与旧版一致）。
    this.role = role
    // 提示裁剪变体：coder（完整）/ router / worker / subagent；null 跟随 role 推断。
    this.promptRole = promptRole
    this.promptOverrides = promptOverrides
    this.controller = new AbortController()
    this.signal = this.controller.signal
    if (signal) {
      if (signal.aborted) this.controller.abort()
      else signal.addEventListener('abort', () => this.controller.abort(), { once: true })
    }
    this.contextRefresh = Promise.resolve()
    const self = this
    this.ctx = {
      cwd, subDirs: canonicalSubDirs(cwd, subDirs ?? []), subDirsAuto: subDirs === null,
      // 供 ACP 桥等宿主协作能力实时读取会话工作区边界、权限模式与无人值守授权，不取构造时的过期快照。
      get mode() { return self.mode },
      get workspaceBoundary() { return self.workspaceBoundary },
      get unattended() { return self.unattended },
      get unattendedGrant() { return self.unattendedGrant },
      requestPermission: opts => this.requestPermission(opts),
      // MCP 等支持取消的工具拿它响应 agent.abort()；传给子代理时由其自身 signal 接管。
      signal: this.signal,
      // 工具执行时要知道"这次运行有没有沙箱、要不要包进去"；两者是同一份事实。
      sandbox: this.sandbox,
      execution: this.execution,
      config, usageTracker: this.usageTracker,
      todos: [],
      // ToolSearch 必须知道当前会话能用哪些工具，否则会把子代理被收窄掉的 Task / Verify 定义漏出去。
      allowedTools: this.allowedTools,
      // 工具定义与只读判定都以本 runtime 的工具表为准；工具实现经 executeTool 读它。
      registry: this.registry,
      setCwd: next => {
        this.cwd = next
        this.ctx.cwd = next
        this.contextRefresh = this.refreshContext()
        return this.contextRefresh
      },
      spawnSubAgent: options => this.spawnSubAgent(options),
      manageSubagents: input => this.manageSubagents(input),
      consultAdvisor: input => this.consultAdvisor(input),
      // 验证等工具需要把结论写进账本；会话不存在时 logLedger 自己会跳过。
      logLedger: (event, data) => this.logLedger(event, data), runTool: toolUse => this.runTool(toolUse), advisorClientFactory: cfg => this.advisorClientFactory(cfg),
      // Goal 工具只拿到这三个入口：模型能创建、能读、能提议，结算权留在这里。
      goal: {
        get: () => this.goalObject,
        create: input => this.createGoal(input),
        propose: input => this.proposeGoalPatch(input),
      },
      // AcpCall 这类可能返回长文的工具：全文落盘，主上下文只拿路径和摘要。
      artifactsDir: this.artifactsDir,
      saveArtifact: (text, options) => saveSessionArtifact(this.artifactsDir, text, options),
      // 超时 Bash 转后台的入口：并发上限由宿主判断，Bash 工具只负责把运行中的句柄交出来。
      canBackground: () => this.backgroundJobs.size < MAX_BACKGROUND_JOBS,
      startBackground: payload => this.startBackgroundJob(payload),
      waitForBackground: payload => this.waitForBackground(payload),
      askChoice: question => this.requestChoice(question),
      noteFact: fact => this.workingMemoryRuntime?.noteFact(fact),
    }
    // 工具结果脱敏用的宿主密钥字面量；每次取结果前 refreshToolSecrets() 重新采集，识别运行期新写入的环境变量。
    this.toolSecretValues = collectEnvSecretValues(process.env)
    this.startedToolIds = new Set()
    // OTel 只在有会话的根 Agent 上默认开启实例（子代理 session 为 null，避免多写者争用同一 JSONL）。
    this.otelExporter = otelExporter ?? (session ? createOtelExporter(resolveOtelOptions(config ?? {}, cwd)) : null)
    this.messages = []
    this.system = null
    // 本 Agent 在 init / /cd 时加载的记忆快照（不跟共享 runtime 混用）。
    this.memory = null
    this.systemParts = []
    // KV cache 改造：动态块不进 system，改为会话内固定的 user-role 上下文消息。
    this.runtimeParts = []
    this.contextMessage = null
    this.autoApprove = new Set()
    // 有界 LRU：保存最近 64 次工具的完整结构化结果，供 SDK / Route / 宿主按 tool_use id 读取，不占模型上下文。
    this.structuredToolResults = new Map()
    this.aborted = false
    this.turn = 0
    // 插话只在真正跑着一轮时有效：轮次之间由宿主负责排队，避免静默塞进下一轮。
    this.turnActive = false
    this.pendingInput = []
    this.round = 0
    this.currentReason = ''
    this.turnUsage = null
    this.workingMemoryRuntime = createWorkingMemoryRuntime(this, { artifactsDir: this.artifactsDir })
    // 这一轮有没有给过“该更新清单了”的提醒（每轮最多一次）。
    this.todoNudged = false
    this.turnCost = null
    // 压缩计量：lastInputTotal 是服务端上一请求的真实 input（含 cache），
    // lastInputMessageTokens 是同一请求的本地消息估算，用来只把“之后新增的消息”加回去。
    // prefillInputTotal 是最近一次压缩后的消息基线，压缩后 lastInputTotal 归零，避免旧样本漂移。
    this.lastInputTotal = 0
    this.lastInputMessageTokens = 0
    this.prefillInputTotal = 0
    // 最近一次 resume 用的 compact 快照；授权只作为审计快照，不在这里恢复。
    this.checkpoint = null
    // 投机压缩：在“常规压缩采用点”前 5% 窗口预生成摘要，只覆盖前缀并带 messagesVersion。
    // 默认 ratio=0.5 时是 45%→50%；把 compactThresholdRatio 配到 0.9 时正好是 65%→70%。
    // 真正撞线时只有前缀未变、摘要已就绪才采用，否则丢弃走正常压缩。
    this.speculativeCompaction = null
    // 同一面墙的 80% / 95% 只提醒一次，避免每轮刷屏。
    this.budgetReminders = new Set()
    // 最近一次 send 的真实收尾状态：Route 等调用方不能把“正常返回消息”误当成“任务完成”。
    this.lastTurn = null
    // 顾问是主 Agent 的按需只读工具；开关不继承给 Task / Route 子 Agent。
    this.advisorEnabled = advisorEnabled === true
    this.advisorCalls = 0
    this.lastAdvisorResult = null
    // 上一次/本轮已有的顾问结论：下一次顾问调用要逐条说明执行、拒绝还是遗漏。
    this.advisorHistory = []
    // 正在跑的顾问请求：用户插话时只中断它，不打断主模型的流式生成。
    this.advisorAbort = null
    this.advisorClientFactory = advisorClientFactory
    // 本轮模型真正在生成的时间：回答末尾的输出速率要用它，不能把工具执行的耗时算进去。
    this.turnMs = 0
    // 主模型与顾问分开记账：turnUsage/turnCost 仍作为预算用的总量，展示层不能再混在一起。
    this.mainUsage = null
    this.mainCost = null
    this.mainMs = 0
    this.advisorUsage = null
    this.advisorCost = null
    this.advisorMs = 0
    // 会话目标是首条用户消息：它只在会话开始被声明一次，之后只会越漂越远。
    this.goal = ''
    this.goalRestatedAt = 0
    // 跨轮无进展熔断：回复指纹 + 无工具轮次的连续计数，随会话文件持久化。
    this.breaker = createBreakerState()
    // 一个会话最多一个目标对象：模型只能提议终态，宿主在轮末结算。
    this.goalObject = null
    // 预算 / 配额用尽只提醒一次，避免每轮重复打印同一句话。
    this.goalBudgetNotified = false
    // 超时 Bash 转后台：进程结束时把输出回注成一条隐藏消息，模型不需要轮询。
    this.backgroundJobs = new Map()
    // 已结束任务的短生命周期结果：Wait 晚到一步时还能拿到 exit code / 输出，而不是只看到“找不到”。
    this.backgroundFinished = new Map()
    this.backgroundSeq = 0
    // 后台完成的回注排队区：tool_use 配对未闭合（awaitingToolResults）时先攒着，工具批次边界
    // 统一按序追加。直接 push 会插进 assistant(tool_use) 与 tool_result 之间，既让配对失效，
    // 又把已发送的前缀从中间撕开。
    this.pendingBackgroundNotes = []
    this.awaitingToolResults = false
    // Wait 的用户打断信号：只在 turnActive 时由 interject() 触发；每轮开始重置。
    this.inputAbort = new AbortController()
    // 可续跑的子代理：Task append=true 复用同一个子会话，而不是重新给它讲一遍背景。
    this.subagents = new Map()
    // 配额恢复提醒只打印一次，避免每轮重复。
    this.usageLimitWarned = false
    this.turnGates = createTurnGates(this)
  }

  // 配置在运行中被 /models 换掉后重建客户端：旧 client 缓存了协议、端点与密钥。
  reloadClient() {
    this.client = createClient(this.config)
    return this.client
  }

  abort() {
    if (this.aborted) return
    this.aborted = true
    this.controller.abort()
  }

  throwIfAborted() {
    if (this.signal.aborted) {
      const error = new Error('Operation aborted')
      error.name = 'AbortError'
      throw error
    }
  }

  // 插话：把用户补充的话送进正在运行的一轮。它不打断主模型的流式生成或普通工具，
  // 但会中断正在等待的顾问咨询——过时的顾问意见不如让主模型先读新消息。
  // 没有正在跑的一轮时返回 false，交还宿主排队。
  interject(text) {
    const value = String(text ?? '').trim()
    if (!value || !this.turnActive || this.signal.aborted) return false
    this.advisorAbort?.abort(advisorSteerError())
    // Wait 是唯一会被用户插话主动打断的工具；主模型流不在这里 abort。
    this.inputAbort?.abort()
    this.pendingInput.push(value)
    return true
  }

  // 把等待中的插话写成用户消息并落盘。返回送进去的条数：
  // 只要 >0，本轮就必须再请求一次模型，否则刚追加的消息会被直接忽略。
  async flushInterjections() {
    if (this.pendingInput.length === 0) return 0
    const pending = this.pendingInput
    this.pendingInput = []
    for (const value of pending) {
      const message = { role: 'user', content: value }
      this.messages.push(message)
      await this.session?.appendMessage(message)
    }
    return pending.length
  }

  async refreshContext() {
    const plugin = await loadPlugins()
    const [memory, hooks] = await Promise.all([
      loadMemory(this.cwd),
      loadHooks(),
    ])
    if (this.runtime.extensions) {
      await this.runtime.extensions.rescan({ cwd: this.cwd, extraSkillDirs: plugin.extraSkillDirs })
      this.runtime.skills = this.runtime.extensions.skills
      this.runtime.mcp = this.runtime.extensions.mcp
    } else {
      const skills = await loadSkills({ cwd: this.cwd, extraDirs: plugin.extraSkillDirs })
      this.runtime.skills = skills
      const skillTool = createSkillTool(skills)
      if (this.registry) this.registry.set(skillTool)
      else TOOL_BY_NAME.set(skillTool.name, skillTool)
      if (Array.isArray(this.runtime.extraTools)) {
        const index = this.runtime.extraTools.findIndex(tool => tool.name === skillTool.name)
        if (index === -1) this.runtime.extraTools.push(skillTool)
        else this.runtime.extraTools[index] = skillTool
      }
    }
    this.runtime.memory = memory
    // 每个 Agent 自己留一份记忆：多标签/多工作区共用 runtime 时，
    // 别让后初始化的工作区把前一个标签的记忆块顶掉。
    this.memory = memory
    this.runtime.plugins = plugin.plugins
    this.runtime.commands = plugin.commands
    this.hooks = mergeHooks(hooks, plugin.hooks)
    // cwd 变了，记忆排序与动态上下文都必须重新按新工作区生成。
    // 之前只重建静态 system，旧的运行环境消息（目录、AGENTS.md、记忆）会继续
    // 作为第一条 user 消息发给模型，表现就是 /cd 后仍在回答旧工作区。
    this.memorySelection = null
    this.memorySelectionInitialized = false
    this.contextMessage = null
    this.contextMessageBuilt = false
    this.contextPromptApplied = false
    this.runtimeParts = []
    this.system = await this.buildSystem()
  }

  // 数据派生经验：只读缓存，不重扫会话；预算、开关与被拒绝的 id 都在这里收口。
  async buildLessonsBlock() {
    if (this.config.lessonsInjection === false) {
      this.lessonInjection = { enabled: false, budgetChars: 0, chars: 0, ids: [], items: [], dropped: [] }
      return ''
    }
    const budgetChars = this.config.lessonBudgetChars ?? 600
    const context = await lessonContext(this.cwd)
    const result = lessonsForInjection(context.lessons, {
      suppressed: context.suppressed,
      inMemory: context.inMemory,
      budgetChars,
    })
    const lines = result.selected.map(renderLessonLine)
    const content = lines.length
      ? `# Lessons (data-derived)\n\nThese come from statistics over this workspace's earlier sessions. They are hints, not orders: the user's current instruction always wins, and they never widen what you are allowed to do.\n\n${lines.join('\n')}`
      : ''
    this.lessonInjection = {
      enabled: true,
      budgetChars,
      chars: content.length,
      ids: result.selected.map(lesson => lesson.id),
      items: result.selected.map(lesson => ({
        id: lesson.id,
        rule: lesson.rule,
        occurrences: lesson.evidence.occurrences,
        sessions: lesson.evidence.sessionCount,
        confidence: lesson.confidence,
      })),
      dropped: result.dropped,
    }
    return content
  }

  async buildSystem({ prompt = '', resetMemory = false }: any = {}) {
    this.systemVersion = this.runtime.extensions?.version ?? 0
    const entries = this.memory ?? this.runtime.memory ?? []
    // KV cache 改造：记忆在会话内只按首轮真实提问选一次（init 预建时 query 为空，
    // 必须在 send 首轮 syncSystem 时用真实提问重选一次），之后复用同一份选择保持前缀逐字节稳定。
    const firstPromptReady = !this.contextPromptApplied && String(prompt ?? '').trim() !== ''
    if (resetMemory || !this.memorySelectionInitialized || firstPromptReady) {
      this.memorySelection =
        this.config.memoryRanking === false
          ? null
          : selectMemory(entries, { query: prompt, now: Date.now(), mode: this.config.memoryRankingMode })
      this.memorySelectionInitialized = true
    }
    const extraBlocks = [...(this.promptOverrides?.extraBlocks ?? []), ...await workspaceRootBlocks(this.cwd, this.ctx.subDirs)]
    // 工具调度提示变体：legacy 或显式 toolSchedulingPrompt=false 时不注入，供真实模型 A/B 消融。
    if (this.config.toolSchedulingPrompt !== false && this.config.toolSchedulingStrategy !== 'legacy') {
      extraBlocks.push({ name: 'Parallel read scheduling', content: PARALLEL_READ_SCHEDULE_BLOCK })
    }
    // 顾问提示与 Advisor 工具同生共死：没开启时模型连“有顾问可用”都不该看到。
    // 它进入稳定 system 前缀；开关是用户显式动作，切换时重建一次前缀可以接受。
    if (this.advisorEnabled && this.role !== 'router') {
      extraBlocks.push({ name: 'Advisor', content: advisorGuidance(this.config.advisorMaxCallsPerTurn) })
    }
    if (this.workingMemoryRuntime?.enabled && this.role !== 'router') {
      extraBlocks.push({ name: 'Working memory protocol', content: workingMemoryPromptBlock(this.workingMemoryRuntime.knobs) })
    }
    const promptRole = this.promptRole ?? (this.role === 'router' ? 'router' : this.role === 'worker' ? 'worker' : 'coder')
    const options = {
      skillsBlock: skillsIndex(this.runtime.skills),
      memoryBlock: this.memorySelection ? rankedMemoryBlock(this.memorySelection) : memoryBlock(entries),
      extensionsBlock: this.runtime.extensions?.promptBlock?.() ?? '',
      lessonsBlock: await this.buildLessonsBlock(),
      extraBlocks,
      role: promptRole, promptProfile: this.config.promptProfile ?? 'full',
    }
    // 静态块进入 system 字段——会话内逐字节稳定，是 KV cache 的前缀主体。
    this.systemParts = await buildStableSystemParts(this.cwd, options)
    this.system = this.systemParts.map(part => part.content).join('\n\n')
    // 动态块只在首轮提问落定前允许按 query 重排一次；首轮开始后 syncSystem 只刷新静态块
    // （扩展开关），不触碰这条上下文消息，保证请求前缀逐字节稳定。
    if (!this.contextMessageBuilt || firstPromptReady) {
      this.runtimeParts = buildRuntimeContextParts(this.cwd, options)
      this.contextMessage = this.runtimeParts.length
        ? { role: 'user', content: this.runtimeParts.map(part => part.content).join('\n\n') }
        : null
      this.contextMessageBuilt = true
      if (firstPromptReady) this.contextPromptApplied = true
    }
    return this.system
  }

  // 请求消息序列：上下文消息只在 system 之后、会话历史之前出现一次。
  // 它不进入 this.messages，因此不会随轮次累积，也不会被压缩逻辑处理。
  requestMessages() {
    if (this.workingMemoryRuntime?.enabled) return this.workingMemoryRuntime.requestMessages(this.messages)
    return this.contextMessage ? [this.contextMessage, ...this.messages] : this.messages
  }

  // 账本写入失败不能拖垮任务本身：审计是旁路，不是主链路。
  async logLedger(event, data = {}) {
    // OTel 旁路先吃账本事件（属性白名单不碰 prompt/input 原文），失败只打印提示不影响主账本。
    if (this.otelExporter) {
      this.otelExporter.record(event, { turn: this.turn, ...data })
      if (event === 'turn_end') {
        void this.otelExporter.flush().catch(error => {
          this.print(`\x1b[33m[otel export failed: ${error.message}]\x1b[0m`)
        })
      }
    }
    if (!this.session?.append) {
      this.ledgerSink?.(event, data)
      return
    }
    try {
      await this.session.append({ type: 'ledger', v: LEDGER_VERSION, event, turn: this.turn, ...data })
    } catch (error) {
      this.print(`\x1b[33m[ledger ${event} failed: ${error.message}]\x1b[0m`)
    }
  }

  async flushTelemetry(options = {}) {
    if (!this.otelExporter) return { spans: 0 }
    return this.otelExporter.flush(options)
  }

  // 收尾必须 await：关闭后把未闭合 span 收口并等导出完成，不能静默丢遥测。
  async close() {
    if (!this.otelExporter) return { spans: 0 }
    return this.otelExporter.close()
  }

  enabledMcpNames() {
    const registry = this.runtime.extensions
    if (typeof registry?.listMcp === 'function') {
      return registry.listMcp().filter(server => server.enabled).map(server => server.name)
    }
    return (this.runtime.mcp?.clients ?? []).map(client => client.name)
  }

  enabledSkillNames() {
    const map = this.runtime?.extensions?.skills ?? this.runtime?.skills
    return map instanceof Map ? [...map.keys()] : []
  }

  injectionSnapshot() {
    const entries = this.memory ?? this.runtime.memory ?? []
    const selection = this.memorySelection ?? null
    const block = selection ? rankedMemoryBlock(selection) : memoryBlock(entries)
    const items = selection
      ? selection.selected.map(item => ({
          index: item.index,
          date: item.entry.date ?? '',
          text: item.entry.text,
          tags: item.entry.tags ?? [],
        }))
      : entries.slice(-50).map((entry, index) => ({
          index: index + 1,
          date: entry.date ?? '',
          text: entry.text,
          tags: entry.tags ?? [],
        }))
    return {
      systemVersion: this.systemVersion ?? null,
      // systemTokens 保持"注入总量"的旧语义，等于 sections 之和，兼容既有账本消费者。
      // stableSystemTokens 才是真正进入 system 字段、构成 KV cache 稳定前缀的部分。
      systemTokens: [...this.systemParts, ...this.runtimeParts].reduce((total, part) => total + estimateTokens(part.content), 0),
      stableSystemTokens: this.systemParts.reduce((total, part) => total + estimateTokens(part.content), 0),
      sections: systemSectionStats([...this.systemParts, ...this.runtimeParts]),
      stableSections: systemSectionStats(this.systemParts),
      runtimeSections: systemSectionStats(this.runtimeParts),
      runtimeContext: {
        tokens: this.runtimeParts.reduce((total, part) => total + estimateTokens(part.content), 0),
        sections: systemSectionStats(this.runtimeParts),
      },
      memory: {
        count: entries.length,
        tokens: estimateTokens(block),
        truncated: block.includes('[... memory truncated ...]'),
        ranked: selection !== null,
        selected: selection ? selection.selected.length : items.length,
        dropped: selection ? selection.dropped.length : 0,
        projectCount: entries.filter(entry => entry.scope !== 'global').length,
        globalCount: entries.filter(entry => entry.scope === 'global').length,
        items,
      },
      skills: [...(this.runtime.skills?.keys?.() ?? [])],
      mcp: this.enabledMcpNames(),
      lessons: this.lessonInjection ?? { enabled: false, budgetChars: 0, chars: 0, ids: [], items: [], dropped: [] },
    }
  }

  async recordInjection(reason) {
    await this.logLedger('injection', { ...this.injectionSnapshot(), reason })
  }

  // ---------- 轻量目标对象 ----------
  // 宿主入口：CLI 的 --goal、cron job.goal 与 Goal 工具都落到这里。
  // 目标只落在会话文件里（goal 事件），resume 后仍是同一份持久真相。
  async setGoal({ objective, maxTurns = 0, maxTokens = 0, source = 'host' }: any = {}) {
    const goal = createGoalState({ objective, maxTurns, maxTokens })
    this.goalObject = goal
    this.goalBudgetNotified = false
    // 会话目标块复用同一个 objective：否则提示里会出现两个"目标"。
    if (!this.goal) {
      this.goal = goal.objective
      this.goalRestatedAt = this.round
    }
    await this.persistGoal('goal_create', { source })
    return goal
  }

  // Goal 工具的 create：一个会话只能有一个未完成目标。
  createGoal({ objective, maxTurns = 0, maxTokens = 0 }: any = {}) {
    if (this.goalObject && this.goalObject.status !== 'complete') {
      return { goal: this.goalObject, created: false, reason: this.goalObject.status }
    }
    const goal = createGoalState({ objective, maxTurns, maxTokens })
    this.goalObject = goal
    this.goalBudgetNotified = false
    if (!this.goal) {
      this.goal = goal.objective
      this.goalRestatedAt = this.round
    }
    void this.persistGoal('goal_create', { source: 'tool' })
    return { goal, created: true, reason: 'ok' }
  }

  // Goal 工具的 update：只写提议，不写终态。
  proposeGoalPatch({ status, note, revision = null }: any = {}) {
    const outcome = proposeGoal(this.goalObject, { status, note, revision })
    if (outcome.applied) {
      this.goalObject = outcome.goal
      void this.persistGoal('goal_proposal', {
        status: status === undefined || status === null ? null : String(status),
        revision: outcome.goal.revision,
      })
    }
    return outcome
  }


  // 宿主通道：把 paused / blocked / 配额或预算受限的目标交还给 active。
  // 状态迁移只能由宿主做，模型通过 Goal 工具再怎么提议也改不回来。
  async resumeGoal({ reason = 'host' }: any = {}) {
    if (!this.goalObject) return { goal: null, changed: false, reason: 'missing' }
    const resumed = resumeGoalState(this.goalObject)
    if (!resumed.changed) return { goal: resumed.goal, changed: false, reason: `goal_${this.goalObject.status}` }
    this.goalObject = resumed.goal
    this.goalBudgetNotified = false
    await this.persistGoal('goal_resume', { reason })
    return { goal: this.goalObject, changed: true, reason: 'ok' }
  }

  // 清理目标才会释放“一个会话只能有一个目标”的约束；历史保留在会话账本里可追溯。
  async clearGoal({ source = 'host' }: any = {}) {
    if (!this.goalObject) return { cleared: false, reason: 'missing', previous: null }
    const previous = this.goalObject
    this.goalObject = null
    this.goalBudgetNotified = false
    await this.persistGoal('goal_clear', { source, previous: previous.status })
    return { cleared: true, reason: 'ok', previous }
  }

  async persistGoal(event, extra = {}) {
    try {
      await this.session?.append({ type: 'goal', goal: this.goalObject })
    } catch {
      // 目标持久化是旁路：写不进会话文件也不能让已经开始的这一轮失败。
    }
    await this.logLedger(event, {
      ...extra,
      status: this.goalObject?.status ?? null,
      revision: this.goalObject?.revision ?? null,
    })
  }

  // 轮末结算：先记账（轮次 / token），再按完成闸门给出的证据结算模型提议。
  // empty / failed 是宿主观察到的轮次事实，不是模型自述；waiting 由 endReason 单列。
  async settleGoalTurn({ endReason, gate = null, empty = false, failed = false }) {
    if (!this.goalObject) return
    const charged = chargeGoalTurn(this.goalObject, { tokens: this.turnUsage?.total ?? 0, deferLimit: true })
    // 非正常收尾（预算收尾、停滞、待办未清、异常等）缺省不能当作已验证完成：
    // 只有正常 completed/waiting 且闸门没有反对时，verified 才是 null（无写操作放行）。
    const verified = gate === 'verified'
      ? true
      : gate === 'unverified'
        ? false
        : (endReason === 'completed' || endReason === 'waiting' ? null : false)
    const settled = settleGoal(charged.goal, {
      verified,
      endReason,
      empty: empty === true,
      failed: failed === true,
      budgetExceeded: charged.over === true,
    })
    this.goalObject = settled.goal
    if (!charged.changed && !settled.changed) return
    await this.persistGoal('goal_settle', { reason: settled.reason, usage: charged.reason })
    if (settled.reason === 'complete') {
      this.print(`\n\x1b[32m[goal complete] ${this.goalObject.objective.slice(0, 120)}\x1b[0m`)
    } else if (settled.reason === 'unverified') {
      this.print(`\n\x1b[33m[goal] 完成声明没过完成闸门，目标状态为 ${this.goalObject.status}：先跑验证再重新提议\x1b[0m`)
    } else if (settled.reason === 'blocked_audit') {
      this.print(`\n\x1b[33m[goal] 阻塞提议未通过审计（${this.goalObject.blockedStreak}/3）：${this.goalObject.note}\x1b[0m`)
    } else if (settled.reason === 'empty_blocked' || settled.reason === 'failed_blocked') {
      this.print(`\n\x1b[33m[goal blocked] ${this.goalObject.note}\x1b[0m`)
    } else if (settled.reason === 'budget' || this.goalObject.status === 'budget_limited') {
      this.print(`\n\x1b[33m[goal budget exhausted] ${goalSummary(this.goalObject)}\x1b[0m`)
    }
  }

  // 准入闸与配额恢复搬到了 turn-gates 协作者；保留这几个方法名给宿主与测试调用。
  checkGoalBudget() { return this.turnGates.checkGoalBudget() }
  noteUsageLimit(error) { return this.turnGates.noteUsageLimit(error) }
  checkUsageRecovery() { return this.turnGates.checkUsageRecovery() }

  // 续跑入口：历史来自磁盘，不是这一轮自己产生的。标记之后第一轮会先做复述校验，
  // 否则中断会话最常见的失败就是"遗漏 → 重复劳动"。宿主逐回合重建 Agent（web / acp）
  // 走的是普通赋值，不能用这个方法，否则每次都会多一次复述。
  async restoreExecutionTraces() {
    this.artifactTrace.clear()
    this.failureTrace.clear()
    this.evictedMessages = []
    this.goalObject = null
    if (!this.session?.cwd || !this.session?.id) return
    try {
      const { events } = await Session.load(this.session.cwd, this.session.id)
      const calls = new Map()
      const subagentStarts = new Map()
      const subagentEnded = new Set()
      let breaker = null
      let goal = null
      for (const event of events) {
        if (event.type === 'compaction') {
          for (const item of event.evicted ?? []) if (item.content) this.evictedMessages.push(item.content)
          continue
        }
        // 熔断状态跟着会话走：进程重启后仍能认出"同一段回复已经重复了几轮"。
        if (event.type === 'breaker' && event.state) {
          breaker = event.state
          continue
        }
        // 目标对象同样是持久真相：重启后目标、预算计数与决策 epoch 都还在。
        // goal: null 是宿主的清理事件，必须覆盖之前的目标，不能当成空事件跳过。
        if (event.type === 'goal') {
          goal = event.goal ?? null
          continue
        }
        if (event.type !== 'ledger') continue
        if (event.event === 'turn_start') this.turn = Math.max(this.turn, Number(event.turn) || 0)
        if (event.event === 'tool_call') {
          calls.set(event.id, event)
        } else if (event.event === 'tool_result') {
          const call = calls.get(event.id)
          if (!call) continue
          this.noteToolOutcome({
            name: call.name,
            input: call.input,
            ok: event.ok,
            blockedBy: event.blockedBy,
            round: event.round ?? call.round,
          })
        } else if (event.event === 'subagent_start' && event.id) {
          const key = event.runId || event.id
          subagentStarts.set(key, event)
        } else if (event.event === 'subagent_end' && event.id) {
          this.subagentResults.set(event.id, event)
          const key = event.runId || event.id
          subagentEnded.add(key)
          this.restoreRunRecord(key, event, subagentStarts.get(key))
        }
      }
      // 会话结束时还没收到 subagent_end 的子代理在重启后无法继续：恢复成 interrupted，
      // 让 TaskManage / 后续决策知道它没有回报，而不是假装还在运行或从未存在。
      for (const [key, start] of subagentStarts) {
        if (subagentEnded.has(key)) continue
        const result = {
          kind: 'task',
          id: start.id,
          runId: key,
          role: start.role ?? 'worker',
          background: start.background === true,
          ok: false,
          endReason: 'interrupted',
          rounds: null,
          usage: null,
          cost: null,
          durationMs: null,
          budget: null,
          trace: [],
        }
        if (!this.subagentResults.has(start.id)) this.subagentResults.set(start.id, result)
        this.restoreRunRecord(key, result, start)
      }
      if (breaker) this.breaker = { ...createBreakerState(), ...breaker }
      if (goal) {
        this.goalObject = goal
        if (!this.goal) {
          this.goal = goal.objective
          this.goalRestatedAt = this.round
        }
      }
    } catch (error) {
      await this.logLedger('trace_restore_degraded', { error: preview(error?.message ?? String(error), 600) })
    }
    await this.workingMemoryRuntime?.onRestored?.()
  }

  // 从账本恢复一条子代理运行记录：状态只读展示与决策用，不再驱动真实子代理。
  restoreRunRecord(runId, result, start = null) {
    const status = result.ok
      ? 'completed'
      : result.endReason === 'cancelled'
        ? 'cancelled'
        : result.endReason === 'timeout'
          ? 'timeout'
          : result.endReason === 'interrupted'
            ? 'interrupted'
            : 'failed'
    this.subagentRuns.set(runId, {
      runId,
      description: result.id ?? start?.id ?? '',
      role: result.role ?? start?.role ?? 'worker',
      mode: result.mode ?? start?.mode ?? 'default',
      background: result.background === true || start?.background === true,
      status,
      startedAt: null,
      finishedAt: null,
      child: null,
      model: result.model ?? start?.model ?? null,
      profile: result.profile ?? start?.profile ?? null,
      result,
      output: '',
      backgroundId: start?.backgroundId ?? null,
      cancelRequested: false,
    })
  }

  // 只恢复压缩基线，不恢复授权：checkpoint.grants 是审计快照，权限必须由宿主重新判定。
  applyCheckpoint(checkpoint = null) {
    this.checkpoint = checkpoint ?? null
    this.lastInputTotal = 0
    const prefill = Number(this.checkpoint?.prefillInputTotal)
    this.prefillInputTotal = Number.isFinite(prefill) && prefill > 0 ? prefill : 0
    this.lastInputMessageTokens = this.prefillInputTotal
  }

  restoreMessages(messages, checkpoint = null) {
    const saved = checkpoint ?? messages?.checkpoint ?? null
    this.messages = messages
    this.resumed = true
    // checkpoint 里记录的是上次压缩后的消息基线；恢复它，压缩判断才能接着
    // 用真实 usage，而不是把整段历史重新当成“首轮估算”。授权不在这里恢复：
    // grants 只是审计快照，权限必须由新的宿主入口重新判定。
    this.applyCheckpoint(saved)
    this.todosFile = todoFile(this.session?.file ?? null)
    if (!this.goal) {
      this.goal = firstUserText(messages)
      this.goalRestatedAt = this.round
    }
    this.traceRestore = this.restoreExecutionTraces().then(async () => {
      await this.workingMemoryRuntime?.onRestored?.()
    })
    return this
  }

  // /cd 的语义是“换到另一个工作区”，不是只换工具的执行目录：
  // 新会话落在新工作区，旧工作区的对话、待办、目标与动态上下文全部清掉。
  // 模型本身不在这里换；宿主拿到新 session 后按工作区记忆应用模型。
  async switchWorkspace(nextCwd) {
    const previous = this.cwd
    this.cwd = nextCwd
    this.ctx.cwd = nextCwd
    this.ctx.subDirs = await loadWorkspaceSubDirs(nextCwd)
    this.rootCwd = nextCwd
    this.session = new Session(nextCwd)
    await this.session.ready
    this.todosFile = todoFile(this.session.file)
    this.artifactsDir = this.session.artifactsDir
    this.ctx.artifactsDir = this.artifactsDir
    this.ctx.retrievalGateways = new Map()
    this.workingMemoryRuntime = createWorkingMemoryRuntime(this, { artifactsDir: this.artifactsDir })
    this.ctx.todos = []
    this.messages = []
    this.goal = ''
    this.goalRestatedAt = 0
    this.resumed = false
    this.resumeCheckPending = false
    this.traceRestore = null
    this.speculativeCompaction = null
    this.evictedMessages = []
    this.breaker = createBreakerState()
    this.goalObject = null
    this.goalBudgetNotified = false
    this.subagents.clear()
    this.artifactTrace.clear()
    this.failureTrace.clear()
    this.turnFailures.clear()
    this.subagentResults.clear()
    // 换工作区时旧后台任务不再属于当前会话：先中止仍在跑的子代理，再清空后台句柄与运行记录。
    for (const run of this.subagentRuns.values()) {
      if (run.status === 'running') run.child?.abort?.()
    }
    this.subagentRuns.clear()
    this.backgroundJobs.clear()
    this.backgroundFinished.clear()
    this.pendingBackgroundNotes = []
    this.pendingInput = []
    this.turnActive = false
    this.turn = 0
    this.round = 0
    this.currentReason = ''
    this.turnUsage = null
    this.turnCost = null
    this.turnMs = 0
    this.lastInputTotal = 0
    this.lastInputMessageTokens = 0
    this.prefillInputTotal = 0
    this.checkpoint = null
    this.speculativeCompaction = null
    this.budgetReminders = new Set()
    this.mainUsage = null
    this.mainCost = null
    this.mainMs = 0
    this.advisorUsage = null
    this.advisorCost = null
    this.advisorMs = 0
    this.lastTurn = null
    this.questionsAsked = 0
    this.advisorCalls = 0
    this.lessonInjection = null
    this.memory = null
    this.memorySelection = null
    this.memorySelectionInitialized = false
    this.runtimeParts = []
    this.contextMessage = null
    this.contextMessageBuilt = false
    this.contextPromptApplied = false
    this.system = null
    await this.refreshContext()
    const restored = await loadTodos(this.todosFile)
    this.ctx.todos = restored ?? []
    await this.workingMemoryRuntime?.init()
    return { from: previous, session: this.session, cwd: this.cwd }
  }

  get subDirs() { return this.ctx.subDirs ?? [] }
  async setSubDirs(next) { return applyAgentSubDirs(this, next) }

  async init() {
    this.throwIfAborted()
    // 沙箱状态决定"这次运行能干什么"，启动时说一句；默认 off 且没人显式关过就保持安静。
    announceSandbox(effectiveSandboxStatus(this.sandbox, this.execution))
    // web / acp 每个回合都会换一个 Agent；cwd 变了就重新发现技能目录（不读正文）。
    const extensions = this.runtime.extensions
    if (extensions?.rescan && extensions.cwd !== this.cwd) {
      await extensions.rescan({ cwd: this.cwd })
      this.runtime.skills = extensions.skills
      this.runtime.mcp = extensions.mcp
    }
    if (this.ctx.subDirsAuto) this.ctx.subDirs = await loadWorkspaceSubDirs(this.cwd)
    // 工作记忆 init 可能按本地工具探测调整档位与提示旋钮，必须先于 buildSystem 完成。
    await this.workingMemoryRuntime?.init()
    this.system = await this.buildSystem()
    this.throwIfAborted()
    // 待办从会话目录恢复：压缩与 resume 都不该让"还剩什么没做"消失。
    const restored = await loadTodos(this.todosFile)
    if (restored && (this.ctx.todos ?? []).length === 0) this.ctx.todos = restored
    const started = await this.fireHooks('SessionStart', { event: 'SessionStart', cwd: this.cwd })
    // 钩子在会话开始时开启的扩展要立刻反映到系统提示里，否则第一轮模型看不到它们。
    if (await this.applyHookExtensions(started)) await this.syncSystem(true)
  }

  // 技能与 MCP 默认关闭；用户在这一轮点名（$技能 / @服务器 / 「名称」）时按需开启。
  async enableMentionedExtensions(text) {
    const extensions = this.runtime.extensions
    if (!extensions?.enableFromPrompt) return
    const turned = await extensions.enableFromPrompt(text)
    const parts = []
    if (turned.skills.length) parts.push(`skills: ${turned.skills.join(', ')}`)
    if (turned.mcp.length) parts.push(`mcp: ${turned.mcp.join(', ')}`)
    if (parts.length) this.print(`\x1b[2m[extensions on: ${parts.join(' · ')}]\x1b[0m`)
    for (const failure of turned.failed) {
      this.print(`\x1b[33m[extension ${failure.type} "${failure.name}" failed: ${failure.error}]\x1b[0m`)
    }
  }

  // /skills on 这类手动切换发生在两轮之间，系统提示要跟着开关走。
  async syncSystem(force = false, { prompt = '' }: any = {}) {
    const version = this.runtime.extensions?.version
    if (force || (version !== undefined && version !== this.systemVersion)) {
      this.system = await this.buildSystem({ prompt })
      // 回合中途开启技能/MCP 会改变模型看到的提示，账本要单独记一笔变化。
      if (!force && this.turn > 0) await this.recordInjection('system_changed')
    }
  }

  print(text) {
    this.events?.onLog?.(text)
    this.output(text)
  }

  toolByName(name) {
    return this.registry ? this.registry.get(name) : TOOL_BY_NAME.get(name)
  }

  toolAvailable(name) {
    return this.registry ? this.registry.has(name) : TOOL_BY_NAME.has(name)
  }

  availableTools() {
    const defs = toolDefinitions(this.registry)
    const allowed = this.allowedTools ? defs.filter(tool => this.allowedTools.has(tool.name)) : defs
    // Advisor 虽由静态表提供定义，但只有当前主 Agent 显式开启后才进入模型工具清单。
    // 目标是 coder 会话的状态机：Router 只做派发，不该自己维护目标。
    const list = allowed.filter(tool =>
      (tool.name !== 'Advisor' || (this.advisorEnabled && this.role !== 'router'))
      && (tool.name !== 'Goal' || this.role !== 'router')
      && (!['RepoOutline', 'FindSymbol'].includes(tool.name) || this.config.symbolTools !== false))
    // 工具段夹在 system 与消息之间：顺序必须确定，否则注册时序一变就击穿前缀缓存。
    // MCP 工具只发索引形态（名称 + 一句话 + ToolSearch 提示），完整 schema 按需取回。
    const sorted = [...list].sort((left, right) => left.name.localeCompare(right.name))
    const actionSet = this.workingMemoryRuntime?.knobs?.actionSet
    if (!actionSet || actionSet === 'full') return sorted.map(tool => toolIndexForm(tool, this.config.toolProfile === 'compact'))
    return applyWorkingActionSet(sorted, { actionSet, compactBuiltins: this.config.toolProfile === 'compact' })
  }

  async setAdvisor({ enabled = this.advisorEnabled, model }: any = {}) {
    const previousModel = this.config.advisorModel ?? ''
    const previousEnabled = this.advisorEnabled
    if (model !== undefined) this.config.advisorModel = String(model ?? '').trim()
    if (!enabled && model === undefined) {
      this.advisorEnabled = false
      await this.syncAdvisorPrompt(previousEnabled)
      return { enabled: false, modelName: this.config.advisorModel }
    }
    let entry
    try {
      const registry = await loadModelRegistry()
      // 只有显式点选模型（/advisor model 或 Web 选择器）才允许重钉身份；
      // 单纯 /advisor on 必须校验旧身份，登记项变了就要求重新选择。
      entry = resolveAdvisorEntry(this.config, registry.models, { checkIdentity: model === undefined })
    } catch (error) {
      this.config.advisorModel = previousModel
      throw error
    }
    const identity = advisorIdentity(entry)
    this.config.advisorModelKey = identity
    this.advisorEnabled = enabled
    await this.syncAdvisorPrompt(previousEnabled)
    return {
      enabled,
      modelName: entry.name,
      provider: entry.provider,
      baseUrl: entry.baseUrl,
      model: entry.model,
      advisorModelKey: identity,
    }
  }

  // 顾问开关改变的是稳定 system 前缀：重建一次，并像扩展开关一样在账本留痕。
  // 只换模型时提示内容不变，不用动前缀缓存。
  async syncAdvisorPrompt(previousEnabled) {
    if (previousEnabled === this.advisorEnabled) return
    await this.syncSystem(true)
    if (this.turn > 0) await this.recordInjection('system_changed')
  }

  // 顾问请求 web 补证时由宿主执行：走与主模型工具调用相同的权限闸门、钩子和账本。
  // 顾问自己仍然没有工具，检索结果作为编号证据回到下一轮请求里。
  async advisorWebSearch(query) {
    const result = await this.runTool({
      type: 'tool_use',
      id: `advisor-web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: 'WebSearch',
      input: { query, limit: 5 },
    })
    if (result?.is_error) throw new Error(String(result.content ?? '宿主联网补证被拒绝'))
    return String(result.content ?? '')
  }

  async consultAdvisor(input, { direct = false }: any = {}) {
    if (!direct && (!this.advisorEnabled || this.role === 'router')) throw new Error('当前会话没有启用顾问协作')
    const maxCalls = Number(this.config.advisorMaxCallsPerTurn) || 2
    if (!direct && this.advisorCalls >= maxCalls) throw new Error(`本轮顾问咨询已达 ${maxCalls} 次上限，请根据已有意见继续执行`)
    this.throwIfAborted()
    if (!direct) this.advisorCalls += 1
    // 顾问有独立的中止通道：用户插话只中断这一次咨询，不 abort 整个 Turn。
    const advisorAbort = new AbortController()
    this.advisorAbort = advisorAbort
    const signal = this.signal
      ? AbortSignal.any([this.signal, advisorAbort.signal])
      : advisorAbort.signal
    const previousAdvice = this.advisorHistory.slice(-3)
    const advisorStartedAt = Date.now()
    const advisorTimeoutMs = resolveAdvisorTimeoutMs(this.config)
    let advisorOutcome = null
    this.events?.onAdvisor?.({
      phase: 'start',
      startedAt: advisorStartedAt,
      timeoutMs: advisorTimeoutMs,
      modelName: this.config.advisorModel,
      direct,
    })
    try {
      const result = await runAdvisor({
        config: this.config,
        cwd: this.cwd,
        messages: this.messages,
        subagents: [...this.subagentResults.values()],
        evictedMessages: this.evictedMessages,
        input,
        signal,
        previousAdvice,
        clientFactory: this.advisorClientFactory,
        webSearch: query => this.advisorWebSearch(query),
        // 补证会真的再发一次请求，所以它必须占同一个额度：扣掉这次之后还有余额才允许下钻。
        followUp: direct || this.advisorCalls < maxCalls,
        onRequest: async data => {
          if (!direct && data.attempt > 1) this.advisorCalls += 1
          await this.logLedger('advisor_request', { round: this.round, direct, ...data })
        },
        onResponse: async data => {
          if (data.ok && this.turnActive && this.turnUsage) {
            this.advisorUsage = addUsage(this.advisorUsage, data.usage)
            this.advisorCost = addCost(this.advisorCost, data.cost)
            this.advisorMs += data.durationMs; accountModelResponse(this, { usage: data.usage }, { role: 'advisor', dedicated: true, cost: data.cost, modelLabel: 'advisor' })
            this.turnUsage = addUsage(this.turnUsage, data.usage)
            chargeBudgetLedger(this.budgetLedger, data.usage?.total ?? 0)
            this.turnCost = addCost(this.turnCost, data.cost)
            this.turnMs += data.durationMs
            this.events?.onUsage?.({
              usage: data.usage,
              cost: data.cost,
              turnUsage: this.turnUsage,
              turnCost: this.turnCost,
              durationMs: data.durationMs,
              turnMs: this.turnMs,
              mainUsage: this.mainUsage,
              mainCost: this.mainCost,
              mainMs: this.mainMs,
              advisorUsage: this.advisorUsage,
              advisorCost: this.advisorCost,
              advisorMs: this.advisorMs,
              advisor: true,
              model: data.model,
            })
          }
          await this.logLedger('advisor_response', {
            round: this.round,
            direct,
            ok: data.ok,
            outcome: data.outcome ?? null,
            attempt: data.attempt,
            modelName: data.modelName,
            model: data.model,
            report: data.report ?? null,
            confidence: data.report?.confidence ?? null,
            evidence: data.report?.evidence ?? null,
            needMore: data.report?.needMore ?? null,
            previousAdviceReview: data.report?.previousAdviceReview ?? null,
            omitted: data.omitted ?? null,
            omittedMessages: data.omittedMessages ?? null,
            images: data.images ?? null,
            imageError: data.imageError ?? null,
            usage: data.usage ?? null,
            cost: data.cost ?? null,
            durationMs: data.durationMs,
            error: data.error ?? null,
          })
        },
      })
      this.lastAdvisorResult = result
      advisorOutcome = result.outcome
      // 只把最终结论放进历史；补证那一轮的中间报告不是“上一轮建议”的完整答复。
      if (result.report) {
        this.advisorHistory.push({
          round: this.round,
          question: String(input?.question ?? ''),
          outcome: result.outcome ?? 'advice',
          report: result.report,
        })
        if (this.advisorHistory.length > 5) this.advisorHistory = this.advisorHistory.slice(-5)
      }
      return result
    } finally {
      if (this.advisorAbort === advisorAbort) this.advisorAbort = null
      this.events?.onAdvisor?.({
        phase: 'end',
        startedAt: advisorStartedAt,
        timeoutMs: advisorTimeoutMs,
        modelName: this.config.advisorModel,
        direct,
        outcome: advisorOutcome,
        durationMs: Date.now() - advisorStartedAt,
      })
    }
  }

  // 被挡住时要说清"接下来怎么办"：只说"不允许"，模型只会换个工具再撞一次，
  // 一轮轮白烧到轮次上限。
  blockedToolMessage(name) {
    if (this.role === 'router') {
      if (this.ctx.assistant?.unassigned) {
        const allowed = [...(this.allowedTools ?? [])].join('、')
        return (
          `Tool "${name}" is not allowed. 未指定项目会话只开放：${allowed}。` +
          '读附件用 Read/Glob/Grep/ViewMedia，交付文件写到 outputs/ 用 Write/Edit；需要修改真实项目或运行命令再用 Route，并显式指定 project。不要换个工具重试。'
        )
      }
      return (
        `Tool "${name}" is not allowed. 你是 Router，只做编排，没有执行能力：` +
        '把这件事写成 Route 的任务 goal 派发给执行 Agent，不要自己执行，也不要换个工具重试。'
      )
    }
    const allowed = [...(this.allowedTools ?? [])]
    return (
      `Tool "${name}" is not allowed. 这个任务只开放：${allowed.join('、')}。` +
      '缺工具就在结论里写明需要什么，不要换个名字重试。'
    )
  }

  async fireHooks(event, payload) {
    const entries = this.hooks?.[event]
    if (!entries || entries.length === 0) return { blocked: false, context: '', enable: { mcp: [], skills: [] } }
    try {
      return await runHooks(entries, payload, { cwd: this.cwd })
    } catch (error) {
      this.print(`\x1b[33m[hook ${event} failed: ${error.message}]\x1b[0m`)
      return { blocked: false, context: '', enable: { mcp: [], skills: [] } }
    }
  }

  // 钩子可以按名字开启本机已声明的技能 / MCP：hooks.json 是用户自己的配置，
  // 信任级别与 Extensions 工具一致。开启失败只告警——钩子不该因为扩展没起来而拦住这一轮。
  async applyHookExtensions(result) {
    const enable = result?.enable
    if (!enable || (enable.mcp.length === 0 && enable.skills.length === 0)) return false
    const extensions = this.runtime.extensions
    if (!extensions) return false
    const turned = []
    for (const name of enable.skills) {
      try {
        await extensions.enableSkill(name)
        turned.push(`skill: ${name}`)
      } catch (error) {
        this.print(`\x1b[33m[hook enable skill "${name}" failed: ${error.message}]\x1b[0m`)
      }
    }
    for (const name of enable.mcp) {
      try {
        await extensions.enableMcp(name)
        turned.push(`mcp: ${name}`)
      } catch (error) {
        this.print(`\x1b[33m[hook enable mcp "${name}" failed: ${error.message}]\x1b[0m`)
      }
    }
    if (turned.length === 0) return false
    this.print(`\x1b[2m[hook extensions on: ${turned.join(' · ')}]\x1b[0m`)
    return true
  }

  async requestPermission({ toolName, input, question, allowAlways = true }: any) {
    const key = toolName
    if (allowAlways && this.autoApprove.has(key)) return 'y'
    if (this.signal.aborted) return 'n'
    const answer = await new Promise((resolve, reject) => {
      const onAbort = () => resolve('n')
      this.signal.addEventListener('abort', onAbort, { once: true })
      Promise.resolve(typeof this.ask === 'function' ? this.ask(question) : 'n').then(
        value => {
          this.signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        error => {
          this.signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
    if (allowAlways && String(answer).trim().toLowerCase().startsWith('a')) {
      this.autoApprove.add(key)
    }
    return answer
  }

  // 读取某次工具调用的结构化旁路结果（已在写入时完成凭据脱敏与 32KB 封顶）。
  getToolStructuredResult(toolUseId) {
    const hit = this.structuredToolResults?.get?.(toolUseId)
    return hit ? { ...hit } : null
  }

  // 向用户提问统一收口：中断、无宿主、每轮上限都在这里判定，宿主只负责把面板画出来。
  async requestChoice(question) {
    if (this.signal.aborted) return { kind: 'cancelled' }
    if (typeof this.askChoice !== 'function') return { kind: 'unavailable', reason: 'non_interactive' }
    if (this.questionsAsked >= MAX_QUESTIONS_PER_TURN) return { kind: 'unavailable', reason: 'cap' }
    this.questionsAsked += 1
    // 等回答期间必须响应中断，否则用户按 Esc 之后这一轮会一直挂在这里。
    const raw = await new Promise((resolve, reject) => {
      const onAbort = () => resolve({ kind: 'cancelled' })
      this.signal.addEventListener('abort', onAbort, { once: true })
      Promise.resolve(this.askChoice(question)).then(
        value => {
          this.signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        error => {
          this.signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
    return normalizeAnswer(question, raw)
  }

  // 子代理的 token 额度 = min(自己的配置, 根树剩余)。根没配 budget（0）时保持不限。
  // blocked 由调用方决定是否拒绝 spawn；append 也要走同一道闸门。
  childBudget() {
    const ledger = this.budgetLedger
    const limit = ledger?.limit > 0 ? ledger.limit : 0
    const remaining = budgetLedgerRemaining(ledger)
    if (limit > 0 && remaining <= 0) return { blocked: true, ledger, limit, remaining: 0, budget: 0 }
    const configured = Number(this.config?.turnTokenBudget) > 0 ? Number(this.config.turnTokenBudget) : 0
    const budget = limit > 0 ? Math.min(configured > 0 ? configured : remaining, remaining) : configured
    return { blocked: false, ledger, limit, remaining, budget: Math.floor(budget) }
  }

  // 子代理启动时先占住额度，结束时释放；这样并行 spawn 看到的是扣掉在途
  // 子代理后的剩余，而不是都看到同一份全额。实际消耗仍记在 used。
  async withTreeReservation(tree, fn) {
    const reserved = reserveBudgetLedger(tree?.ledger, tree?.budget ?? 0)
    try {
      return await fn()
    } finally {
      releaseBudgetLedger(tree?.ledger, reserved)
    }
  }

  newSubagentRunId() {
    this.subagentSeq = (this.subagentSeq ?? 0) + 1
    return `run-${Date.now().toString(36)}-${this.subagentSeq}`
  }

  rememberSubagentRun(run) {
    this.subagentRuns.set(run.runId, run)
    while (this.subagentRuns.size > MAX_SUBAGENT_RUNS) {
      const oldest = [...this.subagentRuns.values()].find(item => item.status !== 'running')
      if (!oldest) break
      this.subagentRuns.delete(oldest.runId)
    }
    return run
  }

  finishSubagentRun(runId, result, output = '') {
    const run = this.subagentRuns.get(runId)
    if (!run) return
    run.finishedAt = Date.now()
    run.status = result.ok
      ? 'completed'
      : result.endReason === 'cancelled'
        ? 'cancelled'
        : result.endReason === 'timeout'
          ? 'timeout'
          : result.endReason === 'interrupted'
            ? 'interrupted'
            : 'failed'
    run.result = result
    run.output = String(output ?? '')
    run.child = null
  }

  normalizeSubagentTimeout(requested) {
    const raw = requested === undefined || requested === null || requested === '' ? this.config?.subagentTimeoutMs : requested
    if (raw === undefined || raw === null || raw === '') return 0
    const value = Number(raw)
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`子代理超时无效："${requested ?? raw}"。timeout_ms 必须是非负毫秒数（0 表示不限制）`)
    }
    return Math.floor(value)
  }

  // 子代理运行时对父会话可见的文本：从 from 开始取 assistant 文本块。
  subagentText(child, from = 0) {
    return [...(child.messages ?? []).slice(from)]
      .filter(message => message.role === 'assistant' && Array.isArray(message.content))
      .flatMap(message => message.content)
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('\n')
      .trim()
  }

  // 解析任务级画像与模型：画像来自 assistant.json，模型来自 ~/.geini/models.json。
  // 两者都只影响这个子代理自己的工具/提示/client，不修改父会话的配置与工具表。
  async resolveSubagentProfile({ agent: profileName = '', model = '' }: any = {}) {
    let profile = null
    const wanted = String(profileName ?? '').trim()
    if (wanted) {
      const registry = await loadAssistantRegistry({ cwd: this.cwd })
      profile = resolveProfile(registry, wanted)
      if (!profile) {
        throw new Error(`画像 "${wanted}" 不在路由表里：在 assistant.json 里注册它，或省略 agent 用默认子代理`)
      }
    }
    let config = this.config
    let modelName = String(model ?? '').trim()
    if (!modelName && profile?.model) modelName = profile.model
    let resolvedModel = profile?.model || null
    if (modelName) {
      const entry = await resolveModelEntry(modelName)
      config = applyModelEntry(this.config, entry)
      resolvedModel = entry.name
    }
    return { profile, config, model: resolvedModel }
  }

  subagentTools({ readOnlyOnly = false, profile = null }: any = {}) {
    const available = this.availableTools()
    const readOnly = new Map(available.map(tool => [tool.name, tool.readOnly === true]))
    let names = available.map(tool => tool.name)
    if (profile) {
      // 画像写错工具名/把编排工具写进画像时当场报错，与 Route worker 保持同一套校验。
      const resolved = resolveWorkerTools(profile, this.registry)
      names = names.filter(name => resolved.has(name))
    }
    return new Set(
      names
        .filter(name => !SUBAGENT_EXCLUDED_TOOLS.has(name))
        .filter(name => !readOnlyOnly || readOnly.get(name) === true),
    )
  }

  subagentExtraBlocks(profile = null) {
    const blocks = [{ name: 'Sub-agent', content: SUBAGENT_SYSTEM_BLOCK }]
    if (profile?.prompt || profile?.description) {
      blocks.push({
        name: `Agent profile (${profile.name})`,
        content: [profile.description, profile.prompt].filter(Boolean).join('\n\n'),
      })
    }
    return blocks
  }

  createSubagentAgent({ config, mode, allowedTools, extraBlocks, collected, traceSink, tree }) {
    return new Agent({
      config,
      execution: this.execution,
      cwd: this.cwd, subDirs: this.ctx.subDirs, workspaceBoundary: this.workspaceBoundary,
      output: text => collected.push(text),
      rawOutput: text => collected.push(text),
      ask: async () => 'n',
      session: null,
      ledgerSink: traceSink,
      mode,
      unattended: this.unattended,
      unattendedGrant: this.unattendedGrant,
      runtime: this.runtime,
      allowedTools,
      promptOverrides: { extraBlocks },
      promptRole: 'subagent',
      artifactsDir: this.artifactsDir,
      signal: this.signal,
      budgetLedger: tree.ledger, usageTracker: this.usageTracker, advisorClientFactory: cfg => this.advisorClientFactory(cfg),
    })
  }

  // 执行一次子代理对话（init + send），统一处理独立超时、取消与部分输出提取。
  // 不负责持久化、append 句柄或账本；调用方按返回的 ok/endReason/text/output 收尾。
  async runSubagentExchange({ child, prompt, timeoutMs = 0, from = 0, append = false, label, run = null }) {
    let timedOut = false
    let timer = null
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        child.abort()
      }, timeoutMs)
    }
    let thrown = null
    try {
      if (!run?.initialized) {
        await child.init()
        if (run) run.initialized = true
      }
      await child.send(prompt)
    } catch (error) {
      thrown = error
    } finally {
      if (timer) clearTimeout(timer)
    }
    const cancelled = run?.cancelRequested === true
    const text = this.subagentText(child, from)
    if (!thrown) {
      let endReason = child.lastTurn?.endReason ?? 'unknown'
      // 部分客户端在 abort 时可能正常返回最后一段文本；仍按超时/取消收口，不能算完成。
      if (cancelled) endReason = 'cancelled'
      else if (timedOut) endReason = 'timeout'
      const header = append
        ? `[sub-agent "${label}" 续跑${endReason === 'completed' ? '' : `，未完成: ${endReason}`}]`
        : endReason === 'completed'
          ? `[sub-agent "${label}"]`
          : `[sub-agent "${label}"] 未完成: ${endReason}`
      const ok = !(cancelled || timedOut) && (endReason === 'completed' || endReason === 'waiting')
      return {
        ok,
        endReason,
        text,
        output: text ? `${header}\n${text}` : `${header}\n(no text output)`,
        error: cancelled ? '已取消' : timedOut ? `超过 ${timeoutMs}ms 超时` : null,
        thrown: null,
      }
    }
    if (cancelled || timedOut) {
      const endReason = cancelled ? 'cancelled' : 'timeout'
      const header = `[sub-agent "${label}"]${append ? ' 续跑' : ''} 未完成: ${endReason}`
      return {
        ok: false,
        endReason,
        text,
        output: text ? `${header}\n${text}` : `${header}\n(no text output)`,
        error: cancelled ? '已取消' : `超过 ${timeoutMs}ms 超时`,
        thrown: null,
      }
    }
    return {
      ok: false,
      endReason: child.lastTurn?.endReason ?? 'error',
      text,
      output: '',
      error: thrown?.message ?? String(thrown),
      thrown,
    }
  }

  buildSubagentResult(run, child, exchange, { durationMs, trace, append = false }: any = {}) {
    return {
      kind: 'task',
      id: run.description,
      runId: run.runId,
      role: run.role,
      ...(append ? { append: true } : {}),
      background: run.background === true,
      ...(run.model ? { model: run.model } : {}),
      ...(run.profile ? { profile: run.profile } : {}),
      ok: exchange.ok === true,
      endReason: exchange.endReason ?? child.lastTurn?.endReason ?? null,
      rounds: child.lastTurn?.rounds ?? null,
      usage: child.turnUsage,
      cost: child.turnCost,
      durationMs,
      budget: {
        limit: child.config?.turnTokenBudget ?? 0,
        used: child.turnUsage?.total ?? 0,
        rootUsed: this.budgetLedger?.used ?? null,
        rootLimit: this.budgetLedger?.limit ?? null,
      },
      trace,
      ...(exchange.error ? { error: String(exchange.error) } : {}),
    }
  }

  async settleSubagentExchange({ run, child, exchange, trace, append = false, startedAt }) {
    if (!exchange.thrown) {
      // 成功的子代理留在内存里，后续 Task append=true 可以接着问它，不必重讲背景；
      // 同时落一份到磁盘，进程重启后 append 仍能接上（内存只是缓存）。
      child.subagentMeta = { description: run.description, role: run.role, mode: run.mode }
      if ((child.messages?.length ?? 0) > 0) {
        this.rememberSubAgent(run.description, child)
        await this.persistSubAgent(run.description, child)
      }
    }
    const result = this.buildSubagentResult(run, child, exchange, {
      durationMs: Date.now() - startedAt,
      trace,
      append,
    })
    this.subagentResults.set(run.description, result)
    this.finishSubagentRun(run.runId, result, exchange.output)
    await this.logLedger('subagent_end', result)
    return result
  }

  formatBackgroundStartMessage(handle, run, append = false) {
    return `[background ${handle.id}] 后台子代理 "${run.description}"${append ? ' 续跑' : ''}已启动（run_id ${run.runId}）。`
      + `不要轮询：它结束时宿主会自动把结果注入本会话；需要等待用 Wait("${handle.id}")，查看状态或取消用 TaskManage。`
  }

  // 后台子代理：立即把句柄交回，completion 在结束时写入账本并交给后台任务框架自动回注。
  // 树级预算预留必须一直占着到后台作业结束，否则并行 spawn 会按"子代理已释放"重复透支。
  async startBackgroundSubagent({ run, child, tree, trace, prompt, append = false, before = 0, timeoutMs = 0, startedAt, startEvent, startData, reservation = undefined }) {
    const reserved = reservation ?? reserveBudgetLedger(tree.ledger, tree.budget)
    let released = false
    const release = () => {
      if (released) return
      released = true
      releaseBudgetLedger(tree.ledger, reserved)
    }
    if (this.backgroundJobs.size >= MAX_BACKGROUND_JOBS) {
      release()
      throw new Error(`后台任务已达上限（${MAX_BACKGROUND_JOBS}）：先用 Wait / TaskManage 等一个结束，或去掉 run_in_background`)
    }
    const label = run.description
    let resolveCompletion
    const completion = new Promise(resolve => {
      resolveCompletion = resolve
    })
    let handle = null
    try {
      handle = this.startBackgroundJob({
        kind: 'task',
        label,
        command: `Task "${label}"`,
        startedAt,
        completion,
        meta: { runId: run.runId, description: label },
        cancel: () => {
          run.cancelRequested = true
          child.abort()
        },
      })
      if (!handle) throw new Error(`后台任务已满，无法启动后台子代理 "${label}"`)
      run.backgroundId = handle.id
      await this.logLedger(startEvent, {
        ...startData,
        runId: run.runId,
        background: true,
        backgroundId: handle.id,
      })
      void (async () => {
        let exchange
        try {
          exchange = await this.runSubagentExchange({
            child,
            prompt,
            timeoutMs,
            from: before,
            append,
            label,
            run,
          })
        } catch (error) {
          exchange = {
            ok: false,
            endReason: 'error',
            text: this.subagentText(child, before),
            output: '',
            error: error?.message ?? String(error),
            thrown: error,
          }
        }
        try {
          const result = await this.settleSubagentExchange({ run, child, exchange, trace, append, startedAt })
          const ok = result.ok === true
          const output =
            exchange.output
            || (exchange.error
              ? `[sub-agent "${label}"]${append ? ' 续跑' : ''} 未完成: ${result.endReason}\n${exchange.error}`
              : '')
          resolveCompletion({
            kind: 'task',
            ok,
            endReason: result.endReason,
            code: ok ? 0 : 1,
            durationMs: result.durationMs,
            output,
            error: exchange.error ?? '',
          })
        } catch (error) {
          const message = error?.message ?? String(error)
          resolveCompletion({
            kind: 'task',
            ok: false,
            endReason: 'error',
            code: 1,
            durationMs: Date.now() - startedAt,
            output: `[sub-agent "${label}"] 失败：${message}`,
            error: message,
          })
        } finally {
          release()
        }
      })()
      return backgroundToolResult(handle, this.formatBackgroundStartMessage(handle, run, append))
    } catch (error) {
      if (handle) {
        // 启动阶段（记完账前）失败：撤掉刚登记的后台句柄，避免留下无主任务。
        this.backgroundJobs.delete(handle.id)
        run.cancelRequested = true
        child.abort?.()
      }
      release()
      throw error
    }
  }

  async spawnSubAgent({ description, prompt, mode: requestedMode = null, readOnlyOnly = false, role = 'worker', append = false, background = false, timeoutMs: requestedTimeout = undefined, agent: profileName = '', model = '', workingMemory = null }) {
    this.throwIfAborted()
    const label = String(description ?? '').trim()
    if (!label) throw new Error('子代理需要 description：它同时是 append 的句柄')
    const timeoutMs = this.normalizeSubagentTimeout(requestedTimeout)
    if (append) {
      return this.appendSubAgent({
        description: label,
        prompt,
        background: background === true,
        timeoutMs,
        model,
      })
    }
    const roleName = role === undefined || role === null ? 'worker' : String(role)
    if (!SUBAGENT_ROLES.has(roleName)) {
      throw new Error(`子代理角色无效："${roleName}"（可用：${[...SUBAGENT_ROLES].join(' / ')}）`)
    }
    // 角色限权：explore / verifier 去掉写工具并强制 plan 模式，worker 才继承父会话的写权限。
    if (roleName !== 'worker') {
      readOnlyOnly = true
      requestedMode = 'plan'
    }
    // 子代理只能收窄权限：验证类任务会显式要 plan，普通 Task 仍继承父会话的原模式。
    // 允许从 default 降到 plan，但绝不允许从 plan/default 升到 acceptEdits/bypassPermissions。
    const modeOrder = ['plan', 'default', 'acceptEdits', 'bypassPermissions']
    const targetMode = requestedMode ?? this.mode
    if (!modeOrder.includes(targetMode)) {
      throw new Error(`子代理权限模式无效："${targetMode}"。只能是 ${modeOrder.join(' / ')}`)
    }
    if (modeOrder.indexOf(targetMode) > modeOrder.indexOf(this.mode)) {
      throw new Error(`子代理不能放宽权限：父会话是 ${this.mode}，请求的是 ${targetMode}`)
    }
    // 子代理的 ask 恒为 'n'：父会话无人值守时，高权限模式在这里会变成无审批的自动写文件。
    // 授权只能继承父会话已经拿到的，不能靠 Task 扩大权限面。
    const mode = assertModeForHost(targetMode, {
      interactive: !this.unattended,
      host: 'Task 子代理',
      allow: this.unattendedGrant,
    })
    const tree = this.childBudget()
    const runId = this.newSubagentRunId()
    if (tree.blocked) {
      await this.logLedger('subagent_refused', {
        kind: 'task',
        id: description,
        runId,
        reason: 'tree_budget_exhausted',
        remaining: tree.remaining,
        limit: tree.limit,
      })
      throw new Error(`树级 token 预算已耗尽（剩余 ${tree.remaining}），拒绝启动子代理 "${description}"`)
    }

    if (background) {
      if (this.backgroundJobs.size >= MAX_BACKGROUND_JOBS) {
        await this.logLedger('subagent_refused', {
          kind: 'task',
          id: label,
          runId,
          reason: 'background_slots_full',
          limit: MAX_BACKGROUND_JOBS,
        })
        throw new Error(`后台任务已达上限（${MAX_BACKGROUND_JOBS}）：先用 Wait / TaskManage 等一个结束，或去掉 run_in_background`)
      }
      // 预留必须在第一个 await 之前完成：并发 spawn 同时看到同一份额度就会一起透支根预算。
      const reserved = reserveBudgetLedger(tree.ledger, tree.budget)
      let handedOff = false
      let run = null
      let child = null
      try {
        const setup = await this.resolveSubagentProfile({ agent: profileName, model })
        const childTools = this.subagentTools({ readOnlyOnly, profile: setup.profile })
        const extraBlocks = this.subagentExtraBlocks(setup.profile)
        const { trace, sink: traceSink } = createSubagentTrace(summarizeInput)
        const childConfig = {
          ...setup.config,
          // 显式 workingMemory:false（如 Digest 分块子代理）只在子配置副本上关闭，绝不原地改父 config。
          ...(workingMemory === false ? { workingMemoryMode: 'off' } : {}),
          ...(tree.budget > 0 ? { turnTokenBudget: tree.budget } : {}),
        }
        const baseStartData = {
          kind: 'task',
          id: label,
          role: roleName,
          mode,
          unattended: this.unattended,
          unattendedGrant: this.unattended ? this.unattendedGrant : [],
          budget: { limit: tree.budget, rootRemaining: tree.remaining },
          ...(setup.model ? { model: setup.model } : {}),
          ...(setup.profile ? { profile: setup.profile.name } : {}),
          ...(timeoutMs > 0 ? { timeoutMs } : {}),
        }
        if (tree.ledger) tree.ledger.spawned += 1
        child = this.createSubagentAgent({
          config: childConfig,
          mode,
          allowedTools: childTools,
          extraBlocks,
          collected: [],
          traceSink,
          tree,
        })
        run = this.rememberSubagentRun({
          runId,
          description: label,
          role: roleName,
          mode,
          background: true,
          status: 'running',
          startedAt: Date.now(),
          finishedAt: null,
          child,
          model: setup.model,
          profile: setup.profile?.name ?? null,
          result: null,
          output: '',
          backgroundId: null,
          cancelRequested: false,
          initialized: false,
          trace,
        })
        handedOff = true
        return await this.startBackgroundSubagent({
          run,
          child,
          tree,
          trace,
          prompt,
          append: false,
          before: 0,
          timeoutMs,
          startedAt: run.startedAt,
          startEvent: 'subagent_start',
          startData: baseStartData,
          reservation: reserved,
        })
      } catch (error) {
        if (!handedOff) releaseBudgetLedger(tree.ledger, reserved)
        if (run && this.subagentRuns.get(runId) === run) this.subagentRuns.delete(runId)
        child?.abort?.()
        throw error
      }
    }

    // 预算预留同步发生（withTreeReservation 在进入回调前就占住额度），
    // 之后再 await 画像/模型解析，不会让并发 spawn 在等待期间超发。
    return await this.withTreeReservation(tree, async () => {
      const setup = await this.resolveSubagentProfile({ agent: profileName, model })
      const childTools = this.subagentTools({ readOnlyOnly, profile: setup.profile })
      const extraBlocks = this.subagentExtraBlocks(setup.profile)
      // 子代理没有会话，它自己的工具调用默认哪儿都不留。收一份紧凑轨迹挂进父账本，
      // 父代理与顾问才能下钻原始证据，而不是只能相信子代理的自述。
      const { trace, sink: traceSink } = createSubagentTrace(summarizeInput)
      const childConfig = {
        ...setup.config,
        // 显式 workingMemory:false（如 Digest 分块子代理）只在子配置副本上关闭，绝不原地改父 config。
        ...(workingMemory === false ? { workingMemoryMode: 'off' } : {}),
        ...(this.ctx.deadline ? { turnTimeBudgetMs: Math.max(1, this.ctx.deadline - Date.now()) } : {}),
        ...(tree.budget > 0 ? { turnTokenBudget: tree.budget } : {}),
      }
      const baseStartData = {
        kind: 'task',
        id: label,
        role: roleName,
        mode,
        unattended: this.unattended,
        unattendedGrant: this.unattended ? this.unattendedGrant : [],
        budget: { limit: tree.budget, rootRemaining: tree.remaining },
        ...(setup.model ? { model: setup.model } : {}),
        ...(setup.profile ? { profile: setup.profile.name } : {}),
        ...(timeoutMs > 0 ? { timeoutMs } : {}),
      }
      if (tree.ledger) tree.ledger.spawned += 1
      const child = this.createSubagentAgent({
        config: childConfig,
        mode,
        allowedTools: childTools,
        extraBlocks,
        collected: [],
        traceSink,
        tree,
      })
      const startedAt = Date.now()
      const run = this.rememberSubagentRun({
        runId,
        description: label,
        role: roleName,
        mode,
        background: false,
        status: 'running',
        startedAt,
        finishedAt: null,
        child,
        model: setup.model,
        profile: setup.profile?.name ?? null,
        result: null,
        output: '',
        backgroundId: null,
        cancelRequested: false,
        initialized: false,
        trace,
      })
      // 子代理没有自己的会话（session: null），授权在它里面生效时父账本是唯一证据。
      await this.logLedger('subagent_start', { ...baseStartData, runId, background: false })
      let exchange = null
      try {
        exchange = await this.runSubagentExchange({ child, prompt, timeoutMs, from: 0, append: false, label, run })
        if (exchange.thrown) throw exchange.thrown
        this.throwIfAborted()
        await this.settleSubagentExchange({ run, child, exchange, trace, append: false, startedAt })
        return exchange.output
      } catch (error) {
        const failed =
          exchange && !exchange.thrown
            ? { ...exchange, ok: false, endReason: child.lastTurn?.endReason ?? 'error', error: error?.message ?? String(error) }
            : exchange ?? {
                ok: false,
                endReason: 'error',
                text: this.subagentText(child),
                output: '',
                error: error?.message ?? String(error),
                thrown: error,
              }
        try {
          await this.settleSubagentExchange({ run, child, exchange: failed, trace, append: false, startedAt })
        } catch {
          // 收尾记账失败不能盖过原始错误；原始错误下面照常抛出。
        }
        throw error
      }
    })
  }

  rememberSubAgent(label, child) {
    // 先进先出：子代理是"还能接着问"的缓存，留太多等于把整段子会话常驻内存。
    this.subagents.delete(label)
    this.subagents.set(label, child)
    while (this.subagents.size > MAX_RETAINED_SUBAGENTS) {
      const oldest = this.subagents.keys().next().value
      this.subagents.delete(oldest)
    }
  }

  // Task append=true：接上同一个子代理继续做。它保留上一轮的工具结果与结论，
  // 因此不会像新建子代理那样把同一段背景再讲一遍；内存里没有就从磁盘恢复。
  async appendSubAgent({ description, prompt, background = false, timeoutMs: requestedTimeout = 0, model = '' }) {
    const child = this.subagents.get(description) ?? await this.restoreSubAgent(description)
    if (!child) {
      throw new Error(`没有名为 "${description}" 的子代理可续跑：append 只能接上已存在的子代理`)
    }
    this.throwIfAborted()
    const running = [...this.subagentRuns.values()].find(
      run => run.status === 'running' && run.description === description,
    )
    if (running) {
      throw new Error(
        `子代理 "${description}" 仍在运行（${running.runId}）：等它结束，或先用 TaskManage cancel 再续跑`,
      )
    }
    capSubagentMode(child, this.mode)
    const timeoutMs = this.normalizeSubagentTimeout(requestedTimeout)
    const modelName = String(model ?? '').trim()
    if (modelName) {
      const entry = await resolveModelEntry(modelName)
      child.config = applyModelEntry(child.config, entry)
      child.reloadClient()
    }
    const tree = this.childBudget()
    const runId = this.newSubagentRunId()
    if (tree.blocked) {
      await this.logLedger('subagent_refused', {
        kind: 'task',
        id: description,
        runId,
        reason: 'tree_budget_exhausted',
        append: true,
        remaining: tree.remaining,
        limit: tree.limit,
      })
      throw new Error(`树级 token 预算已耗尽（剩余 ${tree.remaining}），拒绝续跑子代理 "${description}"`)
    }
    child.budgetLedger = tree.ledger
    child.budgetShared = Boolean(tree.ledger)
    child.budgetOwner = !tree.ledger
    child.config = {
      ...child.config,
      turnTokenBudget: tree.budget,
      ...(!background && this.ctx.deadline ? { turnTimeBudgetMs: Math.max(1, this.ctx.deadline - Date.now()) } : {}),
    }
    // 每次 append 都要换一份新轨迹：沿用上一轮的 sink 会把两段续跑的调用混在一起，
    // 也会漏掉本轮的工具证据。恢复出来的子代理原本也没有 sink。
    const { trace, sink: traceSink } = createSubagentTrace(summarizeInput)
    child.ledgerSink = traceSink
    const roleName = SUBAGENT_ROLES.has(child.subagentMeta?.role) ? child.subagentMeta.role : 'worker'
    const startedAt = Date.now()
    const run = this.rememberSubagentRun({
      runId,
      description,
      role: roleName,
      mode: child.mode,
      background: background === true,
      status: 'running',
      startedAt,
      finishedAt: null,
      child,
      model: modelName || child.subagentMeta?.model || null,
      profile: null,
      result: null,
      output: '',
      backgroundId: null,
      cancelRequested: false,
      // 子代理在 spawn/restore 时已经 init 过：append 不再重复 init。
      initialized: true,
      trace,
    })
    const startData = {
      kind: 'task',
      id: description,
      role: roleName,
      budget: { limit: tree.budget, rootRemaining: tree.remaining },
      ...(modelName ? { model: modelName } : {}),
      ...(timeoutMs > 0 ? { timeoutMs } : {}),
    }

    if (background) {
      if (this.backgroundJobs.size >= MAX_BACKGROUND_JOBS) {
        this.subagentRuns.delete(runId)
        await this.logLedger('subagent_refused', {
          kind: 'task',
          id: description,
          runId,
          reason: 'background_slots_full',
          append: true,
          limit: MAX_BACKGROUND_JOBS,
        })
        throw new Error(`后台任务已达上限（${MAX_BACKGROUND_JOBS}）：先用 Wait / TaskManage 等一个结束，或去掉 run_in_background`)
      }
      if (tree.ledger) tree.ledger.spawned += 1
      try {
        return await this.startBackgroundSubagent({
          run,
          child,
          tree,
          trace,
          prompt,
          append: true,
          before: child.messages.length,
          timeoutMs,
          startedAt,
          startEvent: 'subagent_append',
          startData,
        })
      } catch (error) {
        if (this.subagentRuns.get(runId) === run) this.subagentRuns.delete(runId)
        throw error
      }
    }

    return await this.withTreeReservation(tree, async () => {
      await this.logLedger('subagent_append', { ...startData, runId })
      const before = child.messages.length
      let exchange = null
      try {
        exchange = await this.runSubagentExchange({
          child,
          prompt,
          timeoutMs,
          from: before,
          append: true,
          label: description,
          run,
        })
        if (exchange.thrown) throw exchange.thrown
        this.throwIfAborted()
        await this.settleSubagentExchange({ run, child, exchange, trace, append: true, startedAt })
        return exchange.output
      } catch (error) {
        const failed =
          exchange && !exchange.thrown
            ? { ...exchange, ok: false, endReason: child.lastTurn?.endReason ?? 'error', error: error?.message ?? String(error) }
            : exchange ?? {
                ok: false,
                endReason: 'error',
                text: this.subagentText(child, before),
                output: '',
                error: error?.message ?? String(error),
                thrown: error,
              }
        try {
          await this.settleSubagentExchange({ run, child, exchange: failed, trace, append: true, startedAt })
        } catch {
          // 收尾记账失败不能盖过原始错误；原始错误下面照常抛出。
        }
        throw error
      }
    })
  }

  // 落盘子代理状态：没有会话时（子代理自己）跳过，append 退化为只在内存里可用。
  async persistSubAgent(description, child) {
    if (!this.session?.file) return null
    const meta = child.subagentMeta ?? {}
    try {
      return await saveSubagent(this.session.file, {
        description,
        role: meta.role ?? 'worker',
        mode: meta.mode ?? child.mode,
        cwd: this.cwd,
        messages: child.messages ?? [],
        startedToolIds: [...(child.startedToolIds ?? [])],
      })
    } catch {
      // 持久化是旁路：写不进去只影响跨进程续跑，不影响这一次的返回。
      return null
    }
  }

  // 内存里没有时按会话目录恢复子代理。磁盘上的权限模式只能更严：
  // 父会话现在的模式是上限，绝不允许凭文件内容放宽。
  async restoreSubAgent(description) {
    const loaded = await loadSubagent(this.session?.file ?? null, description)
    if (!loaded) return null
    const meta = loaded.meta ?? {}
    const roleName = SUBAGENT_ROLES.has(meta.role) ? meta.role : 'worker'
    const modeOrder = ['plan', 'default', 'acceptEdits', 'bypassPermissions']
    const saved = modeOrder.includes(meta.mode) ? meta.mode : 'default'
    const capped = modeOrder.indexOf(saved) <= modeOrder.indexOf(this.mode) ? saved : this.mode
    const mode = assertModeForHost(capped, {
      interactive: !this.unattended,
      host: 'Task 子代理',
      allow: this.unattendedGrant,
    })
    const readOnlyOnly = roleName !== 'worker'
    const childTools = this.subagentTools({ readOnlyOnly })
    const tree = this.childBudget()
    const child = new Agent({
      config: tree.budget > 0 ? { ...this.config, turnTokenBudget: tree.budget } : this.config,
      execution: this.execution,
      cwd: this.cwd, subDirs: this.ctx.subDirs, workspaceBoundary: this.workspaceBoundary,
      output: () => {},
      rawOutput: () => {},
      ask: async () => 'n',
      session: null,
      mode,
      unattended: this.unattended,
      unattendedGrant: this.unattendedGrant,
      runtime: this.runtime,
      allowedTools: childTools,
      promptOverrides: { extraBlocks: this.subagentExtraBlocks(null) },
      promptRole: 'subagent',
      artifactsDir: this.artifactsDir,
      signal: this.signal,
      budgetLedger: tree.ledger, usageTracker: this.usageTracker, advisorClientFactory: cfg => this.advisorClientFactory(cfg),
    })
    await child.init()
    // 续跑不是"恢复会话"：不触发复述校验，直接把历史交给它继续。
    child.messages = loaded.messages
    child.subagentMeta = { description, role: roleName, mode }
    this.rememberSubAgent(description, child)
    await this.logLedger('subagent_restore', {
      id: description,
      role: roleName,
      mode,
      messages: loaded.messages.length,
    })
    return child
  }

  // TaskManage 的后端：查看运行中/最近的子代理（按 run_id 区分同名并行任务），按句柄/run_id/描述查询或取消。
  async manageSubagents({ action = 'list', id }: any = {}) {
    const act = String(action ?? 'list').toLowerCase()
    const key = String(id ?? '').trim()
    const find = () => {
      if (!key) return null
      if (this.subagentRuns.has(key)) return this.subagentRuns.get(key)
      for (const run of this.subagentRuns.values()) {
        if (run.backgroundId && run.backgroundId === key) return run
      }
      const matches = [...this.subagentRuns.values()].filter(run => run.description === key)
      return matches.find(run => run.status === 'running') ?? matches.at(-1) ?? null
    }
    if (act === 'list') {
      const runs = [...this.subagentRuns.values()]
      if (runs.length === 0) return '当前没有子代理运行记录。'
      const active = runs.filter(run => run.status === 'running').length
      const lines = [`子代理运行（${runs.length} 条，运行中 ${active}）：`]
      for (const run of runs.slice(-20)) {
        const elapsed = run.finishedAt && run.startedAt ? run.finishedAt - run.startedAt : run.startedAt ? Date.now() - run.startedAt : 0
        lines.push(
          `- ${run.runId}  "${run.description}"  ${run.role}${run.background ? ' [后台]' : ''}  ${run.status}`
            + `${run.backgroundId ? `  bg=${run.backgroundId}` : ''}`
            + `${run.model ? `  model=${run.model}` : ''}`
            + `${run.status === 'running' ? `  已运行 ${Math.round(elapsed / 1000)}s` : run.result ? `  耗时 ${run.result.durationMs ?? elapsed}ms` : ''}`,
        )
      }
      return lines.join('\n')
    }
    if (act === 'status') {
      if (!key) throw new Error('TaskManage status 需要 id：传 run_id、description 或后台句柄（bg-N）')
      const run = find()
      if (!run) throw new Error(`没有找到子代理运行 "${key}"：用 TaskManage list 查看可用 run_id`)
      const lines = [
        `run_id: ${run.runId}`,
        `description: ${run.description}`,
        `role: ${run.role}  status: ${run.status}  mode: ${run.mode}`,
        `background: ${run.background ? '是' : '否'}${run.backgroundId ? `  handle: ${run.backgroundId}` : ''}`,
      ]
      if (run.model) lines.push(`model: ${run.model}`)
      if (run.profile) lines.push(`profile: ${run.profile}`)
      if (run.startedAt) lines.push(`startedAt: ${new Date(run.startedAt).toISOString()}`)
      if (run.result) {
        const result = run.result
        lines.push(
          `ok: ${result.ok === true}  endReason: ${result.endReason ?? '-'}  rounds: ${result.rounds ?? '-'}  usage: ${result.usage?.total ?? 0}`,
        )
        if (Array.isArray(result.trace)) lines.push(`trace: ${result.trace.length} 条工具调用`)
        if (result.error) lines.push(`error: ${result.error}`)
      }
      const output = String(run.output ?? '').trim()
      if (output) {
        lines.push('', '结果：', output.length > 1200 ? `${output.slice(0, 1200)}\n[... ${output.length - 1200} 字省略 ...]` : output)
      }
      return lines.join('\n')
    }
    if (act === 'cancel') {
      if (!key) throw new Error('TaskManage cancel 需要 id：传 run_id、description 或后台句柄（bg-N）')
      const run = find()
      if (!run) throw new Error(`没有找到子代理运行 "${key}"：用 TaskManage list 查看可用 run_id`)
      if (run.status !== 'running') return `子代理 ${run.runId} 已结束（${run.status}），无需取消。`
      run.cancelRequested = true
      if (run.backgroundId && this.backgroundJobs.has(run.backgroundId)) {
        const message = await this.cancelBackgroundJob({ id: run.backgroundId })
        return `${message} run_id: ${run.runId}`
      }
      if (run.child?.abort) {
        run.child.abort()
        return `已请求取消子代理 "${run.description}"（${run.runId}）。`
      }
      throw new Error(`子代理 ${run.runId} 无法取消：没有可中止的运行句柄`)
    }
    throw new Error(`TaskManage action 无效："${action}"（可用：list / status / cancel）`)
  }

  async summarizeOlder(olderMessages, rendered, { anchor = null, summarizable = null }: any = {}) {
    this.throwIfAborted()
    const localBasis = Array.isArray(summarizable) ? summarizable : olderMessages
    const modelAnchor = anchor ? stripHostSummary(anchor) : ''
    const summaryClient = await summarizerClientFor(this, this.client)
    if (summaryClient.mock) return mergeModelSummary(modelAnchor, localSummary(localBasis))
    const prefix = modelAnchor
      ? `上一版模型摘要仅供理解上下文，不要复述或改写：\n${modelAnchor}\n\n请只摘要下面这段新增对话，仍使用约定的五个分区；宿主会按分区确定性合并：\n`
      : ''
    // 摘要请求本身也可能装不下：按级别删减后重试，最后才退回本地摘要（会丢细节，所以留账本）。
    const window = Number(this.config?.maxContextTokens) > 0 ? Number(this.config.maxContextTokens) : 0
    const budget = window > 0 ? Math.floor(window * 0.9) : 0
    let lastError = null
    for (const stage of SUMMARY_STAGES) {
      const body = degradeSummary(rendered, stage)
      if (budget > 0 && estimateTokens(prefix + body) > budget) continue
      try {
        const response = await summaryClient.createMessage({
          system: SUMMARY_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: `${prefix}${body}` }],
          tools: [],
          signal: this.signal,
        })
        this.throwIfAborted()
        accountModelResponse(this, response, { role: 'summarizer', dedicated: Boolean(this.config?.summarizerModel), modelLabel: this.config?.summarizerModel || this.config?.model }); const text = responseText(response)
        if (stage !== 'full') {
          await this.logLedger('compaction_summary_degraded', { stage, chars: body.length })
        }
        return mergeModelSummary(modelAnchor, text || localSummary(localBasis))
      } catch (error) {
        if (this.signal.aborted || error?.name === 'AbortError') throw error
        lastError = error
        if (!isContextOverflowError(error)) break
        await this.logLedger('compaction_summary_degraded', {
          stage,
          error: preview(error?.message ?? String(error), 300),
        })
      }
    }
    await this.logLedger('compaction_summary_degraded', {
      stage: 'local',
      reason: lastError ? preview(lastError?.message ?? String(lastError), 300) : '所有级别都超出窗口预算',
    })
    return mergeModelSummary(modelAnchor, localSummary(localBasis))
  }

  // 工件轨迹与失败清单由宿主从工具调用记录确定性生成，不交给模型摘要：
  // 自由摘要把文件路径当低熵内容静默丢弃，是压缩最常丢的那一类信息。
  noteToolOutcome({ name, input, ok, blockedBy, round }) {
    noteAgentComputeSignal(this, { name, ok, blockedBy, command: input?.command, file: input?.file_path, repeatedFailures: this.turnFailures.get(toolFailureKey(name, input)) ?? 0 })
    const arg = summarizeInput(name, input).trim()
    const artifactKey = `${name} ${arg}`.trim()
    const key = toolFailureKey(name, input)
    if (ok && WRITE_TOOL_NAMES.has(name)) {
      const seen = this.artifactTrace.get(artifactKey)
      if (seen) {
        seen.count += 1
        seen.lastRound = round
      } else {
        this.artifactTrace.set(artifactKey, { tool: name, target: arg, count: 1, firstRound: round, lastRound: round })
      }
      return
    }
    if (ok) return
    const seen = this.failureTrace.get(key)
    if (seen) {
      seen.count += 1
      seen.lastRound = round
    } else {
      this.failureTrace.set(key, { tool: name, arg, count: 1, firstRound: round, lastRound: round, blockedBy: blockedBy ?? null })
    }
  }

  artifactSection() {
    const entries = [...this.artifactTrace.values()].slice(-50)
    if (entries.length === 0) return ''
    const lines = entries.map(entry => `- ${entry.target}（${entry.tool} ×${entry.count}，第 ${entry.firstRound}–${entry.lastRound} 轮）`)
    return `## 改过的文件（宿主从工具调用记录生成，权威，勿改写）\n${lines.join('\n')}`
  }

  failureSection() {
    const entries = [...this.failureTrace.values()].slice(-30)
    if (entries.length === 0) return ''
    const lines = entries.map(entry => {
      const blocked = entry.blockedBy ? `，被 ${entry.blockedBy} 拦截` : ''
      return `- ${entry.tool} ${entry.arg}（失败 ×${entry.count}，第 ${entry.firstRound}–${entry.lastRound} 轮${blocked}）`
    })
    return `## 失败与被拦截的调用（宿主生成；不要重复同一条失败路径）\n${lines.join('\n')}`
  }

  todoSection() {
    const recitation = renderRecitation(this.ctx.todos ?? [])
    if (!recitation) return ''
    // 标题里那句提醒是有来由的：用户在后续请求里把某一步做掉了，清单就得跟着改。
    // 任务已经完成、界面还挂着未完成，比没有清单更误导。
    return `## 当前待办（宿主记录的清单快照，可能落后于实际进展；某项已完成或计划有变就用 TodoWrite 更新）\n${recitation}`
  }

  // 目标只会在会话开头被声明一次；压缩与长会话都会让它沉到上下文中段。
  // 验收标准同样要落到环境上：自述"做完了"不算，测试 / lint / 构建通过才算。
  goalSection() {
    const status = this.goalObject ? `目标状态：${goalSummary(this.goalObject)}` : ''
    if (!this.goal) return status
    return [
      '## 会话目标（宿主从首条用户消息记录，权威，勿改写）',
      clipGoal(this.goal),
      '判定"做完了"以环境为准：先跑工作区自己的验证（测试 / lint / 构建），不要凭自述宣布完成。',
      status,
    ].filter(Boolean).join('\n')
  }

  decorateSummary(summary) {
    const host = [this.goalSection(), this.artifactSection(), this.failureSection(), this.todoSection()]
      .filter(Boolean)
      .join('\n\n')
    return [
      HOST_STATE_BEGIN,
      host,
      HOST_STATE_END,
      MODEL_SUMMARY_BEGIN,
      summary,
      MODEL_SUMMARY_END,
      recallHintFor(this.config),
    ].filter(Boolean).join('\n\n')
  }

  checkpointMeta(tools = null) {
    const toolList = tools ?? this.availableTools()
    return {
      window: Number(this.config?.maxContextTokens) > 0 ? Number(this.config.maxContextTokens) : 100_000,
      prefillInputTotal: this.prefillInputTotal,
      model: this.config?.model ?? null,
      tools: toolList.map(tool => tool.name).sort(),
      // 只记授权快照，不在 resume 时自动恢复：恢复权限必须由宿主重新授权。
      grants: {
        mode: this.mode,
        unattended: this.unattended === true,
        unattendedGrant: [...(this.unattendedGrant ?? [])],
      },
    }
  }

  // 消息版本只哈希“将被摘要的前缀”：尾部追加新消息不应让预生成的摘要失效。
  messagesVersion(messages = this.messages) {
    return createHash('sha256').update(JSON.stringify(messages ?? [])).digest('hex')
  }

  // 投机压缩只在“前缀”上预生成摘要。候选摘要的版本只覆盖 prefix，尾部继续增长不会让它失效。
  startSpeculativeCompaction({ specStart, window, ratio, overhead, usedInput }) {
    if (this.speculativeCompaction?.pending) return null
    if (this.speculativeCompaction?.ready) return this.speculativeCompaction
    const messageThreshold = Math.max(1, specStart - overhead)
    const userMessageBudget = Math.min(20_000, Math.max(1, Math.floor(window * ratio * 0.25)))
    const plan = planCompaction({
      messages: this.messages,
      threshold: messageThreshold,
      userMessageBudget,
    })
    if (!plan.compactable) return null
    const candidate = {
      messagesVersion: this.messagesVersion(this.messages.slice(0, plan.split)),
      prefixLength: plan.split,
      retained: plan.retained.messages,
      summary: null,
      ready: false,
      pending: true,
      error: null,
      createdAt: Date.now(),
      specStart,
      usedInput,
    }
    this.speculativeCompaction = candidate
    void this.logLedger('compaction_speculative_start', {
      round: this.round,
      prefix: candidate.prefixLength,
      version: candidate.messagesVersion,
      usedInput,
    })
    void this.summarizeOlder(plan.older, plan.rendered, {
      anchor: plan.anchor,
      summarizable: plan.summaryInput,
      retainedUserMessages: plan.retained.messages,
    }).then(summary => {
      if (this.speculativeCompaction !== candidate) return
      candidate.summary = summary
      candidate.ready = true
      candidate.pending = false
      void this.logLedger('compaction_speculative_ready', {
        round: this.round,
        prefix: candidate.prefixLength,
        version: candidate.messagesVersion,
        summaryChars: String(summary ?? '').length,
        durationMs: Date.now() - candidate.createdAt,
      })
    }).catch(error => {
      if (this.speculativeCompaction !== candidate) return
      candidate.pending = false
      candidate.error = error?.message ?? String(error)
      this.speculativeCompaction = null
      void this.logLedger('compaction_speculative_failed', {
        round: this.round,
        prefix: candidate.prefixLength,
        error: preview(candidate.error, 300),
      })
    })
    return candidate
  }

  async adoptSpeculativeCompaction({ usedInput, tools = null }: any = {}) {
    const candidate = this.speculativeCompaction
    if (!candidate?.ready) return null
    if (this.messages.length < candidate.prefixLength) {
      this.speculativeCompaction = null
      await this.logLedger('compaction_speculative_stale', { reason: 'shorter_than_prefix', usedInput })
      return null
    }
    const prefix = this.messages.slice(0, candidate.prefixLength)
    if (this.messagesVersion(prefix) !== candidate.messagesVersion) {
      this.speculativeCompaction = null
      await this.logLedger('compaction_speculative_stale', { reason: 'version_mismatch', usedInput })
      return null
    }
    if (!candidate.summary) {
      this.speculativeCompaction = null
      await this.logLedger('compaction_speculative_stale', { reason: 'empty_summary', usedInput })
      return null
    }
    const recent = this.messages.slice(candidate.prefixLength)
    const decorated = this.decorateSummary(candidate.summary)
    const header = { role: 'user', content: `${SUMMARY_PREFIX}\n${decorated}` }
    const next = [header, ...candidate.retained, ...recent]
    const before = messagesTokens(this.messages)
    const after = messagesTokens(next)
    if (after >= before) {
      this.speculativeCompaction = null
      await this.logLedger('compaction_speculative_stale', {
        reason: 'no_reduction',
        before,
        after,
        usedInput,
      })
      return null
    }
    this.speculativeCompaction = null
    await this.logLedger('compaction_speculative_adopt', {
      round: this.round,
      before,
      after,
      prefix: candidate.prefixLength,
      version: candidate.messagesVersion,
      usedInput,
      durationMs: Date.now() - candidate.createdAt,
    })
    return {
      compacted: true,
      speculative: true,
      messages: next,
      before,
      after,
      removed: prefix.length,
      summarized: Math.max(0, prefix.length - candidate.retained.length),
      evicted: prefix,
      retainedUserMessages: candidate.retained,
      summary: decorated,
    }
  }

  async maybeCompact({ force = false, tools = null }: any = {}) {
    this.throwIfAborted()
    if (this.workingMemoryRuntime?.enabled) return this.workingMemoryRuntime.maybeCompact({ force, tools })
    // 压缩阈值不等于窗口上限：吃满才压会让压缩调用自己都装不下历史，长会话质量也早就塌了。
    const window = this.config.maxContextTokens ?? 100_000
    const ratio = Number(this.config.compactThresholdRatio) > 0 ? Number(this.config.compactThresholdRatio) : 0.5
    const threshold = force ? 0 : Math.floor(window * ratio)
    const postRatio = Number(this.config.postTurnCompactRatio) > 0 ? Number(this.config.postTurnCompactRatio) : 0.7
    // maxContextTokens 是完整请求预算，不只是聊天记录：system、运行时上下文和工具 schema 也占窗口。
    const toolList = tools ?? this.availableTools()
    const overhead =
      estimateTokens(this.system) +
      (this.contextMessage ? estimateTokens(this.contextMessage.content) : 0) +
      estimateTokens(JSON.stringify(toolList))
    const localMessages = messagesTokens(this.messages)
    const messageBudget = force ? 0 : Math.max(1, threshold - overhead)
    // 优先用服务端真实 input 做基线，只把“上次请求之后新增的消息”估算加回去。
    // 没有真实样本（首轮 / mock）才退回本地字符估算，避免中文、MCP schema 与图片把比例算漂。
    const realBase = this.lastInputTotal > 0
    const baseInput = realBase
      ? this.lastInputTotal
      : (this.prefillInputTotal > 0 ? this.prefillInputTotal + overhead : overhead)
    const baselineMessages = realBase ? this.lastInputMessageTokens : this.prefillInputTotal
    const usedInput = baseInput + Math.max(0, localMessages - baselineMessages)
    const postTurnPressure = this.lastInputTotal > 0 && this.lastInputTotal >= Math.floor(window * postRatio)
    // 采用点不能晚于正常压缩点：默认 0.5/0.7 时是 0.5，阈值设到 0.9 时是 0.7；
    // 预生成点比采用点早 5% 窗口，且不早于窗口的 65%（高阈值配置下就是 65%→70%）。
    const compactAt = Math.min(
      threshold || Math.floor(window * ratio),
      Math.floor(window * postRatio),
    )
    const specStart = Math.max(
      Math.floor(window * ratio * 0.65),
      compactAt - Math.floor(window * 0.05),
    )
    const shouldCompact = force || usedInput > threshold || postTurnPressure
    if (!force && (usedInput >= compactAt || postTurnPressure) && this.speculativeCompaction?.ready) {
      const adopted = await this.adoptSpeculativeCompaction({ usedInput, tools: toolList })
      if (adopted) {
        await this.applyCompaction(adopted, { usedInput, tools: toolList })
        return adopted
      }
    }
    if (!shouldCompact) {
      if (!force && usedInput >= specStart && !postTurnPressure) {
        const started = this.startSpeculativeCompaction({
          specStart,
          window,
          ratio,
          overhead,
          usedInput,
        })
        if (started) {
          return {
            compacted: false,
            before: localMessages,
            usedInput,
            speculative: 'started',
            messagesVersion: started.messagesVersion,
          }
        }
      }
      return { compacted: false, before: localMessages, usedInput }
    }
    // 已经撞线但预生成还没就绪 / 版本不符：丢弃候选，走正常压缩，保证这一轮一定收缩。
    if (this.speculativeCompaction) {
      const reason = this.speculativeCompaction.ready ? 'not_adopted' : 'pending_at_threshold'
      this.speculativeCompaction = null
      void this.logLedger('compaction_speculative_stale', { reason, usedInput })
    }
    // 真实 usage 已经超过窗口阈值，但本地估算还没到常规阈值时，至少要挤掉一条：
    // 否则“按真实 usage 校准”会退化成只记录、不行动（MCP schema / 图片 / 中文最容易出现这种漂移）。
    const overBudget = usedInput > threshold || postTurnPressure
    const compactThreshold = overBudget && messageBudget >= localMessages
      ? Math.max(1, localMessages - 1)
      : messageBudget
    const retentionBase = force || messageBudget <= 0 ? Math.max(1, Math.floor(window * ratio)) : messageBudget
    const result = await compactMessages({
      messages: this.messages,
      threshold: compactThreshold,
      userMessageBudget: Math.min(20_000, Math.max(1, Math.floor(retentionBase * 0.25))),
      summarize: (older, rendered, options) => this.summarizeOlder(older, rendered, options),
      decorate: summary => this.decorateSummary(summary),
    })
    if (result.compacted) {
      await this.applyCompaction(result, { usedInput, tools: toolList })
    }
    return result
  }

  // 压缩后的统一收尾：驱逐记录、重建包、真实输入基线归零、账本与 checkpoint 元数据。
  // 普通压缩与投机压缩共用这一条路径，避免两边对 messages / grant 的记账口径分叉。
  applyCompaction(result, { usedInput = 0, tools = null }: any = {}) {
    if (!result?.compacted) return result
    this.evictedMessages.push(...(result.evicted ?? []))
    this.messages = result.messages
    const rebuild = this.rebuildPackage()
    return rebuild.then(async message => {
      if (message) this.messages.push({ role: 'user', content: message })
      // 压缩后旧的服务端样本对应的是旧消息数组，必须归零；否则下一轮会把已删掉的历史再加一遍。
      this.prefillInputTotal = messagesTokens(this.messages)
      this.lastInputTotal = 0
      this.lastInputMessageTokens = this.prefillInputTotal
      const checkpoint = this.checkpointMeta(tools)
      this.print(
        `\n\x1b[2m[context ${result.speculative ? 'speculatively ' : ''}compacted: ~${result.before} → ~${result.after} tokens, ${result.summarized ?? result.removed} messages summarized, ${result.retainedUserMessages?.length ?? 0} user messages kept verbatim]\x1b[0m`,
      )
      await this.logLedger('compaction', {
        round: this.round,
        before: result.before,
        after: result.after,
        removed: result.removed,
        summarized: result.summarized ?? result.removed,
        retainedUserMessages: result.retainedUserMessages?.length ?? 0,
        usedInput,
        messages: this.messages.length,
        summaryChars: String(result.summary ?? '').length,
        rebuildChars: message?.length ?? 0,
        speculative: result.speculative === true,
        checkpoint,
        evicted: evictionRecord(result.evicted ?? []),
      })
      await this.session?.append({
        type: 'compact',
        before: result.before,
        after: result.after,
        retainedUserMessages: result.retainedUserMessages?.length ?? 0,
        messages: this.messages,
        ...checkpoint,
      })
      return result
    })
  }

  // 压缩后重建包：状态必须回到上下文近端。摘要里的分区在开头，模型接下来要动手时看不到；
  // 只靠 system 每轮重发救不回 git status、待办和改过的文件——它们不在 system 里。
  async rebuildPackage() {
    const parts = []
    const status = await gitStatusSnapshot(this.cwd)
    if (status.summary) parts.push(`工作区（git status）：\n${status.summary}`)
    if (status.degraded.length) {
      parts.push(`工作区快照降级（不能把空签名当成无变化）：\n${status.degraded.map(reason => `- ${reason}`).join('\n')}`)
      await this.logLedger('workspace_snapshot_degraded', { round: this.round, reasons: status.degraded })
    }
    const changed = [...this.artifactTrace.values()].slice(-20).map(entry => `- ${entry.target}`)
    if (changed.length > 0) parts.push(`本会话改过的文件：\n${changed.join('\n')}`)
    const goal = this.goalSection()
    if (goal) parts.push(goal)
    const recitation = renderRecitation(this.ctx.todos ?? [])
    if (recitation) parts.push(recitation)
    if (parts.length === 0) return ''
    this.goalRestatedAt = this.round
    return (
      '[harness] 上下文刚被压缩，以下是当前状态（宿主生成，权威）：\n\n' +
      `${parts.join('\n\n')}\n\n` +
      '继续之前先核对：这些状态与你记忆中的任务是否一致？如果不一致，以现状为准，并说明差异。'
    )
  }

  // 轮次只是保险丝：一轮可能是几十万 token 的工具输出，与消耗不成线性。三把尺子任一撞墙即收尾。
  // token / 墙钟先扣掉 wrapUpReserve：撞墙后还要发一次总结请求，不能把最后 10% 也烧在新工作上。
  // 返回 null 表示还有预算。费用未知（免费模型 / 没配单价）时 used 恒为 0，由 token 与墙钟兜底。
  budgetBreach(startedAt) {
    const ownTokens = Number(this.config?.turnTokenBudget) > 0 ? Number(this.config.turnTokenBudget) : 0
    const cost = Number(this.config?.turnCostBudget) > 0 ? Number(this.config.turnCostBudget) : 0
    const time = Number(this.config?.turnTimeBudgetMs) > 0 ? Number(this.config.turnTimeBudgetMs) : 0
    const reserve = normalizeReserve(this.config?.wrapUpReserve)
    const ledger = this.budgetLedger
    const rootLedger = this.budgetOwner && ledger?.limit > 0
    const tokens = rootLedger ? ledger.limit : ownTokens
    const usedTokens = rootLedger ? ledger.used : (this.turnUsage?.total ?? 0)
    const usedCost = this.turnCost?.total ?? 0
    const usedTime = Date.now() - startedAt
    // 子代理先看父树剩余：根已经快烧完时，child 不能再拿自己的额度开新链路。
    if (this.budgetShared && ledger?.limit > 0) {
      const treeLimit = usableBudget(ledger.limit, reserve)
      if (ledger.used >= treeLimit) {
        return {
          wall: 'tokens',
          limit: treeLimit,
          hardLimit: ledger.limit,
          reserve,
          used: ledger.used,
          unit: 'tokens',
          scope: 'tree',
        }
      }
    }
    if (tokens > 0) {
      const limit = usableBudget(tokens, reserve)
      if (usedTokens >= limit) {
        return {
          wall: 'tokens',
          limit,
          hardLimit: tokens,
          reserve,
          used: usedTokens,
          unit: 'tokens',
          ...(rootLedger ? { scope: 'tree' } : {}),
        }
      }
    }
    if (cost > 0 && usedCost >= cost) return { wall: 'cost', limit: cost, hardLimit: cost, reserve: 0, used: usedCost, unit: this.turnCost?.currency ?? '' }
    if (time > 0) {
      const limit = usableBudget(time, reserve)
      if (usedTime >= limit) return { wall: 'time', limit, hardLimit: time, reserve, used: usedTime, unit: 'ms' }
    }
    return null
  }

  // 80% / 95% 各提醒一次：先把“该收敛”说在撞墙之前，而不是撞墙后才让模型收尾。
  // 只对 token 与墙钟生效；费用是真实扣款，不做 reserve，也不在费用维度刷提醒。
  async maybeBudgetReminder(startedAt) {
    const reserve = normalizeReserve(this.config?.wrapUpReserve)
    const ledger = this.budgetLedger
    const rootLedger = this.budgetOwner && ledger?.limit > 0
    const tokenLimit = rootLedger
      ? ledger.limit
      : (Number(this.config?.turnTokenBudget) > 0 ? Number(this.config.turnTokenBudget) : 0)
    const tokenUsed = rootLedger ? ledger.used : (this.turnUsage?.total ?? 0)
    const timeLimit = Number(this.config?.turnTimeBudgetMs) > 0 ? Number(this.config.turnTimeBudgetMs) : 0
    const notices = []
    if (tokenLimit > 0) {
      const pressure = budgetPressure({
        used: tokenUsed,
        limit: tokenLimit,
        reserve,
        sent: [...this.budgetReminders].filter(key => key.startsWith('tokens:')).map(key => Number(key.split(':')[1])),
      })
      if (pressure) notices.push({ wall: 'tokens', unit: 'tokens', ...pressure })
    }
    if (timeLimit > 0) {
      const pressure = budgetPressure({
        used: Date.now() - startedAt,
        limit: timeLimit,
        reserve,
        sent: [...this.budgetReminders].filter(key => key.startsWith('time:')).map(key => Number(key.split(':')[1])),
      })
      if (pressure) notices.push({ wall: 'time', unit: 'ms', ...pressure })
    }
    if (notices.length === 0) return null
    for (const notice of notices) this.budgetReminders.add(`${notice.wall}:${notice.level}`)
    const content = notices.map(notice => budgetWarningText(notice)).join('\n')
    const reminder = { role: 'user', content }
    this.messages.push(reminder)
    await this.session?.appendMessage(reminder)
    await this.logLedger('budget_warning', {
      round: this.round,
      warnings: notices.map(notice => ({
        wall: notice.wall,
        level: notice.level,
        used: notice.used,
        limit: notice.limit,
        hardLimit: notice.hardLimit,
        reserve: notice.reserve,
      })),
    })
    this.print(`\n\x1b[33m[budget warning] ${notices.map(notice => `${notice.wall} ${notice.level}%`).join(' · ')}\x1b[0m`)
    return notices
  }

  // 撞墙不掐死：把已用额度与剩余待办摆给模型，只留记账工具让它落状态，然后强制收尾。
  // 收尾这一轮本身也要花预算，所以实际消耗会略超上限——这是有意的取舍：宁可多一次请求，
  // 也不要让长任务在没有任何交接说明的情况下被硬停。
  async wrapUp(breach) {
    this.throwIfAborted()
    const open = (this.ctx.todos ?? []).filter(todo => todo?.status !== 'completed')
    const unit = breach.unit ? ` ${breach.unit}` : ''
    const reserve = Number(breach.reserve) > 0 ? `，已为收尾预留 ${Math.round(Number(breach.reserve) * 100)}%` : ''
    const hard = Number(breach.hardLimit) > 0 && Number(breach.hardLimit) !== Number(breach.limit)
      ? `（硬上限 ${breach.hardLimit}${unit}${reserve}）`
      : ''
    const instruction = {
      role: 'user',
      content: [
        `[harness] 本轮预算已用尽：${breach.wall} 已用 ${breach.used} / 可用上限 ${breach.limit}${unit}${hard}。`,
        '不要再开始新的工作，也不要再调用读写、命令或子代理工具。',
        open.length > 0 ? `当前还有 ${open.length} 项待办未完成。` : '当前没有登记的未完成待办。',
        `现在只做两件事：一、用 ${[...WRAP_UP_TOOLS].join(' / ')} 把剩余步骤与已知问题记进待办；二、输出收尾总结——已完成什么、验证到什么程度、哪些还没做、下一步该从哪里接手。`,
      ].join('\n'),
    }
    this.messages.push(instruction)
    await this.session?.appendMessage(instruction)

    const pairTools = async toolUses => {
      if (toolUses.length === 0) {
        // 没有 tool_use 就没有配对窗口：清标志并落掉攒着的回注，队列不能卡在这里。
        this.awaitingToolResults = false
        await this.flushBackgroundNotes()
        return
      }
      const results = []
      for (const use of toolUses) {
        results.push(
          WRAP_UP_TOOLS.has(use.name)
            ? await this.runTool(use)
            : {
                type: 'tool_result',
                tool_use_id: use.id,
                is_error: true,
                content: `[harness] 收尾轮只允许 ${[...WRAP_UP_TOOLS].join(' / ')}；${use.name} 已被拒绝。`,
              },
        )
      }
      const toolResultMessage = { role: 'user', content: results }
      this.messages.push(toolResultMessage)
      await this.session?.appendMessage(toolResultMessage)
      this.awaitingToolResults = false
      await this.flushBackgroundNotes()
    }

    const request = async (tools, attempt) => {
      const requestStarted = Date.now()
      try {
        const response = await createBoundedStream(this.client, {
          system: this.system,
          messages: this.requestMessages(),
          tools,
        }, this.signal, WRAP_UP_REQUEST_TIMEOUT_MS, () => new Error(`预算收尾请求超过 ${WRAP_UP_REQUEST_TIMEOUT_MS}ms`))
        this.throwIfAborted()
        // 与主循环同规则：tool_use 配对未闭合前，后台回注先排队（见 injectBackgroundNote）。
        this.awaitingToolResults = (response.content ?? []).some(block => block.type === 'tool_use')
        // 收尾总结同样是模型的最终输出：与主循环一样先过输出护栏再打印、落盘并记 policy_verdict。
        const guarded = applyOutputPolicy(this.cwd, response.content, this.toolSecretValues)
        if (guarded.hits.length) await this.logLedger('policy_verdict', { stage: 'output', round: this.round, action: guarded.action, hits: guarded.hits })
        const content = guarded.changed ? guarded.content : response.content
        const assistantMessage = { role: 'assistant', content }
        this.messages.push(assistantMessage)
        await this.session?.appendMessage(assistantMessage)
        const said = content
          .filter(block => block.type === 'text' && block.text?.trim())
          .map(block => block.text.trim())
          .join('\n')
        if (said) this.print(`\n${said}`)
        const usage = normalizeUsage(response.usage ?? {}, { inputIncludesCache: this.config?.usageInputIncludesCache, baseUrl: this.config?.baseUrl })
        const cost = estimateCost(usage, resolvePricing(this.config ?? {}, this.config?.model ?? '', process.env))
        const durationMs = Date.now() - requestStarted
        this.mainUsage = addUsage(this.mainUsage, usage)
        this.mainCost = addCost(this.mainCost, cost)
        this.mainMs += durationMs; accountModelResponse(this, response, { role: 'main', dedicated: false, usage, cost, log: false })
        this.turnUsage = addUsage(this.turnUsage, usage)
        chargeBudgetLedger(this.budgetLedger, usage?.total ?? 0)
        this.turnCost = addCost(this.turnCost, cost)
        this.turnMs += durationMs
        await this.logLedger('budget_wrap_up', {
          round: this.round,
          attempt,
          wall: breach.wall,
          limit: breach.limit,
          used: breach.used,
          openTodos: open.length,
          said: preview(said, 800),
          usage,
          cost,
          durationMs,
        })
        return { said, toolUses: (response.content ?? []).filter(block => block.type === 'tool_use') }
      } catch (error) {
        if (this.signal.aborted || error?.name === 'AbortError') throw error
        await this.logLedger('budget_wrap_up_error', {
          round: this.round,
          attempt,
          wall: breach.wall,
          error: preview(error?.message ?? String(error), 600),
          durationMs: Date.now() - requestStarted,
        })
        return { said: '', toolUses: [] }
      }
    }

    // 常见的真实路径是模型先调用 TodoWrite、没有同时输出文本。第一次响应后如果还没有总结，
    // 必须再给一次无工具请求；仍失败则由宿主根据已知事实兜底，绝不停在 tool_result 上。
    let { said, toolUses } = await request(this.availableTools().filter(tool => WRAP_UP_TOOLS.has(tool.name)), 1)
    await pairTools(toolUses)
    if (!said) {
      ;({ said, toolUses } = await request([], 2))
      await pairTools(toolUses)
    }
    if (!said) {
      said = [
        `[harness] 本轮因 ${breach.wall} 预算停止，模型未能生成收尾总结，以下为宿主兜底交接。`,
        open.length > 0
          ? `当前还有 ${open.length} 项未完成待办：${open.map(todo => todo.content).join('；')}。`
          : '当前没有登记的未完成待办；请根据会话记录核对已完成工作与验证状态。',
        '下一步：读取本会话待办和账本，从最后一个已验证状态继续；不要凭模型自述认定任务已完成。',
      ].join('\n')
      const assistantMessage = { role: 'assistant', content: [{ type: 'text', text: said }] }
      this.messages.push(assistantMessage)
      await this.session?.appendMessage(assistantMessage)
      this.print(`\n${said}`)
      await this.logLedger('budget_wrap_up', {
        round: this.round,
        attempt: 'fallback',
        wall: breach.wall,
        limit: breach.limit,
        used: breach.used,
        openTodos: open.length,
        said: preview(said, 800),
        usage: normalizeUsage({}),
        cost: null,
        durationMs: 0,
      })
    }
  }

  async runTool(toolUse) {
    const { name, id } = toolUse; let input = toolUse.input
    let result
    // 失败归因：账本只记"失败了"没法沉淀经验，这里记清是被谁挡住的。
    let blockedBy = null
    let bashExitCode = null
    let compressibleResult = true
    let secretRedacted = false
    let hasStructuredContent = false
    let structuredContent: any
    let precheckDoneInAgent = false
    const startedAt = Date.now()
    let execStartedAt = 0
    let execFinishedAt = 0
    let approvalWaitMs = 0
    let hookDurationMs = 0
    // 四段计时互不重叠：ask 只包权限提问、hook 只包钩子（钩子/守卫内部不会回调 requestPermission）。
    const timeAsk = async (fn: () => Promise<any>) => {
      const start = Date.now()
      try { return await fn() } finally { approvalWaitMs += Date.now() - start }
    }
    const timeHook = async (fn: () => Promise<any>) => {
      const start = Date.now()
      try { return await fn() } finally { hookDurationMs += Date.now() - start }
    }
    const round = this.round
    this.print(`\n\x1b[36m· ${name}${summarizeInput(name, input)}\x1b[0m`)
    await this.logLedger('tool_call', {
      round,
      id,
      name,
      input: input ?? {},
      reason: preview(this.currentReason, 500),
    })
    try {
      this.events?.onToolStart?.(name, input ?? {}, id)
      this.throwIfAborted()
      if (toolUse.input_error) {
        blockedBy = 'input_error'
        result = {
          type: 'tool_result',
          tool_use_id: id,
          content: toolUse.input_error,
          is_error: true,
        }
        return result
      }
      if ((this.allowedTools && !this.allowedTools.has(name)) || (name === 'Advisor' && (!this.advisorEnabled || this.role === 'router'))) {
        blockedBy = 'not_allowed'
        result = {
          type: 'tool_result',
          tool_use_id: id,
          content: this.blockedToolMessage(name),
          is_error: true,
        }
        return result
      }
      if (this.config.toolSchemaPrecheck !== false || this.config.inputCoercion !== false) {
        if (!this.toolAvailable(name)) {
          blockedBy = 'error'
          result = { type: 'tool_result', tool_use_id: id, content: `Error: ${this.missingToolMessage(name)}`, is_error: true }
          return result
        }
        const preTool = this.toolByName(name)
        const prepared = prepareToolInput(preTool, input ?? {}, { coerce: this.config.inputCoercion !== false })
        input = prepared.input
        precheckDoneInAgent = true
        if (this.config.toolSchemaPrecheck !== false && !prepared.ok) {
          if (resolveSchemaMode(preTool, this.config) === 'warn') {
            await this.logLedger('schema_precheck_warn', {
              round: this.round,
              name,
              mode: 'warn',
              totalErrors: prepared.totalErrors,
              fields: prepared.errors.map(err => err.field),
            })
          } else {
            blockedBy = 'input_error'
            result = { type: 'tool_result', tool_use_id: id, content: prepared.message, is_error: true }
            return result
          }
        }
      }
      if (this.resumeCheckPending && this.toolByName(name)?.readOnly !== true) {
        blockedBy = 'resume_restate'
        result = {
          type: 'tool_result',
          tool_use_id: id,
          content: '[harness] 续跑复述校验尚未完成：当前阶段只允许只读工具。请先核对并复述目标、已完成工作、剩余事项和下一步，再继续执行。',
          is_error: true,
        }
        return result
      }
      // 文件边界放在 authorize 之前：bypassPermissions 或无人值守授权都不能越过 workspaceRoot / readRoots。
      const boundaryError = await workspaceBoundaryError({
        name,
        input: input ?? {},
        cwd: this.ctx.cwd,
          boundary: this.workspaceBoundary, subDirs: this.ctx.subDirs,
        toolReadOnly: this.toolByName(name)?.readOnly === true,
        // 只并入当前生效技能的目录（与 Skill 工具实际读取的 Map 同源）：技能禁用后下一次调用立即收回。
        skillRoots: skillBaseDirs(this.runtime?.extensions?.skills ?? this.runtime?.skills),
      }).catch(error => error.message)
      if (boundaryError) {
        blockedBy = 'workspace_boundary'
        result = { type: 'tool_result', tool_use_id: id, content: boundaryError, is_error: true }
        return result
      }

      // 助理工具轮次预算在这里拒调查类调用（派发/待办/记忆/提问照常）；sandbox.mode=require 无隔离或执行后端不可用时也先拒 Bash，不先问人也不降级。拒绝也要给配对结果并说清"现在该派发"。
      const preflight = name === 'Bash' ? bashPreflight(this.config, this.sandbox, this.execution) : null
      const budgetRefusal = preflight?.reason || this.toolBudget?.refuse?.(name, input)
      if (budgetRefusal) {
        blockedBy = preflight ? preflight.blockedBy : 'round_budget'
        result = { type: 'tool_result', tool_use_id: id, content: budgetRefusal, is_error: true }
        return result
      }

      // 同一调用在本轮已经失败够多次：再放行只会让模型在"改个参数再试一次"里空转。
      const key = toolFailureKey(name, input)
      const failures = this.turnFailures.get(key) ?? 0
      if (failures >= MAX_SAME_TOOL_FAILURES) {
        blockedBy = 'repeated_failure'
        result = {
          type: 'tool_result',
          tool_use_id: id,
          content:
            `[harness] ${name}${summarizeInput(name, input)} 在本轮已经失败 ${failures} 次，宿主不再放行同参数重试。` +
            '先弄清失败原因再换一条路（换工具、换参数、查环境），或者把失败原因写进结论交给用户。',
          is_error: true,
        }
        return result
      }

      if (this.ctx.deadline && Date.now() >= this.ctx.deadline) {
        blockedBy = 'time_budget'
        result = { type: 'tool_result', tool_use_id: id, content: '[harness] 本轮墙钟预算已用尽，不再启动新的工具；请进入预算收尾。', is_error: true }
        return result
      }

      // pre_tool 策略阶段：接在 tool-pipeline 最前、authorize 问人之前做确定性 allow/ask/deny。
      // 与内置安全守卫同级优先：不受 permissionMode 影响，bypassPermissions 也照样拦。
      const prePolicy = evaluatePreToolPolicy(this.cwd, {
        toolName: name,
        input: input ?? {},
        workspace: this.ctx.cwd,
        secrets: this.toolSecretValues,
      })
      if (prePolicy.hits.length) {
        await this.logLedger('policy_verdict', {
          round: this.round,
          id,
          tool: name,
          stage: 'pre_tool',
          action: prePolicy.action,
          hits: prePolicy.hits,
        })
      }
      if (prePolicy.action === 'deny') {
        blockedBy = 'pre_tool_policy'
        const first = prePolicy.hits.find(hit => hit.action === 'deny')
        result = {
          type: 'tool_result',
          tool_use_id: id,
          content: `Blocked by policy (pre_tool rule ${first?.id ?? 'unknown'}): ${first?.reason ?? '策略拒绝该工具调用'}`,
          is_error: true,
        }
        return result
      }

      // 内置安全守卫先于外部钩子，且不受权限模式影响：危险命令没有"放行开关"。
      // deny 是终态——这里直接结束调用；下面 authorize 仍然收到同一条守卫结论，
      // 即使将来有人把这段提前返回挪走，"deny 不被高权限模式覆盖"也不会失效。
      const guard: any = await timeHook(() => runBuiltinHooks(
        'PreToolUse',
        { event: 'PreToolUse', tool_name: name, tool_input: input ?? {}, cwd: this.cwd },
        { cwd: this.cwd, config: this.config },
      ))
      this.throwIfAborted()
      // 守卫命中要能事后查：只记在 tool_result 文本里，`geini why` 看不出"是谁拦的、命中了哪条规则"。
      // 这里只记判定，不记人的回答——拒绝/放行的结果已经落在 tool_result 与 turn_end 里。
      if (guard.blocked || guard.ask) {
        await this.logLedger('guard_verdict', {
          round: this.round,
          id,
          name,
          action: guard.blocked ? 'deny' : 'ask',
          reason: guard.blocked ? guard.reason : guard.askReason,
          command: name === 'Bash' ? preview(String(input?.command ?? ''), 200) : null,
        })
      }
      if (guard.blocked) {
        blockedBy = 'guard'
        result = { type: 'tool_result', tool_use_id: id, content: `Blocked by built-in guard: ${guard.reason}`, is_error: true }
        return result
      }

      const pre: any = await timeHook(() => this.fireHooks('PreToolUse', {
        event: 'PreToolUse',
        tool_name: name,
        tool_input: input ?? {},
        cwd: this.cwd,
        session_id: this.session?.id,
      }))
      this.throwIfAborted()
      if (pre.blocked) {
        blockedBy = 'hook'
        result = {
          type: 'tool_result',
          tool_use_id: id,
          content: `Blocked by hook: ${pre.reason}`,
          is_error: true,
        }
        return result
      }

      // sandbox.network=ask：命令看起来要联网时，把"放不放它出网"交给人；放行后这一条带网执行。
      // Docker 后端即使本地没有 bwrap/seatbelt（如 Windows），同样能用 --network none 落实 ask 断网语义。
      const dockerActive = this.execution?.backend === 'docker' && this.execution?.available === true && this.execution?.invalid !== true
      const networkAskActive = this.sandbox?.mode !== 'off' && this.sandbox?.network === 'ask'
        && (this.sandbox?.available === true || (dockerActive && resolveContainerNetwork(this.execution, this.sandbox) === 'ask'))
      const networkWanted = networkAskActive && name === 'Bash' ? matchNetworkCommand(input?.command) : null
      // pre-execute 的最终决定：策略、守卫、钩子、网络需求取最严。deny 已在上面先行返回，
      // 这里通常只剩 ask；用同一个函数表达优先级，避免又写一遍 || 的隐含顺序。
      const policyAsk = prePolicy.action === 'ask' ? prePolicy.hits.find(hit => hit.action === 'ask') : null
      const preDecision = mergePreDecisions({
        policy: policyAsk ? { ask: true, askReason: `护栏策略 pre_tool 规则 ${policyAsk.id}：${policyAsk.reason}` } : null,
        guard,
        hook: pre,
        network: networkWanted,
      })
      const needsAsk = preDecision.action === 'ask'
      const askReason = preDecision.reason
      let hookApproved = false
      if (needsAsk) {
        const answer = await timeAsk(() => this.requestPermission({
          toolName: name,
          input,
          question: `${askReason} [y/N/a=always]`,
        }))
        this.throwIfAborted()
        const normalized = String(answer ?? '').trim().toLowerCase()
        if (!['y', 'yes', 'a', 'always'].includes(normalized)) {
          // 归属要分清：网络放行被拒不是钩子拦的，事后要能从 blockedBy 看出是哪一类。
          blockedBy = preDecision.source === 'network' ? 'network' : preDecision.source === 'policy' ? 'pre_tool_policy' : 'hook_ask'
          result = {
            type: 'tool_result',
            tool_use_id: id,
            content: preDecision.source === 'network'
              ? `Permission denied: ${askReason}`
              : preDecision.source === 'policy'
                ? `Permission denied by policy: ${askReason}`
                : `Permission denied by hook: ${askReason}`,
            is_error: true,
          }
          return result
        }
        hookApproved = true
      }

      try {
        const verdict = await authorize({
          toolName: name,
          input,
          mode: this.mode,
          registry: this.registry,
          guard: guard.blocked ? { action: 'deny', reason: guard.reason } : undefined,
          ask: args => (hookApproved ? Promise.resolve('y') : timeAsk(() => this.requestPermission(args))),
        })
        this.throwIfAborted()
        if (verdict !== true && (verdict as any)?.remember !== true) {
          blockedBy = 'permission'
          result = { type: 'tool_result', tool_use_id: id, content: 'Permission denied by user.', is_error: true }
          return result
        }
      } catch (error) {
        if (error instanceof PermissionError) {
          // 归属由判定处给出：守卫拒绝不能被记成"计划模式拦下"，否则事后查不出是谁拦的。
          blockedBy = error.blockedBy ?? 'plan'
          result = { type: 'tool_result', tool_use_id: id, content: error.message, is_error: true }
          return result
        }
        throw error
      }

      try {
        if (!this.toolAvailable(name)) throw new Error(this.missingToolMessage(name))
        this.startedToolIds.add(id)
        try {
          // 真正跨过授权准备执行前先落 tool_started（不是被权限/守卫拒绝的 tool_call），
          // 恢复时据此区分“从未启动可安全重试”与“已启动但副作用不确定”。
          await this.session?.append({ type: 'tool_started', id, name })
        } catch (error) {
          this.print(`\n\x1b[33m[tool_started 落盘失败：${error.message}]\x1b[0m`)
        }
        execStartedAt = Date.now()
        let output: any
        try {
          // 联网放行只对这一次调用生效：换一份 ctx，别把 host 网络永久写到 agent 上（docker 与本地沙箱同步放开这一条）。
          // rawToolEnvelope 仅影响本次内部返回载体；skipPrecheckAlreadyDone 避免重复预检与重复 warn 审计。
          const baseToolCtx = networkWanted
            ? { ...this.ctx, sandbox: { ...this.ctx.sandbox, network: 'host' }, execution: { ...this.ctx.execution, network: 'host' } }
            : this.ctx
          // 不能用 {...this.ctx} 副本：TodoWrite 等工具原地写 ctx.todos 必须落回真实宿主上下文。
          // 代理只覆盖本次执行的内部标记，其它读取与全部写入都直达真实 this.ctx。
          output = await executeTool(name, input, withToolContextFlags(baseToolCtx, {
            rawToolEnvelope: true,
            skipPrecheckAlreadyDone: precheckDoneInAgent,
          }))
        } finally {
          execFinishedAt = Date.now()
        }
        if (name === 'Bash' && typeof output === 'string') bashExitCode = lastExitCode(output)
        await this.contextRefresh
        // Extensions 工具可能在本轮中间开启技能/MCP：下一轮工具调用前必须同步状态提示。
        await this.syncSystem()
        this.throwIfAborted()
        if (isToolResultEnvelope(output)) {
          structuredContent = output.structuredContent
          hasStructuredContent = structuredContent !== undefined
          result = { type: 'tool_result', tool_use_id: id, content: output.content }
          if (output.isError === true) result.is_error = true
        } else {
          result = { type: 'tool_result', tool_use_id: id, content: output }
        }
        if (isMediaToolResult(output)) {
          compressibleResult = false
          result.content = output.text
          // 和 send(..., { media }) 用同一种块：prepareMediaPayload 会在发请求前转成 base64 媒体块。
          result.media = output.media.map(item => ({
            type: 'media',
            path: item.path,
            name: item.name,
            mediaType: item.mediaType,
          }))
        } else if (isBackgroundToolResult(output)) {
          compressibleResult = false
          // 进程/子代理已经在后台跑着：登记在工具执行时已完成，本轮只拿到一行"别轮询"的说明。
          result.content = output.text
        } else if (typeof result.content === 'string') {
          const archived = this.workingMemoryRuntime?.enabled ? null : await this.archiveToolResult(name, result.content)
          if (archived) result.content = archived
        }
      } catch (error) {
        blockedBy = 'error'
        result = {
          type: 'tool_result',
          tool_use_id: id,
          content: `Error: ${error.message}`,
          is_error: true,
        }
      }

      // Bash 非零退出通过末尾 [exit code: N] 表达，必须转成 is_error：否则失败的 npm test
      // 会被完成闸门当成验证通过、也不会触发同参数失败拦截。脱敏与外部边界在进钩子、进上下文前统一做，
      // 保证“模型看到的”与“会话/账本记录的”是同一份脱敏后文本（不破坏模型可见⟺已记录）。
      if (bashExitCode !== null && bashExitCode !== 0) result.is_error = true
      if (result && typeof result.content === 'string') {
        const cleaned = sanitizeToolResult(name, result.content, this.refreshToolSecrets())
        const guarded = applyToolPolicy(this.cwd, name, cleaned.content, { secrets: this.toolSecretValues })
        result.content = guarded.content
        if (guarded.hits.length) await this.logLedger('policy_verdict', { stage: 'external', tool: name, action: guarded.action, hits: guarded.hits })
        secretRedacted = secretRedacted || cleaned.redacted || guarded.hits.some(hit => hit.action === 'redact')
      }

      if (!this.signal.aborted) {
        const post: any = await timeHook(() => this.fireHooks('PostToolUse', {
          event: 'PostToolUse',
          tool_name: name,
          tool_input: input ?? {},
          tool_output: String(result.content ?? '').slice(0, 4000),
          tool_is_error: Boolean(result.is_error),
          cwd: this.cwd,
        }))
        // post-execute 决定"结果长什么样"：钩子可以替换内容或阻断。改动落在 result 上，
        // 账本记的就是模型看到的那一份，不会出现"日志与事实两份"。
        result = applyPostDecision(result, {
          blocked: post.blocked,
          reason: post.reason,
          replace: post.replaceOutput,
        })
        if (bashExitCode !== null && bashExitCode !== 0) result.is_error = true
        // 钩子可能改写/替换输出（含把外部内容塞回来），返回前再脱敏、再包边界一次。
        if (result && typeof result.content === 'string') {
          const cleaned = sanitizeToolResult(name, result.content, this.refreshToolSecrets())
          // 钩子用 replaceOutput 换进来的新文本从未经过 external policy：替换生效后补一次策略检查。
          const postGuarded = typeof post.replaceOutput === 'string' && !post.blocked ? applyToolPolicy(this.cwd, name, cleaned.content, { secrets: this.toolSecretValues }) : null
          result.content = postGuarded ? postGuarded.content : cleaned.content
          secretRedacted = secretRedacted || cleaned.redacted || Boolean(postGuarded?.hits.some(hit => hit.action === 'redact'))
          if (postGuarded?.hits.length) await this.logLedger('policy_verdict', { stage: 'external', tool: name, action: postGuarded.action, hits: postGuarded.hits })
        }
      }
      // OutputFetch 自身已按页预算切好片段，再过通用网关会把一页拦腰截断；媒体/后台结果也不压。
      if (this.workingMemoryRuntime?.enabled && compressibleResult && name !== 'OutputFetch' && result && typeof result.content === 'string' && !result.media) {
        result.content = await this.workingMemoryRuntime.compressToolResult(result.content, { name, round })
      }
      return result
    } catch (error) {
      blockedBy = this.signal.aborted || error?.name === 'AbortError' ? 'aborted' : 'error'
      result = {
        type: 'tool_result',
        tool_use_id: id,
        content: this.signal.aborted ? '执行中断' : `Error: ${error.message}`,
        is_error: true,
      }
      if (this.signal.aborted || error?.name === 'AbortError') return result
      throw error
    } finally {
      if (result?.is_error && this.config.lessonsOnline === true && (!blockedBy || blockedBy === 'error'))
        result.content = `${String(result.content ?? '')}${await onlineRepairFeedback(this.ctx.cwd, { tool: name, error: result.content })}`
      const content = result ? String(result.content ?? '') : ''
      const ok = result ? !result.is_error : false
      updateTurnFailures(this.turnFailures, { name, input, ok, blockedBy })
      this.noteToolOutcome({ name, input, ok, blockedBy, round })
      if (name === 'TodoWrite' && ok) await saveTodos(this.todosFile, this.ctx.todos ?? [])
      const finishedAt = Date.now()
      const pureExecMs = execStartedAt > 0 ? Math.max(0, (execFinishedAt || finishedAt) - execStartedAt) : 0
      const ledgerStructured = hasStructuredContent && ok
        ? sanitizeStructuredContent(structuredContent, this.toolSecretValues)
        : undefined
      if (ledgerStructured !== undefined && id) {
        this.structuredToolResults.set(id, { name, structuredContent: ledgerStructured })
        while (this.structuredToolResults.size > 64) {
          this.structuredToolResults.delete(this.structuredToolResults.keys().next().value)
        }
      }
      await this.logLedger('tool_result', {
        round,
        id,
        name,
        ok,
        blockedBy,
        bytes: Buffer.byteLength(content, 'utf8'),
        // durationMs/approvalMs 保持向后兼容；细分字段拆出纯执行、权限等待、钩子与整段墙钟。
        durationMs: execStartedAt > 0 ? finishedAt - execStartedAt : finishedAt - startedAt,
        approvalMs: approvalWaitMs,
        wallDurationMs: Math.max(0, finishedAt - startedAt),
        execDurationMs: pureExecMs,
        approvalWaitMs: Math.max(0, approvalWaitMs),
        hookDurationMs: Math.max(0, hookDurationMs),
        ...(ledgerStructured !== undefined ? { structuredContent: ledgerStructured } : {}),
        preview: preview(content, 300),
        error: result?.is_error ? preview(content, 600) : null,
        ...(secretRedacted ? { secretRedacted: true } : {}),
      })
      if (this.workingMemoryRuntime?.enabled) {
        await this.workingMemoryRuntime.onToolResult({ name, input, ok, content, round, exitCode: bashExitCode })
      }
      this.events?.onToolEnd?.(id, result, ledgerStructured !== undefined ? { structuredContent: ledgerStructured } : undefined)
    }
  }

  // 宿主环境在运行期可能被配置更新写入新的密钥（切模型、改 key）；每次取工具结果前重新采集，
  // 不依赖构造时的一次性快照。只取变量名像凭据且不含空白的值，避免误抹普通环境变量。
  refreshToolSecrets() {
    this.toolSecretValues = collectEnvSecretValues(process.env)
    return this.toolSecretValues
  }

  // 超大工具结果：全文落会话产物目录，上下文只留头部 + 指针。工具层的截断是"直接丢"，
  // 这里补的是"丢了还能按路径捞回来"，否则模型只能重新跑一遍同样的命令。
  async archiveToolResult(name, content) {
    if (PAGED_TOOL_NAMES.has(name)) return null
    if (typeof content !== 'string' || content.length <= TOOL_RESULT_ARCHIVE_CHARS) return null
    if (!this.artifactsDir) return null
    let file = null
    try {
      file = await saveSessionArtifact(this.artifactsDir, content, { prefix: `tool-${name}` })
    } catch {
      // 落盘失败保持原样：输出仍在上下文里，不能因为归档失败让工具调用报错。
    }
    if (!file) return null
    const head = content.slice(0, TOOL_RESULT_HEAD_CHARS)
    await this.logLedger('tool_result_archived', { name, chars: content.length, path: file })
    return `${head}\n\n[... ${content.length - head.length} chars archived to ${file}; read that file if you need the rest ...]`
  }

  // 后台任务（超时 Bash / 异步子代理）：立即记一笔账；结束时把结果落盘、回注成一条隐藏消息。
  // 回注而不是让模型轮询——轮询会白白烧掉轮次和 token，还常常读不到最新结果。
  startBackgroundJob({ command, label, kind = 'bash', startedAt = Date.now(), completion, cancel = null, meta = null }: any = {}) {
    if (!completion || typeof completion.then !== 'function') return null
    if (this.backgroundJobs.size >= MAX_BACKGROUND_JOBS) return null
    this.backgroundSeq += 1
    const id = `bg-${this.backgroundSeq}`
    const textLabel = String(label ?? command ?? id)
    const job = { id, kind, command, label: textLabel, startedAt, completion, cancel, meta: meta ?? null }
    this.backgroundJobs.set(id, job)
    void this.logLedger('background_start', {
      id,
      kind,
      command: preview(command ?? textLabel, 200),
      ...(meta?.runId ? { runId: meta.runId } : {}),
    })
    completion
      .then(
        async outcome => {
          this.backgroundJobs.delete(id)
          const output = String(outcome?.output ?? '')
          const isTask = kind === 'task' || outcome?.kind === 'task'
          const taskLabel = outcome?.label ?? textLabel
          if (isTask) {
            const ok = outcome?.ok !== false && (outcome?.code ?? 0) === 0
            const endReason = outcome?.endReason ?? (ok ? 'completed' : 'failed')
            const error = String(outcome?.error ?? '')
            this.rememberBackgroundResult(id, {
              kind: 'task',
              label: taskLabel,
              ok,
              endReason,
              code: ok ? 0 : 1,
              durationMs: outcome?.durationMs ?? null,
              output,
              error,
              runId: meta?.runId ?? null,
              at: Date.now(),
            })
            let file = null
            try {
              if (output) file = await saveSessionArtifact(this.artifactsDir, output, { prefix: `background-${id}` })
            } catch {
              // 归档失败只影响事后回看，不影响回注本身。
            }
            const stored = this.backgroundFinished.get(id)
            if (stored) stored.file = file
            const tail = output.length > 4_000 ? output.slice(-4_000) : output
            const lines = [
              `[background ${id}] 后台子代理 "${taskLabel}" ${ok ? '已完成' : `未完成（${endReason}）`}${error && !ok ? `：${preview(error, 300)}` : ''}，耗时 ${Math.round((outcome?.durationMs ?? 0) / 1000)}s${meta?.runId ? `，run_id ${meta.runId}` : ''}。`,
              file ? `完整输出：${file}` : '',
              '结果：',
              tail || '(no output)',
              '不要轮询：这条消息是宿主在后台子代理结束时自动注入的；需要继续追问用 Task append=true，查看状态用 TaskManage。',
            ].filter(Boolean)
            await this.injectBackgroundNote({
              role: 'user',
              content: lines.join('\n'),
              meta: { kind: 'background', id, runId: meta?.runId ?? null, subagent: taskLabel },
            })
            await this.logLedger('background_done', {
              id,
              kind: 'task',
              runId: meta?.runId ?? null,
              ok,
              endReason,
              code: ok ? 0 : 1,
              durationMs: outcome?.durationMs ?? null,
              path: file,
            })
            this.print(`\n${ok ? '\x1b[2m' : '\x1b[33m'}[background ${id} subagent "${taskLabel}" ${ok ? 'finished' : `unfinished: ${endReason}`}]\x1b[0m`)
            this.events?.onBackgroundDone?.({ id, kind: 'task', code: ok ? 0 : 1, ok, endReason, file, runId: meta?.runId ?? null })
            return
          }
          this.rememberBackgroundResult(id, {
            code: outcome?.code ?? null,
            durationMs: outcome?.durationMs ?? null,
            output,
            at: Date.now(),
          })
          let file = null
          try {
            file = await saveSessionArtifact(this.artifactsDir, output, { prefix: `background-${id}` })
          } catch {
            // 归档失败只影响事后回看，不影响回注本身。
          }
          const stored = this.backgroundFinished.get(id)
          if (stored) stored.file = file
          const lines = [
            `[background ${id}] 后台命令已结束：exit code ${outcome?.code ?? '?'}，耗时 ${Math.round((outcome?.durationMs ?? 0) / 1000)}s。`,
            `命令：${preview(command, 200)}`,
            file ? `完整输出：${file}` : '',
            '最后 1500 字：',
            output.length > 1_500 ? output.slice(-1_500) : (output || '(no output)'),
            '不要轮询：这条消息是宿主在它结束时自动注入的；需要更多细节就按上面的路径读文件。',
          ].filter(Boolean)
          const message = { role: 'user', content: lines.join('\n'), meta: { kind: 'background', id } }
          await this.injectBackgroundNote(message)
          await this.logLedger('background_done', {
            id,
            code: outcome?.code ?? null,
            durationMs: outcome?.durationMs ?? null,
            path: file,
          })
          this.print(`\n\x1b[2m[background ${id} finished: exit ${outcome?.code ?? '?'}]\x1b[0m`)
          this.events?.onBackgroundDone?.({ id, code: outcome?.code ?? null, file })
        },
        async error => {
          this.backgroundJobs.delete(id)
          const message = String(error?.message ?? error ?? '未知错误')
          if (kind === 'task') {
            this.rememberBackgroundResult(id, {
              kind: 'task',
              label: textLabel,
              ok: false,
              endReason: 'error',
              code: null,
              durationMs: null,
              output: '',
              error: message,
              runId: meta?.runId ?? null,
              at: Date.now(),
            })
            const lines = [
              `[background ${id}] 后台子代理 "${textLabel}" 失败：${preview(message, 300)}`,
              ...(meta?.runId ? [`run_id：${meta.runId}`] : []),
              '不要轮询：这条消息是宿主在它失败时自动注入的；用 TaskManage 查看状态。',
            ]
            await this.injectBackgroundNote({
              role: 'user',
              content: lines.join('\n'),
              meta: { kind: 'background', id, runId: meta?.runId ?? null, subagent: textLabel },
            })
            await this.logLedger('background_done', {
              id,
              kind: 'task',
              runId: meta?.runId ?? null,
              ok: false,
              endReason: 'error',
              error: preview(message, 300),
            })
            this.print(`\n\x1b[31m[background ${id} subagent "${textLabel}" failed: ${preview(message, 120)}]\x1b[0m`)
            this.events?.onBackgroundDone?.({ id, kind: 'task', code: null, ok: false, endReason: 'error', error: message, file: null, runId: meta?.runId ?? null })
            return
          }
          this.rememberBackgroundResult(id, {
            code: null,
            durationMs: null,
            output: '',
            error: message,
            at: Date.now(),
          })
          // 失败也必须回注：模型等的是“它结束了”的宿主通知，不只是成功结果。
          const lines = [
            `[background ${id}] 后台命令失败：${preview(message, 300)}`,
            `命令：${preview(command, 200)}`,
            '不要轮询：这条消息是宿主在它失败时自动注入的；先检查命令或环境，再决定是否重试。',
          ]
          await this.injectBackgroundNote({ role: 'user', content: lines.join('\n'), meta: { kind: 'background', id } })
          await this.logLedger('background_done', { id, error: preview(message, 300) })
          this.print(`\n\x1b[31m[background ${id} failed: ${preview(message, 120)}]\x1b[0m`)
          this.events?.onBackgroundDone?.({ id, code: null, error: message, file: null })
        },
      )
      .catch(error => {
        // 成功/失败两条路径自己出错时不能再制造未捕获拒绝，只把原因记进账本。
        return this.logLedger('background_handler_error', { id, error: preview(error?.message ?? String(error), 300) }).catch(() => {
          // 账本本身不可用时没有别的恢复通道了。
        })
      })
    return { id, command, label: textLabel, kind, startedAt }
  }

  // 取消一个后台任务：目前支持带 cancel 回调的后台子代理（中止 child）；Bash 句柄不提供取消。
  async cancelBackgroundJob({ id, handle }: any = {}) {
    const key = String(id ?? handle ?? '').trim()
    if (!key) throw new Error('取消后台任务需要 handle（例如 bg-1）')
    const job = this.backgroundJobs.get(key)
    if (!job) {
      const finished = this.backgroundFinished.get(key)
      if (finished) throw new Error(`后台任务 ${key} 已经结束，无需取消`)
      throw new Error(`没有找到后台任务 ${key}`)
    }
    if (typeof job.cancel !== 'function') throw new Error(`后台任务 ${key} 不支持取消`)
    job.cancel()
    await this.logLedger('background_cancel', { id: key, kind: job.kind, runId: job.meta?.runId ?? null })
    return `已请求取消后台任务 ${key}${job.kind === 'task' ? '（结果仍会按取消状态回注）' : ''}。`
  }

  // 后台完成的回注只能落在完整消息边界：插进 assistant(tool_use) 与 tool_result 之间，下一轮
  // 请求的配对直接不合法，也把已发送的前缀从中间撕开（缓存命中率掉一截）。工具批次执行窗口内
  // 先攒进 pendingBackgroundNotes，批次尾部随 tool_result 一起按序追加，其余时机照旧立刻追加。
  async injectBackgroundNote(message) {
    if (this.awaitingToolResults) {
      this.pendingBackgroundNotes.push(message)
      return
    }
    this.messages.push(message)
    await this.session?.appendMessage(message)
  }

  async flushBackgroundNotes() {
    while (this.pendingBackgroundNotes.length > 0) {
      const message = this.pendingBackgroundNotes.shift()
      this.messages.push(message)
      await this.session?.appendMessage(message)
    }
  }

  rememberBackgroundResult(id, result) {
    this.backgroundFinished.delete(id)
    this.backgroundFinished.set(id, result)
    while (this.backgroundFinished.size > MAX_BACKGROUND_FINISHED) {
      this.backgroundFinished.delete(this.backgroundFinished.keys().next().value)
    }
  }

  formatBackgroundResult(id, result) {
    if (result?.kind === 'task') {
      const label = result.label ?? 'task'
      if (result?.error && result.ok === false) {
        return `[wait ${id}] 后台子代理 "${label}" 未完成${result.endReason ? `（${result.endReason}）` : ''}：${result.error}`
      }
      const output = String(result?.output ?? '')
      const body = output.length > 4_000 ? output.slice(-4_000) : (output || '(no output)')
      return [
        `[wait ${id}] 后台子代理 "${label}" ${result?.ok === false ? `未完成（${result?.endReason ?? 'failed'}）` : '已完成'}，耗时 ${Math.round((result?.durationMs ?? 0) / 1000)}s。`,
        ...(result?.runId ? [`run_id: ${result.runId}`] : []),
        body,
      ].join('\n')
    }
    if (result?.error) return `[wait ${id}] 后台任务失败：${result.error}`
    const output = String(result?.output ?? '')
    const tail = output.length > 1_500 ? output.slice(-1_500) : (output || '(no output)')
    return [
      `[wait ${id}] 后台任务已完成：exit code ${result?.code ?? '?'}，耗时 ${Math.round((result?.durationMs ?? 0) / 1000)}s。`,
      '最后 1500 字：',
      tail,
    ].join('\n')
  }

  // 主动等后台任务：完成、超时、用户插话三者任一发生就返回。
  // 超时不是错误：模型拿到“还在跑”后可以结束本轮，让宿主在完成时回注。
  async waitForBackground({ handle, timeout }: any = {}) {
    let id = String(handle ?? '').trim()
    if (!id) {
      const active = [...this.backgroundJobs.keys()]
      if (active.length === 1) id = active[0]
      else {
        const candidates = active.length ? active.join(', ') : '无'
        throw new Error(`handle 不能为空；当前后台任务：${candidates}`)
      }
    }
    const active = this.backgroundJobs.get(id)
    if (!active) {
      const finished = this.backgroundFinished.get(id)
      if (finished) return this.formatBackgroundResult(id, finished)
      throw new Error(`没有找到后台任务 ${id}；可用 handle 只在本轮/最近完成的后台任务里`)
    }
    const requested = Number(timeout)
    const limit = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 30_000
    const deadline = Number(this.ctx?.deadline) > 0 ? Number(this.ctx.deadline) : null
    const remaining = deadline ? Math.max(1, deadline - Date.now()) : limit
    const waitMs = Math.max(1, Math.min(limit, remaining, 300_000))
    const outcome: any = await new Promise<any>(resolve => {
      let settled = false
      let timer = null
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        this.inputAbort?.signal?.removeEventListener('abort', onInterrupt)
      }
      const finish = value => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }
      const onInterrupt = () => finish({ kind: 'interrupted' })
      timer = setTimeout(() => finish({ kind: 'timeout' }), waitMs)
      const signal = this.inputAbort?.signal
      if (signal?.aborted) onInterrupt()
      else signal?.addEventListener('abort', onInterrupt, { once: true })
      Promise.resolve(active.completion).then(
        value => finish({ kind: 'done', value }),
        error => finish({ kind: 'error', error }),
      )
    })
    if (outcome.kind === 'timeout') {
      await this.logLedger('background_wait', { id, status: 'timeout', waitMs })
      return `[wait ${id}] 仍在运行（已等待 ${waitMs}ms）。可以先结束本轮；宿主会在它结束时自动回注。`
    }
    if (outcome.kind === 'interrupted') {
      await this.logLedger('background_wait', { id, status: 'interrupted', waitMs })
      return `[wait ${id}] 等待被用户新输入打断。先读取用户刚说的话，再决定是否继续等这个后台任务。`
    }
    if (outcome.kind === 'error') {
      await this.logLedger('background_wait', { id, status: 'error', waitMs })
      return `[wait ${id}] 后台任务失败：${outcome.error?.message ?? String(outcome.error)}`
    }
    await this.logLedger('background_wait', { id, status: 'done', waitMs, code: outcome.value?.code ?? null })
    const stored = this.backgroundFinished.get(id) ?? {}
    return this.formatBackgroundResult(id, {
      ...stored,
      ...(outcome.value?.kind ? { kind: outcome.value.kind } : {}),
      ...(outcome.value?.endReason ? { endReason: outcome.value.endReason } : {}),
      ...(typeof outcome.value?.ok === 'boolean' ? { ok: outcome.value.ok } : {}),
      code: outcome.value?.code ?? stored.code ?? null,
      durationMs: outcome.value?.durationMs ?? stored.durationMs ?? null,
      output: outcome.value?.output ?? stored.output ?? '',
    })
  }

  async runToolWithPreview(toolUse) {
    const result = await this.runTool(toolUse)
    if (this.signal.aborted) return result
    if (result.content && String(result.content).length > 0) {
      const preview = String(result.content).split('\n').slice(0, 3).join('\n')
      this.print(`\x1b[2m${preview.slice(0, 300)}\x1b[0m`)
    }
    return result
  }

  async runToolAndCheckpoint(toolUse) {
    const result = await this.runToolWithPreview(toolUse)
    await this.recordToolCheckpoint(toolUse, result)
    return result
  }

  // 每个工具完成就追加 sidecar WAL：进程在批次中途被杀时，resume 能保留已完成工具的结果，
  // 只有未完成的才由 repairInterruptedToolUses 标"执行中断"；消息落盘后清理，主会话不重复膨胀。
  async recordToolCheckpoint(toolUse, result) {
    if (!this.session?.appendCheckpoint || !result || this.signal.aborted) return
    const { media: _media, ...block } = result
    try {
      await this.session.appendCheckpoint({
        type: 'checkpoint',
        turn: this.turn,
        round: this.round,
        completedToolUseIds: [toolUse.id],
        result: block,
        messagesVersion: this.messages.length,
      })
    } catch (error) {
      this.print(`\x1b[33m[checkpoint failed: ${error.message}]\x1b[0m`)
    }
  }

  // 模型常从历史技能正文里记住 mcp__server__tool 的名字，但扩展默认关闭、恢复会话后工具表里没有它。
  // 直接报 Unknown tool 会让它改用 Bash 重写一遍；这里给出“先 enable 再重试”的具体路径。
  missingToolMessage(name) {
    return buildMissingToolMessage(name, this, this.availableTools().map(tool => tool.name))
  }

  async runToolBatch(toolUses) {
    this.throwIfAborted()
    const byId = new Map()
    const taskLimit = Math.max(1, Math.floor(Number(this.config?.subagentMaxParallel) || DEFAULT_SUBAGENT_MAX_PARALLEL))
    // 严格按模型给出的顺序分段：连续只读、连续 Task 各自成组并发，
    // 写工具与未知工具各自独占串行屏障，绝不把后面的 Task 提前到前面的 Write 之前执行。
    // 只读判断走 per-runtime 注册表，受信 MCP 的只读工具（内置或 trustReadOnlyHint）也能参与并行。
    const legacyScheduling = this.config?.toolSchedulingStrategy === 'legacy'
    const groups = planToolBatches(toolUses, {
      isParallelRead: legacyScheduling
        ? name => LEGACY_PARALLEL_READ_NAMES.includes(name)
        : name => isParallelReadTool(name, this.toolByName(name)),
      readLimit: MAX_PARALLEL_READ_TOOLS,
      taskLimit,
    })
    for (const group of groups) {
      this.throwIfAborted()
      await mapWithLimit(group.items, group.limit, async item => {
        byId.set(item.id, await this.runToolAndCheckpoint(item))
      })
    }

    return toolUses.map(use => byId.get(use.id))
  }

  async send(userText, { media = [], contextBlock = '', origin = null }: any = {}) {
    const prepared = await this.turnGates.prepare(userText, { media, contextBlock, origin })
    if (prepared.refusal) return prepared.refusal
    const { promptText, content, pendingMemoryWrite } = prepared

    this.turn += 1
    this.inputAbort = new AbortController()
    // 首条用户消息就是本会话的目标：后面每一轮都可能被新问题带偏，但目标不该跟着漂。
    if (!this.goal) {
      this.goal = promptText
      this.goalRestatedAt = this.round
    }
    // 提问次数按轮计：上一轮问过的问题不该占掉这一轮的额度。
    this.questionsAsked = 0
    this.advisorCalls = 0
    this.round = 0
    this.currentReason = ''
    // 失败计数同样按轮清零：用户可能已经在两轮之间修好了环境。
    this.turnFailures = new Map()
    // 待办提醒按轮清零：这一轮有没有提醒过。
    this.todoNudged = false
    this.budgetReminders.clear()
    this.turnUsage = { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0, inputTotal: 0, known: false }
    // 根会话每轮重置树级预算；子代理共享父 ledger，不能重置。
    if (this.budgetOwner) {
      const treeLimit = Number(this.config?.turnTokenBudget) > 0 ? Number(this.config.turnTokenBudget) : 0
      this.budgetLedger = treeLimit > 0 ? resetBudgetLedger(this.budgetLedger, treeLimit) : null
    }
    this.turnCost = null
    this.turnMs = 0
    this.mainUsage = null
    this.mainCost = null
    this.mainMs = 0
    this.advisorUsage = null
    this.advisorCost = null
    this.advisorMs = 0
    const turnStarted = Date.now()
    const configuredTimeBudget = Number(this.config?.turnTimeBudgetMs) > 0 ? Number(this.config.turnTimeBudgetMs) : 0
    const usableTimeBudget = configuredTimeBudget > 0
      ? usableBudget(configuredTimeBudget, this.config?.wrapUpReserve)
      : 0
    this.ctx.deadline = usableTimeBudget > 0 ? turnStarted + usableTimeBudget : null
    // 工具轮次预算按轮重置：它回答的是"这一轮该派活了吗"，跨轮累加会把长任务的正常调查也耗光。
    this.toolBudget?.reset?.()
    await this.logLedger('turn_start', {
      prompt: promptText,
      mode: this.mode,
      model: this.config.model,
      provider: this.config.provider ?? null,
      cwd: this.cwd,
      sandbox: sandboxSummary(effectiveSandboxStatus(this.sandbox, this.execution)),
      // 无人值守 + 高权限必须能在事后查出来：光看 mode 分不清"人在旁边"和"有人签了字"。
      unattended: this.unattended,
      unattendedGrant: this.unattended ? this.unattendedGrant : [],
      assistantAutonomy: this.role === 'router' ? this.config.assistantAutonomy === true : undefined,
      advisorEnabled: this.advisorEnabled && this.role !== 'router',
      advisorModel: this.advisorEnabled && this.role !== 'router' ? this.config.advisorModel : null,
      ...(this.workingMemoryRuntime?.enabled ? { workingMemory: { mode: this.workingMemoryRuntime.mode, tier: this.workingMemoryRuntime.tier, stateCardTokens: this.workingMemoryRuntime.knobs.stateCardTokens, toolOutputTokens: this.workingMemoryRuntime.knobs.toolOutputTokens } } : {}),
    })
    if (this.workingMemoryRuntime?.enabled) await this.workingMemoryRuntime.onTurnStart(promptText)
    if (pendingMemoryWrite) {
      await this.logLedger('memory_auto_write', {
        scope: pendingMemoryWrite.scope,
        index: pendingMemoryWrite.index,
        chars: pendingMemoryWrite.chars,
      })
    }
    await this.recordInjection('turn_start')
    // 沙箱状态每次运行记一次（放在 turn_start 与 injection 之后，不打断既有的"开头两条"约定）。
    // 子代理没有自己的会话，状态由父会话承担，不重复记账。
    if (!this.sandboxLogged && this.session) {
      this.sandboxLogged = true
      const effectiveSandbox = effectiveSandboxStatus(this.sandbox, this.execution)
      await this.logLedger('sandbox_verdict', {
        ...sandboxSummary(effectiveSandbox), execution: executionSummary(this.execution),
        degraded: effectiveSandbox?.degraded === true,
        source: this.sandbox?.source ?? 'config',
        reason: effectiveSandbox?.reason ?? '',
      })
    }

    // 续跑后的第一轮先复述校验：只发一次，之后的轮次按正常节奏走。
    this.resumeCheckPending = false
    if (this.resumed) {
      this.resumed = false
      this.resumeCheckPending = true
      const restate = { role: 'user', content: RESTATE_INSTRUCTION }
      this.messages.push(restate)
      await this.session?.appendMessage(restate)
      await this.logLedger('resume_restate', { messages: this.messages.length })
    }

    // 宿主生成的状态块（助理模式）：作为单独一条已记录的 user 消息放在用户输入之前。
    // 必须落会话与账本——"进入模型请求的内容都要能溯源"，而且不能改写用户原话。
    const stateBlock = String(contextBlock ?? '').trim()
    if (stateBlock) {
      const injected = { role: 'user', content: stateBlock, meta: { kind: 'harness', origin: 'state_block' } }
      this.messages.push(injected)
      await this.session?.appendMessage(injected)
      await this.logLedger('injection', { reason: 'state_block', chars: stateBlock.length })
    }

    const messageContent = media.length
      ? [
        { type: 'text', text: content },
        ...media.map(item => ({
          type: 'media',
          path: item.path,
          name: item.name,
          mediaType: item.mediaType,
        })),
      ]
      : content
    // GoalRunner 的续跑提示不是用户原话：打上来源标记，压缩时不会挤占用户原话保留预算。
    const userMessage = origin
      ? { role: 'user', content: messageContent, meta: { kind: 'harness', origin: String(origin) } }
      : { role: 'user', content: messageContent }
    if (!hasUnansweredDuplicateUser(this.messages, typeof content === 'string' ? content : '')) {
      this.messages.push(userMessage)
      await this.session?.appendMessage(userMessage)
    }

    // 跨轮熔断的提醒：上一轮已经是"相同回复 + 零工具"的第二次，这一轮先要求换招。
    if (breakerAction(this.breaker) === 'remind' && this.breaker.streak === BREAKER_REMIND_AT) {
      const reminder = { role: 'user', content: breakerReminder(this.breaker.streak) }
      this.messages.push(reminder)
      await this.session?.appendMessage(reminder)
      await this.logLedger('breaker_remind', { streak: this.breaker.streak })
      this.print('\n\x1b[33m[breaker: identical replies with no tool calls; asked the model to change tactics]\x1b[0m')
    }

    await this.maybeCompact()
    // 从这里开始这一轮才“可插话”：之前的初始化与钩子阶段由宿主排队。
    this.turnActive = true

    let rounds = 0
    let windowRounds = 0
    let roundWindow = 1
    let outputContinuations = 0
    let completed = false
    // 长期只保留批次哈希；完整工具结果仍按原路径进入消息与会话记录。
    const seenToolTurnHashes = new Set()
    let newToolTurns = 0
    let successfulToolResults = 0
    // 完成闸门的原料：宿主自己统计的写入与验证顺序，不读模型自述。
    // 用单调序号而不是轮次：同一批里 Write 之后紧跟的 Verify 才算证据，之前的不算。
    let turnToolCalls = 0
    // 静默判定只认"这一轮有没有对用户说过话"，与工具调用次数无关。
    let turnSaidChars = 0
    let turnWrites = 0
    const writePaths = new Map()
    let evidenceSeq = 0
    let lastWriteSeq = 0
    let lastVerifySeq = 0
    // 记录最后一次“尝试验证”的序号：后一次失败的验证必须让更早的通过失效。
    let lastVerifyAttemptSeq = 0
    let gateNudged = false
    let unfinishedCompletionNudges = 0
    // 完成闸门的结论会交给目标结算：goal complete 必须有验证证据，否则保持 active。
    let gateOutcome = null
    // 全局无进展计数：第一次重复提醒，连续第二次重复停止；出现新结果立即清零。
    let stagnantBatches = 0
    // 工作区状态连续不变的轮数：与批次指纹正交，抓"换参数重试同一件事"这类空转。
    let stagnantWorkspace = 0
    let workspaceState = null
    let executionActive = false
    const seenInformation = new Set()
    let lastTestState = null
    let lastTodoState = null
    const degradedWorkspaceReasons = new Set()
    const captureWorkspace = async () => {
      const snapshot = await this.snapshotWorkspace(
        this.cwd,
        [...this.artifactTrace.values()].map(entry => resolve(this.cwd, entry.target)),
      )
      for (const reason of snapshot.degraded) {
        if (degradedWorkspaceReasons.has(reason)) continue
        degradedWorkspaceReasons.add(reason)
        await this.logLedger('workspace_snapshot_degraded', { round: rounds, reasons: [reason] })
      }
      return snapshot
    }
    let status = 'stopped'
    let turnError = ''
    // status 只能说明"没正常结束"，endReason 才说明为什么：正常收尾、原地打转、还是撞轮次上限。
    let endReason = 'round_cap'
    let budgetHit = null
    const maxRounds = Number(this.config?.maxRounds) > 0 ? Math.floor(Number(this.config.maxRounds)) : MAX_ROUNDS
    const maxRoundWindows = this.config?.maxRoundWindows === 0
      ? 0
      : Number(this.config?.maxRoundWindows) > 0
        ? Math.floor(Number(this.config.maxRoundWindows))
        : MAX_ROUND_WINDOWS
    const maxOutputContinuations = Number(this.config?.maxOutputContinuations) > 0
      ? Math.floor(Number(this.config.maxOutputContinuations))
      : MAX_OUTPUT_CONTINUATIONS
    try {
      for (;;) {
        // 预算墙先于轮次墙：轮次还能续窗口，预算花光了就必须收尾，不能靠"有进展"再借一轮。
        const breach = this.budgetBreach(turnStarted)
        if (breach) {
          budgetHit = breach
          this.print(
            `\n\x1b[33m[turn budget exhausted: ${breach.wall} ${breach.used}/${breach.limit}${breach.unit ? ` ${breach.unit}` : ''}; wrapping up]\x1b[0m`,
          )
          await this.wrapUp(breach)
          completed = true
          endReason = 'budget'
          break
        }
        // 撞墙之前先提醒：80% 开始收敛，95% 只剩收尾空间。只提醒一次，避免每轮刷屏。
        await this.maybeBudgetReminder(turnStarted)
        if (windowRounds >= maxRounds) {
          // 只有出现新工具批次且至少一个结果成功，才说明这个窗口有实际进展。
          // 全局 seen 集合让 A→B→A→B 这种交替空转在下一窗口拿不到新预算。
          const canContinue = (maxRoundWindows === 0 || roundWindow < maxRoundWindows)
            && newToolTurns > 0
            && successfulToolResults > 0
          if (!canContinue) break
          const open = (this.ctx.todos ?? []).filter(todo => todo?.status !== 'completed')
          const left = open.length ? `；还剩 ${open.length} 项待办` : ''
          const nextWindow = roundWindow + 1
          const windowLabel = maxRoundWindows === 0
            ? `第 ${nextWindow} 个窗口（不限窗口数）`
            : `第 ${nextWindow}/${maxRoundWindows} 个窗口`
          this.print(`\n\x1b[2m[第 ${roundWindow} 个窗口已用满 ${maxRounds} 轮；任务仍有进展，自动进入${windowLabel}${left}]\x1b[0m`)
          await this.logLedger('round_window_continue', {
            fromWindow: roundWindow,
            nextWindow: roundWindow + 1,
            maxRounds,
            newToolTurns,
            successfulToolResults,
            openTodos: open.length,
          })
          roundWindow += 1
          windowRounds = 0
          newToolTurns = 0
          successfulToolResults = 0
          await this.maybeCompact()
        }
        rounds++
        windowRounds++
        this.round = rounds
        this.throwIfAborted()
        // 插话先落进上下文再请求：模型必须看到用户刚补充的话。
        const interjected = await this.flushInterjections()
        if (interjected > 0) {
          this.print(`\n\x1b[2m[插话已送达 ${interjected} 条]\x1b[0m`)
        }
        this.throwIfAborted()
        const tools = this.availableTools().filter(tool => !this.resumeCheckPending || tool.readOnly === true)
        // 插话、截断续跑都可能在上一次检查后继续推高上下文；每次请求前都按完整预算预检。
        await this.maybeCompact({ tools })
        const requestStarted = Date.now()
        const request = await runModelRequest(this, { tools, rounds, roundWindow, windowRounds, turnStarted })
        let response = request.response
        const { requestMessageTokens, requestToolTokens, streamed } = request
        if (response?.budgetBreach) {
          budgetHit = response.budgetBreach
          this.print(
            `\n\x1b[33m[turn budget exhausted: ${budgetHit.wall} ${budgetHit.used}/${budgetHit.limit}${budgetHit.unit ? ` ${budgetHit.unit}` : ''}; wrapping up]\x1b[0m`,
          )
          await this.wrapUp(budgetHit)
          completed = true
          endReason = 'budget'
          break
        }
        if (response?.stop_reason === 'stream_interrupted') {
          throw new Error('Model stream ended before the response completed（流式响应在完成前断开，可能是网络或上游网关中断，请重试）')
        }

        // 后台回注在 tool_use 配对未闭合前先排队（见 injectBackgroundNote）。置位必须在 push 之前，
        // 否则 completion 恰好落在 assistant 入列与 tool_result 入列之间时照样会插队。
        this.awaitingToolResults = (response.content ?? []).some(block => block.type === 'tool_use')
        // 输出护栏（check-only）：先对组装好的文本执行声明式策略，再决定打印与落盘的内容。
        const guarded = applyOutputPolicy(this.cwd, response.content, this.toolSecretValues)
        if (guarded.hits.length) await this.logLedger('policy_verdict', { stage: 'output', round: rounds, action: guarded.action, hits: guarded.hits })
        if (guarded.changed) response = { ...response, content: guarded.content }
        const assistantMessage = { role: 'assistant', content: response.content }
        this.messages.push(assistantMessage)
        await this.session?.appendMessage(assistantMessage)
        this.throwIfAborted()

        if (streamed) this.rawOutput('\n')
        else for (const block of response.content ?? []) {
          if (block.type === 'text' && block.text?.trim()) this.print(`\n${block.text.trim()}`)
        }

        const said = (response.content ?? [])
          .filter(block => block.type === 'text' && block.text)
          .map(block => block.text)
          .join('\n')
          .trim()
        this.currentReason = said
        turnSaidChars += said.length
        const toolUses = (response.content ?? []).filter(b => b.type === 'tool_use')
        const usage = normalizeUsage(response.usage ?? {}, { inputIncludesCache: this.config?.usageInputIncludesCache, baseUrl: this.config?.baseUrl })
        const pricing = resolvePricing(this.config ?? {}, this.config?.model ?? '', process.env)
        const cost = estimateCost(usage, pricing)
        // 同一个数既进账本也进用量事件：回答末尾的速率靠它，不能在两处各测一次。
        const durationMs = Date.now() - requestStarted
        this.mainUsage = addUsage(this.mainUsage, usage)
        this.mainCost = addCost(this.mainCost, cost)
        this.mainMs += durationMs; accountModelResponse(this, response, { role: 'main', dedicated: false, usage, cost, log: false })
        this.turnUsage = addUsage(this.turnUsage, usage)
        chargeBudgetLedger(this.budgetLedger, usage?.total ?? 0)
        this.turnCost = addCost(this.turnCost, cost)
        this.turnMs += durationMs
        // 真实 input 是压缩判断的锚：服务端已经算过 system / tools / cache，别再拿字符估算硬猜。
        this.lastInputTotal = Number(usage.inputTotal ?? usage.input ?? 0) || 0
        this.lastInputMessageTokens = requestMessageTokens
        // 宿主（状态栏 / Web）据此显示 token、缓存命中率，以及回答末尾那一行。
        this.events?.onUsage?.({
          usage,
          cost,
          turnUsage: this.turnUsage,
          turnCost: this.turnCost,
          durationMs,
          turnMs: this.turnMs,
          mainUsage: this.mainUsage,
          mainCost: this.mainCost,
          mainMs: this.mainMs,
          advisorUsage: this.advisorUsage,
          advisorCost: this.advisorCost,
          advisorMs: this.advisorMs,
          advisor: false,
          model: this.config?.model ?? '',
          // 状态栏的上下文拆分：只报「这次请求里工具结果占多少」。
          toolResultTokens: requestToolTokens,
        })
        await this.logLedger('model_response', {
          round: rounds,
          baseUrl: this.config?.baseUrl ?? null,
          stopReason: response.stop_reason ?? null,
          said: preview(said, 800),
          textChars: said.length,
          toolCalls: toolUses.length,
          usage,
          cost,
          durationMs,
        })

        if (toolUses.length === 0) {
          // 模型刚好在插话送达前收尾：回到循环开头把插话写进上下文，再让它回答。
          if (this.pendingInput.length > 0) continue
          if (this.resumeCheckPending && response.stop_reason !== 'max_tokens') {
            if (said.length < 20) {
              const reminder = {
                role: 'user',
                content: '[harness] 还没有完成有效的续跑复述。请先用文字说明目标、已完成工作、剩余事项和下一步；不要直接结束，也不要调用执行工具。',
              }
              this.messages.push(reminder)
              await this.session?.appendMessage(reminder)
              continue
            }
            this.resumeCheckPending = false
            await this.logLedger('resume_restate_done', { round: rounds, said: preview(said, 800) })
            const proceed = {
              role: 'user',
              content: '[harness] 续跑复述已记录。现在进入执行阶段：根据刚才核对过的现状继续完成用户请求，并用工件、测试或构建结果验证完成。',
            }
            this.messages.push(proceed)
            await this.session?.appendMessage(proceed)
            continue
          }
          // max_tokens 是输出被截断，不是任务完成，也不该消耗实际工具步骤预算。
          if (response.stop_reason === 'max_tokens') {
            outputContinuations += 1
            if (outputContinuations > maxOutputContinuations) {
              completed = true
              endReason = 'continuation_cap'
              this.print(`\n\x1b[33m[stopped: model output was truncated ${outputContinuations} times in a row]\x1b[0m`)
              break
            }
            // 截断续跑不占窗口的工具轮预算，但 round 编号必须继续递增：账本按 round 聚合，复用编号会覆盖上一段被截断响应的 usage/cost。
            windowRounds = Math.max(0, windowRounds - 1)
            this.print(`\n\x1b[33m[model output reached max_tokens: continuing ${outputContinuations}/${maxOutputContinuations}]\x1b[0m`)
            continue
          }
          if (await consumeSupervisionDirectives(this, () => { unfinishedCompletionNudges = 0 })) continue
          // 待办是宿主持有的未完成事实，不能被模型的一句“稍后继续”覆盖成 completed。
          const openTodos = (this.ctx.todos ?? []).filter(todo => todo?.status !== 'completed')
          if (openTodos.length > 0) {
            if (unfinishedCompletionNudges >= MAX_UNFINISHED_COMPLETION_NUDGES) {
              completed = true
              status = 'stopped'
              endReason = 'unfinished_todos'
              await this.logLedger('completion_gate', {
                action: 'unfinished_stop',
                round: rounds,
                openTodos: openTodos.map(todo => todo.content),
              })
              this.print(`\n\x1b[33m[stopped: ${openTodos.length} 项待办仍未完成；模型连续只汇报进度，未标记为完成]\x1b[0m`)
              break
            }
            unfinishedCompletionNudges += 1
            await this.logLedger('completion_gate', {
              action: 'unfinished_nudge',
              round: rounds,
              openTodos: openTodos.map(todo => todo.content),
            })
            const reminder = {
              role: 'user',
              content: [
                `[harness] 当前还有 ${openTodos.length} 项待办未完成，刚才的 end_turn 不能被接受为任务完成。`,
                renderRecitation(this.ctx.todos ?? []),
                '现在继续调用工具完成剩余事项；如果清单已过时，先用 TodoWrite 把实际已完成或取消的项更新掉。',
                '如果确实需要用户决策或外部条件，明确说出具体阻塞；不要再用进度汇报结束本轮。',
              ].filter(Boolean).join('\n'),
            }
            this.messages.push(reminder)
            await this.session?.appendMessage(reminder)
            this.print(`\n\x1b[33m[completion gate: ${openTodos.length} todos remain; continuing ${unfinishedCompletionNudges}/${MAX_UNFINISHED_COMPLETION_NUDGES}]\x1b[0m`)
            continue
          }
          unfinishedCompletionNudges = 0
          // 完成闸门：改过文件却没拿到通过的验证证据就收尾，宿主先要一次证据，再接受并记账。
          // 最后一次验证尝试若晚于通过的验证且未通过，不能用更早的 pass 冒充当前已验证。
          const effectiveLastVerifySeq = lastVerifySeq >= lastVerifyAttemptSeq ? lastVerifySeq : 0
          // 系统事件唤醒（cron 等）无人在旁回应提醒：跳过 nudge 那一轮，不注入 [harness]、不多请求模型，仍按未验证记账。
          const systemWake = isSystemWake(this.wakeReason)
          const pendingWrites = pendingWriteEvidence(writePaths, existsSync)
          const gate = gateCompletion({
            writes: pendingWrites.writes,
            lastWriteSeq: pendingWrites.lastWriteSeq,
            lastVerifySeq: effectiveLastVerifySeq,
            nudged: gateNudged || systemWake,
          })
          if (gate.action === 'nudge') {
            gateNudged = true
            await this.logLedger('completion_gate', {
              action: 'nudge',
              round: rounds,
              writes: turnWrites,
              lastWriteSeq,
              lastVerifySeq: effectiveLastVerifySeq,
              lastVerifyAttemptSeq,
            })
            const reminder = { role: 'user', content: COMPLETION_GATE_NUDGE }
            this.messages.push(reminder)
            await this.session?.appendMessage(reminder)
            this.print('\n\x1b[33m[completion gate: changes are unverified; asking for evidence before accepting]\x1b[0m')
            continue
          }
          if (gate.action === 'unverified') {
            gateOutcome = 'unverified'
            await this.logLedger('completion_gate', {
              action: 'unverified',
              round: rounds,
              writes: turnWrites,
              lastVerifySeq: effectiveLastVerifySeq,
            })
            if (!systemWake) this.print('\n\x1b[33m[completion gate: accepted an unverified completion claim (ledger records verified=false)]\x1b[0m')
          } else if (gate.verified === true) {
            gateOutcome = 'verified'
            await this.logLedger('completion_gate', {
              action: 'accept',
              round: rounds,
              writes: turnWrites,
              lastVerifySeq: effectiveLastVerifySeq,
            })
          }
          // F005 第 5 层：支撑核验只在完成闸门通过之后、收尾之前跑；不支撑时按问题难度限次再检索，
          // 次数用尽如实记账（exhausted）而不阻断已输出的答案。系统事件唤醒无人在旁，不触发。
          if (this.workingMemoryRuntime?.enabled && !systemWake) {
            const verdict = await this.workingMemoryRuntime.checkSupport({ answer: said, question: promptText, round: rounds })
            if (verdict && verdict.skipped !== true) {
              if (verdict.action === 'retry') {
                const reminder = { role: 'user', content: verdict.reminder }
                this.messages.push(reminder)
                await this.session?.appendMessage(reminder)
                await this.logLedger('support_check', { round: rounds, action: 'retry', retry: verdict.retry, depth: verdict.depth, ...verdict.summary })
                this.print('\n\x1b[33m[support check: claims not backed by evidence; asking for one more retrieval]\x1b[0m')
                continue
              }
              await this.logLedger('support_check', { round: rounds, action: verdict.action, retry: verdict.retry, depth: verdict.depth, ...verdict.summary })
            }
          }
          completed = true
          status = 'completed'
          // 后台还有活着的命令 / handle：这不是空转，而是合法的 waiting。
          // 宿主认证“确实在等”，目标循环可以继续，熔断与健康计数都不把它当空回复。
          endReason = this.backgroundJobs.size > 0 ? 'waiting' : 'completed'
          break
        }

        outputContinuations = 0
        // 只有连续、无工具的提前收尾才累计提醒；任何实际行动都重新给它完整的工作机会。
        unfinishedCompletionNudges = 0
        // 轮次预算在批前问一次：一个 assistant step 里的并行调用算一轮，只有调查类调用才计数。
        const budgetNote = this.toolBudget?.observe?.(toolUses) ?? null
        // 纯只读准备阶段不扫描；首次执行必须先留基线，才能识别这一批自身造成的写入。
        if (!executionActive && toolUses.some(use => this.toolByName(use.name)?.readOnly !== true)) {
          const baseline = await captureWorkspace()
          workspaceState = baseline.signature
          executionActive = true
        }
        const results = await this.runToolBatch(toolUses)
        this.throwIfAborted()
        turnToolCalls += toolUses.length
        if (budgetNote?.reminder && results.length > 0) {
          // 提醒贴在最后一个 tool_result 尾部：与复诵、目标重申走同一条近端通道，不额外插一条 user 消息。
          const last = results[results.length - 1]
          last.content = `${last.content}\n\n${budgetNote.reminder}`
          this.print('\n\x1b[2m[router round budget: asked the router to delegate instead of investigating]\x1b[0m')
          await this.logLedger('router_round_budget', {
            round: rounds,
            action: 'remind',
            calls: toolUses.map(use => use.name),
          })
        }
        // 写入与验证都按执行顺序记序号：验证必须晚于最后一次写入才算证据，
        // 且 Verify 必须 overall=pass、Bash 必须是真实测试/lint/构建命令且成功退出。
        for (let index = 0; index < results.length; index += 1) {
          const call = toolUses[index]
          if (!call) continue
          if (WRITE_TOOL_NAMES.has(call.name)) {
            if (!results[index]?.is_error) {
              turnWrites += 1
              evidenceSeq += 1
              lastWriteSeq = evidenceSeq
              if (call.input?.file_path) {
                const targetPath = resolve(this.cwd, String(call.input.file_path))
                writePaths.set(targetPath, { seq: lastWriteSeq, tracked: existsSync(targetPath) })
              }
            }
            continue
          }
          const verifyKind = call.name === 'Verify'
            ? 'verify'
            : call.name === 'Bash' && isVerificationCommand(String(call.input?.command ?? ''))
              ? 'bash'
              : null
          if (!verifyKind) continue
          evidenceSeq += 1
          lastVerifyAttemptSeq = evidenceSeq
          if (results[index]?.is_error) continue
          if (verifyKind === 'bash' || verifyReportOverall(results[index].content) === 'pass') {
            lastVerifySeq = evidenceSeq
          }
        }

        const toolTurn = JSON.stringify({
          calls: toolUses.map(use => ({ name: use.name, input: use.input ?? {} })),
          results: results.map(result => ({ content: result.content, is_error: Boolean(result.is_error) })),
        })
        const toolTurnHash = createHash('sha256').update(toolTurn).digest('hex')
        const novel = !seenToolTurnHashes.has(toolTurnHash)
        // Wait 是显式的“在等外部 handle”，不是空转；即使结果文本相同，也不能按无进展硬停。
        const verifiedWait = toolUses.some((use, index) => use.name === 'Wait' && !results[index]?.is_error)
        if (novel) {
          seenToolTurnHashes.add(toolTurnHash)
          newToolTurns += 1
          stagnantBatches = 0
        } else {
          stagnantBatches += 1
          await this.logLedger('no_progress', {
            round: rounds,
            stagnantBatches,
            calls: toolUses.map(use => use.name),
            verifiedWait,
            signature: preview(toolTurn, 600),
          })
        }
        successfulToolResults += results.filter(result => !result.is_error).length
        const hardStop = stagnantBatches >= 2 && !verifiedWait
        if (!novel && !hardStop) {
          // 第一次全局重复只提醒不终止：模型还有机会换招；第二次连续重复就明确停滞。
          const last = results[results.length - 1]
          if (last) {
            last.content =
              `${last.content}\n\n[harness] 你刚刚重复了一次完全相同的工具调用，结果与之前完全一致，不会再有任何进展。` +
              '不要重复它：换一个动作（例如执行上一步写好的脚本、查看结果，或直接结束本轮）。'
          }
          this.print('\n\x1b[2m[repeated tool call: asked the model to change tactics]\x1b[0m')
        }

        // 多信号进展判据：只读研究的新内容、测试结果变化、待办变化、工作区内容 hash 都算进展。
        // 只有出现过执行型工具后才启用停滞提醒，纯 Read/Grep/Glob 调研不会被机械打断。
        let informationProgress = false
        let testProgress = false
        for (let index = 0; index < results.length; index += 1) {
          const result = results[index]
          const fingerprint = createHash('sha256').update(String(result.content ?? '')).digest('hex')
          if (!result.is_error && !seenInformation.has(fingerprint)) informationProgress = true
          seenInformation.add(fingerprint)
          const call = toolUses[index]
          const isTest = call.name === 'Verify' || (call.name === 'Bash' && /\b(test|lint|build|check|verify)\b/i.test(call.input?.command ?? ''))
          if (isTest) {
            const testState = `${result.is_error ? 'fail' : 'pass'}:${fingerprint}`
            if (lastTestState !== null && testState !== lastTestState) testProgress = true
            lastTestState = testState
          }
        }
        const todoState = JSON.stringify((this.ctx.todos ?? []).map(todo => [todo?.content ?? '', todo?.status ?? '']))
        const todoProgress = lastTodoState !== null && todoState !== lastTodoState
        lastTodoState = todoState
        let workspaceProgress = false
        if (executionActive) {
          const snapshot = await captureWorkspace()
          workspaceProgress = workspaceState !== null && snapshot.signature !== workspaceState
          workspaceState = snapshot.signature
        }
        const madeProgress = informationProgress || testProgress || todoProgress || workspaceProgress || verifiedWait
        stagnantWorkspace = madeProgress || !executionActive ? 0 : stagnantWorkspace + 1
        const workspaceNudge = stagnantWorkspace >= WORKSPACE_STALL_ROUNDS
        if (workspaceNudge) {
          stagnantWorkspace = 0
          const last = results[results.length - 1]
          if (last) {
            last.content =
              `${last.content}\n\n[harness] 连续 ${WORKSPACE_STALL_ROUNDS} 个执行轮没有新信息、测试结果变化、待办变化或工作区内容变化。` +
              '请换一个能产生新证据或改变现状的动作；如果目标已经完成，就用当前验证结果收尾。'
          }
          this.print('\n\x1b[2m[no progress across information/tests/todos/workspace: asked the model to change tactics]\x1b[0m')
          await this.logLedger('workspace_stall', {
            round: rounds,
            rounds: WORKSPACE_STALL_ROUNDS,
            calls: toolUses.map(use => use.name),
            signals: { informationProgress, testProgress, todoProgress, workspaceProgress, verifiedWait },
          })
        }

        // 复诵：把"还剩什么没做"重新推到上下文近端，对冲目标漂移与 lost-in-the-middle。
        const recitation = renderRecitation(this.ctx.todos ?? [])
        if (recitation) {
          const last = results[results.length - 1]
          if (last) last.content = `${last.content}\n\n${recitation}`
        }
        // 清单只有模型主动调 TodoWrite 才会变。这一轮已经落了成功的动作、又没动清单时，
        // 上面那句「还剩 N 项」很容易被当成“与我这一轮无关”，于是活干完了、界面上还挂着未完成。
        // 提醒挂在已有的工具结果上，不发新请求、不多花 token，每轮最多一次。
        if (!this.todoNudged
          && !toolUses.some(use => use.name === 'TodoWrite')
          && results.some(result => !result?.is_error)
          && (this.ctx.todos ?? []).some(todo => todo?.status !== 'completed')) {
          this.todoNudged = true
          const last = results[results.length - 1]
          if (last) {
            last.content +=
              '\n\n[harness] 这一轮已经有落地的动作了。如果其中某项待办因此完成、或者计划变了，' +
              '现在就调 TodoWrite 把状态改过来再继续；确认没有变化就不用动。'
          }
        }

        // 复诵只说"还剩什么"，不说"要去哪"：每隔几轮把原始目标推回近端。
        if (this.round - this.goalRestatedAt >= GOAL_RESTATE_TURNS) {
          const goal = this.goalSection()
          const last = results[results.length - 1]
          if (goal && last) {
            last.content = `${last.content}\n\n${goal}`
            this.goalRestatedAt = this.round
            await this.logLedger('goal_restate', { turn: this.turn, round: rounds, chars: goal.length })
          }
        }

        // 无论停不停都要先落盘 tool_result：assistant 的 tool_use 必须有配对结果，否则下轮请求不合法。
        // 媒体块和 tool_result 放在同一条 user 消息里：Anthropic 接受混合块，OpenAI / Responses
        // 会把 tool_result 拆成独立的 tool 消息，再把媒体块放进随后的 user 消息。
        const toolResultMessage = {
          role: 'user',
          content: [
            ...results.map(({ media, ...block }) => block),
            ...results.flatMap(entry => entry.media ?? []),
          ],
        }
        this.messages.push(toolResultMessage)
        await this.session?.appendMessage(toolResultMessage)
        // 批次边界：排队的后台回注在这里按序追加，不打断 tool_use / tool_result 的相邻配对。
        this.awaitingToolResults = false
        await this.flushBackgroundNotes()
        if (this.workingMemoryRuntime?.enabled) await this.workingMemoryRuntime.onRoundEnd({ round: rounds })

        if (hardStop) {
          completed = true
          endReason = 'stalled'
          this.print('\n\x1b[33m[stopped: repeated tool call made no progress]\x1b[0m')
          break
        }
        await this.maybeCompact()
      }

      this.throwIfAborted()
      if (!completed) {
        // 撞最终上限时把剩下的待办摆出来：否则用户只看到"停了"，不知道还差什么。
        const open = (this.ctx.todos ?? []).filter(todo => todo?.status !== 'completed')
        const left = open.length ? `；还剩 ${open.length} 项待办未完成` : ''
        const budget = roundWindow === 1
          ? `${maxRounds} rounds`
          : `${rounds} total rounds across ${roundWindow} windows (${maxRounds} per window)`
        this.print(`\n\x1b[33m[stopped: tool loop exceeded ${budget}${left}]\x1b[0m`)
      }

      // 内置压缩先跑：外部 Stop 钩子仍按原顺序执行，且不受内置结果影响。
      const builtinStop: any = await runBuiltinHooks(
        'Stop',
        { event: 'Stop', cwd: this.cwd },
        { cwd: this.cwd, config: this.config },
      )
      for (const item of builtinStop.compacted ?? []) {
        await this.logLedger('memory_compact', {
          scope: item.scope,
          before: item.before,
          after: item.after,
          dropped: item.dropped,
          backup: item.backup ? basename(item.backup) : null,
        })
      }
      for (const item of builtinStop.errors ?? []) {
        this.print(`\x1b[2m[memory compact ${item.scope} failed: ${item.error}]\x1b[0m`)
      }
      if (builtinStop.error) this.print(`\x1b[2m[memory compact failed: ${builtinStop.error}]\x1b[0m`)

      await this.fireHooks('Stop', { event: 'Stop', cwd: this.cwd })
      this.throwIfAborted()
    } catch (error) {
      status = this.signal.aborted || error?.name === 'AbortError' ? 'aborted' : 'error'
      endReason = status
      turnError = error?.message ?? String(error)
      throw error
    } finally {
      this.turnActive = false
      this.ctx.deadline = null
      // 中断 / 异常也不能把攒着的后台回注漏在队列里：按序追加到消息末尾再收轮。
      this.awaitingToolResults = false
      await this.flushBackgroundNotes()
      // 没来得及送达的插话不能漏到下一轮：宿主会把它当普通排队消息重新提交。
      this.pendingInput = []
      // 静默轮：系统事件唤醒 + 没消费用户输入 + 没有可见文本 + 正常结束。
      // 由宿主判定并随 turn_end 留痕，cron 因此不必为了"有输出"编一句没信息量的话。
      const silence = classifyTurn({
        wakeReason: this.wakeReason,
        consumedUserInput: false,
        visibleText: turnSaidChars > 0 ? 'said' : '',
        status,
      })
      this.lastTurn = {
        status,
        endReason,
        error: turnError || null,
        rounds,
        roundWindow,
        maxRoundWindows,
        budget: budgetHit,
        // 完成闸门的结论必须随轮次带出去：否则"改了文件但没验证"到了调用方那里与"已验证"无法区分。
        gate: gateOutcome,
        silent: silence.silent,
        silentReason: silence.reason,
      }
      await this.logLedger('turn_end', {
        rounds,
        roundWindow,
        windowRounds,
        status,
        endReason,
        error: turnError ? preview(turnError, 600) : null,
        maxRounds,
        maxRoundWindows,
        budget: budgetHit,
        wake: this.wakeReason,
        silent: silence.silent,
        silentReason: silence.reason,
        visibleChars: turnSaidChars,
        gate: gateOutcome,
        treeBudget: this.budgetLedger
          ? {
              limit: this.budgetLedger.limit,
              used: this.budgetLedger.used,
              remaining: budgetLedgerRemaining(this.budgetLedger),
              subagents: this.budgetLedger.spawned ?? 0,
            }
          : null,
        durationMs: Date.now() - turnStarted,
        usage: this.turnUsage,
        cost: this.turnCost,
        mainUsage: this.mainUsage,
        mainCost: this.mainCost,
        mainMs: this.mainMs,
        advisorUsage: this.advisorUsage,
        advisorCost: this.advisorCost,
        advisorMs: this.advisorMs,
      })
      await this.persistBreaker({ prompt: promptText, endReason, usedTools: turnToolCalls > 0 })
      await this.settleGoalTurn({
        endReason,
        gate: gateOutcome,
        // 空回合只认“正常收尾但既无工具调用也无正文”；waiting 有后台 handle，不算空。
        empty: endReason === 'completed' && turnToolCalls === 0 && !String(this.currentReason ?? '').trim(),
        // 执行失败与停滞都算失败轮：连续三次就该把目标标 blocked，而不是无限等用户重试。
        failed: endReason === 'error' || endReason === 'stalled',
      })
    }
    return await finishSelfCorrectionTurn(this, this.messages)
  }

  checkBreakerPause(promptText) { return this.turnGates.checkBreakerPause(promptText) }
  persistBreaker(options) { return this.turnGates.persistBreaker(options) }
}
