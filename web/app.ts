
import { sseMessages } from '/core/sse.ts'
import { WEB_EVENTS as E } from '/core/protocol.ts'
import { commandPrompt, parseCommand } from '/core/commands.ts'
import { toolLabel } from './format.ts'
import {
  copyText,
  createAgentTurn,
  createAssistantTurn,
  createFileSummary,
  createNote,
  createToolCard,
  createUserMessage,
  icon,
  renderPalette,
  renderSessions,
  setSpeakButton,
  showToast,
} from './view.ts'
import { MicRecorder } from './voice.ts'
import { createSidePanel } from './panel.ts'
import { createQuestionCard } from './question.ts'
import { createProviderPanel } from './provider.ts'
import { createAcpPanel } from './acp.ts'
import { createCronModal } from './cron-modal.ts'
import { createDockSwitch } from './dock-switch.ts'
import { createHeadClusters } from './head-clusters.ts'
import { createThreadBar } from './thread-bar.ts'
import { createStatusBar } from './status-bar.ts'
import { isLongPaste, normalizePastedDocument, pasteDocumentName } from './paste-doc.ts'
import { clipboardImageFiles, IMAGE_FILE_RE, queuePastedImages } from './paste-image.ts'
import { createViewportSync } from './viewport.ts'
import { initTheme, flipTheme } from './theme.ts'
import { getLanguage, parseLanguage } from '/core/i18n.ts'
import { applyWebLanguage, initWebI18n, localizeDom, translateWebText } from './i18n.ts'
import { createWorkspaceDialog } from './workspace-dialog.ts'
import { createWorkspaceDirs } from './workspace-dirs.ts'
import { recoverTaskStream, shouldRecoverStream } from './stream-recovery.ts'
import { runWebAdvisorCommand } from './advisor-command.ts'
import { refreshMermaidTheme } from './mermaid.ts'
import { createRequestEpoch } from './request-gate.ts'
import { collectToolResults, restoredToolCardFinish } from './tool-pairing.ts'
import { rollbackRejectedSubmit } from './submit-rollback.ts'

const $ = selector => document.querySelector(selector)
let workspaceDialog = null
let workspaceDirs = null
const resumeEpoch = createRequestEpoch()

const els = {
  shell: $('#shell'),
  splitSidebar: $('#split-sidebar'),
  splitPanel: $('#split-panel'),
  threadPane: $('.thread-pane'),
  headToggle: $('#head-toggle'),
  jumpLatest: $('#jump-latest'),
  log: $('#log'),
  intro: $('#intro'),
  introOpen: $('#intro-open'),
  introCwd: $('#intro-cwd'),
  input: $('#input'),
  send: $('#send'),
  mic: $('#dock-mic'),
  micLabel: $('#dock-mic-label'),
  stop: $('#stop'),
  interject: $('#interject'),
  runToggle: $('#dock-run-toggle'),
  runGroup: $('#dock-run-group'),
  queue: $('#send-queue'),
  newChat: $('#new-chat'),
  sessionList: $('#session-list'),
  sessionFilter: $('#session-filter'),
  archivedToggle: $('#archived-toggle'),
  archivedCount: $('#archived-count'),
  sessionTitle: $('#session-title'),
  mode: $('#mode'),
  modeLabel: $('#mode-label'),
  modeMenu: $('#mode-menu'),
  model: $('#model'),
  acp: $('#acp'),
languageToggle: $('#language-toggle'),
  languageLabel: $('#language-label'),
  headAssistantToggle: $('#head-assistant-toggle'),
  assistantToggle: $('#assistant-toggle'),
  assistantAutonomy: $('#assistant-autonomy'),
  badge: $('#badge'),
  permission: $('#permission'),
  permissionQuestion: $('#permission-question'),
  sidebar: $('#sidebar'),
  panel: $('#panel'),
  scrim: $('#scrim'),
  panelToggle: $('#panel-toggle'),
  panelClose: $('#panel-close'),
  timelineOpen: $('#timeline-open'),
  sidebarOpen: $('#sidebar-open'),
  sidebarClose: $('#sidebar-close'),
  sidebarCollapse: $('#sidebar-collapse'),
  sidebarReopen: $('#sidebar-reopen'),
  themeToggle: $('#theme-toggle'),
  workspaceLabel: $('#workspace-label'),
  workspaceOpen: $('#workspace-open'),
  slashHint: $('#slash-hint'),
  attachHint: $('#attach-hint'),
  cronAttachHint: $('#cron-attach-hint'),
  cronPrompt: $('#cron-prompt'),
  cronAttachments: $('#cron-attachments'),
  attach: $('#attach'),
  attachPanel: $('#attach-panel'),
  attachResize: $('#attach-resize'),
  attachFile: $('#attach-file'),
  attachments: $('#attachments'),
  workspace: $('#workspace'),
  workspaceTitle: $('#workspace-title'),
  workspaceForm: $('#workspace-form'),
  workspaceInput: $('#workspace-input'),
  workspaceList: $('#workspace-list'),
  workspaceNote: $('#workspace-note'),
  workspaceUp: $('#workspace-up'),
  workspaceHome: $('#workspace-home'),
  workspaceHere: $('#workspace-here'),
  workspaceGo: $('#workspace-go'),
  workspaceCancel: $('#workspace-cancel'),
  workspaceClose: $('#workspace-close'),
  palette: $('#palette'),
  paletteTitle: $('#palette-title'),
  paletteNote: $('#palette-note'),
  paletteList: $('#palette-list'),
  qnav: $('#qnav'),
  qnavRail: $('#qnav-rail'),
  qnavList: $('#qnav-list'),
  qnavCount: $('#qnav-count'),
}

const state: any = {
  busy: false,
  connected: false,
  ready: false,
  mock: false,
  language: 'zh',
  mode: 'default',
  model: '',
  modelName: '',
  thinking: 'auto',
  cwd: '',
  unassigned: false,
  sessionId: '',
  sessionTitle: '',
  sessions: [],
  // 服务端每个会话最多一个任务；这里只记“谁还在跑”，与当前看哪一页无关。
  tasks: new Map(),
  // 当前会话排队中的消息：默认等这一轮结束再发，也可以手动插队。
  queued: [],
  stream: null,
  recovering: false,
  history: null,
  collapsed: new Set(),
  searchCollapsed: new Set(),
  showArchived: false,
  readOnly: false,
  // 语音：/api/state 与 /api/voice 下发的状态；播放器全局只保留一个，同一时间只播放一段。
  voice: null,
  transcribing: false,
  player: null,
  speakingButton: null,
  speakPending: null,
  speakUrl: '',
  speakToken: 0,
  modes: [],
  commands: [],
  commandsError: '',
  choices: {},
  lastAnswer: '',
  // 本轮回答末尾那一行（模型 / 速率 / 费用 / 时间）：由最后一帧 usage 带上，收尾时贴进 turn。
  turnMeta: null,
  paletteItems: [],
  paletteIndex: 0,
  paletteBase: '',
  attachments: [],
  // 过长粘贴按顺序落成 paste-N.md 并挂成待发送的临时文档；保存期间先攒成一条链，发送前等它落定。
  pasteSeq: 0,
  pasteUploads: 0,
  pasteChain: Promise.resolve(),
  attachOpen: false,
  attachPanel: '',
  attachData: null,
  attachLoading: false,
  attachError: '',
  attachWarming: false,
  attachRequest: 0,
  attachQuery: '',
  uploading: 0,
  folderListing: null,
  folderPath: '',
  folderRoots: false,
  folderMode: 'link',
  folderScan: null,
  folderBusy: false,
  folderError: '',
  folderRequest: 0,
  folderScanRequest: 0,
  // 读取会话：浏览白名单目录里的 .jsonl / .md / .jsonl.zstd，读进来的节选由服务端写进当前会话上下文。
  recallListing: null,
  recallPath: '',
  recallBusy: false,
  recallError: '',
  recallRequest: 0,
  // 读取会话的两个视图：会话目录（档案）与选择根目录（白名单管理）。
  recallTab: 'dir',
  recallRootsInfo: null,
  recallRootListing: null,
  recallRootPath: '',
  recallRootRoots: false,
  recallRootBusy: false,
  recallRootError: '',
  recallRootRequest: 0,
  recallRootRootsRequest: 0,
  recallRootDraft: '',
  dirRequest: 0,
  dirTimer: 0,
  workspaceDir: '',
  subDirs: [],
  workspaceParent: '',
  // 从定时任务弹窗打开目录选择器时，存入等待结果的 resolve；null 表示普通新建工作区。
  workspacePicker: null,
  permissionId: null,
  toolNodes: new Map(),
  turn: null,
  frame: 0,
  pendingText: '',
  // 助理模式：开关状态跟随服务端，路由表只在需要展示时才读。
  assistant: false,
  assistantAutonomy: false,
  registry: { projects: [], agents: [] },
  // 执行 Agent 的输出块按来源归档；流式碎片先攒着，一帧一次重绘。
  agentBlocks: new Map(),
  pendingTimeline: new Map(),
  timelineFrame: 0,
  readyPolls: 0,
  token: readToken(),
  taskFilesStarted: false,
  // 当前打开的工具栏：没有自然语言正文时，后续命令（含不同来源）继续落进同一个框。
  openToolHost: null,
  // 附件面板有两个落点：输入坞那条消息，或定时任务弹窗里的任务内容。
  attachTarget: 'chat',
  cronAttachments: [],
}

const sidePanel = createSidePanel({
  root: els.panel,
  api,
  headers,
  getCwd: () => state.cwd,
  getSessionId: () => state.readOnlyRecord?.id || state.sessionId,
  onManualCron: () => openCronModal(),
  onAssistantCron: () => startAssistantCron(),
  onEditCron: job => openCronModal(job),
  // 点定时任务列表的一行 = 点会话列表里的那条会话：直接切到它最近一次运行的记录页面。
  onOpenCronSession: async id => {
    await resume(id)
    sidePanel.refreshCron()
  },
  onExtensionsChanged: (type, name, enabled) => {
    state.attachData = null
    // 面板里关掉已经附到消息上的技能/MCP，chip 也要一起撤掉，避免消息还要求加载它。
    if (!enabled) {
      const kind = type === 'skill' ? 'skill' : 'mcp'
      const index = state.attachments.findIndex(item => item.kind === kind && item.name === name)
      if (index !== -1) removeAttachment(index)
      const cronIndex = state.cronAttachments.findIndex(item => item.kind === kind && item.name === name)
      if (cronIndex !== -1) removeAttachment(cronIndex, 'cron')
    }
    if (state.attachOpen) loadAttachData({ silent: true, force: true })
  },
})

const cronModal = createCronModal({
  api,
  buildPrompt: text => outgoingMessage(text, state.cronAttachments),
  canBindSession: () => !state.readOnlyRecord,
  getCurrentModel: () => state.modelName || state.model || '',
  getCurrentWorkspace: () => state.cwd,
  pickWorkspace: initial => openWorkspacePicker(initial),
  onOpen: () => {
    state.cronAttachments = []
    renderCronAttachments()
  },
  onClose: () => {
    if (state.attachTarget === 'cron') closeAttach()
  },
  onSaved: (job, { updated }) => {
    showToast(`${updated ? '已保存' : '已创建'}定时任务：${job.name || job.id}`)
    sidePanel.setTab('cron')
    sidePanel.refreshCron()
  },
})

const questionCard = createQuestionCard({
  root: $('#question'),
  // 提交统一走 api()：token 头与错误文案只有一处，卡片模块不自己发请求。
  submit: body => api('/api/question', { method: 'POST', body }),
  onError: message => {
    // 卡片已经过期（别处答过/任务已收尾）：收起卡片，不要把服务端的英文 404 甩给用户。
    if (/no pending (permission|question)/.test(message)) {
      questionCard.hide()
      hidePermission()
      addLog('这条确认已经处理过了')
      return
    }
    addError(message)
  },
})

// 模型面板与输入坞那两颗切换按钮改的都是服务端配置：这里只负责把结果画回按钮。
// 顶栏那枚胶囊只写「模型设置」，当前用的是哪个模型交给输入坞那两颗按钮去显示。
function paintModel(info: any = {}) {
  state.model = info.model ?? state.model
  state.modelName = info.modelName ?? state.modelName
  if (info.thinking) state.thinking = info.thinking
  els.model.title = `模型设置 · 当前：${state.modelName || '未知'}${state.model ? `（${state.model}）` : ''} · 点击查看现有模型，或添加一个`
  dockSwitch.setModel(state.modelName, state.model)
  dockSwitch.setThinking(state.thinking)
  // 换模型或改上下文长度时，状态栏的占比要按新上限重算。
  if (info.maxContextTokens !== undefined) statusBar.setLimit(info.maxContextTokens)
}

function paintAdvisor(info: any = {}) {
  dockSwitch.setAdvisor(info)
}

const VOICE_MISSING_LABELS = {
  baseUrl: '接口地址',
  apiKey: 'API Key',
  asrModel: 'ASR 模型',
  ttsModel: 'TTS 模型',
  ttsVoice: 'TTS 音色',
}

function voiceGaps(info, keys) {
  const missing = new Set(info?.missing ?? [])
  return keys.filter(key => missing.has(key)).map(key => VOICE_MISSING_LABELS[key] ?? key)
}

// 输入坞左下角的录音按钮：idle（录音）/ recording（停止 0:12）/ transcribing（识别中）。
function setMicUi(mode = 'idle', label = '') {
  if (!els.mic) return
  const recording = mode === 'recording'
  const transcribing = mode === 'transcribing'
  els.mic.classList.toggle('is-recording', recording)
  els.mic.classList.toggle('is-loading', transcribing)
  els.mic.setAttribute('aria-pressed', String(recording))
  els.mic.disabled = state.readOnly || transcribing
  const text = label || (recording ? '停止 0:00' : transcribing ? '识别中' : '录音')
  if (els.micLabel) els.micLabel.textContent = text
  const use = els.mic.querySelector('use')
  if (use) use.setAttribute('href', recording ? '#i-stop' : '#i-mic')
  if (!recording && !transcribing) {
    const info = state.voice ?? {}
    els.mic.title = info.asrReady
      ? `语音输入：点击开始录音，再点一次结束并识别（/mic · ${info.recordSeconds ?? 10} 秒上限）`
      : `语音输入未就绪：缺少 ${voiceGaps(info, ['baseUrl', 'apiKey', 'asrModel']).join('、') || '语音配置'} · 点击打开语音设置`
  } else if (recording) {
    els.mic.title = '点击结束录音并识别；再点一次会立即上传转写'
  } else {
    els.mic.title = '正在识别录音…'
  }
}

function paintVoice(info: any = {}) {
  if (!info || typeof info !== 'object') return
  state.voice = info
  if (els.mic && !mic.recorder && !state.transcribing) setMicUi('idle')
}

// 浏览器端录音会话；recorder 非空即正在录，上限秒数来自配置（1–60）。
const mic: any = { recorder: null, since: 0, timer: 0, limit: 10000 }

function stopMicClock() {
  if (mic.timer) clearInterval(mic.timer)
  mic.timer = 0
}

function tickMic() {
  if (!mic.recorder) return
  const elapsed = Date.now() - mic.since
  const total = Math.floor(elapsed / 1000)
  const clock = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
  if (els.micLabel) els.micLabel.textContent = `停止 ${clock}`
  if (elapsed >= mic.limit) stopMicAndTranscribe()
}

async function toggleMic() {
  if (state.readOnly) {
    showToast('归档记录为只读，请先恢复或新建任务')
    return
  }
  if (mic.recorder) {
    await stopMicAndTranscribe()
    return
  }
  if (state.transcribing) return
  const info = state.voice ?? {}
  if (!info.asrReady) {
    showToast(`语音识别未就绪：缺少 ${voiceGaps(info, ['baseUrl', 'apiKey', 'asrModel']).join('、') || '语音配置'}，已打开语音设置`)
    providerPanel.openVoice?.()
    return
  }
  const recorder = new MicRecorder()
  try {
    await recorder.start()
  } catch (error) {
    showToast(`无法开始录音：${error.message}`)
    return
  }
  mic.recorder = recorder
  mic.since = Date.now()
  mic.limit = Math.max(1, Math.min(60, Number(info.recordSeconds) || 10)) * 1000
  setMicUi('recording', '停止 0:00')
  stopMicClock()
  mic.timer = setInterval(tickMic, 250)
}

function insertTranscript(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return
  const current = els.input.value
  els.input.value = current && !/\s$/.test(current) ? `${current} ${clean}` : `${current}${clean}`
  resizeInput()
  syncPalette()
  els.input.focus()
  const end = els.input.value.length
  els.input.setSelectionRange(end, end)
}

async function transcribeBlob({ blob, format }) {
  const response = await fetch(`/api/voice/transcribe?format=${encodeURIComponent(format || 'wav')}`, {
    method: 'POST',
    headers: { ...headers(), 'content-type': blob.type || 'audio/wav' },
    body: blob,
  })
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok) throw new Error(payload?.error ?? `${response.status} ${response.statusText}`)
  return payload ?? {}
}

async function stopMicAndTranscribe() {
  const recorder = mic.recorder
  if (!recorder) return
  mic.recorder = null
  stopMicClock()
  const elapsed = Date.now() - mic.since
  state.transcribing = true
  setMicUi('transcribing')
  try {
    let recorded
    try {
      recorded = await recorder.stop()
    } catch (error) {
      throw new Error(`录音失败：${error.message}`)
    }
    if (elapsed < 350) throw new Error('录音太短，请说完再点结束')
    const payload = await transcribeBlob(recorded)
    const text = String(payload.text ?? '').trim()
    if (!text) {
      showToast('没有识别到语音内容')
      return
    }
    insertTranscript(text)
    showToast('已识别并填入输入框')
  } catch (error) {
    showToast(`语音识别失败：${error.message}`)
  } finally {
    state.transcribing = false
    setMicUi('idle')
  }
}

// 朗读：服务端合成音频（已去 Markdown），浏览器用 Audio 播放；同一时间只播放一段。
function stopSpeaking() {
  state.speakToken += 1
  const audio = state.player
  state.player = null
  if (audio) {
    try {
      audio.pause()
      audio.removeAttribute('src')
      audio.load?.()
    } catch {
      // 已经停止
    }
  }
  if (state.speakUrl) {
    URL.revokeObjectURL(state.speakUrl)
    state.speakUrl = ''
  }
  const button = state.speakingButton ?? state.speakPending
  state.speakingButton = null
  state.speakPending = null
  if (button) setSpeakButton(button, 'idle')
}

async function speakText(text, button = null) {
  const raw = String(text ?? '').trim()
  if (!raw) return
  // 再点同一颗按钮：正在播放或合成中就是「停止」。
  if (button && (state.speakingButton === button || state.speakPending === button)) {
    stopSpeaking()
    return
  }
  stopSpeaking()
  const info = state.voice ?? {}
  if (!info.ttsReady) {
    showToast(`语音朗读未就绪：缺少 ${voiceGaps(info, ['baseUrl', 'apiKey', 'ttsModel', 'ttsVoice']).join('、') || '语音配置'}，已打开语音设置`)
    providerPanel.openVoice?.()
    return
  }
  const token = ++state.speakToken
  state.speakPending = button
  if (button) setSpeakButton(button, 'loading')
  try {
    const response = await fetch('/api/voice/tts', {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({ text: raw.slice(0, 12000) }),
    })
    if (!response.ok) {
      let message = `${response.status} ${response.statusText}`
      try {
        message = (await response.json())?.error ?? message
      } catch {
        // 非 JSON 错误体：沿用 HTTP 状态文案
      }
      throw new Error(message)
    }
    const blob = await response.blob()
    if (token !== state.speakToken) return
    const url = URL.createObjectURL(blob)
    const audio = new Audio(url)
    state.player = audio
    state.speakUrl = url
    state.speakingButton = button
    state.speakPending = null
    if (button) setSpeakButton(button, 'speaking')
    const finish = () => {
      if (token !== state.speakToken) return
      stopSpeaking()
    }
    audio.addEventListener('ended', finish)
    audio.addEventListener('error', () => {
      if (token !== state.speakToken) return
      stopSpeaking()
      showToast('音频播放失败')
    })
    await audio.play()
  } catch (error) {
    if (token !== state.speakToken) return
    stopSpeaking()
    addError(`朗读失败：${error.message}`)
  }
}

const speakAction = (text, button) => speakText(text, button)

const providerPanel = createProviderPanel({
  api,
  onChanged: paintModel,
  onVoiceChanged: paintVoice,
})

const dockSwitch = createDockSwitch({ api, onChanged: paintModel })

const acpPanel = createAcpPanel({ api })

// 顶栏右侧两组折叠工具：设置（ACP / 模型设置）与助理（助理 / 全权代理）。
const headClusters = createHeadClusters()

// 顶栏工作区栏：目录按钮（打开工作区）与紧挨着的 git 分支按钮 / 新建分支浮层。
const threadBar = createThreadBar({ api, showToast, addNote, addError, shortPath, getCwd: () => state.cwd, isUnassigned: () => state.unassigned, pickWorkspace: () => openWorkspace() })

// 顶栏下沿的小把手：收起后按钮留在内容顶部，点一下恢复顶栏。
function setHeadHidden(hidden) {
  els.threadPane.classList.toggle('is-head-hidden', hidden)
  els.headToggle.setAttribute('aria-expanded', String(!hidden))
  const label = hidden ? '展开顶栏' : '收起顶栏'
  els.headToggle.setAttribute('aria-label', label)
  els.headToggle.title = label
  syncJumpLatest()
}
els.headToggle.addEventListener('click', () => {
  setHeadHidden(!els.threadPane.classList.contains('is-head-hidden'))
})

const statusBar = createStatusBar()

// 输入坞的两组动作（模型/思考/顾问、插队/停止）：收不收折由 CSS 的容器查询按输入坞宽度决定，
// 这里只管点开的那张卡片。宽输入坞下卡片根节点是 display: contents，开合状态不参与布局。
const dockClusters = [...(document.querySelectorAll('.dock-cluster') as any)].map((group: any) => {
  const toggle = group.querySelector('.dock-cluster-toggle')
  const tray = group.querySelector('.dock-cluster-tray')

  function close() {
    if (group.dataset.open !== 'true') return
    group.dataset.open = 'false'
    toggle.setAttribute('aria-expanded', 'false')
  }

  function open() {
    for (const other of dockClusters) if (other.group !== group) other.close()
    group.dataset.open = 'true'
    toggle.setAttribute('aria-expanded', 'true')
  }

  toggle.addEventListener('click', () => (group.dataset.open === 'true' ? close() : open()))
  // 卡片是浮层：Tab 走出去就收起。点在卡片空白处（焦点落到 body）不算走出去。
  tray.addEventListener('focusout', (event: any) => {
    if (!event.relatedTarget || group.contains(event.relatedTarget)) return
    close()
  })

  return { group, toggle, tray, close }
})

