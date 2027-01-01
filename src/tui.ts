
import { StringDecoder } from 'node:string_decoder'
import { Agent } from './agent.ts'
import { applyAdvisorOption } from './advisor.ts'
import { Session } from './session.ts'
import { assertModeForHost } from './permissions.ts'
import { isInteractiveHost } from './host-tty.ts'
import { startInteractiveCron } from './cron-host.ts'
import { saveConfig, detectSystemLanguage } from './config.ts'
import * as repl from './repl.ts'
import { enterAssistant, sendTurn } from './assistant.ts'
import { lastAssistantText, transcriptText } from './transcript.ts'
import { commandList } from './commands.ts'
import { bindLaneWorkspace, createBranchRefresher } from './tui-branch.ts'
import { ensureUnassignedWorkspaceDir, isUnassignedWorkspace, unassignedWorkspaceDir } from './unassigned-workspace.ts'
import { closeSuggestions } from './tui-suggest.ts'
import { reduceTuiKey, parseKeys } from './tui-keys.ts'
import { createTouchController, NATIVE_SCROLL_KEYS } from './tui-touch.ts'
import { copyToClipboard } from './clipboard.ts'
import { clearTuiSelection, isTuiSelectionClick, tuiSelectionBounds } from './tui-select.ts'
import { addTab, canStartTask, closeTab, cycleTab, MAX_PARALLEL_TASKS, tabTitle } from './tui-tabs.ts'
import {
  ESC,
  appendTuiTranscript,
  createTuiQuestion,
  createTuiState,
  diffTuiFrame,
  composeTuiMessage,
  looksLikeBareMultilinePaste,
  renderTuiDocument,
  renderTuiFrame,
  renderTuiWelcome,
  renderTuiWelcomeRows,
  sanitizeTuiText,
  summarizeToolInput,
  tuiContentBox,
  tuiSelectionTextFor,
} from './tui-render.ts'
import { applyAwaiting, applyToolEnd, applyToolStart, applyTodos, applyTurnStart, createProgressState, progressSnapshot } from '../core/progress.ts'
import { modelLabel, thinkingLevel, THINKING_LABELS, findActiveEntry } from '../core/model-registry.ts'
import { loadModelRegistry } from './model-registry.ts'
import { readWorkspaceModel } from './workspace-model.ts'
import { createUsageMeter } from './usage-meter.ts'
import { APP_VERSION as VERSION } from './version.ts'
import { setLanguage, t } from '../core/i18n.ts'
import { createPastedDocumentStore, pasteImageIntoState, restoreTuiDraftOnFailure, tuiUserEcho } from './tui-paste.ts'

export * from './tui-render.ts'
export * from './tui-keys.ts'
export * from './tui-tabs.ts'

const DRAW_INTERVAL_MS = 16
const RESIZE_SETTLE_MS = 150

