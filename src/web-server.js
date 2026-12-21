
import http from 'node:http'
import path from 'node:path'
import { homedir } from 'node:os'
import { mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { Agent } from './agent.js'
import { runGoalLoop } from './goal-loop.js'
import { Session } from './session.js'
import { toolDefinitions } from './tools.js'
import { HttpError, isLoopbackHost, readBytes, readJson, sendJson } from './http-utils.js'
import {
  CONFIG_FILE,
  DEFAULTS,
  DEFAULT_BASE_URLS,
  PROVIDERS,
  REASONING_EFFORTS,
  THINKING_MODES,
  saveConfig,
  sessionsDir,
} from './config.js'
import { loadTodos, todoFile } from './todos.js'
import { listModels } from '../core/model-probe.js'
import { openFile } from './browser.js'
import {
  loadAcpRunners,
  normalizeRunner,
  removeAcpRunner,
  saveAcpRunners,
} from './acp-runners.js'
import { DEFAULT_RUNNER_TIMEOUT_MS } from './acp-stdio-client.js'
import { FolderLimitError, copyFolder, inspectFolder } from './folder-import.js'
import { addMcpServer, installSkill, reviewSkillSource } from './extension-add.js'
import { isStagedPath, pruneStages, removeStaged, stageSkillUpload } from './skill-stage.js'
import { SkillReviewBlocked } from './skill-review.js'
import {
  ensureConfigModelRegistered,
  loadModelRegistry,
  registerConfigModel,
  removeModelEntry,
  upsertModelEntry,
} from './model-registry.js'
import {
  THINKING_LEVELS,
  entryConfigPatch,
  entryMatches,
  findActiveEntry,
  modelLabel,
  modelLabelFor,
  normalizeModelEntry,
  redactEntry,
  thinkingLevel,
  thinkingPatch,
} from '../core/model-registry.js'
import { readWorkspaceModel, setWorkspaceModel } from './workspace-model.js'
import {
  enterAssistant,
  installAssistantTools,
  runAssistantTurn,
  ROUTER_ONLY_TOOLS,
  uninstallAssistantTools,
} from './assistant.js'
import { loadAssistantRegistry } from './assistant-config.js'
import { resolveAdvisorEntry } from './advisor.js'
import { advisorIdentity, advisorIdentityMatches } from '../core/advisor.js'
import { createUsageMeter } from './usage-meter.js'
import { addJob, computeNextRun, loadCron, normalizeSchedule, removeJob, resolveJobCwd, resolveJobSessionId, runJobById, updateJob } from './cron.js'
import { createCronRunner } from './cron-runner.js'
import { startCronScheduler } from './cron-scheduler.js'
import { APP_NAME, APP_VERSION } from './version.js'
import { MODES, assertModeForHost } from '../core/permissions.js'
import { argumentChoices, commandList } from '../core/commands.js'
import { WEB_EVENTS as E, normalizePermissionAnswer, sseFrame } from '../core/protocol.js'
import { normalizeQuestionAnswer } from '../core/question.js'
import { sanitizeTuiText } from '../core/tui/render.js'
import { transcriptText } from '../core/transcript.js'
import { mediaReferencesFromUploads } from './media.js'
import { ensureWorkspaceActive, historySnapshot, sessionAction, workspaceAction } from './history.js'
import { WINDOW_MS, describeProduced, imagesInText, isTemporaryFile, normalizeKey, producedFileExists, recentProducedFiles } from './produced-files.js'
import { buildTurnMeta } from '../core/ledger.js'
import { applyAwaiting, applyTodos, applyToolEnd, applyToolStart, createProgressState, progressSnapshot } from '../core/progress.js'
import {
  addRecallRoot,
  browseRecall,
  injectRecall,
  readRecall,
  recallRootInfo,
  recallRoots,
  recentRecall,
  removeRecallRoot,
} from './recall-source.js'
import {
  synthesizeSpeech,
  transcribeAudio,
  voiceStatus,
  VOICE_PRESETS,
  VOICE_PROVIDERS,
} from './voice.js'
import { mergeVoiceConfig } from '../core/voice.js'

const WEB_ROOT = fileURLToPath(new URL('../web/', import.meta.url))
const CORE_ROOT = fileURLToPath(new URL('../core/', import.meta.url))
const MAX_MESSAGE_CHARS = 200_000
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
const MAX_VOICE_BYTES = 25 * 1024 * 1024
const MAX_PREVIEW_BYTES = 512 * 1024
const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
}
const EXTENSIONS_WAIT_MS = 6_000
const MAX_DIR_ENTRIES = 200
// 每个会话最多一个在跑的任务；同时跑的任务数设上限，避免一次开太多 Agent 抢资源。
const MAX_RUNNING_TASKS = 4
// 运行中排队的消息上限：排队是“接着说”，不是无限堆入站队列。
const MAX_QUEUED_MESSAGES = 20
const MAX_TASK_FRAMES = 20_000
const TASK_TTL_MS = 10 * 60 * 1000
// 进度心跳：即使模型不调 TodoWrite，产出栏也要能显示“还在跑 / 已经安静多久”。
const PROGRESS_TICK_MS = 5_000

// 待办是会话级事实（<session>.todos.json）：一轮跑完、刷新页面、重启服务之后它都还在。
// 进度里的 todos 只是“这一轮看到的版本”，读清单要以这里为准。
async function sessionTodos(sessionFile) {
  return (await loadTodos(todoFile(sessionFile))) ?? []
}

// 模型面板写回的三组字段：长度、思考强度、单价（含空闲时段）。
// 校验放在服务端：浏览器表单是最方便被绕过的一层。
const PRICE_FIELDS = [
  ['input', '输入价'],
  ['output', '输出价'],
  ['cacheRead', '缓存价'],
]
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/

function modelPricing(config) {
  const table = config?.pricing && typeof config.pricing === 'object' ? config.pricing : {}
  return table[config?.model] ?? null
}

// 定时任务回给浏览器时只写可展示的事实：没有密钥，也没有内部实现字段。
function publicCronJob(job) {
  return {
    id: job.id,
    name: job.name ?? '',
    prompt: job.prompt ?? '',
    schedule: job.schedule,
    enabled: job.enabled !== false,
    createdAt: job.createdAt ?? null,
    nextRun: job.nextRun ?? null,
    lastRun: job.lastRun ?? null,
    lastStatus: job.lastStatus ?? '',
    lastResult: job.lastResult ?? '',
    lastError: job.lastError ?? '',
    lastDurationMs: job.lastDurationMs ?? null,
    deadline: job.deadline ?? null,
    model: job.model ?? '',
    cwd: job.cwd ?? '',
    sessionId: job.sessionId ?? '',
    lastSessionId: job.lastSessionId ?? '',
    assistant: job.assistant === true,
    permissionMode: job.permissionMode ?? '',
    unattendedApproval: job.unattendedApproval ?? [],
    kind: job.kind ?? null,
    idleMs: job.idleMs ?? null,
  }
}

// 旧任务可能没记工作区 / 最近会话：列表与编辑弹窗要展示它实际会用的目录和能点开的会话，
// 而不是空白，也不能跟着浏览器当前所在工作区变。
async function publicCronJobView(job, fallbackCwd) {
  return {
    ...publicCronJob(job),
    cwd: await resolveJobCwd(job, { fallbackCwd }),
    lastSessionId: (await resolveJobSessionId(job, { fallbackCwd })) ?? '',
  }
}

// 新建与编辑共用同一套校验：名称、内容、调度、截止时间与模型都在这里拦一遍，
// 浏览器表单是最容易被绕过的一层。
function readCronInput(body, baseCwd = process.cwd()) {
  const name = String(body.name ?? '').trim()
  if (!name) throw new HttpError(400, '任务名称不能为空')
  if (name.length > 80) throw new HttpError(400, '任务名称不要超过 80 个字符')
  const prompt = String(body.prompt ?? '').trim()
  if (!prompt) throw new HttpError(400, '先写清楚这个任务要做什么')
  if (prompt.length > 20_000) throw new HttpError(400, '任务内容太长了：控制在 20000 字以内')
  let schedule
  try {
    schedule = normalizeSchedule(body.schedule)
  } catch (error) {
    throw new HttpError(400, error.message)
  }
  if (schedule.type === 'at') {
    const at = Date.parse(schedule.at)
    if (!Number.isFinite(at)) throw new HttpError(400, '不重复的时间不是合法时间')
    if (at <= Date.now()) throw new HttpError(400, '不重复的时间已经过去了：换一个未来的日期')
  }
  let deadline = null
  if (body.deadline !== undefined && body.deadline !== null && String(body.deadline).trim() !== '') {
    const at = typeof body.deadline === 'number' ? body.deadline : new Date(body.deadline).getTime()
    if (!Number.isFinite(at)) throw new HttpError(400, '截止日期不是合法时间')
    if (at <= Date.now()) throw new HttpError(400, '截止日期已经过去了')
    deadline = at
  }
  if (computeNextRun(schedule, Date.now(), deadline) === null) {
    throw new HttpError(400, '这个截止日期早于下一次触发时间：任务永远不会运行')
  }
  const model = String(body.model ?? '').trim()
  if (model.length > 60) throw new HttpError(400, '模型名称不要超过 60 个字符')
  const input = { name, prompt, schedule, deadline, model }
  const rawCwd = String(body.cwd ?? '').trim()
  if (rawCwd) {
    if (rawCwd.length > 1024) throw new HttpError(400, '工作区目录不要超过 1024 个字符')
    input.cwd = resolveUserPath(baseCwd, rawCwd)
  }
  return input
}

function readTokenCount(raw, label) {
  if (raw === undefined) return undefined
  // 留空 = 用默认值：面板上那两个输入框的 placeholder 就是这两项默认值。
  if (raw === null || raw === '') return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new HttpError(400, `${label}必须是正整数（留空则用默认值）`)
  }
  return value
}

function readPrice(raw, label) {
  if (raw === undefined || raw === null || raw === '') return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) throw new HttpError(400, `${label}必须是非负数（每百万 token 单价）`)
  return value
}

function readClock(raw, label) {
  const text = String(raw ?? '').trim()
  if (!CLOCK.test(text)) throw new HttpError(400, `${label}必须是 HH:MM，例如 00:30`)
  return text
}

// 面板提交的 pricing 只描述「当前模型」这一条，写回时与已有单价表合并，
// 不动别的模型，也不动 default 兜底行。
function mergePricing(body, config, model) {
  const table = { ...(config?.pricing && typeof config.pricing === 'object' ? config.pricing : {}) }
  const source = body && typeof body === 'object' ? body : {}
  const entry = {}
  for (const [key, label] of PRICE_FIELDS) {
    const value = readPrice(source[key], label)
    if (value !== undefined) entry[key] = value
  }
  if (typeof source.currency === 'string' && source.currency.trim()) {
    entry.currency = source.currency.trim().toUpperCase()
  }
  const offPeak = source.offPeak
  // 面板提交的是一组时段（数组）；老客户端/终端里手写的单段对象也认，落盘统一成数组。
  if (offPeak !== undefined && offPeak !== null && typeof offPeak !== 'object') {
    throw new HttpError(400, 'offPeak 必须是对象或数组：{ "from": "00:30", "to": "08:30" }')
  }
  const windows = Array.isArray(offPeak) ? offPeak : offPeak ? [offPeak] : []
  if (windows.length) {
    entry.offPeak = windows.map((window, index) => {
      const label = `第 ${index + 1} 段空闲时段`
      if (!window || typeof window !== 'object' || Array.isArray(window)) {
        throw new HttpError(400, `${label}必须是对象`)
      }
      const slot = {
        from: readClock(window.from, `${label}开始时间`),
        to: readClock(window.to, `${label}结束时间`),
      }
      // 起止相同不构成窗口，算价时会整段忽略：与其静默丢掉，不如让填写的人当场知道。
      if (slot.from === slot.to) throw new HttpError(400, `${label}的开始与结束不能相同`)
      for (const [key, priceLabel] of PRICE_FIELDS) {
        const value = readPrice(window[key], `${label}${priceLabel}`)
        if (value !== undefined) slot[key] = value
      }
      return slot
    })
  }
  const priced = PRICE_FIELDS.some(([key]) => entry[key] !== undefined) || Boolean(entry.offPeak)
  if (!priced) delete table[model]
  else table[model] = entry
  return table
}

const WEB_COMMANDS = new Set(['help', 'cd', 'mode', 'clear', 'sessions', 'session', 'resume', 'copy', 'mic', 'read', 'mcp', 'skills', 'plugins', 'assistant', 'advisor', 'review', 'commit'])

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function securityHeaders(file) {
  const headers = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  }
  if (file.endsWith('.html')) {
    headers['content-security-policy'] =
      "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'"
  }
  return headers
}

async function staticStamp() {
  const names = ['app.js', 'provider.js', 'provider-tuning.js', 'model-registry.js', 'dock-switch.js', 'acp.js', 'panel.js', 'cron-format.js', 'cron-pane.js', 'cron-modal.js', 'view.js', 'format.js', 'style.css']
  const parts = []
  for (const name of names) {
    try {
      const info = await stat(path.join(WEB_ROOT, name))
      parts.push(`${info.size.toString(16)}x${Math.floor(info.mtimeMs).toString(16)}`)
    } catch {
      parts.push('0')
    }
  }
  return parts.join('-')
}

async function serveIndex(req, res, method) {
  const file = path.join(WEB_ROOT, 'index.html')
  const html = await readFile(file, 'utf8')
  const stamp = await staticStamp()
  const stamped = html
    .replace(/="(\/(?:app|view|format)\.js)"/g, `="$1?v=${stamp}"`)
    .replace(/"\/style\.css"/g, `"/style.css?v=${stamp}"`)
  const data = Buffer.from(stamped, 'utf8')
  const etag = `W/"${data.length.toString(16)}-${stamp}"`
  const common = { etag, 'cache-control': 'no-cache', ...securityHeaders(file) }
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, common)
    res.end()
    return
  }
  res.writeHead(200, { ...common, 'content-type': MIME['.html'], 'content-length': data.length })
  res.end(method === 'HEAD' ? undefined : data)
}

async function serveStatic(req, res, root, pathname, method) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const file = path.normalize(path.join(root, relative))
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  if (file !== root && !file.startsWith(prefix)) throw new HttpError(403, 'forbidden path')

  let data
  let stats
  try {
    stats = await stat(file)
    if (!stats.isFile()) throw new HttpError(404, 'not found')
    data = await readFile(file)
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (error.code === 'ENOENT' || error.code === 'EISDIR') throw new HttpError(404, 'not found')
    throw error
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
  const etag = `W/"${data.length.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`
  const common = { etag, 'last-modified': stats.mtime.toUTCString(), 'cache-control': 'no-cache', ...securityHeaders(file) }
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, common)
    res.end()
    return
  }
  res.writeHead(200, { ...common, 'content-type': type, 'content-length': data.length })
  res.end(method === 'HEAD' ? undefined : data)
}