const runCluster = dockClusters.find(cluster => cluster.group.id === 'dock-run-group')

function closeDockClusters() {
  for (const cluster of dockClusters) cluster.close()
}

document.addEventListener('mousedown', (event: any) => {
  if (event.target.closest('.dock-cluster')) return
  closeDockClusters()
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeDockClusters()
})
// 插队与停止只在这一轮运行里有意义：点完就收起，别把卡片留在正文上方。
runCluster?.tray.addEventListener('click', (event: any) => {
  if (event.target.closest('.btn')) runCluster.close()
})

// 变宽后两组摊回行内，清掉展开状态；否则下次再变窄会凭空挂出一张没人打开的卡片。
const dockBox = $('.dock-box')
if (dockBox && dockClusters.length) {
  new ResizeObserver(() => {
    if (getComputedStyle(dockClusters[0].toggle).display !== 'none') return
    closeDockClusters()
  }).observe(dockBox)
}

function readToken() {
  const url = new URL(location.href)
  const fromQuery = url.searchParams.get('token')
  if (fromQuery) {
    sessionStorage.setItem('geini.token', fromQuery)
    url.searchParams.delete('token')
    history.replaceState(null, '', url.pathname + (url.search ?? '') + url.hash)
    return fromQuery
  }
  return sessionStorage.getItem('geini.token') ?? ''
}

function headers(json = false) {
  const out: any = {}
  if (json) out['content-type'] = 'application/json'
  if (state.token) out.authorization = `Bearer ${state.token}`
  return out
}

async function api(path, { method = 'GET', body }: any = {}) {
  const response = await fetch(path, {
    method,
    headers: headers(body !== undefined),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let payload = null
  try {
    payload = await response.json()
  } catch {
  }
  if (!response.ok) throw new Error(payload?.error ?? `${response.status} ${response.statusText}`)
  return payload ?? {}
}

async function extensions() {
  try {
    return await api('/api/extensions')
  } catch (error) {
    return { ok: false, error: error.message }
  }
}

async function toggleExtension(type, name, enabled, { selected = false, description = '', tools = 0 }: any = {}) {
  const payload = await api('/api/extensions', {
    method: 'POST',
    body: { type, name, enabled, selected: enabled && selected },
  })
  state.attachData = await extensions()
  if (state.attachOpen) renderAttachPanel()
  sidePanel.loadExtensions({ silent: true })
  if (enabled && selected) {
    addAttachment({ kind: type, name, description, tools })
  } else if (!enabled) {
    const index = state.attachments.findIndex(item => item.kind === type && item.name === name)
    if (index !== -1) removeAttachment(index)
  }
  return payload
}

function setBadge(text, kind = '') {
  els.badge.textContent = text
  els.badge.className = `status ${kind}`.trim()
}

function refreshIdleBadge() {
  if (state.busy) return
  if (!state.connected) setBadge('主机离线', 'is-offline')
  else if (!state.ready) setBadge('工具加载中', 'is-busy')
  else setBadge(state.mock ? '离线演示 · 就绪' : '已连接', 'is-live')
}

function setBusy(busy) {
  state.busy = busy
  // 任务开跑自动翻到右栏「待办」，收工再翻回「产出」；面板自己会忽略没有变化的重复调用。
  sidePanel.setTaskRunning(busy)
  if (busy) {
    closePalette()
    closeAttach()
  }
  // 运行中仍然可以输入：Enter 默认排队，Ctrl+Enter 或“插队”按钮立即送达。
  els.send.disabled = state.readOnly
  els.input.disabled = state.readOnly
  els.attachHint.disabled = busy || state.readOnly
  if (els.mic && !mic.recorder && !state.transcribing) els.mic.disabled = state.readOnly
  els.stop.classList.toggle('hidden', !busy)
  els.interject.classList.toggle('hidden', !busy || state.readOnly)
  // 输入坞窄下来时插队与停止折进一颗按钮：只有运行中才有这颗按钮，收工顺手把卡片收掉。
  // 整组一起藏，免得空闲时那一组只剩一个空槽位占着行间距。
  els.runToggle.classList.toggle('hidden', !busy)
  els.runGroup.classList.toggle('hidden', !busy)
  if (!busy) runCluster?.close()
  // 新会话始终可用：运行中的任务会留在后台继续，和当前页互不影响。
  // 运行中的“发送”实际是排队，按钮文案说清楚，避免用户以为会打断任务。
  const sendLabel = els.send.querySelector('span')
  if (sendLabel) sendLabel.textContent = busy ? '排队' : '发送'
  els.send.title = busy ? '排队：等当前任务结束后自动发送' : '发送（Enter）'
  paintPlaceholder()
  if (busy) setBadge('正在运行', 'is-busy')
  else refreshIdleBadge()
}

const INPUT_PLACEHOLDER = els.input.placeholder

function paintPlaceholder() {
  if (state.readOnly) els.input.placeholder = '归档记录为只读，请恢复会话或新建任务后继续'
  else if (state.busy) els.input.placeholder = '任务运行中：Enter 排队，Ctrl+Enter 插队…'
  else if (state.assistant) els.input.placeholder = '描述目标，助理会拆解并派发给项目与子 Agent…'
  else els.input.placeholder = INPUT_PLACEHOLDER
}

function setReadOnly(active, record = null) {
  state.readOnly = active
  state.readOnlyRecord = record
  paintPlaceholder()
  setBusy(state.busy)
}

function taskOf(id = state.sessionId) {
  return state.tasks.get(id)
}

// 记下某个会话的任务状态；只有它正好是当前这一页时才动输入区。
function markTask(id, running, extra: any = {}) {
  if (!id) return null
  const task = { ...(state.tasks.get(id) ?? {}), ...extra, id, running }
  state.tasks.set(id, task)
  if (id === state.sessionId) setBusy(running)
  if (running) scheduleTaskWatch()
  return task
}

function syncTaskList(list) {
  const running = new Set((list ?? []).map(item => item.id))
  for (const item of list ?? []) {
    if (!state.tasks.has(item.id)) {
      state.tasks.set(item.id, { id: item.id, running: true, startedAt: item.startedAt, prompt: item.prompt })
    }
  }
  for (const [id, task] of [...state.tasks]) {
    if (!task.running || running.has(id)) continue
    // 当前挂着的那条流会自己收到 done，交给它收尾，避免把还在渲染的一轮提前掐断。
    if (state.stream?.id === id) continue
    markTask(id, false)
  }
  if (running.size > 0) scheduleTaskWatch()
}

let taskWatch: any = 0

// 后台任务结束、或别的浏览器开了任务时，侧边栏要自己跟上。
function scheduleTaskWatch() {
  if (taskWatch) return
  if (![...state.tasks.values()].some(task => task.running)) return
  taskWatch = setTimeout(async () => {
    taskWatch = 0
    try {
      const info = await api('/api/state')
      syncTaskList(info.tasks)
      await refreshSessions()
    } catch {
      // 主机暂时不可达：下一轮再试，状态保持不变
    }
    if ([...state.tasks.values()].some(task => task.running)) scheduleTaskWatch()
  }, 4000)
}

// 切走时只退订这一页的流，服务端任务照常跑。
function detachStream() {
  const stream = state.stream
  state.stream = null
  if (stream) {
    try {
      stream.controller.abort()
    } catch {
      // 已经结束的流再 abort 没有副作用
    }
  }
  if (state.frame) {
    cancelAnimationFrame(state.frame)
    state.frame = 0
  }
  state.pendingText = ''
  if (state.timelineFrame) {
    cancelAnimationFrame(state.timelineFrame)
    state.timelineFrame = 0
  }
  state.pendingTimeline.clear()
  state.turn = null
  state.openToolHost = null
  hidePermission()
  // 切走时不能让旧会话的提问卡片留在页面上：它的 id 指向旧任务，留在新会话里会把答案提交给旧任务。
  questionCard.hide()
  paintQueue([])
}

const wide = () => !window.matchMedia('(max-width: 859px)').matches
const roomy = () => !window.matchMedia('(max-width: 1179px)').matches

function syncOverlay() {
  const drawer = els.shell.classList.contains('sidebar-open') || els.shell.classList.contains('panel-open')
  els.scrim.classList.toggle('hidden', !drawer)
}

function closeOverlays() {
  els.shell.classList.remove('sidebar-open', 'panel-open')
  syncOverlay()
}

function toggleSidebar(force) {
  if (wide()) {
    const hide = force ?? !els.shell.classList.contains('no-sidebar')
    els.shell.classList.toggle('no-sidebar', hide)
    els.sidebarReopen.classList.toggle('hidden', !hide)
  } else {
    const open = force ?? !els.shell.classList.contains('sidebar-open')
    els.shell.classList.toggle('sidebar-open', open)
    if (open) els.shell.classList.remove('panel-open')
  }
  syncOverlay()
}

function togglePanel(force?) {
  const open = force ?? (roomy()
    ? els.shell.classList.contains('no-panel')
    : !els.shell.classList.contains('panel-open'))
  if (roomy()) {
    els.shell.classList.toggle('no-panel', !open)
    els.panelToggle.setAttribute('aria-pressed', String(open))
  } else {
    els.shell.classList.toggle('panel-open', open)
    if (open) els.shell.classList.remove('sidebar-open')
    els.panelToggle.setAttribute('aria-pressed', String(open))
  }
  syncOverlay()
  if (open) sidePanel.repaint()
}

const LAYOUT_KEY = 'geini.layout'
const RAILS = {
  sidebar: { min: 232, max: 420, fallback: 272, track: '--rail-left' },
  panel: { min: 264, max: 620, fallback: 320, track: '--rail-right' },
}
const THREAD_FLOOR = 460

const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

function readRails() {
  let stored = null
  try {
    stored = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null')
  } catch {
  }
  const out: any = {}
  for (const [name, spec] of Object.entries(RAILS)) {
    const raw = stored?.[name]
    const value = typeof raw === 'number' ? Math.round(raw) : NaN
    out[name] = Number.isFinite(value) ? clamp(value, spec.min, spec.max) : spec.fallback
  }
  return out
}

const rails = readRails()

function railRoom(side) {
  const fit = fitRails()
  const other = side === 'sidebar' ? (roomy() ? fit.panel : 0) : fit.sidebar
  return window.innerWidth - other - THREAD_FLOOR
}

function fitRails() {
  const room = window.innerWidth - THREAD_FLOOR
  if (!roomy() || rails.sidebar + rails.panel <= room) return { ...rails }
  const scale = Math.max(0, room) / (rails.sidebar + rails.panel)
  return {
    sidebar: Math.round(clamp(rails.sidebar * scale, RAILS.sidebar.min, rails.sidebar)),
    panel: Math.round(clamp(rails.panel * scale, RAILS.panel.min, rails.panel)),
  }
}

function paintRails({ persist = false }: any = {}) {
  const fit = fitRails()
  for (const [name, spec] of Object.entries(RAILS)) {
    els.shell.style.setProperty(spec.track, `${fit[name]}px`)
  }
  const handles = { sidebar: els.splitSidebar, panel: els.splitPanel }
  for (const [name, node] of Object.entries(handles)) {
    node.setAttribute('aria-valuenow', String(fit[name]))
    node.setAttribute('aria-valuetext', `${fit[name]} 像素`)
  }
  if (!persist) return
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(rails))
  } catch {
  }
}

function setRail(side, value, persist = false) {
  const spec = RAILS[side]
  const ceiling = clamp(railRoom(side), spec.min, spec.max)
  rails[side] = Math.round(clamp(value, spec.min, ceiling))
  paintRails({ persist })
}

function repaintRails() {
  document.documentElement.classList.add('is-reflowing')
  paintRails()
  requestAnimationFrame(() => document.documentElement.classList.remove('is-reflowing'))
}

function wireSplitter(side) {
  const node = side === 'sidebar' ? els.splitSidebar : els.splitPanel
  const dir = side === 'sidebar' ? 1 : -1

  node.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    event.preventDefault()
    const origin = event.clientX
    const start = fitRails()[side]
    node.setPointerCapture(event.pointerId)
    node.classList.add('is-live')
    document.documentElement.classList.add('is-resizing')

    const move = e => setRail(side, start + (e.clientX - origin) * dir)
    const stop = () => {
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', stop)
      node.removeEventListener('pointercancel', stop)
      node.classList.remove('is-live')
      document.documentElement.classList.remove('is-resizing')
      paintRails({ persist: true })
    }
    node.addEventListener('pointermove', move)
    node.addEventListener('pointerup', stop)
    node.addEventListener('pointercancel', stop)
  })

  node.addEventListener('dblclick', () => {
    setRail(side, RAILS[side].fallback, true)
    showToast('已恢复默认宽度')
  })

  node.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const step = (event.shiftKey ? 48 : 16) * (event.key === 'ArrowRight' ? dir : -dir)
    event.preventDefault()
    setRail(side, fitRails()[side] + step, true)
  })
}

const JUMP_THRESHOLD = 160

function nearBottom() {
  return els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight < JUMP_THRESHOLD
}

// 上翻到历史内容时露出「回到最新」按钮；已经贴近末尾就收起来。
function syncJumpLatest() {
  els.jumpLatest.hidden = nearBottom()
}

function scrollToBottom(force = false) {
  if (force || nearBottom()) els.log.scrollTop = els.log.scrollHeight
  syncJumpLatest()
}

els.jumpLatest.addEventListener('click', () => scrollToBottom(true))

function questionNodes(): any[] {
  return Array.from(els.log.querySelectorAll('.msg.user'))
}

function questionText(node) {
  const text = node.querySelector('.bubble')?.textContent ?? ''
  return text.replace(/\s+/g, ' ').trim() || '（无文字）'
}

function jumpToQuestion(index) {
  const node: any = questionNodes()[index]
  if (!node) return
  const top = els.log.scrollTop + node.getBoundingClientRect().top - els.log.getBoundingClientRect().top - 24
  els.log.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
}

function syncQnav() {
  const nodes = questionNodes()
  const count = nodes.length
  els.qnav.hidden = count === 0
  els.log.classList.toggle('qnav-room', count > 0)
  els.qnavCount.textContent = count ? String(count) : ''
  els.qnavRail.replaceChildren()
  els.qnavList.replaceChildren()
  nodes.forEach((node, index) => {
    const text = questionText(node)

    const dash = document.createElement('button')
    dash.type = 'button'
    dash.className = 'qnav-dash'
    dash.title = text
    dash.setAttribute('aria-label', `跳到第 ${index + 1} 个问题：${text}`)
    dash.addEventListener('click', () => jumpToQuestion(index))
    els.qnavRail.append(dash)

    const row = document.createElement('li')
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'qnav-item'
    item.tabIndex = -1
    item.title = text
    item.textContent = text
    item.addEventListener('click', () => jumpToQuestion(index))
    row.append(item)
    els.qnavList.append(row)
  })
  paintQnavActive()
}

function paintQnavActive() {
  const nodes = questionNodes()
  if (nodes.length === 0) return
  let active = 0
  if (els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight < 48) {
    active = nodes.length - 1
  } else {
    const line = els.log.getBoundingClientRect().top + Math.min(120, els.log.clientHeight * 0.32)
    nodes.forEach((node, index) => {
      if (node.getBoundingClientRect().top <= line) active = index
    })
  }
  const dashes = els.qnavRail.children
  const rows = els.qnavList.children
  for (let index = 0; index < nodes.length; index += 1) {
    const current = String(index === active)
    dashes[index]?.setAttribute('aria-current', current)
    rows[index]?.firstElementChild?.setAttribute('aria-current', current)
  }
  if (!els.qnav.matches(':hover')) {
    dashes[active]?.scrollIntoView({ block: 'nearest' })
    rows[active]?.scrollIntoView({ block: 'nearest' })
  }
}

let qnavFrame = 0

function scheduleQnavPaint() {
  if (qnavFrame) return
  qnavFrame = requestAnimationFrame(() => {
    qnavFrame = 0
    paintQnavActive()
  })
}

function clearLog({ keepProgress = false }: any = {}) {
  els.log.replaceChildren()
  state.turn = null
  state.openToolHost = null
  state.pendingText = ''
  state.taskFilesStarted = false
  if (state.timelineFrame) {
    cancelAnimationFrame(state.timelineFrame)
    state.timelineFrame = 0
  }
  state.pendingTimeline.clear()
  state.agentBlocks.clear()
  sidePanel.resetFiles()
  if (!keepProgress) sidePanel.resetProgress()
  syncQnav()
  syncJumpLatest()
}

function showIntro() {
  els.introCwd.textContent = state.unassigned ? '未指定项目' : state.cwd || '—'
  els.log.append(els.intro)
  els.intro.hidden = false
  workspaceDirs?.paint()
}

function startTurn() {
  if (els.intro.isConnected) els.intro.remove()
  const turn = createAssistantTurn({ onSpeak: speakAction })
  els.log.append(turn.node)
  state.turn = turn
  // 新的一段回答从零开始算：上一轮的速率与费用不能挂在它身上。
  state.turnMeta = null
  scrollToBottom()
  return turn
}

function currentTurn() {
  return state.turn ?? startTurn()
}

function appendUser(text) {
  els.intro.remove()
  const node = createUserMessage(text)
  els.log.append(node)
  state.turn = null
  state.openToolHost = null
  syncQnav()
  scrollToBottom(true)
  return node
}

function queueText(chunk) {
  state.pendingText += chunk
  if (state.frame) return
  state.frame = requestAnimationFrame(() => {
    state.frame = 0
    if (!state.pendingText) return
    const chunkText = state.pendingText
    state.pendingText = ''
    // 纯空白的停顿不值得单独开一个空回合。
    if (!chunkText.trim() && !state.turn) return
    const turn = currentTurn()
    turn.appendText(chunkText)
    turn.streaming(true)
    // 只有真正的正文才关闭当前工具栏；纯空白停顿不切框。
    if (chunkText.trim()) state.openToolHost = null
    scrollToBottom()
  })
}

function flushText() {
  if (!state.pendingText) return
  const chunk = state.pendingText
  state.pendingText = ''
  if (!chunk.trim() && !state.turn) return
  // 工具事件可能先于动画帧到达：这里要主动建回合，否则一段正文会被直接丢掉。
  const turn = currentTurn()
  turn.appendText(chunk)
  turn.streaming(true)
  if (chunk.trim()) state.openToolHost = null
}

// 执行 Agent 的输出按来源分块：同一个来源永远落在同一块里，多个 Agent 并行时也分得清。
function agentBlock(source) {
  const key = String(source ?? '')
  let block = state.agentBlocks.get(key)
  if (!block) {
    block = createAgentTurn(key, { onSpeak: speakAction })
    state.agentBlocks.set(key, block)
    els.log.append(block.node)
  }
  return block
}

function queueTimeline(source, text) {
  if (!text) return
  const key = String(source ?? '')
  state.pendingTimeline.set(key, (state.pendingTimeline.get(key) ?? '') + text)
  if (state.timelineFrame) return
  state.timelineFrame = requestAnimationFrame(() => {
    state.timelineFrame = 0
    flushTimeline()
  })
}

function flushTimeline() {
  if (state.timelineFrame) {
    cancelAnimationFrame(state.timelineFrame)
    state.timelineFrame = 0
  }
  if (state.pendingTimeline.size === 0) return
  for (const [source, text] of state.pendingTimeline) {
    if (!text.trim() && !state.agentBlocks.has(source)) continue
    const block = agentBlock(source)
    block.appendText(text)
    block.streaming(true)
    if (text.trim()) state.openToolHost = null
  }
  state.pendingTimeline.clear()
  scrollToBottom()
}

function addLog(text) {
  const line = document.createElement('p')
  line.className = 'logline'
  line.textContent = text
  els.log.append(line)
  scrollToBottom()
}

function addError(message) {
  const box = document.createElement('div')
  box.className = 'error'
  box.append(icon('alert'))
  const text = document.createElement('span')
  text.textContent = message
  box.append(text)
  els.log.append(box)
  scrollToBottom(true)
}

function addMarker(text) {
  const line = document.createElement('p')
  line.className = 'marker'
  line.textContent = text
  els.log.append(line)
}

// 排队条：服务端是唯一事实来源，前端只按快照重画。
function paintQueue(queue) {
  const list = Array.isArray(queue) ? queue : []
  state.queued = list
  els.queue.replaceChildren()
  els.queue.classList.toggle('hidden', list.length === 0)
  for (const [index, item] of list.entries()) {
    const chip = document.createElement('div')
    chip.className = 'queue-chip'
    const label = document.createElement('span')
    label.className = 'queue-chip-text'
    label.textContent = `${index + 1}. ${item.text}`
    label.title = item.text
    const jump = document.createElement('button')
    jump.type = 'button'
    jump.className = 'queue-chip-btn'
    jump.textContent = '插队'
    jump.title = '立即送达正在运行的任务'
    jump.addEventListener('click', () => queueAction('interject', item.id))
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'queue-chip-x'
    remove.textContent = '×'
    remove.setAttribute('aria-label', '删除这条排队消息')
    remove.addEventListener('click', () => queueAction('remove', item.id))
    chip.append(label, jump, remove)
    els.queue.append(chip)
  }
}

async function queueAction(action, id) {
  try {
    const result = await api('/api/queue', { method: 'POST', body: { action, id, session: state.sessionId } })
    paintQueue(result.queue)
    if (action === 'interject' && result.interjected === false) {
      showToast('这一轮刚好在收尾，消息会按顺序在下一轮发出')
    }
  } catch (error) {
    addError(`排队操作失败：${error.message}`)
  }
}

function syncTitle() {
  if (state.readOnly) {
    els.sessionTitle.textContent = state.sessionTitle
    els.sessionTitle.title = state.sessionTitle
    return
  }
  const current = state.sessions.find(item => item.id === state.sessionId)
  const title = current?.title || state.sessionTitle || '新会话'
  els.sessionTitle.textContent = title
  els.sessionTitle.title = title
}

function paintSessions() {
  const history = state.history ?? {
    workspaces: [],
    archivedWorkspaces: [],
    archivedSessions: [],
    sessions: state.sessions,
  }
  renderSessions(els.sessionList, history, {
    activeId: state.sessionId,
    currentCwd: state.cwd,
    filter: els.sessionFilter.value,
    collapsed: state.collapsed,
    // 搜索期间单独记折叠状态，避免把常驻的手动折叠状态搞乱
    searchCollapsed: state.searchCollapsed,
    showArchived: state.showArchived,
  })
  const hidden = new Set((history.archivedWorkspaces ?? []).flatMap(group => group.sessions.map(item => item.id)))
  const archived = (history.archivedWorkspaces?.length ?? 0)
    + (history.archivedSessions ?? []).filter(item => !hidden.has(item.id)).length
  els.archivedCount.textContent = String(archived)
  els.archivedToggle.setAttribute('aria-expanded', state.showArchived ? 'true' : 'false')
  syncTitle()
}