export async function runTui({ config, cwd, runtime, resumeSessionId, fullscreen = false, role, advisor, readClipboardImage: clipboardReader }: any) {
  setLanguage(config.language ?? detectSystemLanguage())
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(t('runTui 需要交互式 TTY；管道或 CI 请用 --no-tui 走 runRepl。'))
  }

  // 恢复会话时以会话记录里的目录为准：找到它所属的工作区，再按那个工作区恢复模型。
  let startCwd = cwd
  if (resumeSessionId) {
    const found = await Session.findWorkspace(resumeSessionId, { currentCwd: cwd })
    if (found?.workspace) startCwd = found.workspace
  }

  try {
    const { configForWorkspace } = await import('./workspace-model.ts')
    config = await configForWorkspace(config, startCwd)
  } catch {
    // 工作区模型记忆读不出来时用全局配置启动；偏好记录只是增强，不是启动前提。
  }

  let closed = false
  let finished = false
  let started = false
  let finish
  const done = new Promise(resolve => {
    finish = resolve
  })
  const finishOnce = code => {
    if (finished) return
    finished = true
    finish(code)
  }

  // TUI 只在 stdin 与 stdout 都是 TTY 时才会被选中，但仍然过一遍闸门：
  // 宿主清单要一致，账本里的 unattended 也必须如实记录。
  const interactive = isInteractiveHost()
  const mode = assertModeForHost(config.permissionMode ?? 'default', {
    interactive,
    host: 'geini TUI',
    allow: [],
  })
  const mouseAvailable = () => !(process.platform === 'win32' && !process.env.WT_SESSION && !process.env.TERM_PROGRAM && !process.env.ConEmuPID)
  const touch = createTouchController()

  // 标签页就是并行的会话：每个标签独立 Agent / 队列 / 授权提问 / 进度。
  // document 模式恒为 1 个标签，行为与改造前一致。
  // 每个标签持有自己的 cwd 与 session：切标签就是切到那个工作区，/cd 只影响当前标签。
  const lanes = []
  let active = 0
  const activeLane = () => lanes[active] ?? null

  // /models 只改当前标签的工作区：config.json 仍保存“最近一次选择”，
  // 但其他标签继续持有各自工作区的模型。当前标签换客户端，下一轮生效。
  const applyLaneConfigPatch = async (lane, patch) => {
    const saved = await saveConfig(patch)
    const next = { ...lane.config }
    for (const key of Object.keys(patch)) next[key] = saved[key] ?? patch[key]
    lane.config = next
    if (lane.agent) {
      lane.agent.config = next
      if (lane.agent.ctx) lane.agent.ctx.config = next
      lane.agent.reloadClient?.()
    }
    try {
      const { rememberWorkspaceModel } = await import('./workspace-model.ts')
      await rememberWorkspaceModel(lane.cwd, next)
    } catch (error) {
      lane.output(t('模型已切换，但记录工作区默认模型失败：{error}', { error: error.message }))
    }
  }
  const tabDescriptors = () => lanes.map(lane => ({
    title: lane.title,
    busy: lane.state.busy,
    startedAt: lane.state.startedAt,
  }))

  const applyMouseReporting = enabled => {
    if (!fullscreen) return
    process.stdout.write(enabled ? '\x1b[?1000h\x1b[?1002h\x1b[?1006h' : '\x1b[?1006l\x1b[?1002l\x1b[?1000l')
  }

  let drawTimer = null
  let resizeTimer = null

  // 单 writer：所有输出先标脏，约 16ms 合并成一次绘制；非活动标签只追加输出，
  // 不排版也不绘制，切回来时整帧重画；终端初始化完成前（started）同样不画。
  const requestDraw = (lane, options: any = {}) => {
    if (!started || closed || lane.closed) return
    if (lane !== activeLane()) return
    if (options.force) {
      if (drawTimer) {
        clearTimeout(drawTimer)
        drawTimer = null
      }
      drawLane(lane, options)
      return
    }
    if (drawTimer) return
    drawTimer = setTimeout(() => {
      drawTimer = null
      if (!started || closed) return
      const current = activeLane()
      if (current) drawLane(current, {})
    }, DRAW_INTERVAL_MS)
  }

  const thinkingDisplay = (config: any = {}) => {
    const level = thinkingLevel(config ?? {})
    return t(THINKING_LABELS[level] ?? level ?? '')
  }

  async function refreshLaneModelName(lane) {
    const liveConfig = lane.config ?? config
    try {
      const loaded = await loadModelRegistry()
      const wsName = lane.unassigned ? '' : await readWorkspaceModel(lane.cwd).catch(() => '')
      const active = findActiveEntry(loaded.models, liveConfig, { name: wsName })
      lane.modelName = modelLabel(active, liveConfig.model)
    } catch {
      lane.modelName = modelLabel(null, liveConfig.model)
    }
    if (!lane.closed && !closed) requestDraw(lane)
  }

  async function syncLaneUsage(lane) {
    const session = lane.session ?? lane.agent?.session
    if (!session?.id || !session?.file) return
    try {
      const snapshot = await lane.meter.sync(session.id, session.file)
      if (lane.closed || closed) return
      lane.usage = snapshot
      requestDraw(lane)
    } catch {
      // 账本读不出来只影响页脚数字，不打断这一轮。
    }
  }

  function laneInfo(lane) {
    const liveConfig = lane.config ?? config
    const unassigned = lane.unassigned === true
    const maxContextTokens = Number(liveConfig.maxContextTokens) || 0
    return {
      model: liveConfig.model,
      modelName: lane.modelName || modelLabel(null, liveConfig.model),
      thinking: thinkingDisplay(liveConfig),
      provider: liveConfig.provider ?? 'anthropic',
      mode: lane.agent?.mode ?? lane.mode,
      // 跑着的一轮用 Agent 自己的 cwd（/cd 可能刚改过），空闲标签直接用共享 workspace。
      cwd: unassigned ? t('未指定项目') : lane.state.busy && lane.agent ? lane.agent.cwd : lane.cwd,
      branch: unassigned ? '' : lane.branch ?? '', subDirs: unassigned ? [] : lane.agent?.subDirs ?? lane.subDirs ?? [],
      version: VERSION,
      progress: lane.state.progress,
      maxContextTokens,
      usage: {
        last: lane.usage?.last ?? null,
        totals: lane.usage?.totals ?? null,
        cost: lane.usage?.cost ?? null,
        maxContextTokens,
      },
    }
  }

  function drawLane(lane, options) {
    if (fullscreen) drawFullscreen(lane, options)
    else drawDocument(lane, options)
  }

  function drawFullscreen(lane, options = {}) {
    if (closed || lane.closed) return
    const state = lane.state
    if (touch.freezeSelect(state, options)) return
    state.width = Math.max(1, process.stdout.columns || 80)
    state.height = Math.max(4, process.stdout.rows || 24)
    // 标签栏的渲染数据只在活动标签上挂载；非活动标签的 state.tabs 保持空。
    state.tabs = tabDescriptors()
    state.activeTab = active
    const info = laneInfo(lane)
    const now = Date.now()
    // 欢迎横幅是滚动内容的首块（见 tuiScrollbarLayout）：画在正文区内随转录上滚，不拼到整帧外。
    const { textWidth } = tuiContentBox(state.width)
    state.welcomeRows = renderTuiWelcomeRows(info, textWidth, VERSION, 'fullscreen')
    const frame = renderTuiFrame(state, info, now)
    state.drawAt = now
    state.scroll = frame.scroll
    const lines = frame.lines
    const changes = diffTuiFrame(state.lastFrame, lines)
    let buffer = ''
    if (changes.length) {
      buffer += `${ESC}?25l`
    }
    for (const change of changes) {
      buffer += `${ESC}${change.row};1H${ESC}2K${change.text}`
    }
    buffer += `${ESC}0m${ESC}${frame.cursorRow};${frame.cursorColumn + 1}H${ESC}?25h`
    state.lastFrame = lines
    process.stdout.write(buffer)
  }

  function drawDocument(lane, options: any = {}) {
    if (closed || lane.closed) return
    const state = lane.state
    state.width = Math.max(1, process.stdout.columns || 80)
    state.height = Math.max(4, process.stdout.rows || 24)
    const replay = options.replay === true
    if (!replay && state.printedWidth && state.printedWidth !== state.width) {
      scheduleReplay(lane)
      return
    }
    if (replay) {
      state.printedStable = 0
      state.printedBody = 0
      state.printedTail = ''
      state.printedHeader = false
    }
    const plan = renderTuiDocument(state, laneInfo(lane))
    const tail = [...plan.body, ...plan.tail, ...plan.footer].join('\n')
    let buffer = ''
    if (replay || plan.header.length || plan.newStable.length || tail !== state.printedTail) {
      buffer += `${ESC}?25l`
      if (replay) {
        buffer += `${ESC}0m${ESC}2J${ESC}H${ESC}3J`
      }
      // 光标回到 footer 顶端：body 已印行数 + 尾部固定区（进度块）行数。
      // 进度块行数固定，不随行数增长，所以这里不会因为 transcript 变长而越跳越远。
      const up = replay ? 0 : state.printedBody + plan.tail.length + plan.inputOffset
      if (up > 0) buffer += `${ESC}${up}A`
      buffer += `\r${ESC}0J`
      for (const row of plan.header) buffer += `${row}\r\n`
      for (const row of plan.newStable) buffer += `${row}\r\n`
      for (const row of plan.body) buffer += `${row}\r\n`
      for (const row of plan.tail) buffer += `${row}\r\n`
      plan.footer.forEach((row, index) => {
        buffer += index < plan.footer.length - 1 ? `${row}\r\n` : row
      })
      state.printedStable += plan.newStable.length
      state.printedBody = plan.body.length
      state.printedTail = tail
      state.printedHeader = true
      state.printedWidth = state.width
      state.printedHeight = state.height
      const back = plan.footerCount - 1 - plan.inputOffset
      if (back > 0) buffer += `${ESC}${back}A`
    }
    buffer += `${ESC}0m${ESC}${plan.cursorColumn + 1}G${ESC}?25h`
    process.stdout.write(buffer)
  }

  function scheduleReplay(lane, restart = false) {
    if (closed || lane.closed) return
    if (resizeTimer) {
      if (!restart) return
      clearTimeout(resizeTimer)
    }
    resizeTimer = setTimeout(() => {
      resizeTimer = null
      drawDocument(lane, { replay: true })
    }, RESIZE_SETTLE_MS)
  }

  // 多行粘贴落成临时文档：每段内容一个文件，等 Enter 和输入框文字一起发送。
  const pastedDocuments = createPastedDocumentStore()
  const savePastedDocument = text => pastedDocuments.save(text)

  let laneSeq = 0

  // 标签标题按工作区命名：同一工作区里的第 N 个标签叫 `工作区名 N`。
  // 序号按工作区单调递增（关掉旧标签不会把后面的标签重新编号）。
  const workspaceSeq = new Map()
  const bindWorkspace = (lane, nextCwd, unassigned = false) => bindLaneWorkspace(lane, nextCwd, { cwd, workspaceSeq, tabTitle, unassigned })

  function createLane({ resumeId = null, laneCwd = cwd, laneConfig = config, laneAdvisor = advisor, laneUnassigned = false }: any = {}) {
    const state: any = createTuiState()
    state.advisor = null
    state.commands = commandList(runtime)
    state.runtime = runtime
    state.startedAt = Date.now()
    state.nativeScroll = !fullscreen
    state.mouseAvailable = mouseAvailable()
    state.touchHost = touch.touchHost
    if (!fullscreen) state.tabs = null

    const lane: any = {
      id: (laneSeq += 1),
      title: '',
      state,
      config: { ...laneConfig },
      advisor: laneAdvisor,
      progress: createProgressState(),
      // 会话文件跟着标签自己的 cwd 走；恢复会话时由调用方传入会话记录的目录。
      session: resumeId ? new Session(laneCwd, { id: resumeId }) : new Session(laneCwd),
      messages: [],
      mode,
      cwd: laneCwd,
      unassigned: laneUnassigned,
      branch: '', subDirs: [],
      ordinal: 0,
      agent: null,
      initPromise: null,
      advisorTimer: null,
      // Agent 的 abort 是永久的：被取消过的标签下一轮必须重建 Agent。
      dead: false,
      closed: false,
      chain: Promise.resolve(),
      resolveAnswer: null,
      resolveChoice: null,
      resolvePicker: null,
      flashTimer: null,
      toolNames: new Map(),
      lastTodoCall: null,
      modelName: modelLabel(null, laneConfig.model),
      meter: createUsageMeter(),
      usage: { last: null, totals: null, cost: null },
    }
    bindWorkspace(lane, laneCwd, laneUnassigned)

    lane.pace = snapshot => {
      state.progress = snapshot
      requestDraw(lane)
    }
    lane.append = text => {
      if (closed || lane.closed) return
      appendTuiTranscript(state, text)
      requestDraw(lane)
    }
    lane.output = text => lane.append(text.endsWith('\n') ? text : text + '\n')

    lane.buildAgent = () =>
      new Agent({
        config: lane.config,
        cwd: lane.cwd,
        runtime,
        session: lane.session,
        output: lane.output,
        rawOutput: lane.append,
        mode: lane.mode,
        unattended: !interactive,
        ask: question =>
          new Promise(resolve => {
            if (closed || lane.closed) {
              resolve('n')
              return
            }
            // 提问面板占着输入区时不能再叠一条权限提示：按拒绝收尾，
            // 既不自动批准写操作，也不留下没人能回答的 Promise。
            if (state.question) {
              resolve('n')
              return
            }
            lane.resolveAnswer = resolve
            // 触屏模式下保持鼠标上报关闭：手机上要能点输入区弹输入法来回答 y/N。
            if (touch.restorePromptMouse(state)) lane.setSelectMode(false)
            state.permission = sanitizeTuiText(question)
            state.input = ''
            state.cursor = 0
            applyAwaiting(lane.progress, { waiting: true, at: Date.now() })
            lane.pace(progressSnapshot(lane.progress, Date.now()))
            closeSuggestions(state)
            requestDraw(lane, { force: true })
          }),
        askChoice: question =>
          new Promise(resolve => {
            // 已关闭或权限确认占着输入区：面板不能叠加，按已取消收尾而不是挂起。
            if (closed || lane.closed || state.permission) {
              resolve({ kind: 'cancelled' })
              return
            }
            lane.resolveChoice = resolve
            // 触屏模式同样保留：面板要能用屏幕键盘输入，退回鼠标模式反而点不出输入法。
            if (touch.restorePromptMouse(state)) lane.setSelectMode(false)
            state.question = createTuiQuestion(question)
            state.input = ''
            state.cursor = 0
            closeSuggestions(state)
            applyAwaiting(lane.progress, { waiting: true, at: Date.now() })
            lane.pace(progressSnapshot(lane.progress, Date.now()))
            requestDraw(lane, { force: true })
          }),
        events: {
          onUsage: (payload: any = {}) => {
            const session = lane.agent?.session ?? lane.session
            if (!session?.id || !session?.file) return
            const apply = async () => {
              await lane.meter.sync(session.id, session.file)
              const next = lane.meter.note(session.id, payload.usage, {
                cost: payload.cost,
                toolResultTokens: payload.toolResultTokens,
                advisor: payload.advisor === true,
                durationMs: payload.durationMs,
              })
              if (next && !closed && !lane.closed) {
                lane.usage = next
                requestDraw(lane)
              }
            }
            void apply().catch(() => {
              // 账本读取失败只影响页脚指标，不打断模型回合。
            })
            requestDraw(lane)
          },
          onAdvisor: event => {
            if (event?.phase === 'start') {
              state.advisor = {
                startedAt: Number(event.startedAt) || Date.now(),
                timeoutMs: Number(event.timeoutMs) || 120000,
              }
              if (lane.advisorTimer) clearInterval(lane.advisorTimer)
              lane.advisorTimer = setInterval(() => requestDraw(lane), 1000)
            } else {
              state.advisor = null
              if (lane.advisorTimer) clearInterval(lane.advisorTimer)
              lane.advisorTimer = null
            }
            requestDraw(lane)
          },
          onToolStart: (name, input, id) => {
            lane.toolNames.set(id ?? name, name)
            state.activeTools.push(name)
            state.toolDetail = summarizeToolInput(name, input ?? {})
            applyToolStart(lane.progress, { name, toolId: id, at: Date.now() })
            if (name === 'TodoWrite') {
              // 清单在这里就更新：TodoWrite 执行前 ctx.todos 已写入，但工具结果要等它跑完。
              lane.lastTodoCall = { name, input, id }
              applyTodos(lane.progress, input?.todos, Date.now())
            }
            lane.pace(progressSnapshot(lane.progress, Date.now()))
          },
          onToolEnd: (id, result) => {
            const name = lane.toolNames.get(id)
            lane.toolNames.delete(id)
            if (name) {
              const index = state.activeTools.lastIndexOf(name)
              if (index !== -1) state.activeTools.splice(index, 1)
            }
            if (state.activeTools.length === 0) state.toolDetail = ''
            const isError = result?.is_error === true
            // 工具失败时清单保持旧值，与 web 端一致。
            if (!isError && lane.lastTodoCall?.id === id) {
              applyTodos(lane.progress, lane.lastTodoCall.input?.todos, Date.now())
            }
            lane.lastTodoCall = null
            applyToolEnd(lane.progress, { toolId: id, isError, at: Date.now() })
            lane.pace(progressSnapshot(lane.progress, Date.now()))
          },
        },
      })

    lane.ensureAgent = () => {
      if (lane.initPromise) return lane.initPromise
      if (lane.agent && !lane.dead) return Promise.resolve(lane.agent)
      lane.initPromise = (async () => {
        try {
          const agent = lane.buildAgent()
          agent.messages = lane.messages.slice()
          agent.mode = lane.mode
          await agent.init()
          await applyAdvisorOption(agent, lane.advisor)
          if (lane.unassigned) await enterAssistant(agent, { global: true })
          lane.agent = agent
          // 初始化期间被取消：新 Agent 也要立刻作废，等下一轮再重建。
          if (lane.dead) agent.abort()
          else lane.dead = false
          return agent
        } finally {
          lane.initPromise = null
        }
      })()
      return lane.initPromise
    }

    // 命令与轮次都会改动 Agent（mode / session / messages / cwd），收尾时收回标签，
    // 这样取消后重建的 Agent 不会丢掉这些会话级状态。cwd 按标签各自记录：
    // /cd 与 /resume 改了目录之后，这个标签的后续轮次与头栏都跟着它走。
    lane.capture = agent => {
      if (!agent) return
      lane.messages = agent.messages
      lane.mode = agent.mode
      lane.session = agent.session ?? lane.session
      lane.config = agent.config ?? lane.config
      const unassigned = isUnassignedWorkspace(agent.cwd)
      lane.subDirs = unassigned ? [] : agent.subDirs ?? lane.subDirs
      bindWorkspace(lane, agent.cwd, unassigned)
      void lane.refreshBranch()
      void refreshLaneModelName(lane)
      void syncLaneUsage(lane)
    }

    lane.refreshBranch = createBranchRefresher(lane, { requestDraw, isActive: () => !closed })

    lane.setSelectMode = enabled => {
      if (!fullscreen) return
      if (state.selectMode === enabled) return
      touch.applySelect(state, enabled)
      state.scrollDrag = null
      clearTuiSelection(state.selection)
      applyMouseReporting(!enabled)
      requestDraw(lane, { force: true })
    }

    const copySelection = () => {
      const bounds = tuiSelectionBounds(state.selection)
      const click = isTuiSelectionClick(state.selection, bounds)
      const text = click ? '' : tuiSelectionTextFor(state)
      clearTuiSelection(state.selection)
      if (!text) return
      copyToClipboard(text).then(result => {
        if (closed || lane.closed) return
        state.status = result.ok ? t('已复制 {n} 个字符', { n: text.length }) : t('复制失败：{error}', { error: result.reason })
        if (lane.flashTimer) clearTimeout(lane.flashTimer)
        lane.flashTimer = setTimeout(() => {
          lane.flashTimer = null
          if (closed || lane.closed) return
          state.status = ''
          requestDraw(lane)
        }, 1600)
        requestDraw(lane)
      })
    }
    lane.copySelection = copySelection

    lane.closePicker = value => {
      if (!lane.resolvePicker) return
      const resolve = lane.resolvePicker
      lane.resolvePicker = null
      state.picker = null
      resolve(value)
    }

    // 分步输入：提示符在 footer，密钥用掩码显示；提交时只把原值交给调用方。
    lane.readText = (prompt, options: any = {}) =>
      new Promise(resolve => {
        if (closed || lane.closed) {
          resolve(null)
          return
        }
        if (state.question || state.permission) {
          resolve(null)
          return
        }
        if (lane.resolveReadText) lane.settleReadText(null)
        if (lane.resolvePicker) lane.closePicker(null)
        lane.resolveReadText = resolve
        state.readText = { prompt: String(prompt ?? ''), secret: options.secret === true }
        state.input = ''
        state.cursor = 0
        closeSuggestions(state)
        requestDraw(lane, { force: true })
      })

    lane.settleReadText = value => {
      const resolve = lane.resolveReadText
      lane.resolveReadText = null
      state.readText = null
      state.input = ''
      state.cursor = 0
      closeSuggestions(state)
      requestDraw(lane, { force: true })
      resolve?.(value)
    }

    // 面板收起统一走这里：清面板、把选择留一行在正文里、退出等待态、最后才放行 Promise。
    lane.settleQuestion = answer => {
      const panel = state.question
      state.question = null
      const resolve = lane.resolveChoice
      lane.resolveChoice = null
      if (answer.kind === 'option') {
        const label = panel?.options.find(option => option.index === answer.index)?.label ?? t('第 {n} 项', { n: answer.index })
        lane.append(`\n> ${label}\n`)
      } else if (answer.kind === 'other') {
        lane.append(`\n> ${answer.text}\n`)
      }
      // 回答之后重新计时，避免“等你确认”一直占着进度条。
      applyAwaiting(lane.progress, { waiting: false, at: Date.now() })
      lane.pace(progressSnapshot(lane.progress, Date.now()))
      resolve?.(answer)
    }

    lane.choose = (title, items, current) =>
      new Promise(resolve => {
        if (closed || lane.closed) {
          resolve(null)
          return
        }
        if (lane.resolvePicker) lane.closePicker(null)
        const list = items ?? []
        const index = Math.max(0, list.findIndex(item => item.value === current))
        state.picker = { title, items: list, index, current }
        state.input = ''
        state.cursor = 0
        closeSuggestions(state)
        lane.resolvePicker = resolve
        requestDraw(lane, { force: true })
      })

    lane.replaceTranscript = messages => {
      state.transcript = ''
      state.bottom = true
      state.scroll = 0
      state.scrollDrag = null
      clearTuiSelection(state.selection)
      const text = transcriptText(messages)
      if (text) appendTuiTranscript(state, text)
      requestDraw(lane, { force: true, replay: true })
    }

    // 粘贴的多行内容不直接进单行输入框，也不触发提交：存成临时文档等待一起发送。
    lane.addPastedDocument = text => {
      if (closed || lane.closed) return false
      const doc = savePastedDocument(text)
      state.pendingDocs.push(doc)
      state.status = t('多行内容已转为临时文档待发送，按 Enter 发送')
      requestDraw(lane)
      return true
    }
    // 剪贴板图片贴进待发送列表（Ctrl+V / /paste）；读取失败只更新状态栏。
    lane.pasteImage = () => pasteImageIntoState(state, { cwd: lane.cwd, readImage: clipboardReader, requestDraw: () => requestDraw(lane), closed: () => closed || lane.closed })
    lane.remember = text => {
      if (text) state.history.push(text)
      state.history = state.history.slice(-100)
      state.historyIndex = state.history.length
      state.draft = ''
    }

    // 运行中提交默认进队列；Ctrl+O 走 submitInterject 直接送达正在跑的一轮。
    let queueSeq = 0
    lane.queueMessage = (value, media = []) => {
      state.queued.push({ id: `q${(queueSeq += 1)}`, text: value, media })
      state.status = t('已排队 {n} 条 · Ctrl+O 插队', { n: state.queued.length })
      requestDraw(lane)
    }
    lane.submitInterject = value => {
      const text = String(value ?? '').trim()
      if (!text || !lane.agent?.interject(text)) return false
      lane.append(`\n> ${text}\n`)
      state.status = t('已插队 · 将在下一轮模型请求前送达')
      requestDraw(lane)
      return true
    }

    // 并行上限照搬 web：最多 4 个运行中任务。命令不受限（它不占运行位）。
    lane.startOrBlock = (value, media = []) => {
      if (value.startsWith('/') || canStartTask(tabDescriptors())) {
        lane.enqueue(value, media)
        return true
      }
      state.input = value
      state.cursor = Array.from(value).length
      state.status = t('最多 {n} 个任务同时运行，先等其中一个结束', { n: MAX_PARALLEL_TASKS })
      closeSuggestions(state)
      requestDraw(lane)
      return false
    }

    lane.enqueue = (value, media = []) => {
      lane.chain = lane.chain
        .then(async () => {
          if (closed || lane.closed) return
          state.status = ''
          state.permission = null
          state.busy = !value.startsWith('/')
          state.startedAt = Date.now()
          requestDraw(lane, { force: true })
          const agent = await lane.ensureAgent()
          if (closed || lane.closed) return
          if (state.busy) {
            lane.append(`\n> ${tuiUserEcho(value, media)}\n`)
            // 每一轮开始都重新计时；排队自动接上的下一轮也走这里。
            applyTurnStart(lane.progress, Date.now())
            state.usage = ''
            lane.pace(progressSnapshot(lane.progress, Date.now()))
            await sendTurn(agent, value, {
              hostName: 'tui',
              canContinue: () => state.queued.length === 0,
              media,
            })
            // /read on：这一轮收尾后在后台合成并播放最后一段回复，不阻塞输入。
            if (lane.config.voice?.autoRead && !closed && !lane.closed && !lane.dead) {
              const spoken = lastAssistantText(agent)
              if (spoken) {
                void import('./voice.ts')
                  .then(({ speakTextAloud }) => speakTextAloud(spoken, { config: lane.config }))
                  .catch(error => {
                    if (!closed && !lane.closed) lane.output(t('朗读失败：{error}', { error: error.message }))
                  })
              }
            }
          } else {
            if (typeof repl.handleReplCommand !== 'function') {
              throw new Error('src/repl.ts 必须导出 handleReplCommand(input, options)。')
            }
            lane.append('\n')
            let keepAgent = true
            if (/^\/new(?:\s|$)/.test(value)) {
              // /new 是标签级操作：document 模式会重置当前会话，旧 Agent 不能再被 capture 回来。
              keepAgent = !(await lane.startNewSession(value))
            } else {
              await repl.handleReplCommand(value, {
                agent,
                session: agent.session,
                config: lane.config,
                runtime,
                rl,
                output: lane.output,
                choose: lane.choose,
                readText: lane.readText,
                pasteImage: () => lane.pasteImage(),
                applyConfig: patch => applyLaneConfigPatch(lane, patch),
                // /mic 识别出的文字直接落进当前输入框：用户确认或修改后再按 Enter 发送。
                insertInput: text => {
                  if (closed || lane.closed) return
                  state.input = text
                  state.cursor = Array.from(text).length
                  closeSuggestions(state)
                  requestDraw(lane, { force: true })
                },
                onWorkspaceSwitch: () => lane.replaceTranscript([]),
                onResume: (_, messages) => lane.replaceTranscript(messages),
              })
            }
            if (keepAgent) {
              // /lang 等命令会切换全局语言：刷新各标签的命令表，下一帧建议列表与帮助立即用新语言。
              for (const item of lanes) item.state.commands = commandList(runtime)
              lane.capture(agent)
            }
          }
        })
        .catch(error => {
          // 取消（abort）不是错误；普通发送失败把草稿与附件回填，避免用户丢字丢图。
          if (!closed && !lane.closed && !lane.dead) restoreTuiDraftOnFailure(state, { value, media, message: t('错误：{error}', { error: error.message }), onOutput: text => lane.output(text) })
        })
        .then(() => {
          state.busy = false
          state.permission = null
          state.activeTools = []
          if (closed || lane.closed) return
          void lane.refreshBranch()
          // 默认排队：这一轮收尾后，队首自动开始下一轮（命令也按输入原样执行）。
          const next = state.queued.shift()
          if (next) {
            lane.enqueue(next.text, next.media ?? [])
            return
          }
          requestDraw(lane, { force: true })
        })
    }

    // /new：fullscreen 新开一个标签（全新会话，继承本标签的 cwd）；document 没有标签，
    // 明确提示并退回 /clear 语义：清空对话、换一个新的 Session 文件。
    lane.startNewSession = async (raw = '') => {
      const explicit = /^\s*unassigned\s*$/i.test(String(raw).replace(/^\/new\b/i, ''))
      const unassigned = explicit || lane.unassigned === true
      const targetCwd = explicit ? await ensureUnassignedWorkspaceDir() : lane.cwd
      if (fullscreen) {
        const tab: any = openNewTab(lane, { unassigned })
        tab.append(`\n· ${t('新会话 {id} · 工作目录 {cwd}', { id: tab.session.id, cwd: unassigned ? t('未指定项目') : tab.cwd })}\n`)
        if (unassigned) tab.append(`\n[assistant] ${t('未指定项目会话：可直接读取附件并生成 outputs 文件，复杂任务再派发子 Agent。')}\n`)
        return false
      }
      const fresh = new Session(targetCwd)
      lane.session = fresh
      lane.messages = []
      if (unassigned) bindWorkspace(lane, targetCwd, true)
      // 旧 Agent 属于旧会话；下一轮由 ensureAgent 用新 Session 重建。
      lane.agent = null
      lane.dead = false
      lane.replaceTranscript([])
      void syncLaneUsage(lane)
      void refreshLaneModelName(lane)
      lane.append(
        `\n· ${t('文档模式没有标签：/new 只在 --fullscreen 下新开标签；已按 /clear 语义新建会话 {id}（工作目录 {cwd}）', { id: fresh.id, cwd: unassigned ? t('未指定项目') : lane.cwd })}\n`,
      )
      return true
    }

    // 取消只影响当前标签：abort 后这个 Agent 永久失效，下一轮由 ensureAgent 重建。
    lane.cancelTurn = () => {
      if (!state.busy) return false
      lane.capture(lane.agent)
      lane.dead = true
      lane.agent?.abort()
      lane.settleQuestion({ kind: 'cancelled' })
      if (lane.resolveAnswer) {
        const resolve = lane.resolveAnswer
        lane.resolveAnswer = null
        resolve('n')
      }
      if (lane.resolveReadText) lane.settleReadText(null)
      if (lane.resolvePicker) lane.closePicker(null)
      state.activeTools = []
      state.toolDetail = ''
      state.advisor = null
      if (lane.advisorTimer) clearInterval(lane.advisorTimer)
      lane.advisorTimer = null
      state.status = t('已取消当前标签这一轮 · 下一次发送会重建 Agent')
      lane.append(`\n· ${t('已取消（仅影响当前标签）')}\n`)
      requestDraw(lane, { force: true })
      return true
    }

    lane.handleKey = key => {
      const wasSelect = state.selectMode
      if (touch.shouldLeave(state, key)) lane.setSelectMode(false)
      if (!fullscreen && NATIVE_SCROLL_KEYS.has(key)) return
      // Ctrl+V：把剪贴板里的图片放进待发送附件（纯文本仍由终端自己的粘贴通道送进来）。
      if (key === '\x16') {
        if (!state.question && !state.picker && !state.permission && !state.readText && !state.selectMode) void lane.pasteImage()
        return
      }
      // 全屏下 Esc 只取消当前标签正在跑的这一轮；文档模式保持原样（只收起补全）。
      if (
        key === '\x1b' &&
        fullscreen &&
        !wasSelect &&
        state.busy &&
        !state.question &&
        !state.picker &&
        !state.permission &&
        !state.readText &&
        !state.suggestOpen
      ) {
        lane.cancelTurn()
        return
      }
      // Ctrl+O：把输入（或队首）直接插进正在跑的一轮；空闲时等同于普通发送。
      // 放在按键解析之前拦截，避免它被当成正文写进输入框。
      if (key === '\x0f' && !state.question && !state.picker && !state.permission && !state.readText) {
        const caption = state.input.trim()
        const docs = state.pendingDocs ?? []
        const media = state.pendingMedia ?? []
        const value = composeTuiMessage(caption, docs)
        const isCommand = value.startsWith('/')
        const outgoingMedia = isCommand ? [] : media
        state.input = ''
        state.cursor = 0
        state.pendingDocs = []
        if (!isCommand) state.pendingMedia = []
        state.status = ''
        closeSuggestions(state)
        if (value || media.length) {
          if (caption) lane.remember(caption)
          if (state.busy && !outgoingMedia.length && lane.submitInterject(value)) {
            // 已送达运行中的一轮
          } else if (state.busy) {
            lane.queueMessage(value, outgoingMedia)
          } else if (!lane.startOrBlock(value, outgoingMedia) && (docs.length || outgoingMedia.length)) {
            // 并行上限挡下时把待发送文档、图片和原文字放回输入框，不能把多行全文压回单行输入。
            state.input = caption
            state.cursor = Array.from(caption).length
            state.pendingDocs = docs
            state.pendingMedia = media
          }
        } else if (state.queued.length) {
          const item = state.queued.shift()
          if (!item.media?.length && lane.submitInterject(item.text)) {
            // 已送达运行中的一轮
          } else {
            lane.queueMessage(item.text, item.media ?? [])
          }
        }
        requestDraw(lane)
        return
      }
      const action: any = reduceTuiKey(state, key, state.drawAt || Date.now())
      if (action?.type === 'paste-document') {
        lane.addPastedDocument(action.text)
        return
      }
      if (action?.type === 'switch-tab') {
        activateTab(action.index)
        return
      }
      if (action?.type === 'exit') {
        requestClose()
        return
      }
      // 分步输入期间只有提交/取消生效；编辑键已由 reduceTuiKey 写进 state.input。
      if (state.readText) {
        if (action?.type === 'submit-read') lane.settleReadText(action.value)
        else if (action?.type === 'cancel-read') lane.settleReadText(null)
        return
      }
      if (action?.type === 'toggle-select') {
        lane.setSelectMode(!state.selectMode)
        return
      }
      if (action?.type === 'copy-selection') {
        lane.copySelection()
        return
      }
      // 提问面板在场时只有面板的按键生效：普通输入与提交逻辑一律不走。
      if (state.question) {
        if (action?.type === 'pick') lane.settleQuestion(action.value)
        else if (action?.type === 'cancel') lane.settleQuestion({ kind: 'cancelled' })
        return
      }
      if (action?.type === 'pick' || action?.type === 'cancel-pick') {
        lane.closePicker(action.type === 'pick' ? action.value : null)
        return
      }
      if (action?.type !== 'submit') return
      const caption = (action.value ?? state.input).trim()
      const docs = state.pendingDocs ?? []
      const media = state.permission ? [] : state.pendingMedia ?? []
      const value = state.permission ? '' : composeTuiMessage(caption, docs)
      state.input = ''
      state.cursor = 0
      closeSuggestions(state)
      if (state.permission) {
        const answer = caption || 'n'
        state.permission = null
        state.status = ''
        lane.append(`\n> ${answer}\n`)
        const resolve = lane.resolveAnswer
        lane.resolveAnswer = null
        resolve?.(answer)
        // 确认之后重新计时，避免“等你确认”一直占着进度条。
        applyAwaiting(lane.progress, { waiting: false, at: Date.now() })
        lane.pace(progressSnapshot(lane.progress, Date.now()))
      } else if (value || media.length) {
        const isCommand = value.startsWith('/')
        const outgoingMedia = isCommand ? [] : media
        state.pendingDocs = []
        if (!isCommand) state.pendingMedia = []
        state.status = ''
        if (caption) lane.remember(caption)
        if (state.busy) {
          // 默认排队：等这一轮收尾后再自动发送，不打断当前任务。
          lane.queueMessage(value, outgoingMedia)
        } else if (!lane.startOrBlock(value, outgoingMedia) && (docs.length || outgoingMedia.length)) {
          state.input = caption
          state.cursor = Array.from(caption).length
          state.pendingDocs = docs
          state.pendingMedia = media
        }
      }
    }

    void refreshLaneModelName(lane)
    void syncLaneUsage(lane)
    return lane
  }

  // ---- 标签操作（仅 fullscreen） ----

  // 点击标签栏与 Ctrl+N/P 共用同一条切换路径：换活动标签并整帧重画。
  function activateTab(index) {
    if (!fullscreen) return false
    const next = Math.floor(Number(index))
    if (!Number.isFinite(next) || next < 0 || next >= lanes.length) return false
    if (next === active) return true
    if (drawTimer) {
      clearTimeout(drawTimer)
      drawTimer = null
    }
    const previous = activeLane()
    if (previous?.state.selectMode) {
      previous.state.selectMode = false
      previous.state.touchMode = false
      applyMouseReporting(true)
    }
    active = next
    const lane = activeLane()
    // 切回来时从头整帧重画，并把视口贴到最新输出。
    lane.state.bottom = true
    lane.state.scrollDrag = null
    lane.state.lastFrame = []
    clearTuiSelection(lane.state.selection)
    requestDraw(lane, { force: true })
    return true
  }

  function switchTab(delta) {
    if (!fullscreen || lanes.length < 2) return
    activateTab(cycleTab(lanes.length, active, delta))
  }

  function createTab() {
    if (!fullscreen) return
    openNewTab(activeLane())
  }

  // 新标签继承创建时那个标签的 cwd 与模型（每个标签有独立工作区、Session 与 config）。
  function openNewTab(parent, { unassigned = parent?.unassigned === true }: any = {}) {
    const lane: any = createLane({
      laneCwd: unassigned ? unassignedWorkspaceDir() : parent?.cwd ?? cwd,
      laneConfig: parent?.config ?? config,
      laneAdvisor: parent?.advisor ?? advisor,
      laneUnassigned: unassigned,
    })
    lane.branch = unassigned ? '' : parent?.branch ?? ''
    lane.subDirs = unassigned ? [] : parent?.subDirs ?? []
    if (!unassigned) void lane.refreshBranch()
    const next = addTab(lanes, lane)
    lanes.splice(0, lanes.length, ...next.tabs)
    active = next.active
    lane.state.lastFrame = []
    // 新标签的 Agent 立刻初始化；失败时只在它自己的正文里报错。
    lane.ensureAgent().catch(error => lane.output(t('错误：{error}', { error: error.message })))
    requestDraw(lane, { force: true })
    return lane
  }

  function closeActiveTab() {
    if (!fullscreen) return
    const lane = activeLane()
    if (!lane) return
    if (lanes.length === 1) {
      lane.state.status = t('只剩一个标签，不能关闭')
      requestDraw(lane)
      return
    }
    closeLane(lane)
    const next = closeTab(lanes, active, active)
    lanes.splice(0, lanes.length, ...next.tabs)
    active = next.active
    const current = activeLane()
    current.state.bottom = true
    current.state.lastFrame = []
    clearTuiSelection(current.state.selection)
    requestDraw(current, { force: true })
  }

  function handleTabKey(key) {
    if (!fullscreen) return false
    if (key === '\x14') {
      createTab()
      return true
    }
    if (key === '\x17') {
      closeActiveTab()
      return true
    }
    if (key === '\x0e') {
      switchTab(1)
      return true
    }
    if (key === '\x10') {
      switchTab(-1)
      return true
    }
    return false
  }

  // 关标签或退出：中止该 Agent，并把悬着的权限 / 提问按拒绝与取消收尾。
  function closeLane(lane) {
    lane.closed = true
    // 关标签也要让尚在初始化中的 Agent 作废，避免它初始化完继续跑。
    lane.dead = true
    lane.agent?.abort()
    if (lane.resolveAnswer) {
      const resolve = lane.resolveAnswer
      lane.resolveAnswer = null
      resolve('n')
    }
    if (lane.resolveChoice) {
      const resolve = lane.resolveChoice
      lane.resolveChoice = null
      resolve({ kind: 'cancelled' })
    }
    if (lane.resolvePicker) {
      const resolve = lane.resolvePicker
      lane.resolvePicker = null
      resolve(null)
    }
    if (lane.resolveReadText) {
      const resolve = lane.resolveReadText
      lane.resolveReadText = null
      resolve(null)
    }
    lane.state.permission = null
    lane.state.question = null
    lane.state.picker = null
    lane.state.readText = null
    lane.state.scrollDrag = null
    lane.state.selectMode = false
    lane.state.touchMode = false
    clearTuiSelection(lane.state.selection)
    if (lane.flashTimer) {
      clearTimeout(lane.flashTimer)
      lane.flashTimer = null
    }
  }

  let spinnerTimer = null
  let escTimer = null

  function requestClose() {
    if (closed) return
    // 先把待合并的最后一帧画出去（例如 /exit 之前的 "Session saved"），
    // 关闭后再清掉定时器，否则这一帧会被丢掉。
    if (drawTimer) {
      clearTimeout(drawTimer)
      drawTimer = null
    }
    const last = activeLane()
    if (last) drawLane(last, { force: true })
    closed = true
    for (const lane of lanes) closeLane(lane)
    if (spinnerTimer) {
      clearInterval(spinnerTimer)
      spinnerTimer = null
    }
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = null
    }
    if (escTimer) {
      clearTimeout(escTimer)
      escTimer = null
    }
    if (drawTimer) {
      clearTimeout(drawTimer)
      drawTimer = null
    }
    // chain.then 等 enqueue 的 promise 结束；但真实终端里 chain 可能因
    // agent.abort() 或未处理的 rejection 而不 resolve，导致 done 永远悬着、
    // finally 不执行、alt-screen 不退出。这里加一个兜底：chain 结束后立刻 finish，
    // 同时 setTimeout 确保即使 chain 卡住也能在下一 tick 退出。
    const tailLane = lanes[lanes.length - 1]
    const tail = tailLane?.chain ?? Promise.resolve()
    tail.then(
      () => finishOnce(0),
      () => finishOnce(0),
    )
    setTimeout(() => finishOnce(0), 0)
  }
  const rl = { close: requestClose }

  // 恢复会话时以会话记录里的目录为准（startCwd 已在入口解析并应用工作区模型）。
  const first: any = createLane({ resumeId: resumeSessionId, laneCwd: startCwd })
  lanes.push(first)
  active = 0
  await first.ensureAgent()
  if (role === 'router') {
    await enterAssistant(first.agent)
    first.append(`\n[assistant] ${t('助理模式：只做编排，任务派发给项目与子 Agent。')}\n`)
  }
  if (resumeSessionId) first.agent.restoreMessages(await Session.resumeMessages(startCwd, resumeSessionId))
  first.capture(first.agent)
  await first.refreshBranch()
  if (first.agent.messages.length > 0) first.append(`\n${transcriptText(first.agent.messages)}\n`)

  // TUI 开着时也充当定时任务宿主：到点的任务在后台用独立 Agent 执行，
  // 正文落在它自己的会话文件里，当前标签只收开始/结束摘要（不抢终端主屏）。
  const cron = interactive
    ? startInteractiveCron({
        cwd: startCwd,
        getConfig: () => activeLane()?.config ?? config,
        getRuntime: () => runtime,
        notify: text => {
          if (closed) return
          const lane = activeLane()
          if (lane) lane.append(`\n${text}\n`)
        },
      })
    : null

  const decoder = new StringDecoder('utf8')
  let pendingKeys = ''
  const onData = data => {
    if (closed) return
    if (escTimer) {
      clearTimeout(escTimer)
      escTimer = null
    }
    const raw = pendingKeys + decoder.write(data)
    // 未启用括号粘贴的终端会把整段粘贴塞进同一个数据块：带换行且后面还有内容时按文档处理。
    const pasteLane = activeLane()
    if (pendingKeys === '' && pasteLane && looksLikeBareMultilinePaste(raw)) {
      const s = pasteLane.state
      if (!s.readText && !s.picker && !s.question && !s.permission && !s.selectMode) {
        pasteLane.addPastedDocument(raw)
        if (!closed) requestDraw(pasteLane)
        return
      }
    }
    const parsed = parseKeys(raw)
    pendingKeys = parsed.pending
    for (const key of parsed.keys) {
      if (closed) break
      // 标签快捷键先于输入框：Ctrl+T/W/N/P 不进正文，也不受面板遮挡。
      if (handleTabKey(key)) continue
      const lane = activeLane()
      if (lane) lane.handleKey(key)
    }
    if (pendingKeys === '\x1b') {
      escTimer = setTimeout(() => {
        escTimer = null
        if (closed || pendingKeys !== '\x1b') return
        pendingKeys = ''
        const lane = activeLane()
        lane?.handleKey('\x1b')
        if (!closed && lane) requestDraw(lane, { force: true })
      }, 40)
    }
    const lane = activeLane()
    if (!closed && lane) requestDraw(lane)
  }

  const onResize = () => {
    const lane = activeLane()
    if (!lane) return
    const state = lane.state
    state.bottom = true
    state.scrollDrag = null
    clearTuiSelection(state.selection)
    state.lastFrame = []
    if (fullscreen) {
      requestDraw(lane, { force: true })
      return
    }
    const width = Math.max(1, process.stdout.columns || 80)
    const height = Math.max(4, process.stdout.rows || 24)
    if (state.printedWidth === width && state.printedHeight === height) {
      requestDraw(lane, { force: true })
      return
    }
    scheduleReplay(lane, true)
  }

  // 不能用 isPaused() 判断“进来前是否有人读 stdin”：从没被读过的 stdin 的 flowing 是 null，
  // isPaused() 同样返回 false，按它恢复就会漏掉 pause()，/exit 之后 stdin 仍在读，进程退不出去。
  const stdinWasFlowing = process.stdin.readableFlowing === true
  try {
    process.stdin.setRawMode(true)
    process.stdin.on('data', onData)
    process.stdout.on('resize', onResize)
    process.stdin.resume()
    // 开启括号粘贴：多行粘贴整段到达，由 keys.ts 识别为临时文档，不把内部换行当回车提交。
    process.stdout.write('\x1b[?2004h')
    if (fullscreen) process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[2J')
    else {
      first.state.printedStable = 0
      first.state.printedBody = 0
      first.state.printedTail = ''
      process.stdout.write('\x1b[?25l\x1b[2J\x1b[H')
    }
    first.state.lastFrame = []
    applyMouseReporting(true)
    started = true
    requestDraw(first, { force: true })
    spinnerTimer = setInterval(() => {
      if (closed) return
      const lane = activeLane()
      if (!lane || touch.restorePromptMouse(lane.state)) return
      // 任一标签在跑都重画活动标签：标签栏的耗时/忙标记才能走动。
      if (lanes.some(item => item.state.busy)) requestDraw(lane)
    }, 120)
    return await done
  } finally {
    cron?.stop()
    if (spinnerTimer) clearInterval(spinnerTimer)
    if (escTimer) clearTimeout(escTimer)
    if (resizeTimer) clearTimeout(resizeTimer)
    if (drawTimer) clearTimeout(drawTimer)
    for (const lane of lanes) {
      if (lane.flashTimer) clearTimeout(lane.flashTimer)
    }
    process.stdin.off('data', onData)
    process.stdout.off('resize', onResize)
    process.stdin.setRawMode(false)
    if (!stdinWasFlowing) process.stdin.pause()
    process.stdout.write('\x1b[?2004l')
    pastedDocuments.cleanup()
    if (fullscreen) process.stdout.write('\x1b[0m\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?25h\x1b[?1049l')
    else process.stdout.write('\x1b[0m\x1b[?25h\r\n')
  }
}