// state 只描述“浏览器此刻看着的那个会话”；真正在跑的任务全部挂在 state.tasks 上，
// 所以切换页面只是换 state 的指向，不会碰任务本身。
function createState(cwd, config) {
  const session = new Session(cwd)
  return {
    cwd,
    config,
    session,
    messages: [],
    // 最近一次恢复会话的压缩检查点：下一轮 Agent 用它继续真实 usage 校准。
    checkpoint: null,
    mode: config.permissionMode ?? 'default',
    // 助理模式是"下一轮怎么跑"的开关：这一轮开始时读一次，跑起来之后不再改。
    assistant: false,
    // 顾问协作同样只属于当前会话；模型名称保存在 config，开关不持久化。
    advisor: false,
    tasks: new Map(),
    pending: new Map(),
    // 当前会话的产出（含换页/恢复后从会话记录里补回来的条目）。
    files: new Map(),
  }
}

// 助理工具装进的是全局注册表，普通模式不该看见它们。这里用"能不能用"的白名单而不是工具名快照：
// MCP 工具是运行时动态注册的，快照会把它们挡在这一轮外面。
const CODER_TOOLS = { has: name => !ROUTER_ONLY_TOOLS.has(name) }

// 执行 Agent 的工具 id 形如 agent:<任务 id>:<工具 id>：据此把来源带回浏览器。
const WORKER_TOOL_ID = /^(agent:[^:]+):/
const toolSource = id => WORKER_TOOL_ID.exec(String(id ?? ''))?.[1] ?? null

// 执行 Agent 的输出里混着终端控制符与工具预览行：浏览器按正文渲染，先剥掉；工具本身有卡片，预览行重复。
// 落盘的是按来源合并后的整段文本，预览行可能出现在中间，所以逐行过滤而不是只看开头。
function timelineEntry({ source, kind, text }) {
  const clean = sanitizeTuiText(text ?? '')
    .split('\n')
    .filter(line => !line.trimStart().startsWith('· '))
    .join('\n')
    .trim()
  if (!clean) return null
  return { source: String(source ?? ''), kind: kind === 'stream' ? 'stream' : 'output', text: clean }
}

async function sessionTimeline(cwd, id) {
  try {
    const { events } = await Session.load(cwd, id)
    return events
      .filter(event => event.type === 'assistant_timeline' && typeof event.text === 'string')
      .map(event => timelineEntry(event))
      .filter(Boolean)
  } catch {
    // 会话文件读不到时按"没有时间线"处理：正文历史仍然要能恢复。
    return []
  }
}

function createTask({ id, cwd, session, messages, checkpoint = null, mode, prompt, files, advisorEnabled = false, config = null }) {
  return {
    id,
    cwd,
    session,
    mode,
    prompt,
    advisorEnabled,
    // 恢复会话时带上的压缩基线，下一轮 Agent 用它继续真实 usage 校准。
    checkpoint,
    // 这一轮实际持有的配置：运行中切模型只影响下一轮，收尾那一行仍按本轮用的模型取名。
    config,
    base: messages.slice(),
    messages,
    files: new Map(files ?? []),
    // 本轮最后一条响应带来的模型/速率/费用/时间：收尾时贴在回答末尾。
    turnMeta: null,
    frames: [],
    seq: 0,
    subscribers: new Map(),
    busy: true,
    startedAt: Date.now(),
    controller: new AbortController(),
    pending: new Map(),
    // 运行中追加的消息：默认排队等这一轮结束；插队则直接交给正在跑的 Agent。
    queue: [],
    agent: null,
    lastTool: null,
    // 并行的执行 Agent 会同时调工具：按 id 记住每次调用，收尾时才对得上是哪一次。
    tools: new Map(),
    // TodoWrite 开始时记下当时的清单，调用失败时按 id 回退。
    todosBefore: new Map(),
    pendingPreview: null,
    // 待办与实时进度：每个工具调用都推一帧，浏览器切回来时按快照重放。
    progress: createProgressState(),
    progressKey: '',
    progressTicker: null,
    truncated: false,
    failed: false,
    timer: null,
  }
}

function bearerToken(req, url) {
  const header = req.headers.authorization ?? ''
  if (header.startsWith('Bearer ')) return header.slice(7).trim()
  return url.searchParams.get('token') ?? ''
}



function resolveUserPath(base, input) {
  const raw = String(input ?? '').trim()
  if (!raw) return base
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(homedir(), raw.slice(1))
  }
  return path.resolve(base, raw)
}

function validSessionId(id) {
  return /^[A-Za-z0-9._-]+$/.test(String(id ?? '')) && id !== '.' && id !== '..'
}