function absorbHistory(result) {
  state.history = result
  state.sessions = result.sessions ?? []
  paintSessions()
}

async function refreshSessions() {
  absorbHistory(await api('/api/sessions'))
}

async function newChat() {
  // 运行中新建会话不等于停止：只把当前页切走，旧任务继续在后台跑。
  const detached = state.busy
  resumeEpoch.invalidate()
  detachStream()
  try {
    const result = await api('/api/clear', { method: 'POST', body: { unassigned: true } })
    state.sessionId = result.sessionId ?? ''
    state.cwd = result.cwd ?? ''
    state.unassigned = result.unassigned === true
    state.sessionTitle = ''
    state.lastAnswer = ''
    markTask(state.sessionId, false)
    setReadOnly(false)
    clearAttachments()
    clearLog()
    showIntro()
    await refreshState()
    els.input.focus()
    closeOverlays()
    if (detached) showToast('原任务已在后台继续，可从左侧会话栏切回')
  } catch (error) {
    addError(`新建会话失败：${error.message}`)
  }
}

async function resume(id) {
  if (!id) return
  const ticket = resumeEpoch.next()
  if (id === state.sessionId && state.stream) {
    closeOverlays()
    return
  }
  detachStream()
  try {
    const result = await api('/api/resume', { method: 'POST', body: { id } })
    if (!resumeEpoch.isCurrent(ticket)) return
    const moved = result.switched === true && (result.cwd || result.unassigned)
    setReadOnly(false)
    state.sessionId = result.sessionId ?? id
    state.sessionTitle = ''
    state.lastAnswer = ''
    if (result.cwd) state.cwd = result.cwd
    state.unassigned = result.unassigned === true
    if (!result.cwd && state.unassigned) state.cwd = ''
    if (Array.isArray(result.workspaces)) absorbHistory(result)
    if (result.running) {
      // 这一轮开始前的历史 + 用户那句话，然后重放服务端缓冲的事件。
      renderMessages(result.base ?? [], { produced: result.produced, turns: result.turns })
      if (result.prompt) appendUser(result.prompt)
      paintQueue(result.queue)
      startTaskFiles()
      const task = markTask(state.sessionId, true, { startedAt: result.startedAt ?? Date.now() })
      for (const frame of result.frames ?? []) {
        if (frame.event === E.DONE) continue
        handleEvent(frame.event, frame.data)
      }
      attachTaskStream(task, result.seq ?? 0).catch(error => {
        if (state.stream?.id === task.id) state.stream = null
        addError(`接入运行中的任务失败：${error.message}，可再次点这个会话重试`)
      })
    } else {
      markTask(state.sessionId, false)
      renderMessages(result.messages, { timeline: result.timeline ?? [], produced: result.produced, turns: result.turns })
    }
    // /api/resume 返回的是这个会话当前的整份产出清单，按全量合并才不会留下陈旧条目。
    sidePanel.mergeFiles(result.files, { full: true })
    if (result.cwd || result.unassigned) await refreshState()
    else paintSessions()
    if (!resumeEpoch.isCurrent(ticket)) return
    closeOverlays()
    if (moved) showToast(result.unassigned ? '已切换到未指定项目会话' : `已切换到会话原工作区：${shortPath(result.cwd)}`)
    else if (result.running) showToast('这个任务还在后台运行，已接入实时输出')
  } catch (error) {
    addError(`恢复会话失败：${error.message}`)
  }
}

// 重新接上某个会话正在跑的流；since 之后的事件会补齐，再继续实时推送。
async function attachTaskStream(task, since = 0) {
  const controller = new AbortController()
  state.stream = { id: task.id, controller }
  const query = `?id=${encodeURIComponent(task.id)}&since=${since}`
  const response = await fetch(`/api/events${query}`, { headers: headers(), signal: controller.signal })
  if (!response.ok) {
    if (state.stream?.controller === controller) state.stream = null
    throw new Error(`${response.status} ${response.statusText}`)
  }
  startTaskFiles()
  await consumeTaskStream(task, response.body, controller)
}

async function consumeTaskStream(task, body, controller, { allowRecover = true } = {}) {
  let sawDone = false
  let streamError = null
  try {
    for await (const { event, data: raw } of sseMessages(body)) {
      if (state.stream?.controller !== controller) return sawDone
      let data
      try {
        data = JSON.parse(raw)
      } catch {
        continue
      }
      if (event === E.DONE) sawDone = true
      if (task.id !== state.sessionId) continue
      handleEvent(event, data)
    }
  } catch (error) {
    if (error.name !== 'AbortError') streamError = error
  } finally {
    if (state.stream?.controller === controller) {
      if (sawDone || controller.signal.aborted) {
        finishTaskView(task)
      } else if (allowRecover && shouldRecoverStream({ sawDone, userAborted: false, stillAttached: true })) {
        // 未收到 done 且非主动断开：服务端任务很可能仍在跑，按快照重画并接回，绝不把断流当成已完成。
        await recoverTaskStream({
          taskId: task.id,
          isStillAttached: () => state.stream?.controller === controller,
          fetchSnapshot: id => api(`/api/task?id=${encodeURIComponent(id)}`),
          rebuildView: snapshot => applyTaskSnapshot(task.id, snapshot),
          openStream: async since => {
            const response = await fetch(`/api/events?id=${encodeURIComponent(task.id)}&since=${since}`, { headers: headers(), signal: controller.signal })
            if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
            const completed = await consumeTaskStream(task, response.body, controller, { allowRecover: false })
            if (!completed) throw new Error('stream closed before done')
          },
          finishView: () => {
            finishTaskView(task)
            void reloadSession(task.id)
          },
          onExhausted: () => addError(`连接中断且自动重连失败：${streamError?.message ?? '网络异常'}，请稍后重试`),
        })
      }
    }
  }
  return sawDone
}

function finishTaskView(task) {
  state.stream = null
  const changed = task.id === state.sessionId ? sidePanel.taskFiles() : []
  state.taskFilesStarted = false
  if (task.id !== state.sessionId) return
  if (state.frame) {
    cancelAnimationFrame(state.frame)
    state.frame = 0
  }
  flushText()
  flushTimeline()
  hidePermission()
  // 收尾时不能让旧会话的提问卡片留在页面上：这一轮流已结束，残留的卡片只会把答案提交给已结束的任务。
  questionCard.hide()
  state.turn?.streaming(false)
  // 先贴末尾那一行再挂复制按钮：按钮在那行里，attachCopy 会因此让位。
  state.turn?.attachMeta(state.turnMeta)
  state.turn?.attachCopy()
  state.turn?.collapseTools()
  state.turnMeta = null
  for (const block of state.agentBlocks.values()) {
    block.streaming(false)
    if (block.text.trim()) block.attachCopy()
    block.collapseTools()
  }
  state.lastAnswer = state.turn?.text.trim() || state.lastAnswer
  const spokenTurn = state.turn
  state.turn = null
  state.openToolHost = null
  if (changed.length) appendFileSummary(changed)
  markTask(task.id, false)
  refreshSessions().catch(() => {})
  // 自动朗读：只念本轮真正产出的正文；按钮跟着点亮，点一下即可停止。
  const answer = spokenTurn?.text.trim() ?? ''
  if (state.voice?.autoRead && answer) {
    const button = spokenTurn.node.querySelector('.turn-meta-speak, .msg-speak')
    speakText(answer, button)
  }
}

// 任务开始前记一次产出基线；同一条流只记一次。
function startTaskFiles() {
  if (state.taskFilesStarted) return
  state.taskFilesStarted = true
  sidePanel.beginTask()
}

// 回答末尾的改动汇总：贴底时跟着滚到底，用户回翻时不抢位置。
function appendFileSummary(files) {
  if (els.log.lastElementChild?.classList.contains('file-summary')) return
  const stick = nearBottom()
  els.log.append(createFileSummary(files, { onOpen: openProducedFile }))
  if (stick) scrollToBottom(true)
  scheduleQnavPaint()
}

async function openProducedFile(file) {
  try {
    await api('/api/open', { method: 'POST', body: { path: file.path, session: state.sessionId } })
    showToast(`已用默认程序打开：${file.name}`)
  } catch (error) {
    showToast(`打开失败：${error.message}`)
  }
}

async function reloadSession(id) {
  if (!id) return
  try {
    const result = await api('/api/resume', { method: 'POST', body: { id } })
    if (result.sessionId !== state.sessionId || result.running) return
    renderMessages(result.messages ?? [], { timeline: result.timeline ?? [], produced: result.produced, turns: result.turns })
    markTask(id, false)
    if (result.cwd || result.unassigned) await refreshState()
  } catch (error) {
    addError(`重新载入会话失败：${error.message}`)
  }
}

function applyTaskSnapshot(id, snapshot) {
  renderMessages(snapshot.base ?? [], { keepProgress: true, produced: snapshot.produced })
  if (snapshot.prompt) appendUser(snapshot.prompt)
  paintQueue(snapshot.queue)
  startTaskFiles()
  const task = markTask(id, true, { startedAt: snapshot.startedAt })
  // 重放帧在前：帧缓冲的末尾才是最新进度，而 renderMessages 会清空待办。
  for (const frame of snapshot.frames ?? []) {
    if (frame.event === E.DONE) continue
    handleEvent(frame.event, frame.data)
  }
  sidePanel.mergeFiles(snapshot.files, { full: true })
  if (snapshot.progress) sidePanel.setProgress(snapshot.progress)
  return task
}

let restoringTask = false

// 刷新页面后（或换了浏览器窗口）接回当前会话正在跑的那一轮。
async function restoreRunningTask(id) {
  if (!id || state.stream || restoringTask) return
  restoringTask = true
  try {
    let snapshot
    try {
      snapshot = await api(`/api/task?id=${encodeURIComponent(id)}`)
    } catch {
      return
    }
    if (!snapshot.running) return
    const task = applyTaskSnapshot(id, snapshot)
    try {
      await attachTaskStream(task, snapshot.seq ?? 0)
    } catch (error) {
      if (state.stream?.id === task.id) state.stream = null
      addError(`接入运行中的任务失败：${error.message}`)
    }
  } finally {
    restoringTask = false
  }
}

let resyncingTask = false

// SSE 重放跨过环形淘汰缺口时：脱离旧流、重拉权威快照重建并从最新游标重新订阅。
async function resyncTaskFromSnapshot(id) {
  if (!id || resyncingTask || state.sessionId !== id) return
  resyncingTask = true
  try {
    detachStream()
    const snapshot = await api(`/api/task?id=${encodeURIComponent(id)}`)
    if (state.sessionId !== id) return
    if (!snapshot.running) {
      markTask(id, false)
      await reloadSession(id)
      return
    }
    const task = applyTaskSnapshot(id, snapshot)
    await attachTaskStream(task, snapshot.seq ?? 0)
  } catch (error) {
    addError(`同步任务快照失败：${error.message}`)
  } finally {
    resyncingTask = false
  }
}

// 被拒绝或被工具报错拦下的写入不算产出，恢复历史时不要把它们列进右栏。
function failedToolIds(messages) {
  const failed = new Set()
  for (const message of messages ?? []) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block.type === 'tool_result' && block.is_error === true && block.tool_use_id) {
        failed.add(block.tool_use_id)
      }
    }
  }
  return failed
}

function renderMessages(messages, { keepProgress = false, timeline = [], produced = [], turns = [] }: any = {}) {
  // 切会话/重建时间线时上一段朗读已经不再对应页面内容，先停掉。
  stopSpeaking()
  clearLog({ keepProgress })
  const failed = failedToolIds(messages)
  const toolResults = collectToolResults(messages)
  const list = messages ?? []
  // 每轮产出的汇总框要跟着历史一起重建：只靠实时流收尾时补一次的话，
  // 切回会话、刷新页面之后中间栏就只剩对话，改动清单整个消失。
  const groups = new Map()
  for (const item of produced ?? []) {
    const at = Math.min(Math.max(Number(item.after ?? -1), -1), list.length - 1)
    if (!groups.has(at)) groups.set(at, [])
    groups.get(at).push(...(item.files ?? []))
  }
  const flush = at => {
    const files = groups.get(at)
    if (!files?.length) return
    groups.delete(at)
    els.log.append(createFileSummary(files, { onOpen: openProducedFile }))
  }
  // 每轮回答末尾那一行同样跟着历史重建：刷新之后只剩正文的话，模型与费用就查不回来了。
  const metas = new Map()
  for (const item of turns ?? []) {
    const at = Number(item.after ?? -1)
    if (at >= 0 && item.meta) metas.set(at, item.meta)
  }
  // 连续的工具调用跨轮次也要进同一个框；只有真正的用户消息或正文文本才切断。
  let turn = null
  let turnText = false
  const renderOne = message => {
    const blocks = typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : message.content ?? []
    if (message.role === 'user') {
      const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')
      const media = blocks.filter(block => block.type === 'media')
      if (text.trim() || media.length) {
        appendUser(text.trim() ? text : translateWebText(`（已附加 ${media.length} 项多媒体文件）`))
        if (media.length) {
          addMarker(`多媒体附件：${media.map(block => block.name || block.mediaType || '文件').join(' · ')}`)
        }
        turn = null
        turnText = false
      }
      return
    }
    if (message.role !== 'assistant') return
    if (!turn) turn = startTurn()
    for (const block of blocks) {
      if (block.type === 'text') {
        if (!block.text?.trim()) continue
        turn.appendText(block.text)
        turnText = true
        continue
      }
      if (block.type !== 'tool_use') continue
      if (!failed.has(block.id)) sidePanel.noteTool(block.name, block.input)
      const card = createToolCard({ name: block.name, label: toolLabel(block.input) })
      card.finish(restoredToolCardFinish(block, toolResults))
      turn.addTool(card)
    }
  }
  flush(-1)
  for (const [index, message] of list.entries()) {
    renderOne(message)
    const meta = metas.get(index)
    if (meta && turn) turn.attachMeta(meta)
    flush(index)
  }
  if (turn) {
    if (turnText) turn.attachCopy()
    state.turn = null
  }
  // 执行 Agent 的输出不在消息里（它们用独立会话），恢复时按来源重新汇成时间线。
  if (timeline.length) {
    addMarker('助理时间线')
    for (const entry of timeline) {
      const block = agentBlock(entry.source)
      block.appendText(entry.text ?? '')
    }
    for (const block of state.agentBlocks.values()) {
      block.streaming(false)
      if (block.text.trim()) block.attachCopy()
    }
  }
  addMarker(`已恢复 ${messages?.length ?? 0} 条消息`)
  scrollToBottom(true)
}

async function send() {
  if (mic.recorder) {
    await stopMicAndTranscribe()
    return
  }
  await settlePasteUploads()
  const text = els.input.value.trim()
  if ((!text && !state.attachments.length) || state.readOnly) {
    if (state.readOnly) showToast('归档记录为只读，请先恢复或新建任务')
    return
  }
  const media = mediaAttachments()
  // 运行中默认排队：不打断当前任务，等这一轮结束后自动接着发。
  if (state.busy) {
    if (media.length) {
      showToast('多媒体消息暂不支持排队或插话：等当前任务结束后再发送')
      return
    }
    if (!text && !state.attachments.length) return
    if (slashOf(text).startsWith('/')) {
      showToast('任务运行中：命令等这一轮结束再执行')
      return
    }
    await queueMessage(text)
    return
  }
  const command = slashOf(text)
  if (command.startsWith('/')) {
    await runCommand(command)
    return
  }
  const payload = outgoingMessage(text)
  const summary = attachmentSummary()
  const bubble = text || translateWebText(state.attachments.every(item => item.kind === 'paste')
    ? `（临时文档：${state.attachments.map(item => item.name).join('、')}）`
    : `（已附加 ${state.attachments.length} 项）`)
  await submitMessage(payload, bubble, summary, media)
}

async function queueMessage(text) {
  const payload = outgoingMessage(text)
  try {
    const result = await api('/api/chat', { method: 'POST', body: { message: payload, mode: 'queue' } })
    if (result.running === false) {
      // 任务刚好收尾：按普通发送走，消息既不会丢也不会卡在已经结束的队列里。
      await submitMessage(payload, text)
      return
    }
    els.input.value = ''
    resizeInput()
    clearAttachments()
    paintQueue(result.queue)
    showToast('已排队，当前任务结束后自动发送')
  } catch (error) {
    addError(`排队失败：${error.message}`)
  }
}

async function sendInterject() {
  if (state.readOnly) return
  await settlePasteUploads()
  const text = els.input.value.trim()
  if (!text && !state.attachments.length) {
    // 输入为空时把队首那条插进去，和 TUI 的 Ctrl+O 行为一致。
    const first = state.queued[0]
    if (first) await queueAction('interject', first.id)
    return
  }
  if (!state.busy) {
    await send()
    return
  }
  if (mediaAttachments().length) {
    showToast('多媒体消息暂不支持排队或插话：等当前任务结束后再发送')
    return
  }
  if (slashOf(text).startsWith('/')) {
    showToast('任务运行中：命令等这一轮结束再执行')
    return
  }
  const payload = outgoingMessage(text)
  try {
    const result = await api('/api/chat', { method: 'POST', body: { message: payload, mode: 'interject' } })
    if (result.running === false) {
      await submitMessage(payload, text)
      return
    }
    els.input.value = ''
    resizeInput()
    clearAttachments()
    if (result.interjected !== true) {
      paintQueue(result.queue)
      showToast('这一轮刚好在收尾，消息已改为排队')
    } else {
      showToast('已插队，下一轮模型请求前送达')
    }
  } catch (error) {
    addError(`插队失败：${error.message}`)
  }
}

async function submitMessage(payload, bubble, summary = '', media = [], rawText = bubble) {
  els.input.value = ''
  resizeInput()
  if (!state.sessionTitle) state.sessionTitle = bubble.slice(0, 32)
  const bubbleNode = appendUser(bubble)
  if (summary) addMarker(`已附加：${summary}`)

  if (!state.sessionId) {
    addError('还没有连上会话，稍等一下再发')
    return
  }
  const task = markTask(state.sessionId, true, { startedAt: Date.now() })
  // 新一轮的待办还没出来：上一轮留下的清单和「已结束」不能再挂在这轮上。
  sidePanel.resetProgress()
  const controller = new AbortController()
  state.stream = { id: task.id, controller }

  let response
  try {
    response = await fetch('/api/chat', {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({ message: payload, attachments: media.map(item => item.path) }),
      signal: controller.signal,
    })
  } catch (error) {
    if (state.stream?.controller === controller) state.stream = null
    markTask(task.id, false)
    if (error.name !== 'AbortError' && task.id === state.sessionId) rollbackRejectedSubmit({ inputEl: els.input, bubbleNode, rawText, resizeInput })
    if (error.name !== 'AbortError') addError(`请求失败：${error.message}`)
    return
  }

  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`
    try {
      detail = (await response.json()).error ?? detail
    } catch {
    }
    if (state.stream?.controller === controller) state.stream = null
    markTask(task.id, false)
    if (task.id === state.sessionId) rollbackRejectedSubmit({ inputEl: els.input, bubbleNode, rawText, resizeInput })
    addError(detail)
    return
  }

  clearAttachments()
  startTaskFiles()
  await consumeTaskStream(task, response.body, controller)
}

function handleEvent(event, data) {
  switch (event) {
    case E.META:
      state.sessionId = data.sessionId ?? state.sessionId
      if (data.model) paintModel({ model: data.model })
      if (typeof data.assistant === 'boolean' && data.assistant !== state.assistant) {
        state.assistant = data.assistant
        paintAssistant()
      }
      if (data.assistant === true) addMarker('助理模式 · Router 编排')
      setBadge('正在运行', 'is-busy')
      break
    case E.TEXT:
      queueText(data.text ?? '')
      break
    case E.TIMELINE:
      queueTimeline(data.source, data.text ?? '')
      break
    case E.TOOL_START: {
      // 同一帧里先到的文本要先落进 DOM，否则工具框会跑到正文前面。
      flushText()
      flushTimeline()
      const card = createToolCard({ name: data.name, label: toolLabel(data.input), source: data.source })
      // 没有正文隔开时复用当前工具栏：不同来源、不同命令都继续落进同一个框。
      const host = state.openToolHost ?? (data.source ? agentBlock(data.source) : currentTurn())
      host.addTool(card)
      state.openToolHost = host
      state.toolNodes.set(data.id, card)
      sidePanel.startTool(data.id, data.name, data.input)
      scrollToBottom()
      break
    }
    case E.TOOL_END: {
      const card = state.toolNodes.get(data.id)
      if (card) card.finish({ isError: data.is_error === true, preview: data.preview ?? '' })
      state.toolNodes.delete(data.id)
      sidePanel.endTool(data.id, data.is_error === true)
      scrollToBottom()
      break
    }
    case E.FILES:
      sidePanel.mergeFiles(data.files, { full: data.full === true })
      break
    case E.PROGRESS:
      sidePanel.setProgress(data)
      break
    case E.USAGE:
      statusBar.paint(data)
      // 这一帧带着本轮的模型、速率与费用：留到最后一条，收尾时贴在回答末尾。
      if (data.turn) state.turnMeta = data.turn
      break
    case E.ADVISOR:
      statusBar.setAdvisor(data)
      break
    case E.LOG:
      addLog(data.text)
      break
    case E.PERMISSION:
      // 与提问卡片互斥：同一时刻只有一条通道占用输入坞上方。
      questionCard.hide()
      showPermission(data)
      break
    case E.QUESTION:
      hidePermission()
      questionCard.show(data)
      scrollToBottom(true)
      break
    case E.PENDING_END:
      // 条目已经结束：收起对应的卡片。重放帧里旧确认不会一直挂在输入坞上方。
      if (!data.id || state.permissionId === data.id) hidePermission()
      questionCard.hideIf(data.id)
      break
    case E.ERROR:
      addError(data.message ?? '未知错误')
      break
    case E.USER:
      // 排队消息开始执行：先把已经到达的正文落进 DOM，再补用户气泡。
      flushText()
      flushTimeline()
      appendUser(data.text ?? '')
      break
    case E.INTERJECT:
      // 插队送达：发送方也靠这条事件落气泡，避免本地与重放出现两份。
      flushText()
      flushTimeline()
      appendUser(data.text ?? '')
      break
    case E.QUEUE:
      paintQueue(data.queue)
      break
    case E.TRUNCATED:
      void resyncTaskFromSnapshot(state.sessionId)
      break
    case E.DONE:
      if (data.missing === true) {
        // 服务端已经回收了这个任务（切回来太晚）：改用磁盘上的完整对话重画。
        const id = state.sessionId
        state.stream = null
        markTask(id, false)
        questionCard.hide()
        paintQueue([])
        setTimeout(() => reloadSession(id), 0)
        break
      }
      if (data.aborted) addLog('已停止')
      state.sessionId = data.sessionId ?? state.sessionId
      hidePermission()
      questionCard.hide()
      paintQueue([])
      void threadBar.refreshBranch()
      break
    default:
      addLog(`${event}: ${JSON.stringify(data)}`)
  }
}

async function stop() {
  try {
    await api('/api/abort', { method: 'POST', body: { id: state.sessionId } })
    addLog('正在停止…')
  } catch (error) {
    addLog(`停止失败：${error.message}`)
  }
}

let permissionReturnFocus = null
function showPermission({ id, question, tool }) {
  if (els.permission.classList.contains('hidden')) {
    const active = document.activeElement
    permissionReturnFocus = active && active !== document.body && !els.permission.contains(active) ? active : els.input
  }
  state.permissionId = id
  els.permissionQuestion.textContent = tool ? `${tool} · ${question}` : question
  els.permission.classList.remove('hidden')
  scrollToBottom(true)
}

function hidePermission() {
  const wasOpen = !els.permission.classList.contains('hidden')
  state.permissionId = null
  els.permission.classList.add('hidden')
  if (!wasOpen) return
  const target = permissionReturnFocus && permissionReturnFocus.isConnected !== false ? permissionReturnFocus : els.input
  permissionReturnFocus = null
  target?.focus?.({ preventScroll: true })
}

async function answerPermission(answer) {
  const id = state.permissionId
  hidePermission()
  if (!id) return
  try {
    await api('/api/permission', { method: 'POST', body: { id, answer } })
  } catch (error) {
    // 另一个标签页/停止操作已经处理过这条确认：按“已处理”收尾，不报英文 404。
    if (/no pending permission request/.test(error.message)) {
      addLog('这条确认已经处理过了')
      return
    }
    addError(`提交确认失败：${error.message}`)
  }
}

function setFacts(info) {
  const unassigned = info.unassigned === true
  if ((info.cwd || unassigned) && (info.cwd !== state.cwd || unassigned !== state.unassigned)) {
    state.folderPath = ''
    state.folderRoots = false
    state.folderListing = null
    state.folderScan = null
  }
  state.unassigned = unassigned
  state.cwd = unassigned ? '' : info.cwd ?? ''
  if (Array.isArray(info.subDirs)) state.subDirs = info.subDirs
  state.sessionId = info.sessionId ?? state.sessionId
  threadBar.paintPath(unassigned ? '未指定项目' : state.cwd || '工作目录未知', { actionable: unassigned || Boolean(state.cwd) })
  threadBar.paintBranch(unassigned ? null : info.branch)
  els.introCwd.textContent = unassigned ? '未指定项目' : state.cwd || '—'
  els.workspaceLabel.textContent = shortPath(state.cwd) || '新建工作区'
  els.workspaceLabel.parentElement.title = state.cwd ? `点击新建工作区 · ${state.cwd}` : '点击新建工作区'
  els.panel.setAttribute('aria-label', `产出与扩展 · ${unassigned ? '未指定项目' : state.cwd || '未知目录'}`)
  workspaceDirs?.paint()
}

function shortPath(value) {
  const text = String(value ?? '')
  return text.length > 32 ? `…${text.slice(-31)}` : text
}

const MODE_LABELS = {
  default: '默认权限',
  acceptEdits: '自动授权',
  plan: '只看不改',
  bypassPermissions: '全部放行',
}

// 一句话说明每种模式的边界：列表里两行，选之前就知道会问什么。
const MODE_HINTS = {
  default: '写盘与命令前确认',
  acceptEdits: '自动批准文件编辑',
  plan: '只读，不改任何文件',
  bypassPermissions: '全部放行，谨慎使用',
}

function modeLabel(mode) {
  return MODE_LABELS[mode] ?? mode
}

function modeList() {
  const modes = state.modes.length ? state.modes : Object.keys(MODE_LABELS)
  // 危险档放最后：菜单自上而下从最保守到最放行。
  const order = ['default', 'acceptEdits', 'plan', 'bypassPermissions']
  const rank = mode => {
    const index = order.indexOf(mode)
    return index === -1 ? order.length : index
  }
  return [...modes].sort((a, b) => rank(a) - rank(b))
}

function paintLanguage() {
  const en = getLanguage() === 'en'
  if (els.languageLabel) els.languageLabel.textContent = en ? 'English' : '简体中文'
  if (els.languageToggle) {
    const title = en ? 'Switch interface language (Chinese / English)' : '切换界面语言（中文 / English）'
    els.languageToggle.title = title
    els.languageToggle.setAttribute('aria-label', title)
    els.languageToggle.dataset.lang = en ? 'en' : 'zh'
  }
  document.documentElement.lang = en ? 'en' : 'zh-CN'
}

function repaintLanguageDependents() {
  paintLanguage()
  paintAssistant()
  paintModel()
  paintMode()
  statusBar.repaint?.()
  sidePanel.repaint?.()
  localizeDom(document.body)
  if (workspaceDialog?.isOpen()) workspaceDialog.paintLabels()
  workspaceDirs?.paint()
  paintSessions()
}

async function setInterfaceLanguage(value) {
  const next = parseLanguage(value)
  if (!next) return false
  state.language = next
  applyWebLanguage(next)
  repaintLanguageDependents()
  try {
    await api('/api/language', { method: 'POST', body: { language: next } })
  } catch (error) {
    const message = next === 'en'
      ? `Applied on this page, but saving the setting failed: ${error.message}`
      : `当前页面已切换，但保存设置失败：${error.message}`
    showToast(message)
  }
  if (els.palette && !els.palette.classList.contains('hidden')) syncPalette()
  return true
}

async function toggleLanguage() {
  await setInterfaceLanguage(getLanguage() === 'en' ? 'zh' : 'en')
}
function paintMode() {
  const label = modeLabel(state.mode)
  els.modeLabel.textContent = label
  els.mode.title = `权限模式：${label} · 点击切换`
  els.modeMenu.replaceChildren()
  for (const mode of modeList()) {
    const selected = mode === state.mode
    const option = document.createElement('button')
    option.type = 'button'
    option.className = 'mode-option'
    option.dataset.mode = mode
    option.setAttribute('role', 'option')
    option.setAttribute('aria-selected', String(selected))
    option.classList.toggle('is-selected', selected)
    option.tabIndex = -1

    const mark = document.createElement('span')
    mark.className = 'mode-mark'
    if (selected) mark.append(icon('check'))
    const text = document.createElement('span')
    text.className = 'mode-text'
    const name = document.createElement('span')
    name.className = 'mode-option-name'
    name.textContent = modeLabel(mode)
    const hint = document.createElement('span')
    hint.className = 'mode-option-hint'
    hint.textContent = MODE_HINTS[mode] ?? ''
    text.append(name, hint)
    option.append(mark, text)
    els.modeMenu.append(option)
  }
}

function modeMenuOpen() {
  return !els.modeMenu.classList.contains('hidden')
}

function openModeMenu() {
  if (modeMenuOpen()) return
  els.modeMenu.classList.remove('hidden')
  els.mode.setAttribute('aria-expanded', 'true')
  const current = els.modeMenu.querySelector('.mode-option.is-selected') ?? els.modeMenu.querySelector('.mode-option')
  current?.focus()
}

function closeModeMenu({ focus = false }: any = {}) {
  if (!modeMenuOpen()) return
  els.modeMenu.classList.add('hidden')
  els.mode.setAttribute('aria-expanded', 'false')
  if (focus) els.mode.focus()
}

function moveModeFocus(delta) {
  const options = [...els.modeMenu.querySelectorAll('.mode-option')]
  if (!options.length) return
  const index = options.indexOf(document.activeElement)
  options[(index + delta + options.length) % options.length].focus()
}

async function selectMode(mode) {
  closeModeMenu({ focus: true })
  if (!mode || mode === state.mode) return
  await changeMode(mode)
}

async function refreshState() {
  try {
    const info = await api('/api/state')
    state.connected = true
    state.ready = info.ready === true
    state.mock = info.mock === true
    const serverLanguage = parseLanguage(info.language)
    // 只有用户显式选过语言（配置或 localStorage）才用服务端设置覆盖浏览器系统语言默认。
    const followServer = serverLanguage && (info.languageExplicit === undefined || info.languageExplicit === true)
    if (followServer) {
      state.language = serverLanguage
      if (serverLanguage !== getLanguage()) {
        applyWebLanguage(serverLanguage)
        paintLanguage()
      }
    }
    state.mode = info.mode ?? 'default'
    state.modes = info.modes ?? state.modes
    state.assistant = info.assistant === true
    state.assistantAutonomy = info.assistantAutonomy === true
    paintAssistant()
    paintModel({ model: info.model, modelName: info.modelName, thinking: info.thinking })
    paintAdvisor(info.advisor)
    if (info.voice) paintVoice(info.voice)
    statusBar.paint(info.usage)
    setFacts(info)
    sidePanel.mergeFiles(info.files, { full: true })
    // 当前会话有没有在跑的任务：有就保持进度，没有就画这轮收工时留下的待办清单。
    // 清单落盘在会话旁边，不跟着某一轮消失，所以这里不能用 reset 把它一起清掉。
    // 必须放在 setFacts 之后：sessionId 是那里更新的，提前判断会拿旧 id 误清掉正在跑的清单。
    const liveTask = (info.tasks ?? []).some(task => task.running && task.id === state.sessionId)
    if (!liveTask) sidePanel.setPlan(info.todos)
    syncTaskList(info.tasks)
    closeModeMenu()
    paintMode()
    paintLanguage()
    localizeDom(document.body)
    refreshIdleBadge()
    sidePanel.loadExtensions()
    if (!state.ready) {
      if (info.runtimeError) addError(`工具加载失败：${info.runtimeError}`)
      else {
        addLog('页面已就绪；工具与 MCP 正在后台加载，完成后即可使用。')
        pollReady()
      }
    }
    await refreshSessions()
    if ((info.tasks ?? []).some(task => task.id === state.sessionId)) {
      restoreRunningTask(state.sessionId).catch(() => {})
    }
  } catch (error) {
    state.connected = false
    refreshIdleBadge()
    addError(`无法连接 geini 主机：${error.message}`)
    if (!state.cwd) threadBar.paintPath('未连接本地主机', { actionable: false })
  }
}

function pollReady() {
  if (state.ready || state.readyPolls >= 60) return
  state.readyPolls++
  setTimeout(async () => {
    if (state.ready) return
    try {
      const info = await api('/api/state')
      state.ready = info.ready === true
      state.mock = info.mock === true
      if (info.runtimeError) {
        addError(`工具加载失败：${info.runtimeError}`)
        refreshIdleBadge()
        return
      }
      if (state.ready) {
        addLog('工具与 MCP 已就绪。')
        refreshIdleBadge()
        state.attachData = null
        if (state.attachOpen) loadAttachData({ silent: true, force: true })
        refreshCommands().catch(() => {})
        refreshSessions().catch(() => {})
        sidePanel.loadExtensions()
        return
      }
      pollReady()
    } catch {
      pollReady()
    }
  }, 700)
}

async function changeMode(mode) {
  const target = String(mode ?? state.mode)
  const previous = state.mode
  try {
    const result = await api('/api/mode', { method: 'POST', body: { mode: target } })
    state.mode = result.mode ?? target
    paintMode()
    showToast(`权限模式：${modeLabel(state.mode)}`)
  } catch (error) {
    state.mode = previous
    paintMode()
    addError(`切换权限模式失败：${error.message}`)
  }
}

function paintHeadTools() {
  if (!els.headAssistantToggle) return
  const on = state.assistant === true
  const full = on && state.assistantAutonomy === true
  els.headAssistantToggle.dataset.active = String(on || state.assistantAutonomy === true)
  const summary = on ? `助理已开启${full ? '，全权代理已开启' : ''}` : '助理已关闭'
  const title = `${summary} · 点击展开助理与全权代理`
  els.headAssistantToggle.title = title
  els.headAssistantToggle.setAttribute('aria-label', title)
}

function paintAssistant() {
  paintHeadTools()
  if (!els.assistantToggle) return
  els.assistantToggle.setAttribute('aria-pressed', String(state.assistant))
  els.assistantToggle.title = state.unassigned
    ? '未指定项目会话：可直接读取附件并生成 outputs 文件，复杂任务再派发子 Agent'
    : state.assistant
      ? '助理模式已开启：下一条消息由 Router 编排'
      : '助理模式：只做编排，把任务派发给项目与子 Agent'
  if (els.assistantAutonomy) {
    els.assistantAutonomy.hidden = !state.assistant
    els.assistantAutonomy.setAttribute('aria-pressed', String(state.assistantAutonomy))
    els.assistantAutonomy.title = state.assistantAutonomy
      ? '全权代理已开启：自主选方案与安全审查；工具权限不变'
      : '全权代理：助理自主选方案并做安全审查，不提升工具权限'
  }
  paintPlaceholder()
}

function absorbRegistry(info) {
  state.assistant = info.on === true
  state.assistantAutonomy = info.autonomy === true
  state.registry = { projects: info.projects ?? [], agents: info.agents ?? [] }
  paintAssistant()
  return info
}

// 路由表只在开关或查看时才读：配置写坏了要如实报出来，而不是让面板空着。
async function loadAssistant() {
  try {
    return absorbRegistry(await api('/api/assistant'))
  } catch (error) {
    addError(`读取路由表失败：${error.message}`)
    return null
  }
}

function assistantNote(info) {
  const lines = [{ key: '全权代理', value: info.autonomy ? '已开启：自主选方案与安全审查，工具权限不变' : '已关闭：需求不明确时提供 2–3 个建议' }]
  for (const project of info.projects ?? []) {
    lines.push({ key: project.name, value: `${project.description || '项目'} · ${shortPath(project.path)}` })
  }
  for (const agent of info.agents ?? []) {
    lines.push({ key: agent.name, value: agent.description || (agent.tools?.length ? `工具：${agent.tools.join('、')}` : '默认工具集') })
  }
  if (!(info.agents ?? []).length) {
    lines.push({ key: '执行 Agent', value: '没有配置画像，任务用默认工具集执行' })
  }
  addNote({
    title: info.on ? '助理模式已开启 · Router 只做编排' : '助理模式已关闭',
    lines,
  })
}

async function toggleAssistant(force?) {
  const next = typeof force === 'boolean' ? force : !state.assistant
  try {
    assistantNote(absorbRegistry(await api('/api/assistant', { method: 'POST', body: { on: next } })))
    showToast(next ? '助理模式已开启' : '助理模式已关闭')
  } catch (error) {
    addError(`切换助理模式失败：${error.message}`)
  }
}

async function toggleAssistantAutonomy(force?) {
  const next = typeof force === 'boolean' ? force : !state.assistantAutonomy
  try {
    assistantNote(absorbRegistry(await api('/api/assistant', { method: 'POST', body: { autonomy: next } })))
    showToast(next ? '全权代理已开启，工具权限不变' : '全权代理已关闭')
  } catch (error) {
    addError(`切换全权代理失败：${error.message}`)
  }
}

// 右栏「手动创建」与列表行的「编辑」：关掉别的浮层，打开这张表单。
function openCronModal(job = null) {
  closePalette()
  dockSwitch.closeMenus()
  if (modeMenuOpen()) closeModeMenu()
  cronModal.open(job)
}

// 右栏「助理创建」：回到输入坞，预填三段骨架，并打开助理模式。
// 只预填不发送：任务内容与时间要留给使用者补全。
async function startAssistantCron() {
  cronModal.close()
  if (state.attachTarget === 'cron') closeAttach()
  if (!roomy()) closeOverlays()
  if (state.readOnlyRecord) {
    showToast(translateWebText('归档记录是只读的：新建会话后再让助理排期'))
    return
  }
  if (state.busy) {
    showToast(translateWebText('任务还在跑：等它收尾或先停下，再让助理创建定时任务'))
    return
  }
  els.input.value = translateWebText('我想要创建一个自动化任务。\n任务内容是：\n执行时间是：')
  resizeInput()
  els.input.focus()
  els.input.setSelectionRange(els.input.value.length, els.input.value.length)
  if (!state.assistant) await toggleAssistant(true)
  showToast(translateWebText('助理模式已开启：补上任务内容与执行时间'))
}

const COMMAND_LABELS = {
  help: '列出全部命令',
  mode: '查看或切换权限模式',
  copy: '复制最后一条回答',
  mic: '录音并转写成文字（语音识别）',
  read: '开关自动朗读（/read on|off）',
  todos: '查看当前任务清单',
  compact: '立刻压缩上下文',
  cd: '切换工作目录',
  branch: '查看当前分支或创建新分支',
  worktree: '进入或离开 worktree',
  skills: '选择要加载的 Skill',
  memory: '列出长期记忆',
  plugins: '列出已加载插件',
  mcp: '查看 MCP 服务器状态',
  assistant: '开关助理模式（Router 只做编排）',
  advisor: '开关只读顾问协作，或单独咨询一次',
  clear: '清空当前会话',
  lang: '切换界面语言（中文 / English）',
  sessions: '列出全部工作区的历史会话',
  session: '读取别的智能体的会话文件（.jsonl / .md / .jsonl.zstd，路径或目录）',
  resume: '恢复某个历史会话',
  exit: '退出进程',
}

const NOTE_TERMINAL = '只在终端里可用'

function addNote(spec) {
  els.log.append(createNote(spec))
  scrollToBottom()
}

async function refreshCommands() {
  try {
    const data = await api('/api/commands')
    state.commands = data.commands ?? []
    state.choices = data.choices ?? {}
    state.commandsError = ''
    state.attachData = null
    state.attachError = ''
    state.attachWarming = false
    if (state.attachOpen) loadAttachData({ silent: true, force: true })
    if (data.modes?.length) state.modes = data.modes
  } catch (error) {
    state.commandsError = error.message
    state.commands = []
  }
  if (!els.palette.classList.contains('hidden')) syncPalette()
}

const slashOf = text => String(text ?? '').replace(/^\uFF0F\s*/, '/')

const commandLabel = command => COMMAND_LABELS[command.name] ?? command.description ?? ''

function closePalette() {
  els.palette.classList.add('hidden')
  els.slashHint?.setAttribute('aria-expanded', 'false')
  state.paletteItems = []
  state.paletteIndex = 0
}

function showPalette(items) {
  closeAttach()
  state.paletteItems = items
  state.paletteIndex = items.length ? Math.min(state.paletteIndex, items.length - 1) : 0
  renderPalette(els.paletteList, items, state.paletteIndex)
  els.palette.classList.remove('hidden')
  els.slashHint?.setAttribute('aria-expanded', 'true')
}

function paintSelection() {
  renderPalette(els.paletteList, state.paletteItems, state.paletteIndex)
  els.paletteList.children[state.paletteIndex]?.scrollIntoView({ block: 'nearest' })
}

function moveSelection(delta) {
  const total = state.paletteItems.length
  if (!total) return
  state.paletteIndex = (state.paletteIndex + delta + total) % total
  paintSelection()
}

function syncPalette() {
  const value = slashOf(els.input.value)
  if (state.busy || value.includes('\n') || !value.startsWith('/')) {
    closePalette()
    return
  }

  const dirArg = /^\/cd\s(.*)$/.exec(value)
  if (dirArg) {
    els.paletteTitle.textContent = '工作目录'
    scheduleDirectories(dirArg[1])
    return
  }

  const modeArg = /^\/mode(?:\s+(\S*))?$/.exec(value)
  if (modeArg) {
    const typed = modeArg[1] ?? ''
    els.paletteTitle.textContent = '权限模式'
    const items = state.modes
      .map(mode => ({ kind: 'mode', value: mode, title: mode, desc: modeLabel(mode) }))
      .filter(item => item.value.toLowerCase().startsWith(typed.toLowerCase()))
    els.paletteNote.textContent = items.length ? `${items.length} 个 · 回车切换` : '没有匹配的模式'
    const hit = typed ? items.findIndex(item => item.value.toLowerCase() === typed.toLowerCase()) : -1
    state.paletteIndex = hit >= 0 ? hit : 0
    showPalette(items)
    return
  }

  const argPart = /^\/(mcp|skills|worktree|read)\s+(\S*)$/.exec(value)
  if (argPart) {
    const [, name, partial] = argPart
    const choices = state.choices?.[name]
    els.paletteTitle.textContent = name === 'mcp' ? 'MCP 服务器' : name === 'skills' ? '技能' : name === 'read' ? '自动朗读' : 'Worktree'
    if (!Array.isArray(choices) || (!choices.length && !state.ready)) {
      els.paletteNote.textContent = '运行时还在加载，就绪后自动刷新'
      showPalette([])
      return
    }
    const needle = partial.toLowerCase()
    const matched = choices.filter(choice => choice.value.toLowerCase().startsWith(needle))
    els.paletteNote.textContent = choices.length
      ? `${matched.length} 个 · 回车执行 · Tab 补全`
      : '没有可选的项'
    showPalette(matched.map(choice => ({
      kind: 'arg',
      name,
      value: choice.value,
      title: choice.value,
      desc: choice.description || '',
    })))
    return
  }

  if (/^\/resume\s*$/.test(value)) {
    els.paletteTitle.textContent = '历史会话'
    els.paletteNote.textContent = state.sessions.length ? `${state.sessions.length} 个 · 回车恢复并切回原工作区` : '还没有历史会话'
    showPalette(state.sessions.slice(0, 12).map(session => ({
      kind: 'session',
      id: session.id,
      title: session.id,
      desc: `${session.title || '未命名'} · ${session.messages ?? 0} 条${session.cwd ? ` · ${shortPath(session.cwd)}` : ''}`,
    })))
    return
  }

  const namePart = /^\/([A-Za-z]*)$/.exec(value)
  if (namePart) {
    els.paletteTitle.textContent = '命令'
    if (!state.commands.length) {
      els.paletteNote.textContent = state.commandsError
        ? `命令列表没加载出来：${state.commandsError} · 重启 geini web 后刷新页面`
        : '正在加载命令…'
      showPalette([])
      return
    }
    const needle = namePart[1].toLowerCase()
    const items = state.commands
      .filter(command => command.name.toLowerCase().startsWith(needle))
      .map(command => ({
        kind: 'command',
        name: command.name,
        title: `/${command.name}${command.args ? ` ${command.args}` : ''}`,
        desc: commandLabel(command),
        tag: command.web === false ? '终端' : '',
      }))
    els.paletteNote.textContent = items.length ? `${items.length} 个 · ↑↓ 选择` : '没有匹配的命令'
    state.paletteIndex = 0
    showPalette(items)
    return
  }

  closePalette()
}

function splitFragment(fragment) {
  const cut = Math.max(fragment.lastIndexOf('/'), fragment.lastIndexOf('\\'))
  if (cut < 0) return { base: '', partial: fragment }
  return { base: fragment.slice(0, cut + 1), partial: fragment.slice(cut + 1) }
}

function scheduleDirectories(fragment) {
  clearTimeout(state.dirTimer)
  state.dirTimer = setTimeout(() => loadDirectories(fragment), 130)
}

async function loadDirectories(fragment) {
  const { base, partial } = splitFragment(fragment)
  const token = ++state.dirRequest
  els.paletteNote.textContent = '读取中…'
  try {
    const data = await api(`/api/fs?path=${encodeURIComponent(base || state.cwd)}`)
    if (token !== state.dirRequest) return
    state.paletteBase = base
    const needle = partial.toLowerCase()
    const dirs = (data.dirs ?? []).filter(dir => dir.name.toLowerCase().startsWith(needle))
    els.paletteNote.textContent = dirs.length
      ? `${dirs.length} 个目录 · ${shortPath(data.path)}`
      : `没有匹配的子目录 · ${shortPath(data.path)}`
    showPalette(dirs.map(dir => ({ kind: 'dir', path: dir.path, title: `${dir.name}/`, hint: dir.path })))
  } catch (error) {
    if (token !== state.dirRequest) return
    els.paletteNote.textContent = error.message
    showPalette([])
  }
}

async function executeSelection() {
  const item = state.paletteItems[state.paletteIndex]
  if (!item) return
  if (item.kind === 'dir') return runCommand(`/cd ${item.path}`)
  if (item.kind === 'mode') return runCommand(`/mode ${item.value}`)
  if (item.kind === 'session') return runCommand(`/resume ${item.id}`)
  if (item.kind === 'arg') return runCommand(`/${item.name} ${item.value}`)

  const command = state.commands.find(entry => entry.name === item.name)
  // 助理开关没有必填参数：选中即切换，不必再补一个 on/off。
  if (command?.args && item.name !== 'assistant') {
    els.input.value = `/${command.name} `
    resizeInput()
    syncPalette()
    return
  }
  return runCommand(`/${item.name}`)
}

function completeSelection() {
  const item = state.paletteItems[state.paletteIndex]
  if (!item) return
  if (item.kind === 'dir') {
    const sep = String(item.path).includes('\\') ? '\\' : '/'
    els.input.value = `/cd ${String(item.path).replace(/[\\/]+$/, '')}${sep}`
  } else if (item.kind === 'mode') {
    els.input.value = `/mode ${item.value}`
  } else if (item.kind === 'arg') {
    els.input.value = `/${item.name} ${item.value}`
  } else if (item.kind === 'session') {
    els.input.value = `/resume ${item.id}`
  } else {
    els.input.value = `/${item.name} `
  }
  resizeInput()
  syncPalette()
  els.input.focus()
}

const ATTACH_TITLES = { skills: '技能', mcp: 'MCP 服务器', recall: '读取会话', upload: '上传文件', folder: '上传文件夹' }

function attachKey(item) {
  if (item.kind === 'file') return `file:${item.path}`
  if (item.kind === 'folder') return `folder:${item.mode}:${item.path}`
  if (item.kind === 'session') return `session:${item.path}`
  return `${item.kind}:${item.name}`
}

const ATTACH_HOME = els.attach.parentElement

function resetAttachSize() {
  els.attach.style.width = ''
  const body = els.attach.querySelector('.attach-body')
  if (body) body.style.height = ''
}

// 附件面板的落点：输入坞（chat）或定时任务弹窗（cron）。
// 弹窗里把它挂到 body 上做固定定位，避免被弹窗的 overflow 裁掉；关闭时放回输入坞。
function setAttachTarget(target) {
  const next = target === 'cron' ? 'cron' : 'chat'
  if (state.attachTarget === next && els.attach.dataset.target === next) return
  state.attachTarget = next
  els.attach.dataset.target = next
  const head = els.attach.querySelector('.attach-head')
  if (head) head.textContent = next === 'cron' ? '添加到这个定时任务' : '添加到这条消息'
  const placeholder = els.attach.querySelector('.attach-placeholder')
  if (placeholder) {
    placeholder.textContent = next === 'cron'
      ? '技能、MCP、文件与文件夹都会写进这条定时任务。'
      : '技能、MCP、会话档案、文件与文件夹都在这里进入对话。'
  }
  if (next === 'cron') document.body.append(els.attach)
  else ATTACH_HOME.insertBefore(els.attach, els.attachments)
  resetAttachSize()
}

function closeAttach({ focus = false }: any = {}) {
  if (!state.attachOpen) return
  const target = state.attachTarget
  state.attachOpen = false
  els.attach.classList.add('hidden')
  els.attachHint.setAttribute('aria-expanded', 'false')
  els.cronAttachHint?.setAttribute('aria-expanded', 'false')
  for (const item of els.attach.querySelectorAll('.attach-item')) item.setAttribute('aria-expanded', 'false')
  setAttachTarget('chat')
  if (focus) {
    const trigger = target === 'cron' ? els.cronAttachHint : els.attachHint
    if (trigger?.offsetParent) trigger.focus()
  }
}

async function openAttach(panel?, { target = 'chat' }: any = {}) {
  if (state.busy && target !== 'cron') return
  closePalette()
  setAttachTarget(target)
  state.attachOpen = true
  els.attach.classList.remove('hidden')
  ;(target === 'cron' ? els.cronAttachHint : els.attachHint).setAttribute('aria-expanded', 'true')
  // 定时任务不能「读取会话」：restore 会话是把内容读进当前上下文，而不是留给未来的一次触发。
  let wanted = panel || state.attachPanel || 'skills'
  if (target === 'cron' && wanted === 'recall') wanted = 'skills'
  activateAttachPanel(wanted)
  if (state.attachPanel === 'folder') {
    await ensureFolder()
    return
  }
  if (state.attachPanel === 'recall') {
    await ensureRecall()
    return
  }
  if (!state.attachData) await loadAttachData()
  else loadAttachData({ silent: true })
}

async function loadAttachData({ silent = false, force = false }: any = {}) {
  if (state.attachLoading && !force) return
  const token = ++state.attachRequest
  if (!silent) {
    state.attachLoading = true
    renderAttachPanel()
  }
  const info = await extensions()
  if (token !== state.attachRequest) return
  state.attachLoading = false
  if (info.ok === true && info.ready === true) {
    state.attachData = info
    state.attachError = ''
    state.attachWarming = false
  } else {
    state.attachError = info.ok === false ? (info.error || '接口没有返回内容') : (info.error ?? '')
    state.attachWarming = info.ok === true && info.ready !== true
    if (info.ok === false) state.attachData = null
  }
  if (!state.attachOpen) return
  renderAttachPanel()
}

function activateAttachPanel(kind) {
  if (kind !== state.attachPanel) state.attachQuery = ''
  state.attachPanel = kind
  for (const item of els.attach.querySelectorAll('.attach-item')) {
    const active = item.dataset.panel === kind
    item.classList.toggle('is-active', active)
    item.setAttribute('aria-expanded', String(active))
  }
  renderAttachPanel()
  if (kind === 'folder') ensureFolder()
  if (kind === 'recall') ensureRecall()
}

function attachNode(tag, className, text?) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function attachPanelHead(title, note?) {
  const head = attachNode('div', 'attach-panel-head')
  head.append(attachNode('span', 'attach-panel-title', title))
  if (note) head.append(attachNode('span', 'attach-panel-note', note))
  return head
}

function attachEmpty(text) {
  return attachNode('p', 'attach-empty', text)
}

function attachRetry(text) {
  const wrap = attachNode('div', 'attach-empty attach-state')
  wrap.append(attachNode('p', 'attach-state-text', text))
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'attach-retry'
  button.textContent = '重新读取'
  button.addEventListener('click', () => loadAttachData({ force: true }))
  wrap.append(button)
  return wrap
}

function cleanAttachDesc(value) {
  const text = String(value ?? '').trim()
  if (!text || /^[>|\-*#\s]+$/.test(text)) return '（无描述）'
  return text
}

function middlePath(full, max = 42) {
  const text = String(full || '')
  if (text.length <= max) return text
  const head = Math.ceil((max - 1) / 2)
  return `${text.slice(0, head)}…${text.slice(-(max - 1 - head))}`
}

function formatFolderSize(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function formatFolderCount(value) {
  return Number(value || 0).toLocaleString('zh-CN')
}

function folderNoteText() {
  if (state.folderMode === 'link') return '不复制。agent 按这个路径读原目录，原文件改了就是新的。'
  const scan = state.folderScan
  if (!scan || scan.loading) return '正在统计文件数与体积…'
  if (scan.error) return scan.error
  const size = `${formatFolderCount(scan.files)} 个 · ${formatFolderSize(scan.bytes)}`
  const budget = `上限 ${formatFolderCount(scan.limits?.files ?? 0)} 个 · ${formatFolderSize(scan.limits?.bytes ?? 0)}`
  if (scan.over) return `${size}，超出 ${budget}。改用只读引用，或选一个更小的目录。`
  const skipped = scan.skipped?.length ? ` · 跳过 ${scan.skipped.join('、')}` : ''
  return `${size}／${budget}${skipped}`
}

function paintFolderStatus() {
  const note = els.attachPanel.querySelector('.folder-note')
  const add = els.attachPanel.querySelector('.folder-add')
  if (!note || !add) return
  if (state.folderRoots) {
    note.textContent = '选一个磁盘，进去再挑目录。'
    note.classList.remove('is-over')
    add.disabled = true
    return
  }
  const over = state.folderScan?.over === true
  note.textContent = state.folderError || folderNoteText()
  note.classList.toggle('is-over', Boolean(state.folderError) || over)
  if (state.folderBusy) add.textContent = state.folderMode === 'copy' ? '复制中…' : '读取中…'
  else add.textContent = state.folderMode === 'copy' ? '复制并添加' : '引用这个文件夹'
  add.disabled = state.folderBusy || over || (!state.folderError && state.folderMode === 'copy' && !state.folderScan)
}

function paintFolderModes() {
  for (const button of els.attachPanel.querySelectorAll('[data-folder-mode]')) {
    const on = button.dataset.folderMode === state.folderMode
    button.classList.toggle('is-on', on)
    button.setAttribute('aria-checked', String(on))
  }
  const why = els.attachPanel.querySelector('.folder-why')
  if (why) {
    why.textContent = state.folderMode === 'copy'
      ? '复制到 .geini/uploads/。agent 改的是副本，原目录不动。'
      : '只把路径交给 agent，一个字节都不复制。'
  }
  paintFolderStatus()
}

async function ensureFolder() {
  if (state.folderListing || state.folderBusy) return
  await loadFolder(state.folderPath || state.cwd)
}

function enterRoots() {
  if (state.folderRoots || !state.folderListing?.roots?.length) return
  state.folderRoots = true
  state.folderError = ''
  state.folderScan = null
  state.folderScanRequest += 1
  renderAttachPanel()
}

async function loadFolder(target) {
  const token = ++state.folderRequest
  state.folderRoots = false
  state.folderBusy = true
  state.folderError = ''
  state.folderListing = null
  state.folderScan = null
  renderAttachPanel()
  try {
    const data = await api(`/api/fs?path=${encodeURIComponent(target || state.cwd)}`)
    if (token !== state.folderRequest) return
    state.folderListing = data
    state.folderPath = data.path
    state.folderBusy = false
    scanFolder()
    renderAttachPanel()
  } catch (error) {
    if (token !== state.folderRequest) return
    state.folderBusy = false
    state.folderError = error.message
    renderAttachPanel()
  }
}

function scanFolder() {
  state.folderScan = null
  state.folderScanRequest += 1
  const path = state.folderListing?.path
  if (state.folderMode !== 'copy' || !path) return
  const token = state.folderScanRequest
  state.folderScan = { loading: true }
  api('/api/folder', { method: 'POST', body: { path, mode: 'inspect' } })
    .then(data => {
      if (token !== state.folderScanRequest) return
      state.folderScan = data
      if (state.attachOpen && state.attachPanel === 'folder') paintFolderStatus()
    })
    .catch(error => {
      if (token !== state.folderScanRequest) return
      state.folderScan = { error: error.message }
      if (state.attachOpen && state.attachPanel === 'folder') paintFolderStatus()
    })
}

async function addFolder() {
  const listing = state.folderListing
  if (!listing || state.folderBusy || state.folderRoots) return
  const mode = state.folderMode
  state.folderBusy = true
  state.folderError = ''
  paintFolderStatus()
  try {
    const data = await api('/api/folder', { method: 'POST', body: { path: listing.path, mode } })
    state.folderBusy = false
    addAttachment({
      kind: 'folder',
      mode: data.mode,
      name: data.name,
      path: data.path,
      source: data.source ?? listing.path,
      rel: data.rel,
      files: data.files,
      bytes: data.bytes,
    })
    closeAttach()
    els.input.focus()
  } catch (error) {
    state.folderBusy = false
    state.folderError = error.message
    paintFolderStatus()
  }
}

function buildFolderPanel() {
  const wrap = attachNode('div', 'folder-panel')
  const listing = state.folderListing
  const path = state.folderPath || state.cwd

  const modes = attachNode('div', 'folder-modes')
  modes.setAttribute('role', 'radiogroup')
  modes.setAttribute('aria-label', '引用方式')
  for (const [value, name, note] of [
    ['link', '只读引用', '不复制'],
    ['copy', '复制到 .geini', '改副本'],
  ]) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'folder-mode'
    button.dataset.folderMode = value
    button.setAttribute('role', 'radio')
    const on = state.folderMode === value
    button.setAttribute('aria-checked', String(on))
    if (on) button.classList.add('is-on')
    button.append(attachNode('span', 'folder-mode-name', name), attachNode('span', 'folder-mode-note', note))
    modes.append(button)
  }
  wrap.append(modes)
  wrap.append(attachNode('p', 'folder-why', state.folderMode === 'copy'
    ? '复制到 .geini/uploads/。agent 改的是副本，原目录不动。'
    : '只把路径交给 agent，一个字节都不复制。'))

  const bar = attachNode('div', 'folder-bar')
  const showsRoots = state.folderRoots
  bar.append(icon(showsRoots ? 'disk' : 'folder'))
  const label = attachNode('span', 'folder-path', showsRoots ? '磁盘' : middlePath(path) || '—')
  label.title = showsRoots ? '这台电脑上的磁盘' : path || ''
  bar.append(label)
  const navs = [
    ['up', '上一级', showsRoots ? false : !listing?.parent],
    ['disk', '磁盘', !listing?.roots?.length],
  ]
  for (const [action, text, disabled] of navs) {
    const button = attachNode('button', 'folder-nav', text)
    button.type = 'button'
    button.dataset.folderNav = action
    if (disabled) button.disabled = true
    bar.append(button)
  }
  wrap.append(bar)

  if (state.folderError) {
    wrap.append(attachNode('p', 'folder-empty', state.folderError))
    const retry = attachNode('button', 'attach-retry', '重新读取')
    retry.type = 'button'
    retry.addEventListener('click', () => loadFolder(path))
    wrap.append(retry)
    return wrap
  }

  if (!listing) {
    wrap.append(attachNode('p', 'folder-empty', state.folderBusy ? '正在读取这个目录…' : '选一个目录'))
    return wrap
  }

  const list = document.createElement('ul')
  list.className = 'folder-list'
  const entries = showsRoots
    ? (listing.roots ?? []).map(root => ({ name: root, path: root }))
    : [...listing.dirs]
  if (!entries.length) {
    list.append(attachNode('li', 'folder-empty', showsRoots ? '没有可用的磁盘' : '这里没有子目录，可以直接添加这个文件夹'))
  }
  for (const dir of entries) {
    const item = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'folder-row'
    button.dataset.folderDir = dir.path
    button.append(icon(showsRoots ? 'disk' : 'folder'))
    button.append(attachNode('span', 'folder-row-name', showsRoots ? dir.name : `${dir.name}/`))
    item.append(button)
    list.append(item)
  }
  wrap.append(list)

  const over = state.folderScan?.over === true
  const foot = attachNode('div', 'folder-foot')
  const note = attachNode('p', 'folder-note', showsRoots ? '选一个磁盘，进去再挑目录。' : (state.folderError || folderNoteText()))
  if (over) note.classList.add('is-over')
  foot.append(note)
  const add = attachNode('button', 'btn solid folder-add', state.folderBusy
    ? (state.folderMode === 'copy' ? '复制中…' : '读取中…')
    : (state.folderMode === 'copy' ? '复制并添加' : '引用这个文件夹'))
  add.type = 'button'
  add.dataset.folderAdd = '1'
  add.disabled = state.folderBusy || over || showsRoots
  foot.append(add)
  wrap.append(foot)
  return wrap
}

function recallSize(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function filterRecall(files) {
  const needle = state.attachQuery.trim().toLowerCase()
  if (!needle) return files
  return files.filter(item => item.name.toLowerCase().includes(needle) || item.file.toLowerCase().includes(needle))
}

async function ensureRecall() {
  if (!state.recallRootsInfo) {
    try {
      state.recallRootsInfo = await api('/api/recall-roots')
    } catch (error) {
      state.recallRootError = error.message
    }
    if (state.attachOpen && state.attachPanel === 'recall') renderAttachPanel()
  }
  if (state.recallListing || state.recallBusy) return
  await loadRecall(state.recallPath)
}

async function loadRecall(target) {
  const token = ++state.recallRequest
  state.recallBusy = true
  state.recallError = ''
  renderAttachPanel()
  try {
    const data = await api(`/api/recall${target ? `?path=${encodeURIComponent(target)}` : ''}`)
    if (token !== state.recallRequest) return
    state.recallListing = data
    state.recallPath = data.path
    state.recallBusy = false
    renderAttachPanel()
  } catch (error) {
    if (token !== state.recallRequest) return
    state.recallBusy = false
    state.recallError = error.message
    renderAttachPanel()
  }
}

// 读一份会话：服务端把它写进本次会话上下文，这里只把结果说清楚。
async function readSessionArchive(path, name?) {
  if (state.recallBusy) return null
  state.recallBusy = true
  state.recallError = ''
  if (state.attachOpen) renderAttachPanel()
  try {
    const data = await api('/api/recall', { method: 'POST', body: { path } })
    state.recallBusy = false
    const label = name || String(data.file ?? path).split(/[\\/]/).pop()
    addAttachment({ kind: 'session', name: label, path: data.file ?? path, total: data.total, shown: data.shown })
    // 节选之外的细节要靠 session-recall 的工具，面上一句就够，不打断读入。
    if (data.mcp === false) addLog(`session-recall 未开启：${data.mcpError || '运行时尚未就绪'}`)
    if (state.attachOpen) {
      closeAttach()
      els.input.focus()
    }
    return data
  } catch (error) {
    state.recallBusy = false
    state.recallError = error.message
    if (state.attachOpen) renderAttachPanel()
    else showToast(`读取失败：${error.message}`)
    return null
  }
}

function runRecallPath(value) {
  const target = String(value ?? '').trim()
  if (!target) return null
  if (/\.(jsonl|md)$/i.test(target) || /\.jsonl\.(zstd|zst)$/i.test(target)) return readSessionArchive(target)
  return loadRecall(target)
}

async function ensureRecallRoots() {
  const token = ++state.recallRootRootsRequest
  if (!state.recallRootsInfo) {
    try {
      const info = await api('/api/recall-roots')
      if (token !== state.recallRootRootsRequest) return
      state.recallRootsInfo = info
    } catch (error) {
      if (token !== state.recallRootRootsRequest) return
      state.recallRootError = error.message
    }
  }
  if (!state.recallRootListing && !state.recallRootBusy) await loadRecallRoot(state.recallRootPath || state.cwd)
  if (state.attachOpen && state.attachPanel === 'recall') renderAttachPanel()
}

async function loadRecallRoot(target) {
  const token = ++state.recallRootRequest
  state.recallRootRoots = false
  state.recallRootBusy = true
  state.recallRootError = ''
  state.recallRootListing = null
  state.recallRootDraft = ''
  if (state.attachOpen && state.attachPanel === 'recall') renderAttachPanel()
  try {
    const data = await api(`/api/fs?path=${encodeURIComponent(target || state.cwd)}&dots=1`)
    if (token !== state.recallRootRequest) return
    state.recallRootListing = data
    state.recallRootPath = data.path
    state.recallRootBusy = false
  } catch (error) {
    if (token !== state.recallRootRequest) return
    state.recallRootBusy = false
    state.recallRootError = error.message
  }
  if (state.attachOpen && state.attachPanel === 'recall') renderAttachPanel()
}

function enterRecallRootDisks() {
  if (state.recallRootRoots || !state.recallRootListing?.roots?.length) return
  state.recallRootRoots = true
  state.recallRootError = ''
  renderAttachPanel()
}

function activateRecallTab(tab) {
  if (tab !== 'dir' && tab !== 'root') return
  state.recallTab = tab
  renderAttachPanel()
  if (tab === 'root') ensureRecallRoots()
  els.attachPanel.querySelector('.recall-tab.is-on')?.focus()
}

function paintRecallRoots() {
  const note = els.attachPanel.querySelector('.recall-root-status')
  const add = els.attachPanel.querySelector('[data-recall-root-add]')
  if (note) note.textContent = state.recallRootError || (state.recallRootBusy ? '正在读取目录…' : '选一个目录加入白名单，重启后仍然有效。')
  if (add) add.disabled = state.recallRootBusy || state.recallRootRoots || !state.recallRootListing
}

// 添加/移除后必须从服务端重读：本地拼出来的 roots 会被同时飞着的 loadRecall 覆盖，
// 而且只有服务端返回 canonical 路径，才能和 browseRecall 的列表对上。
async function syncRecallRoots() {
  state.recallRequest += 1
  state.recallRootRootsRequest += 1
  const info = await api('/api/recall-roots')
  state.recallRootsInfo = info
  if (state.recallListing) state.recallListing.roots = info.roots
}

function recallRootTarget() {
  const field = els.attachPanel.querySelector('.recall-root-input')
  const typed = String(field?.value ?? state.recallRootDraft ?? '').trim()
  return typed || state.recallRootListing?.path || state.recallRootPath || state.cwd
}

async function addSessionRoot() {
  if (state.recallRootRoots || state.recallRootBusy) return
  const path = recallRootTarget()
  state.recallRootBusy = true
  paintRecallRoots()
  try {
    const data = await api('/api/recall-roots', { method: 'POST', body: { path } })
    await syncRecallRoots()
    state.recallRootBusy = false
    state.recallRootError = ''
    showToast(data.added ? `已添加会话根目录：${data.root}` : `这个目录已经在白名单里：${data.root}`)
  } catch (error) {
    state.recallRootBusy = false
    state.recallRootError = error.message
  }
  renderAttachPanel()
}

async function removeSessionRoot(root) {
  if (!root || state.recallRootBusy) return
  state.recallRootBusy = true
  paintRecallRoots()
  try {
    await api('/api/recall-roots', { method: 'DELETE', body: { path: root } })
    await syncRecallRoots()
    state.recallRootBusy = false
    state.recallRootError = ''
    showToast(`已移除会话根目录：${root}`)
  } catch (error) {
    state.recallRootBusy = false
    state.recallRootError = error.message
  }
  renderAttachPanel()
}

function recallAddRootButton() {
  const button = attachNode('button', 'recall-add-root', '')
  button.type = 'button'
  button.dataset.recallTab = 'root'
  button.append(icon('plus'), attachNode('span', '', '添加会话根目录'))
  return button
}

function buildRecallDirPanel() {
  const wrap = attachNode('div', 'recall-dir-view')
  const listing = state.recallListing

  if (state.recallError) {
    wrap.append(attachPanelHead('读取会话', '读取失败'))
    wrap.append(recallAddRootButton())
    wrap.append(attachNode('p', 'folder-empty', state.recallError))
    const retry = attachNode('button', 'attach-retry', '重新读取')
    retry.type = 'button'
    retry.addEventListener('click', () => loadRecall(state.recallPath))
    wrap.append(retry)
    return wrap
  }

  if (!listing) {
    wrap.append(attachPanelHead('读取会话', state.recallBusy ? '正在读取' : '准备中'))
    wrap.append(recallAddRootButton())
    wrap.append(attachNode('p', 'folder-empty', state.recallBusy ? '正在读允许的目录…' : '还没读到目录，点「重新读取」。'))
    const retry = attachNode('button', 'attach-retry', '重新读取')
    retry.type = 'button'
    retry.addEventListener('click', () => loadRecall(state.recallPath))
    wrap.append(retry)
    return wrap
  }

  const files = filterRecall(listing.files ?? [])
  const dirCount = (listing.dirs ?? []).length
  wrap.append(
    attachPanelHead(
      '读取会话',
      state.recallBusy
        ? '正在读取…'
        : `${files.length} 份会话${dirCount ? ` · ${dirCount} 个目录` : ''} · 点选后把节选写进本次对话`,
    ),
  )
  wrap.append(recallAddRootButton())

  if (listing.roots?.length) {
    const roots = attachNode('div', 'recall-roots')
    const stored = state.recallRootsInfo?.stored ?? []
    for (const root of listing.roots) {
      const slot = attachNode('span', 'recall-root-slot')
      const chip = attachNode('button', `recall-root${root === listing.path ? ' is-on' : ''}`, middlePath(root, 34))
      chip.type = 'button'
      chip.title = root
      chip.addEventListener('click', () => loadRecall(root))
      slot.append(chip)
      const remove = attachNode('button', 'recall-root-x', '')
      remove.type = 'button'
      remove.dataset.recallDirRemove = root
      remove.setAttribute('aria-label', `移除会话根目录 ${root}`)
      remove.title = stored.includes(root) ? '移除这个会话根目录' : '内置目录不能移除'
      remove.disabled = !stored.includes(root)
      remove.append(icon('close'))
      slot.append(remove)
      roots.append(slot)
    }
    wrap.append(roots)
  }

  const bar = attachNode('div', 'folder-bar recall-bar')
  bar.append(icon('archive'))
  const field = document.createElement('input')
  field.className = 'recall-input'
  field.type = 'text'
  field.value = listing.path || ''
  field.title = listing.path || ''
  field.setAttribute('aria-label', '会话目录或会话文件路径（.jsonl / .md / .jsonl.zstd）')
  field.spellcheck = false
  field.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    runRecallPath(field.value)
  })
  bar.append(field)
  const up = attachNode('button', 'folder-nav', '上一级')
  up.type = 'button'
  up.disabled = !listing.parent
  up.addEventListener('click', () => listing.parent && loadRecall(listing.parent))
  bar.append(up)
  const open = attachNode('button', 'folder-nav', '打开')
  open.type = 'button'
  open.addEventListener('click', () => runRecallPath(field.value))
  bar.append(open)
  wrap.append(bar)

  if ((listing.files ?? []).length > 4) wrap.append(attachFilterInput('筛选文件名或路径'))

  const list = document.createElement('ul')
  list.className = 'folder-list'
  for (const dir of listing.dirs ?? []) {
    const item = document.createElement('li')
    const button = attachNode('button', 'folder-row', '')
    button.type = 'button'
    button.append(icon('folder'))
    button.append(attachNode('span', 'folder-row-name', `${dir.name}/`))
    button.append(attachNode('span', 'folder-row-meta', '目录'))
    button.addEventListener('click', () => loadRecall(dir.path))
    item.append(button)
    list.append(item)
  }
  for (const file of files) {
    const item = document.createElement('li')
    const button = attachNode('button', 'folder-row recall-file', '')
    button.type = 'button'
    button.append(icon('file'))
    const name = attachNode('span', 'folder-row-name', file.name)
    name.title = file.first ? `${file.name}\n${file.first}` : file.name
    button.append(name)
    button.append(
      attachNode('span', 'folder-row-meta', `${file.count === null ? '—' : file.count} 条 · ${recallSize(file.size)}`),
    )
    button.addEventListener('click', () => readSessionArchive(file.file, file.name))
    item.append(button)
    list.append(item)
  }
  if (!list.children.length) list.append(attachNode('li', 'folder-empty', '这个目录里没有可读的会话文件（.jsonl / .md / .jsonl.zstd）；换个目录，或粘贴一份路径。'))
  wrap.append(list)

  const foot = attachNode('div', 'folder-foot')
  foot.append(
    attachNode(
      'p',
      'folder-note',
      listing.truncated
        ? '这个目录文件太多，只列了最近的 40 份；用筛选或粘贴路径收窄。读入只取开头与结尾，细节交给 session-recall。'
        : '读入的是节选，写在本次会话上下文里；原文件一个字节都不改。更多细节用 session-recall 的 search_session / read_session。',
    ),
  )
  wrap.append(foot)
  return wrap
}

function buildRecallRootPanel() {
  const wrap = attachNode('div', 'recall-root-view')
  wrap.append(attachPanelHead('选择根目录'))
  wrap.append(attachNode('p', 'folder-why', '加入白名单后，读取会话与 session-recall 都能看到这里的 .jsonl、.jsonl.zstd 与带角色标记的 .md。点开头目录也会列出。'))
  const roots = state.recallRootsInfo?.roots ?? []
  const stored = state.recallRootsInfo?.stored ?? []

  if (roots.length) {
    const box = attachNode('div', 'recall-root-current')
    for (const root of roots) {
      const custom = stored.includes(root)
      const row = attachNode('div', 'recall-root-item')
      row.append(icon(custom ? 'plus' : 'archive'))
      const label = attachNode('span', 'recall-root-label', middlePath(root, 40))
      label.title = root
      row.append(label)
      if (custom) {
        const remove = attachNode('button', 'recall-root-x', '')
        remove.type = 'button'
        remove.dataset.recallRemoveRoot = root
        remove.setAttribute('aria-label', `移除根目录 ${root}`)
        remove.append(icon('close'))
        row.append(remove)
      } else {
        row.append(attachNode('span', 'recall-root-kind', '内置'))
      }
      box.append(row)
    }
    wrap.append(box)
  }

  const bar = attachNode('div', 'folder-bar recall-root-bar')
  const showsRoots = state.recallRootRoots
  const listing = state.recallRootListing
  bar.append(icon(showsRoots ? 'disk' : 'folder'))
  const field = document.createElement('input')
  field.className = 'recall-root-input'
  field.type = 'text'
  field.value = state.recallRootDraft || state.recallRootPath || state.cwd
  field.title = field.value
  field.setAttribute('aria-label', '目录路径，可粘贴绝对路径')
  field.spellcheck = false
  field.addEventListener('input', () => { state.recallRootDraft = field.value })
  field.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    loadRecallRoot(field.value.trim() || state.cwd)
  })
  bar.append(field)
  for (const [action, text, disabled] of [
    ['up', '上一级', showsRoots ? false : !listing?.parent],
    ['disk', '磁盘', !listing?.roots?.length],
    ['home', '主目录', false],
  ]) {
    const button = attachNode('button', 'folder-nav', text)
    button.type = 'button'
    button.dataset.recallRootNav = action
    if (disabled) button.disabled = true
    bar.append(button)
  }
  wrap.append(bar)

  if (state.recallRootError) wrap.append(attachNode('p', 'folder-empty', state.recallRootError))
  if (!listing) {
    wrap.append(attachNode('p', 'folder-empty', state.recallRootBusy ? '正在读取这个目录…' : '选一个目录，或点「磁盘」跨盘挑选。'))
  } else {
    const list = document.createElement('ul')
    list.className = 'folder-list'
    const entries = showsRoots
      ? (listing.roots ?? []).map(root => ({ name: root, path: root }))
      : (listing.dirs ?? [])
    for (const dir of entries) {
      const item = document.createElement('li')
      const button = attachNode('button', 'folder-row', '')
      button.type = 'button'
      button.dataset.recallRootDir = dir.path
      button.append(icon(showsRoots ? 'disk' : 'folder'))
      button.append(attachNode('span', 'folder-row-name', showsRoots ? dir.name : `${dir.name}/`))
      item.append(button)
      list.append(item)
    }
    if (!list.children.length) list.append(attachNode('li', 'folder-empty', '这里没有子目录，可以直接把这个目录加入白名单。'))
    wrap.append(list)
  }

  const foot = attachNode('div', 'folder-foot')
  foot.append(attachNode('p', 'folder-note recall-root-status', state.recallRootError || '选一个目录加入白名单，重启后仍然有效。'))
  const add = attachNode('button', 'btn solid folder-add', state.recallRootBusy ? '添加中…' : '添加为根目录')
  add.type = 'button'
  add.dataset.recallRootAdd = '1'
  add.disabled = state.recallRootBusy || showsRoots || !listing
  foot.append(add)
  wrap.append(foot)
  return wrap
}

function buildRecallPanel() {
  const wrap = attachNode('div', 'folder-panel recall-panel')
  const tabs = attachNode('div', 'recall-tabs')
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', '读取会话视图')
  for (const [key, label] of [['dir', '选择会话目录'], ['root', '选择根目录']]) {
    const tab = attachNode('button', `recall-tab${state.recallTab === key ? ' is-on' : ''}`, label)
    tab.type = 'button'
    tab.dataset.recallTab = key
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-selected', String(state.recallTab === key))
    tabs.append(tab)
  }
  wrap.append(tabs)
  const scroll = attachNode('div', 'recall-scroll')
  scroll.append(state.recallTab === 'root' ? buildRecallRootPanel() : buildRecallDirPanel())
  wrap.append(scroll)
  return wrap
}

function renderAttachPanel() {
  const kind = state.attachPanel || 'skills'
  const box = els.attachPanel
  // 目录浏览与读取会话靠 .folder-list 滚动；读取会话另有一条整块面板的全局滚动条。
  const listed = kind === 'folder' || kind === 'recall'
  const scroll = listed ? (box.querySelector('.folder-list')?.scrollTop ?? 0) : 0
  const globalScroll = box.querySelector('.recall-scroll')?.scrollTop ?? 0
  box.replaceChildren()

  if (listed) {
    box.append(kind === 'folder' ? buildFolderPanel() : buildRecallPanel())
    const list = box.querySelector('.folder-list')
    if (list && scroll) list.scrollTop = scroll
    const global = box.querySelector('.recall-scroll')
    if (global && globalScroll) global.scrollTop = globalScroll
    return
  }

  if (state.attachLoading && !state.attachData) {
    box.append(attachPanelHead(ATTACH_TITLES[kind], '正在读取'))
    box.append(attachEmpty('正在读取运行时已加载的内容…'))
    return
  }

  const data = state.attachData
  if (kind === 'upload') {
    const landing = state.attachTarget === 'cron' ? '这条定时任务' : '这条消息'
    const note = state.uploading ? `正在上传 ${state.uploading} 个` : '选择后立即上传'
    box.append(attachPanelHead('上传文件', note))
    const detail = state.attachTarget === 'cron'
      ? '文件会存到工作区的 .geini/uploads/，然后把路径附到定时任务，agent 可以直接读。'
      : '图片、音频和视频会作为多模态输入；其他文件仍会把工作区路径交给 agent 读取。'
    box.append(attachEmpty(`${detail}\n单个文件上限 25 MiB，多选可以一次传完。`))
    return
  }

  if (!data) {
    const title = kind === 'skills' ? '技能' : '连接器 MCP'
    if (state.attachError) {
      box.append(attachPanelHead(title, '读取失败'))
      box.append(attachRetry(`没能读到列表：${state.attachError}`))
    } else {
      box.append(attachPanelHead(title, '仍在加载'))
      box.append(attachRetry('运行时还在加载技能与 MCP；就绪后会自动刷新，也可以现在重试。'))
    }
    return
  }

  if (kind === 'skills') {
    const skills = data.skills ?? []
    const on = skills.filter(skill => skill.enabled !== false).length
    const landing = state.attachTarget === 'cron' ? '点选即写进定时任务' : '点选即附到消息'
    box.append(
      attachPanelHead(
        '技能',
        skills.length ? `${on}/${skills.length} 个已开启 · ${landing}` : '还没有安装技能',
      ),
    )
    if (!skills.length) {
      box.append(attachRetry('读取到 0 个技能。如果你确实装了 SKILL.md，重新读取一次。'))
      return
    }
    if (skills.length > 6) box.append(attachFilterInput('筛选技能'))
    box.append(buildAttachList(
      filterAttachRows(skills.map(skill => {
        const userOnly = skill.modelInvocable === false || skill.invocation === 'user'
        return {
          key: `skill:${skill.name}`,
          name: skill.name,
          desc: `${skill.enabled === false ? '未开启' : '已开启'}${userOnly ? ' · 仅用户可调用' : ''}${cleanAttachDesc(skill.description) ? ` · ${cleanAttachDesc(skill.description)}` : ''}`,
          onClick: () => {
            if (userOnly) void insertUserSkill(skill.name)
            else addAttachment({ kind: 'skill', name: skill.name, desc: skill.description ?? '' })
          },
        }
      })),
      '没有匹配的技能',
    ))
    return
  }

  const servers = data.mcp?.servers ?? []
  const failures = data.mcp?.errors ?? []
  const connected = servers.filter(server => server.enabled !== false).length
  box.append(
    attachPanelHead(
      '连接器 MCP',
      servers.length ? `${connected}/${servers.length} 台已连接 · 点选指定（未连接的会在发送后自动连接）` : '没有配置 MCP 服务器',
    ),
  )
  if (servers.length) box.append(attachFilterInput('筛选服务器'))
  const rows = []
  for (const server of servers) {
    rows.push({
      key: `mcp:${server.name}`,
      name: server.name,
      desc: server.enabled === false ? '未开启 · 附到消息后自动连接' : `${server.tools.length} 个工具`,
      onClick: () => addAttachment({ kind: 'mcp', name: server.name, tools: server.tools.length }),
    })
  }
  const filtered = filterAttachRows(rows)
  for (const failure of failures) {
    filtered.push({ name: failure.name, desc: `连接失败：${failure.error}`, blocked: true })
  }
  box.append(buildAttachList(filtered, failures.length ? '只有连不上的服务器，看下面的原因' : '没有匹配的服务器'))
}

function attachFilterInput(placeholder) {
  const field = attachNode('div', 'attach-filter')
  field.append(icon('search'))
  const input = document.createElement('input')
  input.type = 'search'
  input.placeholder = placeholder
  input.value = state.attachQuery
  input.setAttribute('aria-label', placeholder)
  input.addEventListener('input', () => {
    state.attachQuery = input.value
    const scroll = els.attachPanel.querySelector('.attach-list')?.scrollTop ?? 0
    const focus = document.activeElement === input
    renderAttachPanel()
    if (focus) {
      const next = els.attachPanel.querySelector('.attach-filter input')
      next?.focus()
      next?.setSelectionRange(next.value.length, next.value.length)
    }
    const list = els.attachPanel.querySelector('.attach-list')
    if (list) list.scrollTop = scroll
  })
  field.append(input)
  return field
}

function filterAttachRows(rows) {
  const needle = state.attachQuery.trim().toLowerCase()
  if (!needle) return rows
  return rows.filter(row => row.name.toLowerCase().includes(needle) || row.desc.toLowerCase().includes(needle))
}

function buildAttachList(rows, emptyText) {
  if (!rows.length) return attachEmpty(emptyText)
  const list = document.createElement('ul')
  list.className = 'attach-list'
  list.setAttribute('role', 'listbox')
  for (const row of rows) {
    const item = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'attach-row'
    button.setAttribute('role', 'option')
    const name = attachNode('span', 'attach-row-name', row.name)
    const desc = attachNode('span', 'attach-row-desc', row.desc)
    button.append(name, desc)
    if (row.blocked) {
      button.classList.add('is-error')
      button.disabled = true
      button.setAttribute('aria-disabled', 'true')
    } else {
      const bucket = state.attachTarget === 'cron' ? state.cronAttachments : state.attachments
      const picked = bucket.some(attached => attachKey(attached) === row.key)
      if (picked) {
        button.classList.add('is-picked')
        button.setAttribute('aria-selected', 'true')
      }
      button.addEventListener('click', () => {
        row.onClick()
        renderAttachPanel()
      })
    }
    item.append(button)
    list.append(item)
  }
  return list
}

function addAttachment(item, target = state.attachTarget === 'cron' ? 'cron' : 'chat') {
  const bucket = target === 'cron' ? state.cronAttachments : state.attachments
  if (bucket.some(attached => attachKey(attached) === attachKey(item))) {
    showToast(`「${item.name}」已经附上了`)
    return false
  }
  bucket.push(item)
  if (target === 'cron') renderCronAttachments()
  else renderAttachments()
  if (item.kind === 'skill') showToast(`已附上技能：${item.name}`)
  else if (item.kind === 'mcp') showToast(`已附上 MCP：${item.name}`)
  else if (item.kind === 'session') showToast(`已读入会话：${item.name}${item.total ? `（${item.total} 条，节选 ${item.shown} 条）` : ''}`)
  else if (item.kind === 'folder') showToast(`已附上文件夹：${item.name}${item.mode === 'copy' ? '（副本）' : '（只读）'}`)
  else if (item.kind === 'paste') showToast(`内容较长，已转为临时文档 ${item.name}（${item.lines} 行），按 Enter 发送`)
  else showToast(`已附上文件：${item.name}`)
  return true
}

function removeAttachment(index, target = 'chat') {
  const bucket = target === 'cron' ? state.cronAttachments : state.attachments
  bucket.splice(index, 1)
  if (target === 'cron') renderCronAttachments()
  else renderAttachments()
  if (state.attachOpen) renderAttachPanel()
}

function clearAttachments() {
  if (!state.attachments.length) return
  state.attachments = []
  renderAttachments()
}

// 附件 chip 的两种落点共用一套标记：输入坞那条消息，与定时任务弹窗里的任务内容。
function paintAttachmentChips(container, items, target) {
  container.replaceChildren()
  items.forEach((item, index) => {
    const chip = document.createElement('span')
    chip.className = 'attach-chip'
    const iconName = item.kind === 'skill'
      ? 'skill'
      : item.kind === 'mcp'
        ? 'plug'
        : item.kind === 'folder'
          ? 'folder'
          : item.kind === 'session'
            ? 'archive'
            : item.kind === 'paste'
              ? 'file'
              : 'clip'
    const kindName = item.kind === 'skill'
      ? '技能'
      : item.kind === 'mcp'
        ? 'MCP'
        : item.kind === 'folder'
          ? '文件夹'
          : item.kind === 'session'
            ? '会话'
            : item.kind === 'paste'
              ? '临时文档'
              : IMAGE_FILE_RE.test(item.name || '') ? '图片' : '文件'
    chip.append(icon(iconName))
    chip.append(attachNode('span', 'attach-chip-kind', kindName))
    if (item.kind === 'folder') {
      chip.append(attachNode('span', `attach-chip-tag${item.mode === 'copy' ? ' is-copy' : ''}`, item.mode === 'copy' ? '已复制' : '只读'))
    }
    if (item.kind === 'session' && item.total) {
      chip.append(attachNode('span', 'attach-chip-tag', `节选 ${item.shown}/${item.total}`))
    }
    if (item.kind === 'paste') {
      chip.append(attachNode('span', 'attach-chip-tag is-paste', `${item.lines} 行`))
    }
    const value = attachNode('span', 'attach-chip-value', item.name)
    value.title = item.kind === 'file'
      ? item.rel || item.path
      : item.kind === 'paste'
        ? `${item.rel || item.path}（${item.lines} 行 · ${item.chars} 字）`
        : item.kind === 'folder' || item.kind === 'session'
          ? item.path
          : item.name
    chip.append(value)
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'attach-chip-x'
    remove.setAttribute('aria-label', `移除 ${item.name}`)
    remove.append(icon('close'))
    remove.addEventListener('click', () => removeAttachment(index, target))
    chip.append(remove)
    container.append(chip)
  })
}

function renderAttachments() {
  paintAttachmentChips(els.attachments, state.attachments, 'chat')
}

function renderCronAttachments() {
  paintAttachmentChips(els.cronAttachments, state.cronAttachments, 'cron')
}

function outgoingMessage(text, items = state.attachments) {
  const lines = []
  for (const item of items) {
    if (item.kind === 'skill') lines.push(`先调用 Skill 工具加载技能「${item.name}」，再按它的说明完成下面的请求。`)
    else if (item.kind === 'mcp') lines.push(`这次优先使用 MCP 服务器「${item.name}」提供的工具${item.tools ? `（${item.tools} 个）` : ''}。`)
    else if (item.kind === 'file') lines.push(`附件已存到工作区：${item.path || item.rel}`)
    else if (item.kind === 'paste') lines.push(`临时文档「${item.name}」已保存（${item.lines ?? 1} 行、${item.chars ?? 0} 字）：${item.path || item.rel}\n请用 Read 按上面的完整路径先读取该文档的完整内容（它在工作区 .geini 下，不是用户主目录 ~/.geini），再按下面的请求处理。`)
    else if (item.kind === 'folder' && item.mode === 'copy') lines.push(`文件夹已复制到工作区：${item.path || item.rel}（原目录 ${item.source}），后续改动都落在这份副本上。`)
    else if (item.kind === 'folder') lines.push(`文件夹（只读引用，未复制）：${item.path}\n需要读取时直接按这个路径打开，不要复制到工作区；若要改文件，先说明再动手。`)
    else if (item.kind === 'session') lines.push(`会话档案已读入本次上下文：${item.path}${item.total ? `（${item.total} 条发言，节选 ${item.shown} 条）` : ''}。需要更多细节时调用 MCP 服务器 session-recall 的 search_session 或 read_session。`)
  }
  if (!lines.length) return text
  return `${lines.join('\n')}\n\n${text || '（见上面的附件与技能）'}`
}

function mediaAttachments(items = state.attachments) {
  const supported = /\.(?:3gp|aac|aiff|avif|avi|bmp|caf|flac|flv|gif|heic|heif|jpe?g|m4[abv]|mkv|mov|mp3|mp4|mpeg|mpg|oga|ogg|opus|png|tiff?|wav|webm|webp|wma|wmv)$/i
  return items
    .filter(item => item.kind === 'file' && supported.test(item.name || item.path || ''))
    .map(item => ({ path: item.path, name: item.name }))
}

function attachmentSummary() {
  return state.attachments
    .map(item =>
      `${
        item.kind === 'skill'
          ? '技能'
          : item.kind === 'mcp'
            ? 'MCP'
            : item.kind === 'folder'
              ? '文件夹'
              : item.kind === 'session'
                ? '会话'
                : item.kind === 'paste'
                  ? '临时文档'
                  : IMAGE_FILE_RE.test(item.name || '') ? '图片' : '文件'
      } ${item.name}`,
    )
    .join(' · ')
}

// 保存临时文档的上传是异步的：发送/插队前等它落定，避免内容还没挂上就把消息发出去。
async function settlePasteUploads() {
  while (state.pasteUploads > 0) await state.pasteChain
}

function insertInputText(text) {
  const current = els.input.value
  const start = els.input.selectionStart ?? current.length
  const end = els.input.selectionEnd ?? current.length
  els.input.value = `${current.slice(0, start)}${text}${current.slice(end)}`
  const caret = start + text.length
  els.input.setSelectionRange(caret, caret)
  resizeInput()
}

async function insertUserSkill(name) {
  try {
    const result = await api('/api/extensions/skill/load', { method: 'POST', body: { name } })
    insertInputText(`${String(result.prompt ?? '')}\n`)
    addNote({
      title: `技能 · ${result.name || name}`,
      lines: [{ key: '已载入输入框', value: '仅用户可调用技能不会进入模型的技能目录；确认内容后自行发送' }],
    })
    return true
  } catch (error) {
    addNote({ title: '技能', lines: [{ key: name, value: error.message }] })
    return false
  }
}

async function savePastedDocument(raw, seq) {
  const originSessionId = state.sessionId
  const originCwd = state.cwd
  const stillHere = () => state.sessionId === originSessionId && state.cwd === originCwd
  const doc = normalizePastedDocument(raw)
  if (!doc.text) return
  const name = pasteDocumentName(seq)
  try {
    const response = await fetch('/api/upload', {
      method: 'POST',
      headers: {
        ...headers(),
        'x-filename': encodeURIComponent(name),
        'content-type': 'text/markdown; charset=utf-8',
      },
      body: doc.text,
    })
    let payload = null
    try {
      payload = await response.json()
    } catch {
      // 非 JSON 响应按 HTTP 状态处理。
    }
    if (!response.ok) throw new Error(payload?.error ?? `${response.status} ${response.statusText}`)
    if (!stillHere()) {
      showToast('已切换会话：临时文档已保存到原工作区，未挂到当前会话附件栏')
      return
    }
    addAttachment({
      kind: 'paste',
      name,
      path: payload.path,
      rel: payload.rel,
      size: payload.size ?? doc.text.length,
      lines: doc.lines,
      chars: doc.chars,
    }, 'chat')
  } catch (error) {
    if (!stillHere()) {
      showToast(`已切换会话，原会话临时文档保存失败（${error.message}），原文未写入当前输入框`)
      return
    }
    // 落盘失败且仍在原会话时不能把粘贴的内容弄丢：放回光标处。
    insertInputText(raw)
    showToast(`临时文档保存失败：${error.message}，内容已放回输入框`)
  } finally {
    state.pasteUploads -= 1
  }
}
function handleInputPaste(event) {
  if (state.readOnly) return
  const images = clipboardImageFiles(event.clipboardData)
  if (images.length) {
    event.preventDefault()
    queuePastedImages(images, { state, headers, addAttachment, showToast })
    return
  }
  const raw = event.clipboardData?.getData('text/plain') ?? ''
  if (!isLongPaste(raw)) return
  event.preventDefault()
  const seq = ++state.pasteSeq
  state.pasteUploads += 1
  state.pasteChain = state.pasteChain.then(() => savePastedDocument(raw, seq)).catch(() => {})
}

async function uploadFiles(files) {
  const list = [...(files ?? [])]
  if (!list.length) return
  const target = state.attachTarget
  state.uploading = list.length
  renderAttachPanel()
  for (const file of list) {
    try {
      const response = await fetch('/api/upload', {
        method: 'POST',
        headers: {
          ...headers(),
          'x-filename': encodeURIComponent(file.name),
          'content-type': file.type || 'application/octet-stream',
        },
        body: file,
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
      }
      if (!response.ok) throw new Error(payload?.error ?? `${response.status} ${response.statusText}`)
      addAttachment({ kind: 'file', name: payload.name ?? file.name, path: payload.path, rel: payload.rel, size: payload.size ?? file.size })
    } catch (error) {
      showToast(`上传失败：${file.name} — ${error.message}`)
    } finally {
      state.uploading -= 1
    }
  }
  els.attachFile.value = ''
  state.uploading = 0
  closeAttach()
  if (target === 'cron') els.cronPrompt.focus()
  else els.input.focus()
}

async function runCommand(raw) {
  const { name, arg } = parseCommand(raw)
  if (!name) {
    closePalette()
    return
  }
  closePalette()
  els.input.value = ''
  resizeInput()

  switch (name) {
    case 'help': {
      addNote({
        title: '可用命令',
        lines: state.commands.map(command => ({
          key: `/${command.name}${command.args ? ` ${command.args}` : ''}`,
          value: `${commandLabel(command)}${command.web === false ? `（${NOTE_TERMINAL}）` : ''}`,
        })),
      })
      return
    }
    case 'clear':
      await newChat()
      return
    case 'assistant': {
      const word = String(arg ?? '').trim().toLowerCase()
      if (word.startsWith('auto')) {
        if (word === 'auto on' || word === 'auto off') await toggleAssistantAutonomy(word === 'auto on')
        else addError('用法：/assistant auto on|off')
      } else {
        await toggleAssistant(word === 'on' ? true : word === 'off' ? false : undefined)
      }
      return
    }
    case 'advisor':
      await runWebAdvisorCommand({ api, arg, paintAdvisor, addNote })
      return
    case 'cd':
      if (!arg) {
        addNote({ title: '当前工作目录', lines: [{ key: state.unassigned ? '未指定项目' : state.cwd || '—', value: '输入 /cd <目录> 切换' }] })
        return
      }
      await changeDirectory(arg, { keep: true })
      return
    case 'branch':
      return await threadBar.command(arg)
    case 'mode': {
      if (!arg) {
        addNote({
          title: '权限模式',
          lines: state.modes.map(mode => ({ key: mode, value: modeLabel(mode) })),
        })
        return
      }
      const target = state.modes.find(mode => mode.toLowerCase() === arg.toLowerCase())
      if (!target) {
        addNote({ title: '未知模式', lines: [{ key: arg, value: `可选：${state.modes.join(' · ') || '—'}` }] })
        return
      }
      await changeMode(target)
      return
    }
    case 'session': {
      const wanted = String(arg ?? '').trim()
      try {
        if (!wanted) {
          const data = await api('/api/recall?recent=1')
          const files = data.files ?? []
          addNote({
            title: `可读会话 · ${files.length}`,
            lines: files.length
              ? files.slice(0, 10).map(item => ({ key: item.name, value: `${item.count ?? '?'} 条 · ${shortPath(item.file)}` }))
              : [{ key: '—', value: '没有找到会话文件（.jsonl / .md / .jsonl.zstd）；也可以 /session <路径> 直接指定' }],
            links: files.slice(0, 6).map(item => ({
              label: item.name,
              onClick: () => readSessionArchive(item.file, item.name),
            })),
          })
          return
        }
        if (!/\.(jsonl|md)$/i.test(wanted) && !/\.jsonl\.(zstd|zst)$/i.test(wanted)) {
          const data = await api(`/api/recall?path=${encodeURIComponent(wanted)}`)
          const files = data.files ?? []
          addNote({
            title: `会话目录 · ${files.length} 份`,
            lines: files.length
              ? files.slice(0, 10).map(item => ({ key: item.name, value: `${item.count ?? '?'} 条 · ${shortPath(item.file)}` }))
              : [{ key: '—', value: '这个目录里没有可读的会话文件（.jsonl / .md / .jsonl.zstd）' }],
            links: files.slice(0, 6).map(item => ({
              label: item.name,
              onClick: () => readSessionArchive(item.file, item.name),
            })),
          })
          return
        }
        const data = await readSessionArchive(wanted)
        if (data) {
          addNote({
            title: `会话已读入 · ${data.total} 条发言（节选 ${data.shown} 条）`,
            lines: data.preview.map(row => ({ key: `L${row.line} ${row.role}`, value: row.text })),
          })
        }
      } catch (error) {
        addNote({ title: '读取会话失败', lines: [{ key: wanted || '—', value: error.message }] })
      }
      return
    }
    case 'sessions': {
      addNote({
        title: '历史会话 · 全部工作区',
        lines: state.sessions.length
          ? state.sessions.slice(0, 8).map(session => ({
            key: session.id,
            value: `${session.title || '未命名'} · ${session.messages ?? 0} 条${session.cwd ? ` · ${shortPath(session.cwd)}` : ''}`,
          }))
          : [{ key: '—', value: '还没有历史会话' }],
        links: state.sessions.slice(0, 4).map(session => ({
          label: session.title || translateWebText('未命名'),
          onClick: () => resume(session.id),
        })),
      })
      return
    }
    case 'resume':
      if (!arg) {
        addNote({ title: '恢复会话', lines: [{ key: '/resume <id>', value: '先用 /sessions 查看 id' }] })
        return
      }
      await resume(arg)
      return
    case 'lang': {
      const wanted = String(arg ?? '').trim()
      if (!wanted) {
        await toggleLanguage()
        return
      }
      const next = parseLanguage(wanted)
      if (!next) {
        showToast(getLanguage() === 'en' ? 'Usage: /lang zh|en' : '用法：/lang zh|en')
        return
      }
      await setInterfaceLanguage(next)
      return
    }

    case 'copy': {
      if (!state.lastAnswer) {
        addNote({ title: '复制', lines: [{ key: '—', value: '还没有可复制的回答' }] })
        return
      }
      const ok = await copyText(state.lastAnswer)
      showToast(ok ? '已复制最后一条回答' : '复制失败，请手动选中')
      return
    }
    case 'mic':
      await toggleMic()
      return
    case 'read': {
      const word = String(arg ?? '').trim().toLowerCase()
      if (!word) {
        const info = state.voice ?? {}
        addNote({
          title: '朗读',
          lines: [
            { key: '自动朗读', value: info.autoRead ? '已开启' : '已关闭' },
            {
              key: '语音合成',
              value: info.ttsReady
                ? `${info.ttsModel || '—'} · ${info.ttsVoice || '—'}`
                : `未就绪：缺少 ${voiceGaps(info, ['baseUrl', 'apiKey', 'ttsModel', 'ttsVoice']).join('、') || '语音配置'}`,
            },
            { key: '/read on|off', value: '开启或关闭每轮回答结束后的自动朗读' },
          ],
        })
        return
      }
      if (word !== 'on' && word !== 'off') {
        addError('用法：/read on|off')
        return
      }
      try {
        const info = await api('/api/voice/config', { method: 'POST', body: { autoRead: word === 'on' } })
        paintVoice(info)
        if (word === 'off') {
          stopSpeaking()
          addNote({ title: '朗读', lines: [{ key: '自动朗读已关闭', value: '仍可点回答末尾的「朗读」按钮手动朗读' }] })
        } else {
          const gaps = voiceGaps(info, ['baseUrl', 'apiKey', 'ttsModel', 'ttsVoice'])
          addNote({
            title: '朗读',
            lines: [{
              key: '自动朗读已开启',
              value: gaps.length
                ? `还缺少 ${gaps.join('、')}，请到「模型设置 → 语音」补全`
                : '每轮回答结束后自动朗读；也可点回答末尾的「朗读」按钮随时朗读',
            }],
          })
        }
      } catch (error) {
        addError(`切换朗读失败：${error.message}`)
      }
      return
    }
    case 'mcp': {
      const info = await extensions()
      if (!info.ok) {
        addNote({ title: 'MCP', lines: [{ key: '加载失败', value: info.error || '运行时尚未就绪' }] })
        return
      }
      const servers = info.mcp?.servers ?? []
      const failures = info.mcp?.errors ?? []
      const words = String(arg ?? '').trim().split(/\s+/).filter(Boolean)
      if (words[0] === 'on' || words[0] === 'off') {
        const target = words.slice(1).join(' ')
        if (!target) {
          addNote({ title: 'MCP', lines: [{ key: `/mcp ${words[0]}`, value: '缺少服务器名' }] })
          return
        }
        try {
          const server = servers.find(item => item.name.toLowerCase() === target.toLowerCase())
          await toggleExtension('mcp', target, words[0] === 'on', {
            selected: words[0] === 'on',
            tools: server?.tools?.length ?? 0,
          })
          addNote({
            title: `MCP · ${target}`,
            lines: [{
              key: words[0] === 'on' ? '已开启并指定' : '已关闭',
              value: words[0] === 'on' ? '下一条消息会明确要求模型调用该 MCP' : '开关已保存到本次会话',
            }],
          })
        } catch (error) {
          addNote({ title: 'MCP', lines: [{ key: '切换失败', value: error.message }] })
        }
        return
      }
      const connected = servers.filter(server => server.enabled !== false)
      const total = connected.reduce((sum, server) => sum + server.tools.length, 0)
      const wanted = String(arg ?? '').trim()
      if (!wanted) {
        const lines = [{ key: `${connected.length}/${servers.length} 台已连接`, value: `${total} 个工具（/mcp all 看全部，/mcp on <名字> 开启）` }]
        for (const server of servers) {
          lines.push({
            key: server.name,
            value: server.enabled === false ? '未开启' : `${server.tools.length} 个工具`,
          })
        }
        for (const failure of failures) lines.push({ key: `${failure.name} ✗`, value: failure.error })
        if (!servers.length && !failures.length) lines.push({ key: '—', value: '没有配置的 MCP 服务器' })
        addNote({ title: 'MCP 服务器', lines })
        return
      }
      const all = wanted.toLowerCase() === 'all'
      if (!all) {
        const server = servers.find(item => item.name.toLowerCase() === wanted.toLowerCase())
        if (!server) {
          addNote({ title: 'MCP 服务器', lines: [{ key: wanted, value: '没有这个服务器；/mcp 查看列表' }] })
          return
        }
        try {
          await toggleExtension('mcp', server.name, true, { selected: true, tools: server.tools.length })
          addNote({
            title: `MCP · ${server.name}`,
            lines: [
              { key: '已开启并指定', value: '下一条消息会明确要求模型调用该 MCP' },
              { key: '工具', value: server.tools.join('、') || '（无）' },
            ],
          })
        } catch (error) {
          addNote({ title: 'MCP', lines: [{ key: '开启失败', value: error.message }] })
        }
        return
      }
      const lines = []
      for (const server of servers) {
        lines.push({
          key: server.name,
          value: server.enabled === false ? '未开启（/mcp on <名字>）' : `${server.tools.length} 个工具`,
        })
        for (const tool of server.tools) lines.push({ key: `  ${tool}`, value: '' })
      }
      for (const failure of failures) lines.push({ key: `${failure.name} ✗`, value: failure.error })
      addNote({ title: 'MCP 全部工具', lines })
      return
    }
    case 'skills': {
      const info = await extensions()
      if (!info.ok) {
        addNote({ title: '技能', lines: [{ key: '加载失败', value: info.error || '运行时尚未就绪' }] })
        return
      }
      const skills = info.skills ?? []
      const words = String(arg ?? '').trim().split(/\s+/).filter(Boolean)
      if (words[0] === 'on' || words[0] === 'off') {
        const target = words.slice(1).join(' ')
        if (!target) {
          addNote({ title: '技能', lines: [{ key: `/skills ${words[0]}`, value: '缺少技能名；/skills 查看列表' }] })
          return
        }
        try {
          const skill = skills.find(item => item.name.toLowerCase() === target.toLowerCase())
          await toggleExtension('skill', target, words[0] === 'on', {
            selected: words[0] === 'on',
            description: skill?.description ?? '',
          })
          addNote({
            title: `技能 · ${target}`,
            lines: [{
              key: words[0] === 'on' ? '已开启并指定' : '已关闭',
              value: words[0] === 'on' ? '下一条消息会明确要求模型先调用 Skill 加载' : '开关已保存到本次会话',
            }],
          })
        } catch (error) {
          addNote({ title: '技能', lines: [{ key: '切换失败', value: error.message }] })
        }
        return
      }
      const enabled = skills.filter(skill => skill.enabled !== false).length
      const wanted = String(arg ?? '').trim()
      if (wanted) {
        const skill = skills.find(item => item.name.toLowerCase() === wanted.toLowerCase())
        if (!skill) {
          addNote({ title: '技能', lines: [{ key: wanted, value: '没有这个技能；/skills 查看列表' }] })
          return
        }
        const userOnly = skill.modelInvocable === false || skill.invocation === 'user'
        const modelOnly = skill.userInvocable === false || skill.invocation === 'model'
        if (userOnly) {
          await insertUserSkill(skill.name)
          return
        }
        if (modelOnly) {
          addNote({ title: `技能 · ${skill.name}`, lines: [{ key: '仅模型可调用', value: '该技能禁止用户显式调用（user-invocable: false），模型会在需要时按需加载' }] })
          return
        }
        try {
          await toggleExtension('skill', skill.name, true, { selected: true, description: skill.description ?? '' })
          addNote({
            title: `技能 · ${skill.name}`,
            lines: [
              { key: '已开启并指定', value: '下一条消息会明确要求模型先调用 Skill 加载' },
              { key: '说明', value: skill.description || '（无描述）' },
            ],
          })
        } catch (error) {
          addNote({ title: '技能', lines: [{ key: '开启失败', value: error.message }] })
        }
        return
      }
      addNote({
        title: `技能 · ${enabled}/${skills.length} 个已开启`,
        lines: skills.length
          ? skills.slice(0, 40).map(skill => ({
            key: skill.name,
            value: `${skill.enabled === false ? '未开启' : '已开启'}${skill.modelInvocable === false ? ' · 仅用户可调用' : skill.userInvocable === false ? ' · 仅模型可调用' : ''} · ${skill.description || '（无描述）'}`,
          }))
          : [{ key: '—', value: '没有加载到技能' }],
      })
      return
    }
    case 'mcp-prompt': {
      try {
        const response = await api('/api/extensions/mcp/prompt', { method: 'POST', body: { arg } })
        const result = response.result ?? {}
        if (!result.ok && !result.listed) {
          addNote({ title: 'MCP prompt', lines: [{ key: '失败', value: result.error || response.output || '无法读取 MCP prompt' }] })
          return
        }
        if (result.listed) {
          const entries = result.entries ?? []
          addNote({
            title: `MCP prompt 目录 · ${entries.length} 个`,
            lines: entries.length
              ? entries.map(item => ({
                key: `${item.server}:${item.name}`,
                value: `${item.description || '（无描述）'}${(item.arguments ?? []).length ? ` · 参数：${(item.arguments ?? []).map(arg => `${arg.name}${arg.required ? '(必填)' : ''}`).join('、')}` : ''}`,
              }))
              : [{ key: '—', value: response.output || '没有可用的 MCP prompt' }],
          })
          return
        }
        if (!result.draft) {
          addNote({ title: 'MCP prompt', lines: [{ key: '提示', value: response.output || '没有可预览的模板' }] })
          return
        }
        addNote({
          title: `MCP prompt · ${result.server}:${result.prompt}`,
          lines: [
            { key: '说明', value: result.description || '（无描述）' },
            { key: '预览', value: result.draft.length > 1200 ? `${result.draft.slice(0, 1200)}…` : result.draft },
          ],
        })
        // 外部 prompt 必须先经用户显式确认才写入输入框；不自动发送，也不进入系统提示。
        const confirmed = typeof window !== 'undefined' && typeof window.confirm === 'function'
          && window.confirm(`确认使用 MCP prompt ${result.server}:${result.prompt} 并插入输入框？`)
        if (!confirmed) {
          addNote({ title: 'MCP prompt', lines: [{ key: '未写入', value: '已取消或当前宿主无法确认；没有修改输入框' }] })
          return
        }
        insertInputText(`${result.draft}\n`)
        addNote({ title: 'MCP prompt', lines: [{ key: '已插入输入框', value: '可继续编辑，确认后自行发送' }] })
      } catch (error) {
        addNote({ title: 'MCP prompt', lines: [{ key: '失败', value: error.message }] })
      }
      return
    }
    case 'plugins': {
      const info = await extensions()
      if (!info.ok) {
        addNote({ title: '插件', lines: [{ key: '加载失败', value: info.error || '运行时尚未就绪' }] })
        return
      }
      const plugins = info.plugins ?? []
      addNote({
        title: `插件 · ${plugins.length} 个`,
        lines: plugins.length
          ? plugins.map(plugin => ({
            key: `${plugin.name}${plugin.version ? ` v${plugin.version}` : ''}`,
            value: plugin.description || '（无描述）',
          }))
          : [{ key: '—', value: '没有加载到插件' }],
      })
      return
    }
    case 'review':
    case 'commit': {
      const prompt = commandPrompt(name, arg)
      if (!prompt) {
        addNote({ title: '未知命令', lines: [{ key: `/${name}`, value: '输入 / 查看全部命令' }] })
        return
      }
      // 这两个命令本质是"发一段固定提示"，复用普通消息通道，权限与中断行为保持一致。
      if (state.busy) {
        showToast('正在运行，稍后再试')
        return
      }
      if (state.readOnly) {
        showToast('归档记录为只读，请先恢复或新建任务')
        return
      }
      await submitMessage(prompt, `/${name}${arg ? ` ${arg}` : ''}`)
      return
    }
    default: {
      const known = state.commands.find(command => command.name === name)
      if (!known) {
        addNote({ title: '未知命令', lines: [{ key: `/${name}`, value: '输入 / 查看全部命令' }] })
        return
      }
      addNote({
        title: `/${known.name} ${NOTE_TERMINAL}`,
        lines: [{ key: `${known.name}${known.args ? ` ${known.args}` : ''}`, value: commandLabel(known) }],
      })
    }
  }
}

async function changeDirectory(path, { keep = false, subDirs }: any = {}) {
  if (!keep) detachStream()
  try {
    const body: any = subDirs === undefined ? { path, keep } : { path, keep, subDirs }
    const result = await api('/api/cwd', { method: 'POST', body })
    state.unassigned = result.unassigned === true
    state.cwd = result.cwd ?? state.cwd
    if (Array.isArray(result.subDirs)) state.subDirs = result.subDirs
    state.sessions = result.sessions ?? state.sessions

    if (keep) {
      addLog(`cwd: ${result.cwd}`)
      if (result.sessionDir) addLog(`会话文件：${result.sessionDir}`)
    } else {
      state.sessionId = result.sessionId ?? ''
      markTask(state.sessionId, false)
      setBusy(false)
      state.sessionTitle = ''
      state.lastAnswer = ''
      clearLog()
      showIntro()
      showToast(`工作目录：${shortPath(result.cwd)}`)
    }
    paintSessions()
    await refreshState()
    return result
  } catch (error) {
    addNote({ title: '切换工作目录失败', lines: [{ key: path, value: error.message }] })
    throw error
  }
}

// 新建工作区（主目录 + 多个暂存子目录）与工作区创建后的子目录增删都走同一套目录浏览面板。
// 定时任务弹窗的单目录选择复用 picker 模式，只回传路径、不切换当前会话。
workspaceDialog = createWorkspaceDialog({
  api,
  state,
  icon,
  changeDirectory,
  onExternalSync: () => workspaceDirs?.paint(),
})
workspaceDirs = createWorkspaceDirs({
  api,
  state,
  icon,
  showToast,
  onOpenManager: () => workspaceDialog.openSubDirs(),
  onChanged: () => workspaceDirs.paint(),
})

function openWorkspace() {
  workspaceDialog.openCreate()
}

function openWorkspacePicker(initial) {
  return workspaceDialog.openPicker(initial)
}

function closeWorkspace(value = null) {
  workspaceDialog.close(value)
}

function findHistorySession(id) {
  const all = [
    ...(state.history?.sessions ?? []),
    ...(state.history?.archivedSessions ?? []),
    ...(state.history?.archivedWorkspaces ?? []).flatMap(group => group.sessions),
  ]
  return all.find(item => item.id === id)
}

async function viewArchived(id) {
  detachStream()
  state.busy = false
  setBusy(false)
  try {
    const record = await api(`/api/session?id=${encodeURIComponent(id)}`)
    state.sessionId = ''
    setReadOnly(true, record)
    renderMessages(record.messages ?? [], { timeline: record.timeline ?? [], produced: record.produced, turns: record.turns })
    els.log.prepend(createNote({
      title: '归档记录 · 只读',
      lines: [
        { key: '会话', value: record.title || id },
        { key: '工作区', value: record.unassigned ? '未指定项目' : record.cwd || '未知' },
        { key: '说明', value: '完整对话仍保留在本地，可恢复后再继续交互。' },
      ],
    }))
    sidePanel.mergeFiles(record.files, { full: true })
    state.sessionTitle = `归档 · ${record.title || id}`
    els.sessionTitle.textContent = state.sessionTitle
    threadBar.paintPath(record.unassigned ? '未指定项目' : record.cwd || '工作区未知', { actionable: false })
    paintSessions()
  } catch (error) {
    addError(`读取归档记录失败：${error.message}`)
  }
}

async function applyHistoryResult(result, activeBefore = false) {
  const rotated = activeBefore || result.affectsCurrent === true
    || (result.sessionId && result.sessionId !== state.sessionId)
  if (rotated) detachStream()
  if (result.unassigned) { state.unassigned = true; state.cwd = '' } else if (result.cwd) { state.unassigned = false; state.cwd = result.cwd }
  if (result.sessionId) state.sessionId = result.sessionId
  absorbHistory(result)
  if (rotated) {
    setReadOnly(false)
    clearAttachments()
    clearLog()
    showIntro()
    state.sessionTitle = ''
    if (result.cwd || result.unassigned) await refreshState()
  }
  paintSessions()
}

async function handleHistoryAction(dataset) {
  const { action, id, path } = dataset
  if (action === 'workspace-toggle') {
    const target = els.sessionFilter.value.trim() ? state.searchCollapsed : state.collapsed
    if (target.has(id)) target.delete(id)
    else target.add(id)
    paintSessions()
    return
  }
  const sessionRoutes = {
    'session-archive': 'archive',
    'session-restore': 'unarchive',
    'session-rename': 'rename',
    'session-delete': 'delete',
  }
  const workspaceRoutes = {
    'workspace-archive': 'archive',
    'workspace-restore': 'unarchive',
    'workspace-pin': 'pin',
    'workspace-delete': 'delete',
    'workspace-new-task': 'new-task',
  }
  const body: any = sessionRoutes[action] ? { id } : { path: path || undefined, id: path ? undefined : id }
  if (action === 'session-rename') {
    const current = findHistorySession(id)?.title ?? ''
    const name = window.prompt(translateWebText('新的会话标题'), current)
    if (name === null) return
    body.title = name
  }
  if (action === 'session-delete' && !window.confirm(translateWebText('确定删除这个会话？对话文件会被永久删除。'))) return
  if (action === 'workspace-delete') {
    const group = (state.history?.workspaces ?? []).find(item => item.id === id)
    const count = (group?.sessions?.length ?? 0) + (group?.archivedCount ?? 0)
    if (!window.confirm(translateWebText(`确定删除工作区「${group?.name ?? id}」及其 ${count} 个任务？此操作不可撤销。`))) return
  }
  if (action === 'workspace-archive') {
    const group = (state.history?.workspaces ?? []).find(item => item.id === id)
    const count = (group?.sessions?.length ?? 0) + (group?.archivedCount ?? 0)
    if (!window.confirm(translateWebText(`归档后「${group?.name ?? id}」的 ${count} 个任务将不再显示、也不能继续交互；完整记录仍会保留。确定归档？`))) return
  }
  const route = sessionRoutes[action]
    ? `/api/sessions/${sessionRoutes[action]}`
    : workspaceRoutes[action]
      ? `/api/workspaces/${workspaceRoutes[action]}`
      : null
  if (!route) return
  try {
    const activeBefore = Boolean(sessionRoutes[action] && id === state.sessionId)
    const result = await api(route, { method: 'POST', body })
    await applyHistoryResult(result, activeBefore)
    if (action === 'session-restore' || action === 'workspace-restore') {
      setReadOnly(false)
      state.sessionTitle = ''
      threadBar.paintPath(state.cwd || '工作目录未知', { actionable: Boolean(state.cwd) })
      paintSessions()
    }
    if (action === 'session-archive') showToast('会话已归档，完整记录已保留')
    else if (action === 'session-restore' || action === 'workspace-restore') showToast('已恢复，可继续交互')
    else if (action === 'session-delete') showToast('会话已删除')
    else if (action === 'workspace-delete') showToast('工作区及其任务已删除')
    else if (action === 'workspace-new-task') showToast(`已在新任务中打开 ${shortPath(result.cwd ?? state.cwd)}`)
  } catch (error) {
    addError(`操作失败：${error.message}`)
  }
}

function resizeInput() {
  els.input.style.height = 'auto'
  // 键盘弹出后 innerHeight 可能还是整屏高度，用 visualViewport 的高度算上限，输入框才不会顶出屏幕。
  const viewHeight = window.visualViewport?.height > 0 ? window.visualViewport.height : window.innerHeight
  els.input.style.height = `${Math.min(els.input.scrollHeight, Math.round(viewHeight * 0.34))}px`
}

els.send.addEventListener('click', send)
els.stop.addEventListener('click', stop)
els.mic?.addEventListener('click', () => toggleMic())
els.newChat.addEventListener('click', newChat)
els.mode.addEventListener('click', () => {
  if (modeMenuOpen()) closeModeMenu({ focus: true })
  else openModeMenu()
})
els.mode.addEventListener('keydown', event => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  openModeMenu()
  if (event.key === 'ArrowUp') {
    const options = [...els.modeMenu.querySelectorAll('.mode-option')]
    options[options.length - 1]?.focus()
  }
})
els.modeMenu.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    moveModeFocus(event.key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeModeMenu({ focus: true })
    return
  }
  if (event.key === 'Tab') closeModeMenu()
})
els.modeMenu.addEventListener('click', event => {
  const option = event.target.closest('.mode-option')
  if (option) selectMode(option.dataset.mode)
})
els.assistantToggle?.addEventListener('click', () => toggleAssistant())
els.assistantAutonomy?.addEventListener('click', () => toggleAssistantAutonomy())
// 点开 ACP 或模型设置会弹出一张全屏面板，组里的列表顺手收起。
els.acp?.addEventListener('click', () => headClusters.closeAll())
els.model?.addEventListener('click', () => headClusters.closeAll())
els.themeToggle.addEventListener('click', () => {
  flipTheme(els.themeToggle)
  refreshMermaidTheme()
})
els.panelToggle.addEventListener('click', () => togglePanel())
els.panelClose.addEventListener('click', () => togglePanel(false))
els.timelineOpen.addEventListener('click', () => {
  const query = new URLSearchParams()
  if (state.sessionId) query.set('id', state.sessionId)
  const token = new URLSearchParams(location.search).get('token')
  if (token) query.set('token', token)
  window.open(`${location.origin}/timeline?${query}`, '_blank', 'noopener')
})
els.sidebarOpen.addEventListener('click', () => toggleSidebar(true))
els.sidebarClose.addEventListener('click', () => toggleSidebar(false))
els.sidebarCollapse.addEventListener('click', () => toggleSidebar(true))
els.sidebarReopen.addEventListener('click', () => toggleSidebar(false))
els.scrim.addEventListener('click', closeOverlays)

wireSplitter('sidebar')
wireSplitter('panel')

// 侧栏那行工作区和首屏那枚路径小标签是同一个动作：挑一个目录，在那儿开新工作区。
els.workspaceOpen.addEventListener('click', openWorkspace)
els.introOpen.addEventListener('click', openWorkspace)
els.slashHint.addEventListener('click', () => {
  if (state.busy) return
  closeAttach()
  if (!slashOf(els.input.value).startsWith('/')) els.input.value = '/'
  resizeInput()
  els.input.focus()
  els.input.setSelectionRange(els.input.value.length, els.input.value.length)
  syncPalette()
})

els.attachHint.addEventListener('click', () => {
  if (state.attachOpen) closeAttach({ focus: true })
  else openAttach()
})

// 弹窗里的加号：与输入坞那颗同一套面板，只是落点换成定时任务草稿。
els.cronAttachHint.addEventListener('click', () => {
  if (state.attachOpen && state.attachTarget === 'cron') closeAttach({ focus: true })
  else openAttach('skills', { target: 'cron' })
})

let attachDrag = null
els.attachResize.addEventListener('pointerdown', event => {
  if (!state.attachOpen) return
  event.preventDefault()
  const body = els.attach.querySelector('.attach-body')
  const box = els.attach.getBoundingClientRect()
  attachDrag = {
    pointer: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    width: box.width,
    height: body?.getBoundingClientRect().height ?? box.height,
  }
  els.attachResize.setPointerCapture(event.pointerId)
})
els.attachResize.addEventListener('pointermove', event => {
  if (!attachDrag || attachDrag.pointer !== event.pointerId) return
  const body = els.attach.querySelector('.attach-body')
  const maxWidth = Math.max(360, window.innerWidth - 40)
  const maxHeight = Math.max(260, window.innerHeight - 120)
  const width = Math.min(maxWidth, Math.max(360, attachDrag.width + event.clientX - attachDrag.x))
  const height = Math.min(maxHeight, Math.max(240, attachDrag.height + attachDrag.y - event.clientY))
  els.attach.style.width = `${width}px`
  if (body) body.style.height = `${height}px`
})
const endAttachDrag = () => { attachDrag = null }
els.attachResize.addEventListener('pointerup', endAttachDrag)
els.attachResize.addEventListener('pointercancel', endAttachDrag)
els.attachResize.addEventListener('keydown', event => {
  if (!state.attachOpen) return
  const step = event.shiftKey ? 48 : 24
  const body = els.attach.querySelector('.attach-body')
  const box = els.attach.getBoundingClientRect()
  let width = box.width
  let height = body?.getBoundingClientRect().height ?? box.height
  if (event.key === 'ArrowUp') height += step
  else if (event.key === 'ArrowDown') height -= step
  else if (event.key === 'ArrowRight') width += step
  else if (event.key === 'ArrowLeft') width -= step
  else return
  event.preventDefault()
  const maxWidth = Math.max(360, window.innerWidth - 40)
  const maxHeight = Math.max(260, window.innerHeight - 120)
  els.attach.style.width = `${Math.min(maxWidth, Math.max(360, width))}px`
  if (body) body.style.height = `${Math.min(maxHeight, Math.max(240, height))}px`
})
els.interject.addEventListener('click', () => sendInterject())
els.attach.addEventListener('pointerover', event => {
  const item = event.target.closest('.attach-item')
  if (!item || !state.attachOpen || item.dataset.panel === state.attachPanel) return
  activateAttachPanel(item.dataset.panel)
})
els.attach.addEventListener('click', event => {
  const item = event.target.closest('.attach-item')
  if (!item) return
  const kind = item.dataset.panel
  activateAttachPanel(kind)
  if (kind === 'upload') {
    els.attachFile.click()
    return
  }
  els.attachPanel.querySelector('.attach-filter input')?.focus()
})
els.attachFile.addEventListener('change', () => uploadFiles(els.attachFile.files))
els.attachPanel.addEventListener('click', event => {
  const recallTab = event.target.closest('[data-recall-tab]')
  if (recallTab) {
    activateRecallTab(recallTab.dataset.recallTab)
    return
  }
  const recallRemove = event.target.closest('[data-recall-remove-root],[data-recall-dir-remove]')
  if (recallRemove) {
    event.stopPropagation()
    removeSessionRoot(recallRemove.dataset.recallRemoveRoot ?? recallRemove.dataset.recallDirRemove)
    return
  }
  const recallNav = event.target.closest('[data-recall-root-nav]')
  if (recallNav) {
    const action = recallNav.dataset.recallRootNav
    if (action === 'disk') enterRecallRootDisks()
    else if (action === 'home') loadRecallRoot('~')
    else if (state.recallRootRoots) loadRecallRoot(state.recallRootPath || state.cwd)
    else if (state.recallRootListing?.parent) loadRecallRoot(state.recallRootListing.parent)
    return
  }
  const recallDir = event.target.closest('[data-recall-root-dir]')
  if (recallDir) {
    loadRecallRoot(recallDir.dataset.recallRootDir)
    return
  }
  if (event.target.closest('[data-recall-root-add]')) {
    addSessionRoot()
    return
  }
  const mode = event.target.closest('[data-folder-mode]')
  if (mode) {
    if (state.folderMode !== mode.dataset.folderMode) {
      state.folderMode = mode.dataset.folderMode
      state.folderError = ''
      scanFolder()
      paintFolderModes()
    }
    return
  }
  const nav = event.target.closest('[data-folder-nav]')
  if (nav) {
    const listing = state.folderListing
    if (nav.dataset.folderNav === 'disk') enterRoots()
    else if (nav.dataset.folderNav === 'up') {
      if (state.folderRoots) loadFolder(state.folderPath || state.cwd)
      else if (listing?.parent) loadFolder(listing.parent)
    }
    return
  }
  const dir = event.target.closest('[data-folder-dir]')
  if (dir) {
    loadFolder(dir.dataset.folderDir)
    return
  }
  if (event.target.closest('[data-folder-add]')) addFolder()
})
els.paletteList.addEventListener('mousedown', event => {
  const row = event.target.closest('.palette-item')
  if (!row) return
  event.preventDefault()
  state.paletteIndex = Number(row.dataset.index)
  executeSelection()
})

els.sessionFilter.addEventListener('input', () => {
  // 换关键词就回到“搜索默认展开”：上一次搜索里的手动折叠不该带到新结果
  state.searchCollapsed.clear()
  paintSessions()
})
els.archivedToggle.addEventListener('click', () => {
  state.showArchived = !state.showArchived
  paintSessions()
})

els.sessionList.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')
  if (action) {
    handleHistoryAction(action.dataset)
    return
  }
  const button = event.target.closest('.session')
  if (!button) return
  if (button.dataset.archived === 'true') viewArchived(button.dataset.id)
  else resume(button.dataset.id)
})

els.permission.addEventListener('click', event => {
  const button = event.target.closest('button[data-answer]')
  if (button) answerPermission(button.dataset.answer)
})

els.log.addEventListener('click', event => {
  const starter = event.target.closest('.starter')
  if (!starter) return
  els.input.value = starter.dataset.prompt ?? starter.textContent
  resizeInput()
  els.input.focus()
  els.input.setSelectionRange(els.input.value.length, els.input.value.length)
})

els.input.addEventListener('input', () => {
  resizeInput()
  syncPalette()
})
els.input.addEventListener('paste', handleInputPaste)
els.input.addEventListener('keydown', event => {
  const open = !els.palette.classList.contains('hidden')
  if (open) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveSelection(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      completeSelection()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      closePalette()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && state.paletteItems.length) {
      event.preventDefault()
      executeSelection()
      return
    }
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    // Ctrl/Cmd+Enter 是手动插队；普通 Enter 在运行中默认排队。
    if (event.ctrlKey || event.metaKey) sendInterject()
    else send()
  }
})

document.addEventListener('mousedown', (event: any) => {
  if (
    state.attachOpen &&
    !event.target.closest('#attach') &&
    !event.target.closest('#attach-hint') &&
    !event.target.closest('#cron-attach-hint')
  ) {
    closeAttach()
  }
  if (modeMenuOpen() && !event.target.closest('.mode-field')) closeModeMenu()
  if (event.target.closest('.dock') || els.palette.classList.contains('hidden')) return
  closePalette()
})

document.addEventListener('keydown', event => {
  const meta = event.ctrlKey || event.metaKey
  if (meta && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    // 运行中也能新建会话：原任务留在后台继续。
    newChat()
    return
  }
  if (event.key === '/' && !meta && !event.altKey && !event.isComposing) {
    const active: any = document.activeElement
    const typing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
    if (!typing && !threadBar.isOpen() && els.workspace.classList.contains('hidden') && !providerPanel.isOpen() && !acpPanel.isOpen() && !cronModal.isOpen() && !modeMenuOpen() && !dockSwitch.menuOpen() && !state.busy) {
      event.preventDefault()
      els.input.value = '/'
      resizeInput()
      els.input.focus()
      els.input.setSelectionRange(1, 1)
      syncPalette()
    }
    return
  }
  if (event.key !== 'Escape') return
  if (dockSwitch.menuOpen()) {
    dockSwitch.closeMenus()
    return
  }
  if (acpPanel.isOpen()) {
    acpPanel.close()
    return
  }
  if (providerPanel.isOpen()) {
    providerPanel.close()
    return
  }
  // 选择工作区目录的面板浮在定时任务弹窗之上：Esc 先关它，别把底下的任务表单一起关掉。
  if (state.workspacePicker) {
    closeWorkspace()
    return
  }
  // 附件面板浮在弹窗之上：先收附件，再收弹窗。
  if (cronModal.isOpen() && state.attachOpen && state.attachTarget === 'cron') {
    closeAttach({ focus: true })
    return
  }
  if (cronModal.isOpen()) {
    cronModal.close()
    return
  }
  if (!els.workspace.classList.contains('hidden')) {
    closeWorkspace()
    return
  }
  if (state.attachOpen) {
    closeAttach({ focus: true })
    return
  }
  if (!els.palette.classList.contains('hidden')) {
    closePalette()
    return
  }
  if (modeMenuOpen()) {
    closeModeMenu({ focus: true })
    return
  }
  if (headClusters.closeOpen()) return
  if (els.shell.classList.contains('sidebar-open') || els.shell.classList.contains('panel-open')) {
    closeOverlays()
    return
  }
  if (document.activeElement === els.sessionFilter && els.sessionFilter.value) {
    els.sessionFilter.value = ''
    state.searchCollapsed.clear()
    paintSessions()
  }
})

els.log.addEventListener('scroll', () => {
  els.log.classList.toggle('is-scrolled', els.log.scrollTop > 4)
  syncJumpLatest()
  scheduleQnavPaint()
}, { passive: true })

els.qnav.addEventListener('wheel', event => {
  if (event.target.closest('.qnav-list')) return
  const rail = els.qnavRail
  if (rail.scrollHeight <= rail.clientHeight) return
  rail.scrollTop += event.deltaY
  event.preventDefault()
}, { passive: false })

window.addEventListener('resize', () => {
  if (wide()) els.shell.classList.remove('sidebar-open')
  if (roomy()) els.shell.classList.remove('panel-open')
  repaintRails()
  sidePanel.paintSplit()
  syncOverlay()
  syncJumpLatest()
  scheduleQnavPaint()
})

setInterval(async () => {
  try {
    const response = await fetch('/api/state', { headers: headers() })
    state.connected = response.ok
    if (response.ok) {
      const info = await response.json()
      const wasReady = state.ready
      state.ready = info.ready === true
      state.mock = info.mock === true
      const serverLanguage = parseLanguage(info.language)
      if (serverLanguage && (info.languageExplicit === undefined || info.languageExplicit === true) && serverLanguage !== getLanguage()) {
        state.language = serverLanguage
        applyWebLanguage(serverLanguage)
        repaintLanguageDependents()
      }
      syncTaskList(info.tasks)
      if (info.branch) threadBar.paintBranch(info.branch)
      if (state.ready && !wasReady) sidePanel.loadExtensions({ silent: true })
    }
    refreshIdleBadge()
  } catch {
    state.connected = false
    refreshIdleBadge()
  }
}, 15_000)

let viewportLogHeight = 0
function onViewportChange() {
  // 键盘弹出前消息区贴在底部的话，缩高后继续贴底；用户翻历史时不抢滚动位置。
  const wasNearBottom = viewportLogHeight > 0 && els.log.scrollHeight - els.log.scrollTop - viewportLogHeight < JUMP_THRESHOLD
  resizeInput()
  viewportLogHeight = els.log.clientHeight
  if (wasNearBottom) scrollToBottom(true)
  else syncJumpLatest()
  scheduleQnavPaint()
}

initWebI18n()
state.language = getLanguage()
paintLanguage()
if (els.languageToggle) els.languageToggle.addEventListener('click', () => { toggleLanguage() })
initTheme(els.themeToggle)
repaintRails()
sidePanel.paintSplit()
syncOverlay()
viewportLogHeight = els.log.clientHeight
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(() => { viewportLogHeight = els.log.clientHeight }).observe(els.log)
}
createViewportSync({ onChange: onViewportChange })
resizeInput()
els.introCwd.textContent = '—'
refreshCommands()
refreshState()