function samePath(a, b) {
  const left = path.resolve(String(a ?? ''))
  const right = path.resolve(String(b ?? ''))
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

function isInside(child, parent) {
  const left = process.platform === 'win32' ? path.resolve(child).toLowerCase() : path.resolve(child)
  const right = process.platform === 'win32' ? path.resolve(parent).toLowerCase() : path.resolve(parent)
  return left === right || left.startsWith(right.endsWith(path.sep) ? right : right + path.sep)
}

function sanitizeUploadName(raw) {
  const base = path.basename(String(raw ?? '').replace(/\\/g, '/'))
  const safe = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim()
  if (safe === '' || safe === '.' || safe === '..') return ''
  return safe.slice(-120)
}

async function assertDirectory(dir) {
  let info
  try {
    info = await stat(dir)
  } catch {
    throw new HttpError(404, `目录不存在：${dir}`)
  }
  if (!info.isDirectory()) throw new HttpError(400, `不是目录：${dir}`)
}

// 定时任务填错工作区是表单输入问题：统一按 400 回报给浏览器。
async function assertCronWorkspace(dir) {
  try {
    await assertDirectory(dir)
  } catch (error) {
    if (error instanceof HttpError) throw new HttpError(400, error.message)
    throw error
  }
}

async function driveRoots() {
  if (process.platform !== 'win32') return []
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('')
  const found = await Promise.all(
    letters.map(async letter => {
      const root = `${letter}:\\`
      try {
        return (await stat(root)).isDirectory() ? root : null
      } catch {
        return null
      }
    }),
  )
  return found.filter(Boolean)
}

async function directoryListing(dir, { dots = false } = {}) {
  await assertDirectory(dir)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    throw new HttpError(403, `无法读取目录：${error.message}`)
  }
  const dirs = entries
    .filter(entry => entry.isDirectory() && (dots || !entry.name.startsWith('.')))
    .map(entry => ({ name: entry.name, path: path.join(dir, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  const parent = path.dirname(dir)
  return {
    ok: true,
    path: dir,
    parent: parent === dir ? null : parent,
    home: homedir(),
    dirs: dirs.slice(0, MAX_DIR_ENTRIES),
    truncated: dirs.length > MAX_DIR_ENTRIES,
    roots: await driveRoots(),
  }
}

async function sessionSummaries(cwd, { all = true } = {}) {
  const snapshot = await historySnapshot({ cwd, limit: all ? 40 : 30 })
  return all ? snapshot.sessions : snapshot.sessions.filter(item => samePath(item.cwd, cwd))
}

// 在系统文件管理器里打开一个目录。调用方只传「当前工作区」，所以这里不接任意路径；
// open 可注入，测试就不必真的弹出资源管理器。
export async function openWorkspaceFolder(target, { open = openFile } = {}) {
  const dir = String(target ?? '').trim()
  if (!dir) throw new HttpError(400, '当前还没有工作区')
  let info
  try {
    info = await stat(dir)
  } catch {
    throw new HttpError(404, `目录不存在：${dir}`)
  }
  if (!info.isDirectory()) throw new HttpError(400, `不是目录：${dir}`)
  const opened = await open(dir)
  if (!opened.ok) throw new HttpError(500, opened.error)
  return { ok: true, path: dir }
}

// 默认端口被占用时向后顺延的最大探测次数：并行开多个工作区时不需要手动换端口。
export const WEB_PORT_SCAN_LIMIT = 50

function listenOn(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = error => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

export async function startWebServer({
  cwd,
  config,
  runtime = null,
  runtimeReady = null,
  host = '127.0.0.1',
  port = 8687,
  fallbackPorts = false,
  token = null,
  cronScheduler = true,
  cronPollMs = undefined,
  cronInitialDelayMs = undefined,
}) {
  if (!isLoopbackHost(host) && !String(token ?? '').trim()) {
    throw new HttpError(400, 'listening on a non-loopback host requires --token')
  }
  // 浏览器在 loopback 上时操作者就是本机用户；绑定到非 loopback 时，token 持有者不等于操作者，
  // 属于无人值守宿主——与 ACP 同一策略：不提供授权，高权限模式直接拒绝。
  const interactiveHost = isLoopbackHost(host)
  const gateMode = mode => {
    try {
      return assertModeForHost(mode, { interactive: interactiveHost, host: 'geini web', allow: [] })
    } catch (error) {
      throw new HttpError(400, error.message)
    }
  }
  const startupMode = gateMode(config.permissionMode ?? 'default')

  const ready = runtimeReady ?? Promise.resolve(runtime)
  let activeRuntime = runtime
  let readyDone = Boolean(runtime)
  let readyError = null
  ready.then(
    value => {
      activeRuntime = value ?? activeRuntime
      readyDone = true
    },
    error => {
      readyError = error instanceof Error ? error : new Error(String(error))
    },
  )

  const state = createState(cwd, config)
  // 内置定时调度器在监听成功后启动；先声明，让 /api/cron 能读到当前是否在跑。
  let scheduler = null
  // 手动补跑与调度器共用同一个执行器：授权闸门、会话续跑与预算只写一份。
  let cronRun = null
  state.mode = startupMode
  // 账本要如实记录：远端浏览器驱动时不能记成"有人值守"。
  state.interactiveHost = interactiveHost
  // 浏览器能在运行中改提供商与模型：写回配置文件后替换这个对象，已经在跑的任务仍持有旧配置。
  let liveConfig = { ...config }
  // 当前激活的登记名：同一个 provider/端点/模型 ID 可能有多个名字（如 flash 与 flash-hr），
  // 只按配置三件套查会拿到登记表里排在前面的那条，改思考档位就会误改另一条、顶栏名字也跟着跳。
  let activeModelName = null
  try {
    activeModelName = await readWorkspaceModel(cwd)
  } catch {
    // 工作区模型记忆只是消歧提示，读不到就退回按配置匹配。
  }
  function activeEntryFrom(models) {
    return findActiveEntry(models, liveConfig, { name: activeModelName })
  }

  // 状态栏的词元与命中率：账本是唯一事实来源，这里只负责把当前会话的合计缓存下来。
  const usageMeter = createUsageMeter()
  const contextLimit = () => liveConfig.maxContextTokens ?? DEFAULTS.maxContextTokens
  // 回答末尾那一行要显示模型名而不是模型 ID：先读一次登记表，再按顶栏同一套规则取名。
  // 登记表读坏了只影响名字，不影响回答收尾。
  async function modelNamesFor(ids = [], config = liveConfig) {
    const wanted = [...new Set(ids.map(id => String(id ?? '').trim()).filter(Boolean))]
    const names = new Map()
    if (!wanted.length) return names
    let models = []
    try {
      models = (await loadModelRegistry()).models
    } catch {
      // 登记表读不出来：下面一律退到模型 ID 末段，这一轮照常收尾。
    }
    for (const id of wanted) {
      const named = activeModelName && String(config.model ?? '').trim() === id
        ? models.find(entry => entry.name === activeModelName && entryMatches(entry, config))
        : null
      names.set(id, named ? modelLabel(named, id) : modelLabelFor(models, config, id))
    }
    return names
  }

  // 历史轮次的 meta 存在会话文件里，只有模型 ID；补上显示名再发给浏览器。
  async function withModelNames(turns = []) {
    const names = await modelNamesFor(turns.map(turn => turn?.meta?.model))
    return turns.map(turn => {
      if (!turn?.meta) return turn
      const modelName = names.get(String(turn.meta.model ?? '').trim())
      return modelName ? { ...turn, meta: { ...turn.meta, modelName } } : turn
    })
  }

  // 账本写入晚于 onUsage，所以先按会话补齐历史合计，再把这次响应加上去：
  // 换会话后的第一条响应既不会漏掉，也不会重复计入。
  async function usageFrame(task, payload = {}) {
    const {
      usage, cost, turnUsage, turnCost, turnMs, model, toolResultTokens,
      mainUsage, mainCost, mainMs, advisorUsage, advisorCost, advisorMs, advisor, durationMs,
    } = payload
    await usageMeter.sync(task.id, task.session.file)
    const next = usageMeter.note(task.id, usage, {
      cost,
      toolResultTokens,
      advisor: advisor === true,
      durationMs,
    })
    if (!next) return
    const mainModelId = advisor === true
      ? (task.config?.model || liveConfig.model)
      : (model || task.config?.model || liveConfig.model)
    const advisorModelId = advisor === true
      ? (model || task.turnMeta?.advisor?.model || null)
      : (task.turnMeta?.advisor?.model || null)
    const names = await modelNamesFor([mainModelId, advisorModelId].filter(Boolean), task.config ?? liveConfig)
    const modelName = names.get(String(mainModelId ?? '').trim())
    const advisorModelName = names.get(String(advisorModelId ?? '').trim())
    // 主模型和顾问分开展示：主模型走原字段；顾问单独挂在 advisor 上，
    // 没有 mainUsage 的旧事件仍退回 turnUsage，避免历史会话丢掉回答末尾那一行。
    const hasMain = mainUsage != null || advisor !== true
    const mainOutput = mainUsage?.output ?? (advisor === true ? null : turnUsage?.output)
    const mainTime = mainMs ?? (advisor === true ? null : turnMs)
    const mainSpend = mainCost ?? (advisor === true ? null : turnCost)
    if (hasMain) {
      task.turnMeta = {
        ...buildTurnMeta({
          model: mainModelId,
          output: mainOutput,
          ms: mainTime,
          cost: mainSpend ?? null,
          at: Date.now(),
        }),
        ...(modelName ? { modelName } : {}),
      }
    }
    if (advisorUsage || advisorCost || advisorMs) {
      task.turnMeta = {
        ...(task.turnMeta ?? {}),
        advisor: {
          input: advisorUsage?.input ?? 0,
          output: advisorUsage?.output ?? 0,
          total: advisorUsage?.total ?? 0,
          cost: advisorCost ?? null,
          ms: advisorMs ?? 0,
          model: advisorModelId,
          ...(advisorModelName ? { modelName: advisorModelName } : {}),
        },
      }
    }
    emit(task, E.USAGE, { ...next, maxContextTokens: contextLimit(), turn: task.turnMeta })
  }

  // 登记表快照：左页列表、输入坞切换与顶栏名字都读它。每次现读，终端里手改 models.json 也能立刻看到。
  async function registrySnapshot() {
    const loaded = await loadModelRegistry()
    const active = activeEntryFrom(loaded.models)
    return {
      file: loaded.file,
      exists: loaded.exists,
      models: loaded.models,
      active,
      name: modelLabel(active, liveConfig.model),
    }
  }

  // 激活一条 = 把它的端点、模型、长度、思考与单价整体写回配置。
  // 换一个新对象而不是就地改：正在跑的任务仍持有旧配置，新配置从下一轮开始生效。
  async function activateEntry(entry) {
    const patch = entryConfigPatch(entry)
    patch.maxContextTokens = entry.maxContextTokens ?? DEFAULTS.maxContextTokens
    patch.maxTokens = entry.maxTokens ?? DEFAULTS.maxTokens
    patch.pricing = mergePricing(entry.pricing, liveConfig, entry.model)
    let saved
    try {
      // 切换前先把当前这套配置补登回目录：旧版本或手写配置只在 config.json 里存过它，
      // 直接覆盖会把端点与密钥一起丢掉，之后在面板里再也切不回来。
      if (!liveConfig.mock) await ensureConfigModelRegistered(liveConfig)
      saved = await saveConfig(patch)
    } catch (error) {
      throw new HttpError(400, error.message)
    }
    const next = { ...liveConfig }
    for (const key of Object.keys(patch)) next[key] = saved[key]
    liveConfig = next
    activeModelName = entry.name
    try {
      await setWorkspaceModel(state.cwd, entry.name)
    } catch {
      // 工作区记忆是旁路：写不进去只影响重启后的名字消歧，不影响本次切换。
    }
    return { applied: anyRunning() ? 'next-turn' : 'now' }
  }

  // 只改思考强度：配置与当前这条登记的模型都要跟着改，
  // 否则切走再切回来时档位会退回旧值，右页表单回显的也不是实际在用的那档。
  async function applyThinking(level) {
    const patch = thinkingPatch(level)
    let saved
    try {
      saved = await saveConfig(patch)
    } catch (error) {
      throw new HttpError(400, error.message)
    }
    const next = { ...liveConfig }
    for (const key of Object.keys(patch)) next[key] = saved[key]
    liveConfig = next
    const loaded = await loadModelRegistry()
    const active = activeEntryFrom(loaded.models)
    if (active) {
      activeModelName = active.name
      if (active.thinking !== level) {
        await upsertModelEntry({ ...active, thinking: level })
      }
    }
    return { active, applied: anyRunning() ? 'next-turn' : 'now' }
  }
  // 同时在跑的助理轮次：>0 时助理工具留在全局注册表里，降到 0 才卸载。
  let routerTurns = 0
  let closing = false
  let server = null

  // 路由表只在打开助理面板时读：配置写坏了要如实报出来，而不是让面板空着。
  async function assistantPayload() {
    let registry
    try {
      registry = await loadAssistantRegistry({ cwd: state.cwd })
    } catch (error) {
      throw new HttpError(400, error.message)
    }
    return {
      on: state.assistant === true,
      autonomy: liveConfig.assistantAutonomy === true,
      cwd: state.cwd,
      projects: registry.projects.map(project => ({
        name: project.name,
        path: project.path,
        description: project.description,
      })),
      agents: registry.agents.map(agent => ({
        name: agent.name,
        description: agent.description,
        tools: agent.tools,
      })),
    }
  }

  async function advisorPayload({ includeModels = false } = {}) {
    const loaded = await loadModelRegistry()
    let selected = null
    if (liveConfig.advisorModel) selected = loaded.models.find(entry => entry.name === liveConfig.advisorModel) ?? null
    const pinned = Boolean(liveConfig.advisorModelKey)
    const changed = Boolean(selected && pinned && !advisorIdentityMatches(liveConfig.advisorModelKey, selected))
    return {
      enabled: state.advisor === true,
      modelName: liveConfig.advisorModel || '',
      model: selected?.model ?? '',
      provider: selected?.provider ?? '',
      baseUrl: selected?.baseUrl ?? '',
      missing: Boolean(liveConfig.advisorModel && !selected),
      changed,
      pinned,
      maxCallsPerTurn: liveConfig.advisorMaxCallsPerTurn ?? DEFAULTS.advisorMaxCallsPerTurn,
      ...(includeModels ? { models: loaded.models.map(redactEntry) } : {}),
    }
  }

  const authorized = (req, url) => {
    if (!token) return true
    return bearerToken(req, url) === token
  }

  function sendStream(res, event, data) {
    if (res.writableEnded || res.destroyed) return
    res.write(sseFrame(event, data))
  }

  // 权限确认与提问共用两张 pending 表，但答案形态不同：权限回 y/n/a，提问回归一化后的答案对象。
  // 停止与收尾必须按条目 kind 归一化，否则提问会拿到一个权限字符串、被当成"认不出的答案"。
  function resolvePending(task, answer = 'n') {
    for (const [id, entry] of task.pending) {
      state.pending.delete(id)
      // 先广播“条目已结束”再 resolve：前端据此收起卡片，重放时也不会留下过期的确认条。
      emit(task, E.PENDING_END, { sessionId: task.id, id, kind: entry.kind })
      entry.resolve(entry.kind === 'question' ? { kind: 'cancelled' } : answer)
    }
    task.pending.clear()
    for (const [id, entry] of state.pending) {
      if (entry.taskId === task.id) state.pending.delete(id)
    }
  }

  const runningTask = id => {
    const task = state.tasks.get(String(id ?? ''))
    return task?.busy ? task : null
  }
  const runningTasks = () => [...state.tasks.values()].filter(task => task.busy)
  const viewTask = () => runningTask(state.session.id)
  const anyRunning = () => runningTasks().length > 0

  function runningInside(dir) {
    return runningTasks().some(task => isInside(task.cwd, dir))
  }

  // 侧边栏要能看出“哪个任务还在后台跑”。
  function decorateHistory(snapshot) {
    const live = new Set(runningTasks().map(task => task.id))
    if (live.size === 0) return snapshot
    const mark = item => (live.has(item.id) ? { ...item, running: true } : item)
    return {
      ...snapshot,
      sessions: snapshot.sessions.map(mark),
      archivedSessions: snapshot.archivedSessions.map(mark),
      workspaces: snapshot.workspaces.map(group => ({ ...group, sessions: group.sessions.map(mark) })),
      archivedWorkspaces: snapshot.archivedWorkspaces.map(group => ({ ...group, sessions: group.sessions.map(mark) })),
    }
  }

  // 任务帧既用于广播，也留作“切走再切回”时的重放底稿。
  function emit(task, event, data = {}) {
    if (!task.truncated) {
      const last = task.frames[task.frames.length - 1]
      if (event === E.TEXT && last?.event === E.TEXT) {
        last.data.text += data.text
      } else if (task.frames.length >= MAX_TASK_FRAMES) {
        task.truncated = true
      } else {
        task.seq += 1
        task.frames.push({ seq: task.seq, event, data: { ...data } })
      }
    }
    for (const res of task.subscribers.keys()) sendStream(res, event, data)
  }

  // 队列只暴露给前端需要的字段；帧缓冲里也存一份，刷新后才能恢复排队条。
  const queueSnapshot = task => task.queue.map(item => ({ id: item.id, text: item.text, at: item.at }))
  const emitQueue = task => emit(task, E.QUEUE, { sessionId: task.id, queue: queueSnapshot(task) })

  // 产出文件的单一事实来源：工具明确写盘的路径 + 文本里出现且本轮新改动的图片 + 收尾扫盘兜底。
  function addProduced(task, file, tool) {
    const entry = describeProduced(file, task.cwd, tool)
    // 临时文件从入口就拦掉：进了清单之后一路往下传，界面再过滤也会漏。
    if (isTemporaryFile(entry.path, { cwd: task.cwd })) return false
    const key = normalizeKey(entry.path)
    if (task.files.has(key)) return false
    task.files.set(key, entry)
    return true
  }

  function emitFiles(task) {
    if (state.session.id === task.id) state.files = new Map(task.files)
    // full 表示这是整份清单：被删掉的文件已经不在里面，浏览器要按它整体替换，不能只做增量合并。
    emit(task, E.FILES, { sessionId: task.id, files: [...task.files.values()], full: true })
  }

  // 进度帧只在值变化时推。工具开始/结束、TodoWrite、以及状态转移（授权阻塞→恢复）都会推；
  // 心跳负责在长时间无事件时刷新计时和卡住提示，但“一切没变”就不推，
  // 否则等授权期间每 5 秒复制一份一模一样的帧，会很快撑爆帧缓冲。
  function emitProgress(task, at = Date.now()) {
    const snapshot = progressSnapshot(task.progress, at)
    const key = `${snapshot.seq}|${snapshot.round}|${snapshot.steps}|${snapshot.failures}|${snapshot.percent}|${snapshot.todos.map(t => t.status).join('')}|${snapshot.running?.name ?? ''}|${snapshot.awaiting}|${task.busy}`
    if (task.progressKey === key) return
    task.progressKey = key
    // turn 让浏览器认得出这是哪一轮：seq 每轮从头计数，不带轮次标记就没法判断回退帧。
    emit(task, E.PROGRESS, { sessionId: task.id, turn: task.startedAt, live: task.busy, ...snapshot })
  }

  // 没有 TodoWrite 的轮次也要有进度感；间隔取 5 秒，避免长任务刷爆帧缓冲。
  function startProgressTicker(task) {
    stopProgressTicker(task)
    task.progressTicker = setInterval(() => emitProgress(task), PROGRESS_TICK_MS)
    task.progressTicker.unref?.()
  }

  function stopProgressTicker(task) {
    if (!task.progressTicker) return
    clearInterval(task.progressTicker)
    task.progressTicker = null
  }

  // TodoWrite 是“待办清单的唯一事实来源”。清单要在计划发出来的那一刻就落到界面上，
  // 所以工具一开始就把 input 里的清单写进进度；调用失败再按 id 回退到上一份，
  // 免得一份没生效的计划留在界面上。
  function beginTodos(task, toolId, call) {
    if (call?.name !== 'TodoWrite' || !Array.isArray(call.input?.todos)) return
    task.todosBefore.set(toolId, task.progress.todos)
    applyTodos(task.progress, call.input.todos, Date.now())
  }

  function noteTodos(task, toolId, call, result) {
    if (call?.name !== 'TodoWrite' || !Array.isArray(call.input?.todos)) return false
    const before = task.todosBefore.get(toolId)
    task.todosBefore.delete(toolId)
    if (result?.is_error === true) {
      if (before) applyTodos(task.progress, before, Date.now())
      return false
    }
    applyTodos(task.progress, call.input.todos, Date.now())
    return true
  }

  function noteToolFile(task, call, result) {
    if (!call || result?.is_error === true) return false
    if (call.name !== 'Write' && call.name !== 'Edit') return false
    const file = call.input?.file_path
    if (typeof file !== 'string' || !file.trim()) return false
    return addProduced(task, file.trim(), call.name)
  }

  function scanToolText(task, call, result) {
    const chunks = []
    if (call?.input) {
      try {
        chunks.push(JSON.stringify(call.input))
      } catch {
        // 循环引用等异常输入无需扫描
      }
    }
    if (typeof result?.content === 'string') chunks.push(result.content)
    if (!chunks.length) return
    imagesInText(chunks.join('\n'), { cwd: task.cwd, since: task.startedAt - WINDOW_MS })
      .then(entries => {
        let changed = false
        for (const entry of entries) {
          if (addProduced(task, entry.path, '产出')) changed = true
        }
        if (changed) emitFiles(task)
      })
      .catch(() => {
        // 文本扫描只是补充，失败不影响这一轮
      })
  }

  async function finalizeProduced(task) {
    try {
      const recent = await recentProducedFiles(task.cwd, task.startedAt - WINDOW_MS)
      let changed = false
      for (const file of recent) {
        if (addProduced(task, file, '产出')) changed = true
      }
      // 写出来又被删掉的文件留在清单里只会骗人：收尾时按盘上现状清一遍再报给浏览器。
      for (const [key, entry] of [...task.files]) {
        if (await producedFileExists(entry.path)) continue
        task.files.delete(key)
        changed = true
      }
      if (changed) emitFiles(task)
    } catch {
      // 工作区不可读时保留已经收集到的产出
    }
    if (state.session.id === task.id) state.files = new Map(task.files)
    if (task.files.size === 0) return
    try {
      await task.session.append({ type: 'produced', files: [...task.files.values()] })
    } catch {
      // 会话文件写不进去时，内存里的列表仍然可用
    }
  }

  async function producedContains(sessionId, target) {
    const key = normalizeKey(target)
    if (state.files.has(key)) return true
    const task = state.tasks.get(sessionId)
    if (task?.files.has(key)) return true
    try {
      const found = await Session.findWorkspace(sessionId, { currentCwd: state.cwd })
      const cwd = found?.workspace ?? state.cwd
      const produced = await Session.producedFiles(cwd, sessionId)
      return produced.some(file => normalizeKey(file.path) === key)
    } catch {
      return false
    }
  }

  function finishTask(task) {
    stopProgressTicker(task)
    task.busy = false
    task.controller = null
    // 收尾之后不再接受插队：新的输入会走“新任务”而不是塞进一个已结束的 Agent。
    task.agent = null
    // 走到收尾说明这一轮已经结束：还挂着的待答条目按 kind 收掉，不能让 askChoice 永远等下去。
    resolvePending(task, 'n')
    task.lastTool = null
    task.pendingPreview = null
    // 收尾时清掉“正在跑”的工具：任务已经结束，进度条不该继续转。
    if (task.progress.running || task.progress.awaiting) {
      task.progress.seq += 1
      task.progress.updatedAt = Date.now()
      task.progress.running = null
      task.progress.awaiting = false
    }
    emitProgress(task)
    if (state.session.id === task.id) state.messages = task.messages
    for (const res of task.subscribers.keys()) {
      if (!res.writableEnded) res.end()
    }
    task.subscribers.clear()
    // 留一段时间，让切回来/刚刷新页面的浏览器还能拿到完整帧。
    clearTimeout(task.timer)
    task.timer = setTimeout(() => {
      if (state.tasks.get(task.id) === task && !task.busy) state.tasks.delete(task.id)
    }, TASK_TTL_MS)
    task.timer.unref?.()
  }

  function streamHeaders(res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders?.()
  }

  function taskSnapshot(task) {
    return {
      id: task.id,
      cwd: task.cwd,
      running: task.busy,
      startedAt: task.startedAt,
      prompt: task.prompt,
      seq: task.seq,
      frames: task.frames,
      base: task.base,
      messages: task.messages,
      files: [...task.files.values()],
      queue: queueSnapshot(task),
      progress: task.busy
        ? { turn: task.startedAt, live: true, ...progressSnapshot(task.progress, Date.now()) }
        : null,
      truncated: task.truncated,
    }
  }

  async function handleTaskEvents(req, res, url) {
    const id = String(url.searchParams.get('id') ?? state.session.id)
    const since = Number(url.searchParams.get('since') ?? 0) || 0
    const task = state.tasks.get(id)
    streamHeaders(res)
    if (!task) {
      sendStream(res, E.DONE, { ok: false, missing: true, sessionId: id })
      res.end()
      return
    }
    // 先同步补帧，再挂订阅：中间没有 await，既不会漏帧也不会重复。
    for (const frame of task.frames) {
      if (frame.seq <= since) continue
      if (frame.event === E.DONE) continue
      sendStream(res, frame.event, frame.data)
    }
    if (!task.busy) {
      sendStream(res, E.DONE, { ok: !task.failed, sessionId: id, replayed: true })
      res.end()
      return
    }
    task.subscribers.set(res, true)
    res.once('close', () => task.subscribers.delete(res))
  }

  async function handleChat(req, res, url) {
    if (closing) throw new HttpError(503, 'server is shutting down')
    const body = await readJson(req)
    const message = String(body.message ?? body.text ?? '').trim()
    let media
    try {
      media = await mediaReferencesFromUploads(
        body.attachments ?? [],
        path.join(state.cwd, '.geini', 'uploads'),
      )
    } catch (error) {
      throw new HttpError(400, error.message)
    }
    if (!message && !media.length) throw new HttpError(400, 'message or media attachment is required')
    if (message.length > MAX_MESSAGE_CHARS) throw new HttpError(413, 'message is too long')
    if (media.length && liveConfig.mock) {
      throw new HttpError(400, '多媒体输入不能在 --mock 离线模式下运行。')
    }
    if (media.some(item => item.kind === 'audio') && (liveConfig.provider ?? 'anthropic') === 'anthropic') {
      throw new HttpError(400, '当前 Anthropic Messages 协议不支持音频输入；请切换到支持音频输入的 OpenAI Chat/Responses 模型。')
    }
    if (media.length && state.assistant) {
      throw new HttpError(400, '助理路由模式暂不支持多媒体输入；请关闭助理模式后直接发送。')
    }
    // mode 缺省就是排队：任务跑着的时候，再发的一条默认等它收尾，不打断。
    const hasMode = typeof body.mode === 'string' && body.mode.trim() !== ''
    const mode = hasMode ? body.mode.trim().toLowerCase() : 'queue'
    const id = state.session.id
    const running = runningTask(id)
    if (running) {
      if (media.length) {
        throw new HttpError(409, '多媒体消息暂不支持排队或插话：等当前任务结束后再发送')
      }
      if (mode === 'interject' && running.agent?.interject(message)) {
        emit(running, E.INTERJECT, { sessionId: id, text: message })
        sendJson(res, 200, { ok: true, running: true, interjected: true })
        return
      }
      // 插不进去（这一轮刚好在收尾）也按排队处理，避免消息丢掉。
      if (running.queue.length >= MAX_QUEUED_MESSAGES) {
        throw new HttpError(429, `排队中的消息最多 ${MAX_QUEUED_MESSAGES} 条，先等几条发出去`)
      }
      running.queue.push({
        id: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        text: message,
        at: Date.now(),
      })
      emitQueue(running)
      sendJson(res, 200, { ok: true, running: true, queued: true, queue: queueSnapshot(running) })
      return
    }
    // 前端带了 mode 却已经空闲：不动任务，让前端走正常的发送通道（SSE）。
    if (hasMode) {
      sendJson(res, 200, { ok: true, running: false })
      return
    }
    if (runningTasks().length >= MAX_RUNNING_TASKS) {
      throw new HttpError(429, `同时运行的任务最多 ${MAX_RUNNING_TASKS} 个，先等其中一个结束`)
    }
    await ensureWorkspaceActive(state.cwd)

    const task = createTask({
      id,
      cwd: state.cwd,
      session: state.session,
      messages: state.messages,
      checkpoint: state.checkpoint,
      mode: state.mode,
      prompt: message,
      files: state.files,
      advisorEnabled: state.advisor === true,
      config: liveConfig,
    })
    state.tasks.set(id, task)
    const controller = task.controller
    const routerMode = state.assistant === true
    // 助理工具进的是全局注册表：按"同时有几轮助理在跑"计数，最后一轮收尾时才卸载，
    // 否则并行的另一轮会在下一轮请求里突然看不见 Route。
    if (routerMode) {
      routerTurns += 1
      installAssistantTools()
    }

    streamHeaders(res)
    // 断开只代表“这一页不再看”，任务继续跑；回来时 /api/events 会重放。
    task.subscribers.set(res, true)
    res.once('close', () => task.subscribers.delete(res))
    startProgressTicker(task)
    emit(task, E.META, {
      model: liveConfig.model,
      provider: liveConfig.provider,
      mode: task.mode,
      mock: liveConfig.mock === true,
      sessionId: id,
      assistant: routerMode,
    })

    let agent = null
    // 正常收尾时产出已在循环里收口；异常路径才需要在 finally 再兜一次。
    let finishedNormally = false
    try {
      const turnRuntime = await ready
      agent = new Agent({
        config: liveConfig,
        cwd: task.cwd,
        session: task.session,
        runtime: turnRuntime,
        mode: task.mode,
        unattended: !state.interactiveHost,
        signal: controller.signal,
        advisorEnabled: task.advisorEnabled === true,
        allowedTools: routerMode ? null : CODER_TOOLS,
        output: () => {},
        rawOutput: text => emit(task, E.TEXT, { text }),
        ask: question =>
          new Promise(resolve => {
            if (controller.signal.aborted) {
              resolve('n')
              return
            }
            const permId = `perm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
            task.pending.set(permId, { kind: 'permission', resolve })
            state.pending.set(permId, { taskId: task.id, kind: 'permission', resolve })
            // 等确认期间进度会长时间不变：先标记为“等授权”，避免卡住提示误报。
            applyAwaiting(task.progress, { waiting: true, at: Date.now() })
            emit(task, E.PERMISSION, {
              id: permId,
              question,
              tool: task.lastTool?.name ?? null,
            })
            emitProgress(task)
            controller.signal.addEventListener(
              'abort',
              () => {
                if (task.pending.delete(permId)) {
                  emit(task, E.PENDING_END, { sessionId: task.id, id: permId, kind: 'permission' })
                  resolve('n')
                }
                state.pending.delete(permId)
              },
              { once: true },
            )
          }),
        // 提问与权限确认走两条独立通道：条目同表但带 kind，答案回归一化后的对象，
        // 前端才会把选择题画成卡片而不是确认条。
        askChoice: question =>
          new Promise(resolve => {
            if (controller.signal.aborted) {
              resolve({ kind: 'cancelled' })
              return
            }
            const askId = `ask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
            task.pending.set(askId, { kind: 'question', resolve })
            state.pending.set(askId, { taskId: task.id, kind: 'question', question, resolve })
            applyAwaiting(task.progress, { waiting: true, at: Date.now() })
            emit(task, E.QUESTION, {
              id: askId,
              question: question.question,
              header: question.header,
              options: question.options,
              recommendedIndex: question.recommendedIndex,
            })
            emitProgress(task)
            controller.signal.addEventListener(
              'abort',
              () => {
                if (task.pending.delete(askId)) {
                  emit(task, E.PENDING_END, { sessionId: task.id, id: askId, kind: 'question' })
                  resolve({ kind: 'cancelled' })
                }
                state.pending.delete(askId)
              },
              { once: true },
            )
          }),
        events: {
          onToolStart: (name, input, toolId) => {
            const call = { name, input, id: toolId }
            task.tools.set(toolId, call)
            task.lastTool = call
            applyToolStart(task.progress, { name, toolId, at: Date.now() })
            beginTodos(task, toolId, call)
            emit(task, E.TOOL_START, { id: toolId, name, input, source: toolSource(toolId) })
            emitProgress(task)
          },
          onToolEnd: (toolId, result) => {
            const call = task.tools.get(toolId) ?? task.lastTool
            task.tools.delete(toolId)
            if (task.lastTool?.id === toolId) task.lastTool = null
            const preview = String(result?.content ?? '').slice(0, 800)
            task.pendingPreview = preview
            applyToolEnd(task.progress, {
              toolId,
              isError: result?.is_error === true,
              at: Date.now(),
            })
            noteTodos(task, toolId, call, result)
            emit(task, E.TOOL_END, {
              id: toolId,
              is_error: result?.is_error === true,
              preview,
              source: toolSource(toolId),
            })
            if (noteToolFile(task, call, result)) emitFiles(task)
            scanToolText(task, call, result)
            emitProgress(task)
          },
          onLog: text => {
            const clean = sanitizeTuiText(text).replace(/\n{3,}/g, '\n\n').trim()
            if (task.pendingPreview !== null) {
              const expected = sanitizeTuiText(task.pendingPreview).trim()
              task.pendingPreview = null
              if (!clean || expected.includes(clean)) return
            }
            if (!clean || clean.startsWith('· ')) return
            emit(task, E.LOG, { text: clean })
          },
          // 每次模型响应推一帧：状态栏据此更新上下文占比、词元与缓存命中率，
          // 回答末尾那一行（模型 / 速率 / 费用 / 时间）也读这同一个账本口径。
          onUsage: payload => {
            usageFrame(task, payload).catch(() => {
              // 读不到账本只是状态栏少更新一次，不该打断这一轮。
            })
          },
          onAdvisor: payload => {
            emit(task, E.ADVISOR, { sessionId: task.id, ...payload })
          },
        },
      })
      agent.messages = task.messages
      // Agent 就绪后才能接受插队；之前的输入会先排队。
      task.agent = agent
      await agent.init()
      // Web 每轮换新 Agent：目标、熔断与执行轨迹都落在会话文件里，必须按任务历史恢复；
      // 新会话还没有任何历史时跳过，避免首次读不到文件就记一条恢复降级账本。
      if (task.messages.length > 0) agent.traceRestore = agent.restoreExecutionTraces()
      agent.applyCheckpoint(task.checkpoint ?? task.messages?.checkpoint)
      // 每次发消息都是一个新的 task、空 progress，而 Agent 会从 <session>.todos.json 恢复清单：
      // 不在这里对齐，界面上就会出现「还剩 3 项待办」却 0/0 的错位，模型这一轮不动清单时也会一直是空的。
      if (!task.progress.todos.length && (agent.ctx.todos ?? []).length) {
        applyTodos(task.progress, agent.ctx.todos, Date.now())
        emitProgress(task)
      }
      if (routerMode) {
        // 时间线交给浏览器渲染：条目走独立事件，不再混进 Router 的正文流。
        await enterAssistant(agent, {
          onTimeline: entry => {
            const clean = timelineEntry(entry)
            if (clean) emit(task, E.TIMELINE, clean)
          },
        })
      }
      let prompt = message
      let firstTurn = true
      // 排队消息在同一轮任务里接着跑：浏览器保持一条流，直到整个队列清空才发 done。
      for (;;) {
        if (!firstTurn) emit(task, E.USER, { sessionId: task.id, text: prompt })
        if (routerMode) {
          await runAssistantTurn(agent, prompt, {
            onStop: ({ text }) => emit(task, E.LOG, { text: sanitizeTuiText(text).trim() }),
          })
        } else {
          // 同一个 task 内的 Agent 继续跑目标；浏览器断开只是不订阅，任务本身不 abort。
          // 即使本轮之前还没有目标，也交给 Runner：模型可能在这一轮用 Goal 工具创建目标。
          await runGoalLoop({
            send: (text, options) => agent.send(text, options),
            getAgent: () => agent,
            name: 'web',
            // 用户已经排了新消息就停：先把人的输入送进去，再决定要不要继续目标。
            canContinue: () => task.queue.length === 0 && !controller.signal.aborted,
            onContinue: ({ index, max }) => {
              emit(task, E.LOG, { text: `目标自动续跑 ${index}/${max}` })
            },
          }, prompt, { media: firstTurn ? media : [] })
        }
        task.messages = agent.messages
        task.failed = false
        if (controller.signal.aborted || task.queue.length === 0) {
          // 没有排队时先收口产出；收口期间仍可能有人点“排队”，所以要再检查一次。
          await finalizeProduced(task)
        }
        if (task.queue.length === 0 || controller.signal.aborted) break
        const next = task.queue.shift()
        emitQueue(task)
        prompt = next.text
        firstTurn = false
      }
      finishedNormally = !controller.signal.aborted
      if (finishedNormally) {
        emit(task, E.DONE, {
          ok: true,
          sessionId: task.id,
          messages: task.messages.length,
        })
      } else {
        emit(task, E.DONE, { ok: false, aborted: true, sessionId: task.id })
      }
    } catch (error) {
      // 本轮失败或被打断：排队消息不能再自动开跑，清空并通知前端。
      if (task.queue.length) {
        task.queue = []
        emitQueue(task)
      }
      if (controller.signal.aborted) {
        emit(task, E.DONE, { ok: false, aborted: true, sessionId: task.id })
      } else {
        task.failed = true
        emit(task, E.ERROR, {
          message: error instanceof Error ? error.message : String(error),
        })
        emit(task, E.DONE, { ok: false, sessionId: task.id })
      }
    } finally {
      if (!finishedNormally) await finalizeProduced(task)
      finishTask(task)
      if (routerMode) {
        routerTurns = Math.max(0, routerTurns - 1)
        if (routerTurns === 0) uninstallAssistantTools()
      }
    }
  }

  // 新会话默认从“全部关闭”开始：技能与 MCP 都要重新点名或手动开启。
  async function resetExtensions(runtime) {
    if (typeof runtime?.extensions?.reset !== 'function') return
    try {
      await runtime.extensions.reset()
    } catch {
      // 重置失败不阻塞新建会话，下一次开关操作仍能恢复
    }
  }

  async function rescanExtensions(runtime, cwd) {
    if (typeof runtime?.extensions?.rescan !== 'function') return
    try {
      await runtime.extensions.rescan({ cwd })
    } catch {
      // 目录不可读时保留旧清单，Agent.init 还会再试一次
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
    const method = req.method ?? 'GET'
    const pathname = decodeURIComponent(url.pathname)

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { status: 'ok', busy: Boolean(viewTask()), sessionId: state.session.id })
      return
    }

    if (pathname.startsWith('/api/') || pathname === '/api') {
      if (!authorized(req, url)) {
        sendJson(res, 401, { error: 'unauthorized: missing or invalid token' })
        return
      }

      if (pathname === '/api/version' && method === 'GET') {
        sendJson(res, 200, { ok: true, name: APP_NAME, version: APP_VERSION, node: process.version })
        return
      }

      if (pathname === '/api/state' && method === 'GET') {
        // 登记表读坏了不能让整个工作台起不来：顶栏退回模型 ID，错误留给模型面板去说。
        let modelName = modelLabel(null, liveConfig.model)
        try {
          modelName = (await registrySnapshot()).name
        } catch {
          // 见上：这里只吞掉读取失败，不吞掉别的。
        }
        const usage = await usageMeter.sync(state.session.id, state.session.file)
        sendJson(res, 200, {
          ok: true,
          name: 'geini',
          app: { name: APP_NAME, version: APP_VERSION },
          cwd: state.cwd,
          model: liveConfig.model,
          modelName,
          thinking: thinkingLevel(liveConfig),
          provider: liveConfig.provider,
          mode: state.mode,
          assistant: state.assistant,
          assistantAutonomy: liveConfig.assistantAutonomy === true,
          advisor: await advisorPayload().catch(() => ({
            enabled: state.advisor === true,
            modelName: liveConfig.advisorModel || '',
            model: '',
            provider: '',
            baseUrl: '',
            missing: Boolean(liveConfig.advisorModel),
          })),
          mock: liveConfig.mock === true,
          busy: Boolean(viewTask()),
          tasks: runningTasks().map(task => ({
            id: task.id,
            cwd: task.cwd,
            startedAt: task.startedAt,
            prompt: task.prompt.slice(0, 120),
          })),
          ready: readyDone,
          starting: !readyDone && !readyError,
          runtimeError: readyError ? readyError.message : null,
          sessionId: state.session.id,
          // 空闲时右栏也要看得见“还剩什么没做”：清单落盘在会话旁边，不跟着某一轮消失。
          todos: await sessionTodos(state.session.file),
          // 状态栏：刷新页面也要看到这一轮已经花掉的词元，而不是从零开始。
          usage: { ...usage, maxContextTokens: contextLimit() },
          files: [...state.files.values()],
          modes: MODES,
          voice: voiceStatus(liveConfig),
          tools: toolDefinitions().filter(tool => tool.name !== 'Advisor' || (state.advisor === true && state.assistant !== true)).map(tool => ({
            name: tool.name,
            description: tool.description,
            readOnly: tool.readOnly === true,
          })),
        })
        return
      }

      if (pathname === '/api/config' && method === 'GET') {
        const snapshot = await registrySnapshot().catch(() => null)
        sendJson(res, 200, {
          ok: true,
          provider: liveConfig.provider,
          baseUrl: liveConfig.baseUrl,
          model: liveConfig.model,
          // 登记过就叫名字，没登记过就退到模型 ID 的末段；完整的 ID 仍在 model 里。
          modelName: snapshot?.name ?? modelLabel(null, liveConfig.model),
          // 面板与输入坞按钮都认档位，不各自从三件套里猜一遍。
          thinking: thinkingLevel(liveConfig),
          // 密钥只报告“有没有”，原文永远不出主机。
          apiKeySet: Boolean(liveConfig.apiKey),
          providers: PROVIDERS,
          baseUrls: DEFAULT_BASE_URLS,
          configFile: CONFIG_FILE,
          running: anyRunning(),
          // 长度与思考：面板要能回显当前值，也要知道「留空」落回哪个默认值。
          maxContextTokens: liveConfig.maxContextTokens,
          maxTokens: liveConfig.maxTokens,
          thinkingMode: liveConfig.thinkingMode,
          reasoningEffort: liveConfig.reasoningEffort,
          thinkingBudgetTokens: liveConfig.thinkingBudgetTokens,
          pricing: modelPricing(liveConfig),
          defaults: {
            maxContextTokens: DEFAULTS.maxContextTokens,
            maxTokens: DEFAULTS.maxTokens,
            thinkingMode: DEFAULTS.thinkingMode,
            currency: liveConfig.currency ?? 'CNY',
          },
        })
        return
      }

      if (pathname === '/api/config' && method === 'POST') {
        const body = await readJson(req)
        const patch = {}
        if (body.provider !== undefined) {
          const provider = String(body.provider).trim()
          if (!PROVIDERS.includes(provider)) {
            throw new HttpError(400, `API 类型必须是以下值之一：${PROVIDERS.join(', ')}`)
          }
          patch.provider = provider
        }
        if (body.baseUrl !== undefined) patch.baseUrl = String(body.baseUrl).trim()
        if (body.model !== undefined) patch.model = String(body.model).trim()
        // 同 provider 留空表示“不改”；跨 provider 没给新密钥则明确清空，避免串用旧凭据。
        if (typeof body.apiKey === 'string' && body.apiKey.trim() !== '') patch.apiKey = body.apiKey.trim()
        else if (patch.provider && patch.provider !== liveConfig.provider) patch.apiKey = ''
        if (patch.provider && patch.baseUrl === undefined) patch.baseUrl = DEFAULT_BASE_URLS[patch.provider]
        // 长度：字段存在但为空 = 回到默认值，用户清空输入就是在说「按默认来」。
        if (body.maxContextTokens !== undefined) {
          patch.maxContextTokens =
            readTokenCount(body.maxContextTokens, '上下文长度') ?? DEFAULTS.maxContextTokens
        }
        if (body.maxTokens !== undefined) {
          patch.maxTokens = readTokenCount(body.maxTokens, '输出长度') ?? DEFAULTS.maxTokens
        }
        // 思考强度：三件套由面板按档位一起写，服务端只校验取值。
        if (body.thinkingMode !== undefined) {
          const mode = String(body.thinkingMode).trim()
          if (!THINKING_MODES.includes(mode)) {
            throw new HttpError(400, `思考模式必须是以下值之一：${THINKING_MODES.join(', ')}`)
          }
          patch.thinkingMode = mode
        }
        if (body.reasoningEffort !== undefined) {
          const effort = String(body.reasoningEffort).trim()
          if (!REASONING_EFFORTS.includes(effort)) {
            throw new HttpError(400, `思考强度必须是以下值之一：${REASONING_EFFORTS.join(', ')}`)
          }
          patch.reasoningEffort = effort
        }
        if (body.thinkingBudgetTokens !== undefined) {
          const budget = readTokenCount(body.thinkingBudgetTokens, '思考预算')
          if (budget === undefined) throw new HttpError(400, '思考预算必须是正整数')
          patch.thinkingBudgetTokens = budget
        }
        // 单价跟着模型走：面板只提交当前模型的这一条，其余模型与 default 兜底行原样保留。
        if (body.pricing !== undefined) {
          const target = String(patch.model ?? liveConfig.model).trim()
          patch.pricing = mergePricing(body.pricing, liveConfig, target)
        }
        if (Object.keys(patch).length === 0) throw new HttpError(400, '没有要保存的配置')
        const identityChanged = ['provider', 'baseUrl', 'model', 'apiKey'].some(key => patch[key] !== undefined)
        let saved
        try {
          if (identityChanged && !liveConfig.mock) await ensureConfigModelRegistered(liveConfig)
          saved = await saveConfig(patch)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        // 换一个新对象而不是就地改：正在跑的任务捕获的是旧对象，不会被中途换掉模型。
        const next = { ...liveConfig }
        for (const key of Object.keys(patch)) next[key] = saved[key]
        liveConfig = next
        if (!liveConfig.mock) {
          try {
            await registerConfigModel(liveConfig)
          } catch (error) {
            throw new HttpError(400, `配置已保存，但同步模型登记表失败：${error.message}`)
          }
        }
        sendJson(res, 200, {
          ok: true,
          provider: liveConfig.provider,
          baseUrl: liveConfig.baseUrl,
          model: liveConfig.model,
          apiKeySet: Boolean(liveConfig.apiKey),
          maxContextTokens: liveConfig.maxContextTokens,
          maxTokens: liveConfig.maxTokens,
          thinkingMode: liveConfig.thinkingMode,
          reasoningEffort: liveConfig.reasoningEffort,
          thinkingBudgetTokens: liveConfig.thinkingBudgetTokens,
          pricing: modelPricing(liveConfig),
          applied: anyRunning() ? 'next-turn' : 'now',
        })
        return
      }

      // ——— 语音：/api/voice 读状态与预设，/api/voice/config 改配置，/api/voice/transcribe 与 /api/voice/tts 走模型 ———
      const voicePayload = () => ({
        ...voiceStatus(liveConfig),
        presets: VOICE_PRESETS,
        providers: VOICE_PROVIDERS,
      })

      if (pathname === '/api/voice' && method === 'GET') {
        sendJson(res, 200, voicePayload())
        return
      }

      if (pathname === '/api/voice/config' && method === 'POST') {
        const body = await readJson(req)
        const patch = {}
        const currentVoice = mergeVoiceConfig(liveConfig.voice)
        if (body.provider !== undefined) patch.provider = String(body.provider ?? '').trim()
        if (body.baseUrl !== undefined) patch.baseUrl = String(body.baseUrl ?? '').trim()
        // 密钥与服务端配置同一套约定：留空表示不改；换服务商又没给新密钥就清空，避免串用旧凭据。
        if (typeof body.apiKey === 'string' && body.apiKey.trim() !== '') patch.apiKey = body.apiKey.trim()
        else if (body.clearApiKey === true) patch.apiKey = ''
        else if (patch.provider && patch.provider !== currentVoice.provider) patch.apiKey = ''
        if (body.asrModel !== undefined) patch.asrModel = String(body.asrModel ?? '').trim()
        if (body.ttsModel !== undefined) patch.ttsModel = String(body.ttsModel ?? '').trim()
        if (body.ttsVoice !== undefined) patch.ttsVoice = String(body.ttsVoice ?? '').trim()
        if (body.format !== undefined) patch.format = String(body.format ?? '').trim()
        if (body.protocol !== undefined) patch.protocol = String(body.protocol ?? '').trim()
        if (body.autoRead !== undefined) {
          if (typeof body.autoRead !== 'boolean') throw new HttpError(400, 'autoRead 必须是布尔值')
          patch.autoRead = body.autoRead
        }
        if (body.recordSeconds !== undefined) patch.recordSeconds = body.recordSeconds
        let next
        try {
          next = mergeVoiceConfig(liveConfig.voice, patch)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        let saved
        try {
          saved = await saveConfig({ voice: next })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        liveConfig = { ...liveConfig, voice: saved.voice }
        sendJson(res, 200, voicePayload())
        return
      }

      if (pathname === '/api/voice/transcribe' && method === 'POST') {
        const audio = await readBytes(req, MAX_VOICE_BYTES)
        if (!audio.length) throw new HttpError(400, '录音内容为空')
        const wanted = String(url.searchParams.get('format') ?? '').trim()
        const type = String(req.headers['content-type'] ?? '').toLowerCase()
        const format = wanted || (type.includes('mpeg') || type.includes('mp3')
          ? 'mp3'
          : type.includes('webm')
            ? 'webm'
            : type.includes('ogg')
              ? 'ogg'
              : type.includes('mp4') || type.includes('m4a')
                ? 'm4a'
                : 'wav')
        let result
        try {
          result = await transcribeAudio(audio, { config: liveConfig, format })
        } catch (error) {
          throw new HttpError(/未配置/.test(error.message) ? 400 : 502, error.message)
        }
        sendJson(res, 200, { ok: true, ...result })
        return
      }

      if (pathname === '/api/voice/tts' && method === 'POST') {
        const body = await readJson(req)
        const text = String(body.text ?? '').trim()
        if (!text) throw new HttpError(400, '缺少要朗读的文本')
        let result
        try {
          result = await synthesizeSpeech(text, {
            config: liveConfig,
            ...(typeof body.format === 'string' && body.format.trim() ? { format: body.format.trim() } : {}),
          })
        } catch (error) {
          throw new HttpError(/未配置/.test(error.message) ? 400 : 502, error.message)
        }
        res.writeHead(200, {
          'content-type': result.mime,
          'content-length': result.audio.length,
          'cache-control': 'no-store',
          'x-voice-model': encodeURIComponent(result.model),
        })
        res.end(result.audio)
        return
      }

      // 模型登记表：左页列表、添加/编辑一条、删除一条，以及把它激活成当前模型。
      if (pathname === '/api/model-registry' && method === 'GET') {
        let snapshot
        try {
          snapshot = await registrySnapshot()
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          file: snapshot.file,
          exists: snapshot.exists,
          models: snapshot.models.map(redactEntry),
          active: snapshot.active?.name ?? null,
          modelName: snapshot.name,
          thinking: thinkingLevel(liveConfig),
          // 当前配置不在登记表里时，左页要照样列出它，右页也能直接把它填进表单；密钥仍然只报告「有没有」。
          current: {
            provider: liveConfig.provider,
            baseUrl: liveConfig.baseUrl,
            model: liveConfig.model,
            apiKeySet: Boolean(liveConfig.apiKey),
            maxContextTokens: liveConfig.maxContextTokens,
            maxTokens: liveConfig.maxTokens,
            thinking: thinkingLevel(liveConfig),
            pricing: modelPricing(liveConfig),
          },
        })
        return
      }

      if (pathname === '/api/model-registry' && method === 'POST') {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        const loaded = await loadModelRegistry()
        const existing = loaded.models.find(entry => entry.name === name)
        let entry
        try {
          entry = normalizeModelEntry(name, {
            ...body,
            // 只有同 provider、同端点编辑才允许留空沿用；跨 provider 绝不能继承旧密钥。
            apiKey:
              typeof body.apiKey === 'string' && body.apiKey.trim()
                ? body.apiKey.trim()
                : (existing?.provider === String(body.provider ?? '').trim()
                    && existing.baseUrl === String(body.baseUrl ?? '').trim().replace(/\/+$/, '')
                    ? existing.apiKey
                    : ''),
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        if (!PROVIDERS.includes(entry.provider)) {
          throw new HttpError(400, `API 类型必须是以下值之一：${PROVIDERS.join(', ')}`)
        }
        let saved
        try {
          saved = await upsertModelEntry(entry)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        // 面板的「保存并应用」就是保存后立刻用上它；只想登记不切换时显式传 activate: false。
        const applied = body.activate === false ? null : await activateEntry(entry)
        sendJson(res, 200, {
          ok: true,
          file: saved.file,
          models: saved.models.map(redactEntry),
          active: applied ? entry.name : (activeEntryFrom(saved.models)?.name ?? null),
          modelName: applied ? entry.name : modelLabel(activeEntryFrom(saved.models), liveConfig.model),
          thinking: thinkingLevel(liveConfig),
          // 换模型可能连上下文长度一起换：状态栏的占比要跟着新上限重算。
          maxContextTokens: liveConfig.maxContextTokens,
          applied: applied?.applied ?? null,
        })
        return
      }

      if (pathname === '/api/model-registry/activate' && method === 'POST') {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        if (!name) throw new HttpError(400, '要切换到哪个模型？请在 name 里写明')
        const loaded = await loadModelRegistry()
        const entry = loaded.models.find(item => item.name === name)
        if (!entry) throw new HttpError(404, `登记表里没有名为「${name}」的模型`)
        const { applied } = await activateEntry(entry)
        sendJson(res, 200, {
          ok: true,
          model: liveConfig.model,
          provider: liveConfig.provider,
          modelName: entry.name,
          thinking: thinkingLevel(liveConfig),
          maxContextTokens: liveConfig.maxContextTokens,
          applied,
        })
        return
      }

      if (pathname === '/api/model-registry' && method === 'DELETE') {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        if (!name) throw new HttpError(400, '要删除哪个模型？请在 name 里写明')
        let removed
        try {
          removed = await removeModelEntry(name)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        // 删掉正在用的那条不会改当前配置：模型照旧可用，只是回到「未登记」状态。
        if (removed.removed === activeModelName) {
          activeModelName = null
          try {
            await setWorkspaceModel(state.cwd, '')
          } catch {
            // 工作区记忆清理失败不影响删除结果。
          }
        }
        const active = activeEntryFrom(removed.models)
        sendJson(res, 200, {
          ok: true,
          file: removed.file,
          removed: removed.removed,
          models: removed.models.map(redactEntry),
          active: active?.name ?? null,
          modelName: modelLabel(active, liveConfig.model),
        })
        return
      }

      // 输入坞的思考强度按钮：只改档位，配置与当前登记的模型一起跟着变。
      if (pathname === '/api/thinking' && method === 'POST') {
        const body = await readJson(req)
        const level = String(body.level ?? '').trim()
        if (!THINKING_LEVELS.includes(level)) {
          throw new HttpError(400, `思考强度必须是以下值之一：${THINKING_LEVELS.join(', ')}`)
        }
        let result
        try {
          result = await applyThinking(level)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          thinking: level,
          model: liveConfig.model,
          modelName: modelLabel(result.active, liveConfig.model),
          applied: result.applied,
        })
        return
      }

      // 定时任务：网页只负责写 cron.json，真正触发仍由 geini cron daemon 负责。
      // 任务级 always-allow（bypassPermissions）是无人值守的必要条件：
      // 只对已启用的工具生效，且只写在这一条任务上，不改全局 permissionMode。
      if (pathname === '/api/cron' && method === 'GET') {
        let jobs
        try {
          jobs = (await loadCron()).jobs
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          jobs: await Promise.all(jobs.map(job => publicCronJobView(job, cwd))),
          scheduler: {
            active: Boolean(scheduler),
            intervalMs: scheduler?.intervalMs ?? null,
          },
        })
        return
      }
      // 手动补跑：把「到点没跑」的那一次立刻补上，跑完照常重新排期。
      if (pathname === '/api/cron/run' && method === 'POST') {
        if (!cronRun) throw new HttpError(400, '这个 web 实例没有内置调度器：在终端用 geini cron run <id> 补跑')
        const body = await readJson(req)
        const id = String(body.id ?? '').trim()
        if (!id) throw new HttpError(400, '要补跑哪一条任务？请在 id 里写明')
        let job
        try {
          job = (await loadCron()).jobs.find(item => item.id === id)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        if (!job) throw new HttpError(404, `找不到定时任务 ${id}`)
        if (job.kind) throw new HttpError(400, '内置任务不跑模型：只能在终端里用 geini cron run 补跑')
        let outcome
        try {
          outcome = await runJobById({ id, run: cronRun })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        const updated = (await loadCron()).jobs.find(item => item.id === id)
        sendJson(res, 200, {
          ok: true,
          job: updated ? await publicCronJobView(updated, cwd) : null,
          result: { started: outcome.started, durationMs: outcome.durationMs },
        })
        return
      }
      if (pathname === '/api/cron' && method === 'POST') {
        const body = await readJson(req)
        const input = readCronInput(body, state.cwd)
        // 关闭「每次新会话」= 绑定当前会话续跑；会话 id 与工作区都由服务端取，浏览器不能指定任意会话。
        const sessionId = body.newSession === false ? state.session.id : null
        const cwd = sessionId ? state.session.cwd : (input.cwd ?? state.cwd)
        await assertCronWorkspace(cwd)
        let job
        try {
          job = await addJob({
            ...input,
            cwd,
            sessionId,
            permissionMode: 'bypassPermissions',
            unattendedApproval: ['bypassPermissions'],
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, job: await publicCronJobView(job, cwd) })
        return
      }
      if (pathname === '/api/cron' && method === 'PATCH') {
        const body = await readJson(req)
        const id = String(body.id ?? '').trim()
        if (!id) throw new HttpError(400, '要改哪一条任务？请在 id 里写明')
        let existing
        try {
          existing = (await loadCron()).jobs.find(job => job.id === id)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        if (!existing) throw new HttpError(404, `找不到定时任务 ${id}`)
        if (existing.kind) throw new HttpError(400, '内置任务不跑模型：只能在终端里用 geini cron 修改')
        const patch = readCronInput(body, state.cwd)
        // 没写 newSession 就保留原来的会话绑定：编辑一条绑在旧会话上的任务，
        // 不该因为表单没动过就悄悄改绑到当前会话。
        if (body.newSession === true) patch.sessionId = null
        else if (body.newSession === false) {
          patch.sessionId = state.session.id
          patch.cwd = state.session.cwd
        }
        if (Object.hasOwn(patch, 'cwd')) await assertCronWorkspace(patch.cwd)
        // 任务绑着会话时不能悄悄换工作区：会话文件不在新工作区里，下次触发仍会 ENOENT。
        const nextSessionId = Object.hasOwn(patch, 'sessionId') ? patch.sessionId : (existing.sessionId ?? null)
        if (nextSessionId && body.newSession !== false && Object.hasOwn(patch, 'cwd') && patch.cwd) {
          const oldCwd = existing.cwd || await resolveJobCwd(existing, { fallbackCwd: cwd })
          if (!samePath(oldCwd, patch.cwd)) {
            let found = false
            try {
              found = Boolean(await stat(path.join(sessionsDir(patch.cwd), `${nextSessionId}.jsonl`)))
            } catch {
              found = false
            }
            if (!found) {
              throw new HttpError(
                400,
                `绑定的会话 ${nextSessionId} 不在所选工作区里：请改回原工作区，或打开「每次运行时都开启新会话」后再保存`,
              )
            }
          }
        }
        let job
        try {
          job = await updateJob(id, patch)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, job: await publicCronJobView(job, cwd) })
        return
      }
      if (pathname === '/api/cron' && method === 'DELETE') {
        const body = await readJson(req)
        const id = String(body.id ?? '').trim()
        if (!id) throw new HttpError(400, '要删除哪一条任务？请在 id 里写明')
        let removed
        try {
          removed = await removeJob(id)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, removed: await publicCronJobView(removed, cwd) })
        return
      }

      // ACP 协作：读写 ~/.geini/acp_runners.json，CLI 的 assistant / acp 命令读的是同一份文件。
      if (pathname === '/api/acp' && method === 'GET') {
        let loaded
        try {
          loaded = await loadAcpRunners()
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          file: loaded.file,
          exists: loaded.exists,
          runners: loaded.runners,
          defaults: { timeoutMs: DEFAULT_RUNNER_TIMEOUT_MS },
        })
        return
      }
      if (pathname === '/api/acp' && method === 'POST') {
        const body = await readJson(req)
        let runner
        try {
          runner = normalizeRunner(body.name, {
            command: body.command,
            args: Array.isArray(body.args) ? body.args.map(item => String(item)) : [],
            env: body.env && typeof body.env === 'object' && !Array.isArray(body.env) ? body.env : {},
            cwd: body.cwd ? String(body.cwd).trim() : undefined,
            // 空串表示「用默认超时」，不是 0。
            timeoutMs: body.timeoutMs === '' || body.timeoutMs === null ? undefined : body.timeoutMs,
            autoApprove: body.autoApprove === true,
            enabled: body.enabled === undefined ? true : Boolean(body.enabled),
            description: typeof body.description === 'string' ? body.description : '',
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        let saved
        try {
          // 同名即覆盖：面板的「编辑」走的就是这条路，不需要额外的 PATCH。
          const loaded = await loadAcpRunners()
          const next = loaded.runners.filter(item => item.name !== runner.name)
          next.push(runner)
          next.sort((a, b) => a.name.localeCompare(b.name))
          saved = await saveAcpRunners(next)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, file: saved.file, runners: saved.runners })
        return
      }
      if (pathname === '/api/acp' && method === 'DELETE') {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        if (!name) throw new HttpError(400, '要删除哪个 runner？请在 name 里写明')
        let removed
        try {
          removed = await removeAcpRunner(name)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, file: removed.file, removed: removed.removed, runners: removed.runners })
        return
      }

      if (pathname === '/api/models' && method === 'POST') {        const body = await readJson(req)
        const provider = String(body.provider ?? liveConfig.provider).trim()
        if (!PROVIDERS.includes(provider)) {
          throw new HttpError(400, `API 类型必须是以下值之一：${PROVIDERS.join(', ')}`)
        }
        const baseUrl = String(body.baseUrl ?? liveConfig.baseUrl).trim()
        if (!baseUrl) throw new HttpError(400, '接口地址不能为空')
        const normalizedUrl = baseUrl.replace(/\/+$/, '')
        const requestedName = String(body.name ?? '').trim()
        const registry = await loadModelRegistry().catch(() => ({ models: [] }))
        const existing = registry.models.find(entry =>
          entry.name === requestedName && entry.provider === provider && entry.baseUrl === normalizedUrl,
        )
        const sameCurrent = provider === liveConfig.provider
          && normalizedUrl === String(liveConfig.baseUrl ?? '').trim().replace(/\/+$/, '')
        const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim()
          ? body.apiKey.trim()
          : (existing?.apiKey ?? (sameCurrent ? liveConfig.apiKey : ''))
        try {
          const models = await listModels({ provider, baseUrl, apiKey })
          sendJson(res, 200, { ok: true, models })
        } catch (error) {
          // 探测失败是可预期的用户输入问题，交给面板就地显示，不抛 500。
          sendJson(res, 200, { ok: false, models: [], error: error.message })
        }
        return
      }

      if (pathname === '/api/sessions' && method === 'GET') {
        const snapshot = decorateHistory(await historySnapshot({ cwd: state.cwd }))
        const scope = url.searchParams.get('scope') === 'current' ? 'current' : 'all'
        sendJson(res, 200, {
          ok: true,
          cwd: state.cwd,
          ...snapshot,
          sessions: scope === 'current'
            ? snapshot.sessions.filter(item => samePath(item.cwd, state.cwd))
            : snapshot.sessions,
        })
        return
      }

      if (pathname === '/api/session' && method === 'GET') {
        const id = String(url.searchParams.get('id') ?? '').trim()
        if (!validSessionId(id)) throw new HttpError(400, 'session id may only contain letters, digits, dot, dash and underscore')
        const found = await Session.findWorkspace(id, { currentCwd: state.cwd })
        if (!found) throw new HttpError(404, `找不到会话 ${id}`)
        const view = await Session.resumeWithProduced(found.workspace ?? state.cwd, id, { allowArchived: true })
        const messages = view.messages
        const snapshot = await historySnapshot({ cwd: state.cwd })
        const record = [...snapshot.sessions, ...snapshot.archivedSessions]
          .concat(snapshot.archivedWorkspaces.flatMap(group => group.sessions))
          .find(item => item.id === id)
        sendJson(res, 200, {
          ok: true,
          id,
          cwd: found.workspace ?? null,
          title: record?.title ?? '',
          archived: record?.archived === true || record?.workspaceArchived === true,
          // 换到别的会话时右栏要换成它自己的清单，而不是留着上一个会话的。
          todos: await sessionTodos(path.join(sessionsDir(found.workspace ?? state.cwd), `${id}.jsonl`)),
          messages,
          checkpoint: view.checkpoint,
          timeline: await sessionTimeline(found.workspace ?? state.cwd, id),
          files: await Session.producedFiles(found.workspace ?? state.cwd, id),
          produced: view.produced,
          turns: await withModelNames(view.turns),
          transcript: transcriptText(messages),
        })
        return
      }

      const sessionActionRoute = pathname.match(/^\/api\/sessions\/(archive|unarchive|rename|delete)$/)
      if (sessionActionRoute && method === 'POST') {
        const body = await readJson(req)
        if (!validSessionId(body.id)) throw new HttpError(400, 'session id may only contain letters, digits, dot, dash and underscore')
        const action = sessionActionRoute[1]
        if (action !== 'rename' && runningTask(body.id)) {
          throw new HttpError(409, '这个会话有任务在运行，先停止再操作')
        }
        const result = await sessionAction({ ...body, action, id: body.id }, { cwd: state.cwd })
        if (result.id === state.session.id && result.action !== 'rename') {
          state.session = new Session(state.cwd)
          state.messages = []
          state.checkpoint = null
          state.files = new Map()
          state.advisor = false
        }
        sendJson(res, 200, { ok: true, ...result })
        return
      }

      const workspaceActionRoute = pathname.match(/^\/api\/workspaces\/(archive|unarchive|pin|delete|new-task)$/)
      if (workspaceActionRoute && method === 'POST') {
        const body = await readJson(req)
        const action = workspaceActionRoute[1]
        const targetPath = body.path ? path.resolve(state.cwd, String(body.path)) : null
        if (targetPath && (action === 'archive' || action === 'delete') && runningInside(targetPath)) {
          throw new HttpError(409, '这个工作区里还有任务在运行，先停止再操作')
        }
        const result = await workspaceAction({ ...body, action }, { cwd: state.cwd })
        if (action === 'new-task' || action === 'delete') {
          const target = action === 'new-task' ? result.target : state.cwd
          await assertDirectory(target)
          state.cwd = target
          state.session = new Session(target)
          state.messages = []
          state.checkpoint = null
          state.files = new Map()
          state.advisor = false
          if (!anyRunning()) {
            await rescanExtensions(activeRuntime, target)
            await resetExtensions(activeRuntime)
          }
          await ensureWorkspaceActive(target)
        } else if (action === 'archive' && result.affectsCurrent) {
          state.session = new Session(state.cwd)
          state.messages = []
          state.checkpoint = null
          state.files = new Map()
          state.advisor = false
        }
        sendJson(res, 200, {
          ok: true,
          ...result,
          cwd: state.cwd,
          sessionId: state.session.id,
          sessionDir: state.session.dir,
        })
        return
      }

      if (pathname === '/api/advisor' && method === 'GET') {
        sendJson(res, 200, { ok: true, ...(await advisorPayload({ includeModels: true })) })
        return
      }

      if (pathname === '/api/advisor' && method === 'POST') {
        const body = await readJson(req)
        const enabled = typeof body.on === 'boolean' ? body.on : state.advisor === true
        const model = body.model === undefined ? liveConfig.advisorModel : String(body.model ?? '').trim()
        try {
          let selected = null
          if (enabled || body.model !== undefined) {
            const registry = await loadModelRegistry()
            // 显式点选模型才允许重钉身份；单纯开启必须校验已保存身份。
            selected = resolveAdvisorEntry({ advisorModel: model, advisorModelKey: liveConfig.advisorModelKey }, registry.models, {
              checkIdentity: body.model === undefined,
            })
          }
          const patch = {}
          if (model !== liveConfig.advisorModel) patch.advisorModel = model
          if (selected) patch.advisorModelKey = advisorIdentity(selected)
          if (Object.keys(patch).length > 0) {
            const saved = await saveConfig(patch)
            liveConfig = { ...liveConfig, ...patch }
            if (Object.hasOwn(saved, 'advisorModelKey')) liveConfig.advisorModelKey = saved.advisorModelKey
          }
          state.advisor = enabled
          sendJson(res, 200, {
            ok: true,
            ...(await advisorPayload({ includeModels: true })),
            applied: anyRunning() ? 'next-turn' : 'now',
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      }

      if (pathname === '/api/assistant' && method === 'GET') {
        sendJson(res, 200, { ok: true, ...(await assistantPayload()) })
        return
      }

      if (pathname === '/api/assistant' && method === 'POST') {
        const body = await readJson(req)
        if (typeof body.autonomy === 'boolean') liveConfig.assistantAutonomy = body.autonomy
        // 只改全权代理时不碰助理开关；两个字段都没写才是切换助理模式。
        if (typeof body.on === 'boolean') state.assistant = body.on
        else if (typeof body.autonomy !== 'boolean') state.assistant = !state.assistant
        sendJson(res, 200, { ok: true, ...(await assistantPayload()) })
        return
      }

      if (pathname === '/api/commands' && method === 'GET') {
        const choices = {
          mode: argumentChoices('mode', activeRuntime),
          worktree: argumentChoices('worktree', activeRuntime),
          skills: argumentChoices('skills', activeRuntime),
          mcp: activeRuntime ? argumentChoices('mcp', activeRuntime) ?? [] : null,
          read: argumentChoices('read'),
        }
        sendJson(res, 200, {
          ok: true,
          modes: MODES,
          choices,
          commands: commandList(activeRuntime).map(command => ({
            ...command,
            web: WEB_COMMANDS.has(command.name),
          })),
        })
        return
      }

      if (pathname === '/api/extensions' && method === 'GET') {
        if (!readyDone && !readyError) {
          await Promise.race([
            ready,
            new Promise(resolve => setTimeout(resolve, EXTENSIONS_WAIT_MS)),
          ]).catch(error => {
            if (!readyError) readyError = error instanceof Error ? error : new Error(String(error))
          })
        }
        const runtimeNow = activeRuntime
        const warming = !readyDone && !readyError
        if (!runtimeNow) {
          sendJson(res, 200, {
            ok: true,
            ready: false,
            warming,
            error: readyError ? readyError.message : null,
            skills: [],
            plugins: [],
            mcp: { servers: [], errors: [] },
          })
          return
        }
        const skills = runtimeNow.skills instanceof Map ? [...runtimeNow.skills.values()] : []
        const plugins = runtimeNow.plugins ?? []
        const clients = runtimeNow.mcp?.clients ?? []
        const failures = runtimeNow.mcp?.errors ?? []
        const registry = runtimeNow.extensions
        if (typeof registry?.listSkills === 'function') {
          const catalog = await registry.listSkills({ describe: true })
          const servers = registry.listMcp()
          sendJson(res, 200, {
            ok: true,
            ready: readyDone,
            warming,
            error: readyError ? readyError.message : null,
            skills: catalog.map(skill => ({
              name: skill.name,
              description: skill.description ?? '',
              enabled: skill.enabled,
            })),
            plugins: plugins.map(plugin => ({
              name: plugin.name,
              version: plugin.version ?? '',
              description: plugin.description ?? '',
            })),
            mcp: {
              servers: servers.map(server => ({
                name: server.name,
                enabled: server.enabled,
                tools: server.tools,
              })),
              errors: failures.map(item => ({
                name: item.name,
                error: String(item.error?.message ?? item.error),
              })),
            },
          })
          return
        }
        sendJson(res, 200, {
          ok: true,
          ready: readyDone,
          warming,
          error: readyError ? readyError.message : null,
          skills: skills.map(skill => ({ name: skill.name, description: skill.description ?? '', enabled: true })),
          plugins: plugins.map(plugin => ({
            name: plugin.name,
            version: plugin.version ?? '',
            description: plugin.description ?? '',
          })),
          mcp: {
            servers: clients.map(client => ({
              name: client.name,
              enabled: true,
              tools: (client.tools ?? []).map(tool => tool.name),
            })),
            errors: failures.map(item => ({
              name: item.name,
              error: String(item.error?.message ?? item.error),
            })),
          },
        })
        return
      }

      if (pathname === '/api/extensions' && method === 'POST') {
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        if (typeof registry?.enableSkill !== 'function') {
          throw new HttpError(400, 'extensions are not available in this runtime')
        }
        const body = await readJson(req)
        const type = String(body.type ?? '')
        const name = String(body.name ?? '').trim()
        const enabled = body.enabled !== false
        const selected = body.selected === true
        if (type !== 'skill' && type !== 'mcp') throw new HttpError(400, 'type must be skill or mcp')
        if (!name) throw new HttpError(400, 'name is required')
        try {
          if (type === 'skill') {
            if (enabled) await registry.enableSkill(name, { selected })
            else registry.disableSkill(name)
          } else if (enabled) {
            await registry.enableMcp(name, { selected })
          } else {
            await registry.disableMcp(name)
          }
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, type, name, enabled })
        return
      }

      // 只做审查不落盘：面板先让用户看结论，危险项要点「取消安全审查」才继续。
      if (pathname === '/api/extensions/skill/review' && method === 'POST') {
        const body = await readJson(req)
        try {
          sendJson(res, 200, { ok: true, ...(await reviewSkillSource(body.source, { cwd: state.cwd })) })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      }

      // 拖进来的文件夹只能读内容：落到临时目录，安装仍走 installSkill 的同一条路。
      if (pathname === '/api/extensions/skill/upload' && method === 'POST') {
        const body = await readJson(req, 24 * 1024 * 1024)
        let staged
        try {
          staged = await stageSkillUpload(body)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        await pruneStages().catch(() => {})
        sendJson(res, 200, { ok: true, ...staged })
        return
      }

      // 添加技能：目录或 .zip → 拷进 用户级 / 当前工作区 的 skills 目录，随后重新扫目录并开启。
      if (pathname === '/api/extensions/skill' && method === 'POST') {
        const body = await readJson(req)
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        if (typeof registry?.rescan !== 'function' || typeof registry.enableSkill !== 'function') {
          throw new HttpError(400, 'extensions are not available in this runtime')
        }
        let result
        try {
          result = await installSkill(body.source, {
            cwd: state.cwd,
            target: body.target === 'project' ? 'project' : 'user',
            overwrite: body.overwrite === true,
            skipReview: body.review === false,
          })
        } catch (error) {
          if (error instanceof SkillReviewBlocked) {
            // 拦下时保留暂存目录：勾掉安全审查再点一次就能装，不必重新拖入。
            sendJson(res, 422, { ok: false, type: 'skill', error: error.message, review: error.review })
            return
          }
          await removeStaged(body.source)
          throw new HttpError(400, error.message)
        }
        await removeStaged(body.source)
        await registry.rescan({ cwd: state.cwd })
        let enabled = true
        let warning = ''
        try {
          const skill = await registry.enableSkill(result.name)
          result.name = skill?.name || result.name
        } catch (error) {
          // 装是装上了，只是没能开启：列表里仍然能看到，原因照实回给用户。
          enabled = false
          warning = error.message
        }
        sendJson(res, 200, { ok: true, type: 'skill', ...result, enabled, warning })
        return
      }

      // 添加 MCP：写进用户级 mcp.json 并登记到本轮清单；连接留给列表里的开关（拉起进程有风险）。
      if (pathname === '/api/extensions/mcp' && method === 'POST') {
        const body = await readJson(req)
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        if (!(registry?.mcpCatalog instanceof Map)) {
          throw new HttpError(400, 'extensions are not available in this runtime')
        }
        let added
        try {
          added = await addMcpServer({
            name: body.name,
            config: body,
            overwrite: body.overwrite === true,
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        registry.mcpCatalog.set(added.name, added.config)
        registry.version++
        sendJson(res, 200, {
          ok: true,
          type: 'mcp',
          name: added.name,
          file: added.file,
          enabled: false,
        })
        return
      }

      if (pathname === '/api/fs' && method === 'GET') {
        const target = resolveUserPath(state.cwd, url.searchParams.get('path') ?? '')
        // 会话目录常在 .geini 这类点开头目录里：根目录选择器显式要显示它们。
        const dots = url.searchParams.get('dots') === '1'
        sendJson(res, 200, { ...(await directoryListing(target, { dots })), cwd: state.cwd })
        return
      }

      // 会话档案：把 geini / Claude Code / Codex / workbuddy 的 .jsonl 读进当前对话。
      // 浏览与读取都只认 recall 白名单目录（与内置 session-recall 服务器同一套规则），
      // 前端拿不到任意路径的文件读取能力。
      if (pathname === '/api/recall' && method === 'GET') {
        if (url.searchParams.get('recent') === '1') {
          const limit = Number(url.searchParams.get('limit')) || 12
          sendJson(res, 200, { ok: true, roots: recallRoots(), files: await recentRecall({ limit }) })
          return
        }
        const target = String(url.searchParams.get('path') ?? '').trim()
        try {
          sendJson(res, 200, { ok: true, ...(await browseRecall(target)) })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      }

      if (pathname === '/api/recall' && method === 'POST') {
        // 运行中再往上下文里塞长消息会和本轮的工具结果抢位置，等收尾后再读。
        if (runningTask(state.session.id)) throw new HttpError(409, '这一轮还在跑：等它结束再读会话档案')
        const body = await readJson(req)
        const file = String(body.path ?? '').trim()
        if (!file) throw new HttpError(400, 'path is required')
        let read
        try {
          read = await readRecall(file)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        await injectRecall(state.messages, state.session, read)
        // 读进来的是节选；后续追问想翻细节时需要 session-recall 的 search/read 工具。
        let mcp = true
        let mcpError = ''
        try {
          const turnRuntime = await ready
          if (typeof turnRuntime?.extensions?.enableMcp !== 'function') throw new Error('extensions are not available')
          await turnRuntime.extensions.enableMcp('session-recall')
        } catch (error) {
          mcp = false
          mcpError = error.message
        }
        sendJson(res, 200, {
          ok: true,
          file: read.file,
          total: read.total,
          shown: read.shown,
          omitted: read.omitted,
          preview: read.preview,
          mcp,
          mcpError,
        })
        return
      }

      // 会话根目录管理：白名单与 MCP、终端共用同一份持久化文件。
      if (pathname === '/api/recall-roots' && method === 'GET') {
        sendJson(res, 200, { ok: true, ...recallRootInfo() })
        return
      }

      if (pathname === '/api/recall-roots' && (method === 'POST' || method === 'DELETE')) {
        const body = await readJson(req)
        try {
          const result = method === 'POST' ? addRecallRoot(body.path) : removeRecallRoot(body.path)
          sendJson(res, 200, { ok: true, ...result })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      }

      // 产出文件预览：当前工作目录内的文件直接读；目录外的只允许本会话产出过的路径。
      // 文本截断到 512 KB，图片走 raw=1 原始字节。
      if (pathname === '/api/file' && method === 'GET') {
        const requested = String(url.searchParams.get('path') ?? '').trim()
        if (!requested) throw new HttpError(400, 'path is required')
        const target = resolveUserPath(state.cwd, requested)
        const sessionId = String(url.searchParams.get('session') ?? state.session.id).trim()
        if (!isInside(target, state.cwd) && !(await producedContains(sessionId, target))) {
          throw new HttpError(403, '只能预览当前工作目录或本会话产出过的文件')
        }
        let info
        try {
          info = await stat(target)
        } catch {
          throw new HttpError(404, `文件不存在：${target}`)
        }
        if (!info.isFile()) throw new HttpError(400, `不是文件：${target}`)

        const ext = path.extname(target).toLowerCase()
        const imageType = IMAGE_TYPES[ext]
        if (imageType && url.searchParams.get('raw') === '1') {
          if (info.size > MAX_UPLOAD_BYTES) throw new HttpError(413, '图片超过 25 MB，无法预览')
          const data = await readFile(target)
          res.writeHead(200, {
            'content-type': imageType,
            'content-length': data.length,
            'cache-control': 'no-store',
            ...securityHeaders(target),
          })
          res.end(data)
          return
        }

        const base = {
          ok: true,
          path: target,
          rel: path.relative(state.cwd, target).split(path.sep).join('/'),
          name: path.basename(target),
          size: info.size,
        }
        if (imageType) {
          sendJson(res, 200, { ...base, kind: 'image', mime: imageType })
          return
        }

        const take = Math.min(info.size, MAX_PREVIEW_BYTES)
        let buffer = Buffer.alloc(0)
        if (take > 0) {
          const handle = await open(target, 'r')
          try {
            buffer = Buffer.alloc(take)
            await handle.read(buffer, 0, take, 0)
          } finally {
            await handle.close()
          }
        }
        if (buffer.includes(0)) {
          sendJson(res, 200, { ...base, kind: 'binary' })
          return
        }
        sendJson(res, 200, {
          ...base,
          kind: 'text',
          truncated: info.size > take,
          text: buffer.toString('utf8'),
        })
        return
      }

      // 打开工作区目录：路径由服务端自己取，不接受浏览器传任意路径。
      if (pathname === '/api/open-workspace' && method === 'POST') {
        sendJson(res, 200, await openWorkspaceFolder(state.cwd))
        return
      }

      // 用系统默认程序打开产出文件：浏览器拿不到这个能力，交给同机的宿主进程。
      if (pathname === '/api/open' && method === 'POST') {
        const body = await readJson(req)
        const requested = String(body.path ?? '').trim()
        if (!requested) throw new HttpError(400, 'path is required')
        const target = resolveUserPath(state.cwd, requested)
        const sessionId = String(body.session ?? state.session.id).trim()
        if (!(await producedContains(sessionId, target))) {
          throw new HttpError(403, '只能打开本会话产出过的文件')
        }
        let info
        try {
          info = await stat(target)
        } catch {
          throw new HttpError(404, `文件不存在：${target}`)
        }
        if (!info.isFile()) throw new HttpError(400, `不是文件：${target}`)
        const opened = await openFile(target)
        if (!opened.ok) throw new HttpError(500, opened.error)
        sendJson(res, 200, { ok: true, path: target })
        return
      }

      if (pathname === '/api/upload' && method === 'POST') {
        const buffer = await readBytes(req, MAX_UPLOAD_BYTES)
        if (!buffer.length) throw new HttpError(400, 'file is empty')
        let raw = String(req.headers['x-filename'] ?? '')
        try {
          raw = decodeURIComponent(raw)
        } catch {
        }
        const name = sanitizeUploadName(raw)
        if (!name) throw new HttpError(400, 'x-filename header is required')
        const dir = path.join(state.cwd, '.geini', 'uploads')
        await mkdir(dir, { recursive: true })
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
        const suffix = Math.random().toString(36).slice(2, 6)
        const file = path.join(dir, `${stamp}-${suffix}-${name}`)
        await writeFile(file, buffer)
        const rel = path.relative(state.cwd, file).split(path.sep).join('/')
        sendJson(res, 200, { ok: true, path: file, rel, name, size: buffer.length })
        return
      }

      if (pathname === '/api/folder' && method === 'POST') {
        const body = await readJson(req)
        const raw = String(body.path ?? '').trim()
        if (!raw) throw new HttpError(400, 'path is required')
        const mode = String(body.mode ?? 'inspect')
        if (!['inspect', 'link', 'copy'].includes(mode)) throw new HttpError(400, `unknown mode: ${mode}`)
        const target = resolveUserPath(state.cwd, raw)
        await assertDirectory(target)
        const name = path.basename(target) || target
        if (mode === 'link') {
          sendJson(res, 200, { ok: true, mode, path: target, name })
          return
        }
        const scan = await inspectFolder(target)
        if (mode === 'inspect') {
          sendJson(res, 200, { ok: true, mode, path: target, name, ...scan })
          return
        }
        const dir = path.join(state.cwd, '.geini', 'uploads')
        if (isInside(target, dir)) throw new HttpError(400, '这个文件夹已经在工作区的上传目录里')
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
        const suffix = Math.random().toString(36).slice(2, 6)
        const dest = path.join(dir, `${stamp}-${suffix}-${sanitizeUploadName(name) || 'folder'}`)
        let copied
        try {
          copied = await copyFolder({ source: target, dest })
        } catch (error) {
          if (error instanceof FolderLimitError) throw new HttpError(413, error.message)
          throw error
        }
        const rel = path.relative(state.cwd, dest).split(path.sep).join('/')
        sendJson(res, 200, { ok: true, mode, path: dest, source: target, rel, name, ...copied })
        return
      }

      if (pathname === '/api/cwd' && method === 'POST') {
        const body = await readJson(req)
        const raw = String(body.path ?? '').trim()
        if (!raw) throw new HttpError(400, 'path is required')
        const target = resolveUserPath(state.cwd, raw)
        await assertDirectory(target)
        const previous = state.cwd
        const keep = body.keep === true
        state.cwd = target
        if (!keep) {
          state.session = new Session(target)
          state.messages = []
          state.checkpoint = null
          state.files = new Map()
          state.advisor = false
          // 有任务在跑时不重扫技能：共享 runtime 的清单会被这轮工具调用用到。
          if (!anyRunning()) {
            await rescanExtensions(activeRuntime, target)
            await resetExtensions(activeRuntime)
          }
        }
        sendJson(res, 200, {
          ok: true,
          cwd: target,
          previous,
          keep,
          sessionId: state.session.id,
          sessionDir: state.session.dir,
          messages: state.messages.length,
          sessions: await sessionSummaries(target),
        })
        return
      }

      if (pathname === '/api/resume' && method === 'POST') {
        const body = await readJson(req)
        const id = String(body.id ?? '').trim()
        if (!id) throw new HttpError(400, 'session id is required')
        if (!/^[A-Za-z0-9._-]+$/.test(id) || id === '.' || id === '..') {
          throw new HttpError(400, 'session id may only contain letters, digits, dot, dash and underscore')
        }
        const live = state.tasks.get(id)
        const found = live ? { workspace: live.cwd } : await Session.findWorkspace(id, { currentCwd: state.cwd })
        const previous = state.cwd
        const target = found?.workspace ? path.resolve(found.workspace) : previous
        if (found?.workspace) {
          try {
            await assertDirectory(target)
          } catch {
            throw new HttpError(409, `会话所属工作区不存在：${target}`)
          }
        }
        // 正在跑的会话直接接管内存里的实时消息，磁盘上还没有这一轮的中间态。
        let messages
        let checkpoint = live?.checkpoint ?? null
        let producedTurns = []
        // 历史每一轮回答末尾那一行也从账本里补回来：刷新页面后不应该只剩正文。
        let turnMetas = []
        if (live?.busy) {
          messages = live.messages
          // 磁盘只写到上一轮；这一轮的汇总由实时流收尾时补上。
          try {
            const view = await Session.resumeWithProduced(target, id, { allowArchived: true })
            producedTurns = view.produced
            turnMetas = await withModelNames(view.turns)
          } catch {
            // 读不到历史就只靠实时流，不影响接入运行中的任务
          }
        } else {
          try {
            const view = await Session.resumeWithProduced(target, id)
            messages = view.messages
            checkpoint = view.checkpoint
            producedTurns = view.produced
            turnMetas = await withModelNames(view.turns)
          } catch (error) {
            if (/归档/.test(error.message)) throw new HttpError(409, error.message)
            throw error
          }
        }
        if (messages.length === 0 && !live?.busy) throw new HttpError(404, `session ${id} has no messages`)
        state.cwd = target
        state.session = live ? live.session : new Session(target, { id })
        state.messages = messages
        state.checkpoint = checkpoint
        const produced = live?.busy
          ? [...live.files.values()]
          : await Session.producedFiles(target, id)
        state.files = new Map(produced.map(file => [normalizeKey(file.path), file]))
        state.advisor = live?.busy ? live.advisorEnabled === true : false
        // 运行中的任务正在用这份 runtime，不能在其间重置技能/MCP。
        if (!anyRunning()) {
          await rescanExtensions(activeRuntime, target)
          await resetExtensions(activeRuntime)
        }
        sendJson(res, 200, {
          ok: true,
          sessionId: id,
          cwd: target,
          previous,
          switched: !samePath(target, previous),
          running: live?.busy === true,
          prompt: live?.busy ? live.prompt : null,
          base: live?.busy ? live.base : null,
          frames: live?.busy ? live.frames : null,
          seq: live?.busy ? live.seq : 0,
          startedAt: live?.busy ? live.startedAt : null,
          queue: live?.busy ? queueSnapshot(live) : [],
          progress: live?.busy ? progressSnapshot(live.progress, Date.now()) : null,
          messages,
          checkpoint,
          timeline: live?.busy ? [] : await sessionTimeline(target, id),
          files: produced,
          produced: producedTurns,
          turns: turnMetas,
          transcript: transcriptText(messages),
          sessions: await sessionSummaries(target),
        })
        return
      }

      if (pathname === '/api/ledger' && method === 'GET') {
        const { buildReport } = await import('./ledger.js')
        const id = String(url.searchParams.get('id') || state.session.id)
        const format = String(url.searchParams.get('format') ?? 'json')
        if (!['json', 'why', 'md', 'patch', 'replay'].includes(format)) {
          throw new HttpError(400, 'format must be one of: json, why, md, patch, replay')
        }
        const rawTurn = url.searchParams.get('turn')
        const turn = rawTurn === null || rawTurn === '' ? null : Number(rawTurn)
        if (turn !== null && (!Number.isInteger(turn) || turn < 1)) {
          throw new HttpError(400, 'turn must be a positive integer')
        }
        const full = url.searchParams.get('full') === '1' || format === 'replay'
        const report = await buildReport({
          cwd: state.cwd,
          id,
          file: id === state.session.id ? state.session.file : null,
          turn,
          format,
          full,
        })
        if (format === 'json') {
          sendJson(res, 200, { ok: true, ...report.json })
        } else {
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          res.end(report.text)
        }
        return
      }

      if (pathname === '/api/task' && method === 'GET') {
        const id = String(url.searchParams.get('id') ?? state.session.id)
        const task = state.tasks.get(id)
        if (!task) {
          sendJson(res, 200, { ok: true, id, running: false })
          return
        }
        let produced = []
        try {
          produced = (await Session.resumeWithProduced(task.cwd, id, { allowArchived: true })).produced
        } catch {
          // 读不到历史就只靠帧重放，不影响接回正在跑的任务
        }
        sendJson(res, 200, { ok: true, ...taskSnapshot(task), produced })
        return
      }

      if (pathname === '/api/events' && method === 'GET') {
        await handleTaskEvents(req, res, url)
        return
      }

      if (pathname === '/api/chat' && method === 'POST') {
        await handleChat(req, res, url)
        return
      }

      // 排队项操作：插队（立即送进运行中的一轮）或删除。
      if (pathname === '/api/queue' && method === 'POST') {
        const body = await readJson(req)
        const id = String(body.session ?? state.session.id)
        const task = runningTask(id)
        if (!task) throw new HttpError(409, '这个会话没有正在运行的任务')
        const itemId = String(body.id ?? '')
        const index = task.queue.findIndex(item => item.id === itemId)
        if (index === -1) throw new HttpError(404, '排队里没有这条消息')
        const action = String(body.action ?? 'remove')
        if (action === 'remove') {
          task.queue.splice(index, 1)
          emitQueue(task)
          sendJson(res, 200, { ok: true, removed: true, queue: queueSnapshot(task) })
          return
        }
        if (action !== 'interject') throw new HttpError(400, 'action must be remove or interject')
        const [item] = task.queue.splice(index, 1)
        if (!task.agent?.interject(item.text)) {
          // 这一轮刚好在收尾：放回队首，消息不会丢，下一轮会自动跑。
          task.queue.unshift(item)
          emitQueue(task)
          sendJson(res, 200, { ok: true, interjected: false, queue: queueSnapshot(task) })
          return
        }
        emitQueue(task)
        emit(task, E.INTERJECT, { sessionId: task.id, text: item.text })
        sendJson(res, 200, { ok: true, interjected: true, queue: queueSnapshot(task) })
        return
      }

      if (pathname === '/api/permission' && method === 'POST') {
        const body = await readJson(req)
        const permId = String(body.id ?? '')
        const entry = state.pending.get(permId)
        if (!entry) throw new HttpError(404, 'no pending permission request with that id')
        // 提问条目不能当权限确认收：两条通道的答案形态不同，混用会让模型拿到一个莫名其妙的拒绝。
        if (entry.kind === 'question') throw new HttpError(400, '这个条目是提问，不是权限确认：请提交到 /api/question')
        state.pending.delete(permId)
        const task = state.tasks.get(entry.taskId)
        task?.pending.delete(permId)
        // 广播“已结束”：其他标签页/稍后重放的页面都要把这条确认收起来。
        if (task) emit(task, E.PENDING_END, { sessionId: task.id, id: permId, kind: 'permission' })
        entry.resolve(normalizePermissionAnswer(body.answer))
        if (task) {
          // 确认回来后重新开始计时：工具马上会继续往下跑，卡住判定要按新的时刻算。
          applyAwaiting(task.progress, { waiting: false, at: Date.now() })
          emitProgress(task)
        }
        sendJson(res, 200, { ok: true })
        return
      }

      if (pathname === '/api/question' && method === 'POST') {
        const body = await readJson(req)
        const askId = String(body.id ?? '')
        const entry = state.pending.get(askId)
        if (!entry) throw new HttpError(404, 'no pending question with that id')
        if (entry.kind !== 'question') throw new HttpError(400, '这个条目是权限确认，不是提问：请提交到 /api/permission')
        // 越界序号、空文本、未知 kind 都在内核里判定，四个宿主才会用同一套说法。
        const check = normalizeQuestionAnswer(body, entry.question)
        if (!check.ok) throw new HttpError(400, `${check.reason}：${check.hint}`)
        state.pending.delete(askId)
        const task = state.tasks.get(entry.taskId)
        task?.pending.delete(askId)
        if (task) emit(task, E.PENDING_END, { sessionId: task.id, id: askId, kind: 'question' })
        entry.resolve(check.answer)
        if (task) {
          applyAwaiting(task.progress, { waiting: false, at: Date.now() })
          emitProgress(task)
        }
        sendJson(res, 200, { ok: true })
        return
      }

      if (pathname === '/api/abort' && method === 'POST') {
        let target = String(url.searchParams.get('id') ?? '').trim()
        if (!target) {
          try {
            const body = await readJson(req)
            target = String(body?.id ?? '').trim()
          } catch {
            // 空的 POST 体是常态：默认停当前页面这个任务
          }
        }
        const task = runningTask(target || state.session.id)
        if (task) {
          task.controller?.abort()
          // 停止意味着连排队也不要了，否则收尾后又会自动开下一轮。
          if (task.queue.length) {
            task.queue = []
            emitQueue(task)
          }
          resolvePending(task, 'n')
        }
        sendJson(res, 200, { ok: true, id: task?.id ?? null })
        return
      }

      if (pathname === '/api/mode' && method === 'POST') {
        const body = await readJson(req)
        const mode = String(body.mode ?? '')
        if (!MODES.includes(mode)) throw new HttpError(400, `mode must be one of: ${MODES.join(', ')}`)
        // 运行中切换同样要过闸门：否则远端浏览器可以在启动之后把权限面抬上去。
        state.mode = gateMode(mode)
        sendJson(res, 200, { ok: true, mode: state.mode })
        return
      }

      if (pathname === '/api/clear' && method === 'POST') {
        // 运行中也可以新建会话：旧任务留在 state.tasks 里继续跑，新会话直接开一条新的。
        // 只有当前页的指向变了，任务本身与它的队列都不受影响。
        await ensureWorkspaceActive(state.cwd)
        state.session = new Session(state.cwd)
        state.messages = []
        state.checkpoint = null
        state.files = new Map()
        state.advisor = false
        // 共享 runtime 正在被后台任务使用，不能在这时重置技能/MCP 开关。
        if (!anyRunning()) await resetExtensions(activeRuntime)
        sendJson(res, 200, {
          ok: true,
          sessionId: state.session.id,
          tasks: runningTasks().map(task => ({
            id: task.id,
            cwd: task.cwd,
            startedAt: task.startedAt,
            prompt: task.prompt.slice(0, 120),
          })),
        })
        return
      }

      throw new HttpError(404, `no API route for ${method} ${pathname}`)
    }

    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/core' || pathname.startsWith('/core/')) {
        await serveStatic(req, res, CORE_ROOT, pathname.slice('/core'.length) || '/', method)
        return
      }
      if (pathname === '/' || pathname === '/index.html') {
        await serveIndex(req, res, method)
        return
      }
      if (pathname === '/timeline') {
        await serveStatic(req, res, WEB_ROOT, '/timeline.html', method)
        return
      }
      await serveStatic(req, res, WEB_ROOT, pathname, method)
      return
    }

    throw new HttpError(405, `method ${method} is not allowed`)
  }

  server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      const status = error instanceof HttpError ? error.status : 500
      if (!res.headersSent) {
        sendJson(res, status, { error: error.message })
      } else if (!res.writableEnded) {
        sendStream(res, E.ERROR, { message: error.message })
        res.end()
      }
    })
  })

  let boundPort = port
  const lastPort = fallbackPorts && port > 0
    ? Math.min(port + WEB_PORT_SCAN_LIMIT - 1, 65535)
    : port
  for (;;) {
    try {
      await listenOn(server, boundPort, host)
      break
    } catch (error) {
      // 只有自动探测模式才顺延；显式 --port 与端口 0（系统分配）保持原样报错。
      if (error?.code !== 'EADDRINUSE' || boundPort >= lastPort) throw error
      boundPort += 1
    }
  }

  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : boundPort

  // 本机 web 是长期在线的宿主：内置调度器让到点的定时任务真正执行，不必再另开终端跑 daemon。
  // 非 loopback 的 web 属于无人值守宿主且不提供授权，不内置调度器，仍由外部 geini cron daemon 触发。
  cronRun = interactiveHost && cronScheduler
    ? createCronRunner({
        cwd,
        getConfig: () => liveConfig,
        getRuntime: () => ready,
      })
    : null
  scheduler = cronRun
    ? startCronScheduler({
        run: cronRun,
        cwd,
        intervalMs: cronPollMs,
        initialDelayMs: cronInitialDelayMs,
      })
    : null

  return {
    server,
    host,
    requestedPort: port,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    sessionId: () => state.session.id,
    cronScheduler: () => Boolean(scheduler),
    close: async () => {
      if (closing) return
      closing = true
      scheduler?.stop()
      for (const task of state.tasks.values()) {
        task.controller?.abort()
        resolvePending(task, 'n')
      }
      await new Promise(resolve => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    },
  }
}
