
import http from 'node:http'
import path from 'node:path'
import { homedir } from 'node:os'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { stripTypescriptSource } from './ts-strip.ts'
import { Agent } from './agent.ts'
import { runGoalLoop } from './goal-loop.ts'
import { Session } from './session.ts'
import { loadWorkspaceSubDirs } from './workspace-roots.ts'
import { HttpError, isLoopbackHost, readJson, sendJson } from './http-utils.ts'
import { checkRequestBoundary, constantTimeEqual, createAuthThrottle } from '../core/web-security.ts'
import { bearerToken } from './web-auth.ts'
import { DEFAULTS, saveConfig } from './config.ts'
import { loadTodos, todoFile } from './todos.ts'
import { openFile } from './browser.ts'
import { isPathInside, sameFilePath } from './path-identity.ts'
import { ensureConfigModelRegistered, loadModelRegistry, upsertModelEntry } from './model-registry.ts'
import {
  defaultOutputTokens,
  entryConfigPatch,
  entryMatches,
  findActiveEntry,
  isLocalBaseUrl,
  modelLabel,
  modelLabelFor,
  redactEntry,
  thinkingPatch,
} from '../core/model-registry.ts'
import { readWorkspaceModel, setWorkspaceModel } from './workspace-model.ts'
import {
  enterAssistant,
  installAssistantTools,
  runAssistantTurn,
  ROUTER_ONLY_TOOLS,
  uninstallAssistantTools,
} from './assistant.ts'
import { loadAssistantRegistry } from './assistant-config.ts'
import { advisorIdentityMatches } from '../core/advisor.ts'
import { createUsageMeter } from './usage-meter.ts'
import { computeNextRun, normalizeSchedule, resolveJobCwd, resolveJobSessionId } from './cron.ts'
import { isCronJobRunning } from './cron-lock.ts'
import { createCronRunner } from './cron-runner.ts'
import { startCronScheduler } from './cron-scheduler.ts'
import { assertModeForHost } from '../core/permissions.ts'
import { WEB_EVENTS as E } from '../core/protocol.ts'
import { assertSubscriberSlot, handleTaskEventsStream, recordTaskEvent, streamTaskHeaders, taskSnapshotFrames, writeSseEvent } from './web-task-stream.ts'
import { sanitizeTuiText } from '../core/tui/render.ts'
import { mediaReferencesFromUploads } from './media.ts'
import { ensureWorkspaceActive, historySnapshot } from './history.ts'
import {
  WINDOW_MS,
  describeProduced,
  imagesInText,
  isTemporaryFile,
  normalizeKey,
  producedFileExists,
  recentProducedFiles,
} from './produced-files.ts'
import { buildTurnMeta } from '../core/ledger.ts'
import {
  applyAwaiting,
  applyTodos,
  applyToolEnd,
  applyToolStart,
  createProgressState,
  progressSnapshot,
} from '../core/progress.ts'
import { createWebRouter } from './web-router.ts'
import { createConfigRoutes } from './web-routes/config.ts'
import { createVoiceRoutes } from './web-routes/voice.ts'
import { createModelsRoutes } from './web-routes/models.ts'
import { createCronRoutes } from './web-routes/cron.ts'
import { createAgentsRoutes } from './web-routes/agents.ts'
import { createSessionsRoutes } from './web-routes/sessions.ts'
import { createExtensionsRoutes } from './web-routes/extensions.ts'
import { createWorkspaceRoutes } from './web-routes/workspace.ts'
import { createTasksRoutes } from './web-routes/tasks.ts'
import { createAssistantRunsRoutes } from './web-routes/assistant-runs.ts'
import { createWebRunBridge } from './web-assistant-board.ts'
import { publicCwd } from './unassigned-workspace.ts'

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
    running: await isCronJobRunning(job),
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
  const input: any = { name, prompt, schedule, deadline, model }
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
  const entry: any = {}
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

const WEB_COMMANDS = new Set(['help', 'cd', 'branch', 'mode', 'clear', 'sessions', 'session', 'resume', 'copy', 'mic', 'read', 'mcp', 'mcp-prompt', 'skills', 'plugins', 'assistant', 'advisor', 'review', 'commit', 'lang'])

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mts': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function isTypeScriptPath(file) {
  const ext = path.extname(file).toLowerCase()
  return ext === '.ts' || ext === '.mts'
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
  const names = ['app.ts', 'i18n.ts', 'i18n-patterns.ts', 'i18n-zh-en.ts', 'i18n-zh-en-2.ts', 'i18n-app.ts', 'i18n-app-2.ts', 'i18n-extra.ts', 'i18n-extra-2.ts', 'i18n-timeline.ts', 'provider.ts', 'provider-tuning.ts', 'model-registry.ts', 'dock-switch.ts', 'acp.ts', 'panel.ts', 'mcp-trust.ts', 'cron-format.ts', 'cron-pane.ts', 'cron-modal.ts', 'workspace-board.ts', 'workspace-board-view.ts', 'i18n-workspaces.ts', 'workspace-dialog.ts', 'workspace-subs-box.ts', 'workspace-dirs.ts', 'thread-bar.ts', 'i18n-branch.ts', 'view.ts', 'format.ts', 'viewport.ts', 'theme.ts', 'stream-recovery.ts', 'advisor-command.ts', 'mermaid.ts', 'paste-image.ts', 'request-gate.ts', 'tool-pairing.ts', 'submit-rollback.ts', 'focus-nav.ts', 'style.css']
  const parts = []
  for (const name of names) {
    // 清单按 .ts 记录；若条目为遗留 .js 名，则回落同名 .ts 文件取戳记。
    const candidates = [name]
    if (name.endsWith('.js')) candidates.push(`${name.slice(0, -3)}.ts`)
    if (name.endsWith('.ts')) candidates.push(`${name.slice(0, -3)}.js`)
    let stamped = false
    for (const candidate of candidates) {
      try {
        const info = await stat(path.join(WEB_ROOT, candidate))
        parts.push(`${info.size.toString(16)}x${Math.floor(info.mtimeMs).toString(16)}`)
        stamped = true
        break
      } catch {
        // 尝试下一个扩展名
      }
    }
    if (!stamped) parts.push('0')
  }
  return parts.join('-')
}

async function serveIndex(req, res, method) {
  const file = path.join(WEB_ROOT, 'index.html')
  const html = await readFile(file, 'utf8')
  const stamp = await staticStamp()
  const stamped = html
    .replace(/="(\/(?:app|view|format)\.(?:js|ts))"/g, `="$1?v=${stamp}"`)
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
  if (pathname.includes('\0')) throw new HttpError(400, 'invalid static path')
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const requested = path.normalize(path.join(root, relative))
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  if (requested !== root && !requested.startsWith(prefix)) throw new HttpError(403, 'forbidden path')

  // 双向扩展名兼容：源码树里请求 .js 可回落同名 .ts（服务端剥类型下发）；
  // 编译后的 npm 安装包里浏览器 index.html 仍请求 .ts，可回落已剥离类型的同名 .js（.mts → .mjs）。
  const candidates = [requested]
  if (requested.endsWith('.js')) candidates.push(`${requested.slice(0, -3)}.ts`)
  else if (requested.endsWith('.mjs')) candidates.push(`${requested.slice(0, -4)}.mts`)
  else if (requested.endsWith('.ts')) candidates.push(`${requested.slice(0, -3)}.js`)
  else if (requested.endsWith('.mts')) candidates.push(`${requested.slice(0, -4)}.mjs`)

  let file = requested
  let stats
  let found = false
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate)
      if (!info.isFile()) continue
      file = candidate
      stats = info
      found = true
      break
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EISDIR') continue
      throw error
    }
  }
  if (!found) throw new HttpError(404, 'not found')

  let data
  if (isTypeScriptPath(file)) {
    data = Buffer.from(stripTypescriptSource(await readFile(file, 'utf8')), 'utf8')
  } else {
    data = await readFile(file)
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
    cwd, subDirs: [],
    // 未指定项目：cwd 只作为会话落盘锚点，界面与助理路由表都不把它当成用户工作区。
    unassigned: false,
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

function createTask({ id, cwd, session, messages, checkpoint = null, mode, prompt, files, advisorEnabled = false, config = null, subDirs = [], unassigned = false }) {
  return {
    id,
    cwd, subDirs,
    unassigned,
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
    truncated: false, droppedUpToSeq: 0,
    failed: false,
    timer: null,
  }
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
  return sameFilePath(a, b)
}

function isInside(child, parent) {
  return isPathInside(parent, child)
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

async function directoryListing(dir, { dots = false }: any = {}) {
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

async function sessionSummaries(cwd, { all = true }: any = {}) {
  const snapshot = await historySnapshot({ cwd, limit: all ? 40 : 30 })
  return all ? snapshot.sessions : snapshot.sessions.filter(item => samePath(item.cwd, cwd))
}

// 在系统文件管理器里打开一个目录。调用方只传「当前工作区」，所以这里不接任意路径；
// open 可注入，测试就不必真的弹出资源管理器。
export async function openWorkspaceFolder(target, { open = openFile }: any = {}) {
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
  return new Promise<void>((resolve, reject) => {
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

export async function startWebServer({ maxTaskFrames = MAX_TASK_FRAMES,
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
  const authThrottle = createAuthThrottle()
  // 审计只记方法、路径、来源与结果，永远不记 token 本身；GEINI_WEB_QUIET=1 可静音。
  const audit = line => {
    if (process.env.GEINI_WEB_QUIET === '1') return
    process.stderr.write(`${new Date().toISOString()} ${line}\n`)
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

  const state: any = createState(cwd, config)
  state.subDirs = await loadWorkspaceSubDirs(cwd)
  // 内置定时调度器在监听成功后启动；先声明，让 /api/cron 能读到当前是否在跑。
  let scheduler = null
  // 手动补跑与调度器共用同一个执行器：授权闸门、会话续跑与预算只写一份。
  let cronRun = null
  state.mode = startupMode
  // 账本要如实记录：远端浏览器驱动时不能记成"有人值守"。
  state.interactiveHost = interactiveHost
  // 浏览器能在运行中改提供商与模型：写回配置文件后替换这个对象，已经在跑的任务仍持有旧配置。
  let liveConfig = { ...config }
  // 语言是否由用户显式选择过：只有显式选择才覆盖浏览器自己的系统语言默认。
  const languageSource = config?.languageSource
  let languageExplicit = languageSource
    ? languageSource !== 'default'
    : Object.prototype.hasOwnProperty.call(config ?? {}, 'language')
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
  async function usageFrame(task, payload: any = {}) {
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
    patch.maxTokens = entry.maxTokens ?? (isLocalBaseUrl(patch.baseUrl) ? defaultOutputTokens(patch.maxContextTokens) : DEFAULTS.maxTokens)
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
      registry = await loadAssistantRegistry({ cwd: state.cwd, includeCwd: !state.unassigned })
    } catch (error) {
      throw new HttpError(400, error.message)
    }
    return {
      on: state.assistant === true,
      autonomy: liveConfig.assistantAutonomy === true,
      cwd: publicCwd(state),
      unassigned: state.unassigned === true,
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

  async function advisorPayload({ includeModels = false }: any = {}) {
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
    return constantTimeEqual(bearerToken(req, url), token)
  }

  function sendStream(res, event, data, id = undefined) {
    return writeSseEvent(res, event, data, id)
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

  // 任务帧既用于广播，也留作“切走再切回”时的重放底稿：超限环形淘汰最老帧，永不冻结后续确认请求。
  function emit(task, event, data: any = {}) {
    const seq = recordTaskEvent(task, event, data, maxTaskFrames)
    for (const res of [...task.subscribers.keys()]) {
      if (!sendStream(res, event, data, seq)) task.subscribers.delete(res)
    }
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

  function taskSnapshot(task) {
    return {
      id: task.id,
      cwd: task.cwd,
      running: task.busy,
      startedAt: task.startedAt,
      prompt: task.prompt,
      seq: task.seq,
      frames: taskSnapshotFrames(task),
      base: task.base,
      messages: task.messages,
      files: [...task.files.values()],
      queue: queueSnapshot(task),
      progress: task.busy
        ? { turn: task.startedAt, live: true, ...progressSnapshot(task.progress, Date.now()) }
        : null,
      truncated: task.truncated, droppedUpToSeq: task.droppedUpToSeq ?? 0,
    }
  }

  async function handleTaskEvents(req, res, url) {
    return handleTaskEventsStream(req, res, url, state.tasks.get(String(url.searchParams.get('id') ?? state.session.id)), state.session.id)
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
      cwd: state.cwd, subDirs: state.subDirs ?? [],
      session: state.session,
      messages: state.messages,
      checkpoint: state.checkpoint,
      mode: state.mode,
      prompt: message,
      files: state.files,
      advisorEnabled: state.advisor === true,
      config: liveConfig,
      unassigned: state.unassigned === true,
    })
    state.tasks.set(id, task)
    const controller = task.controller
    const routerMode = state.assistant === true || state.unassigned === true
    // 助理工具进的是全局注册表：按"同时有几轮助理在跑"计数，最后一轮收尾时才卸载，
    // 否则并行的另一轮会在下一轮请求里突然看不见 Route。
    if (routerMode) {
      routerTurns += 1
      installAssistantTools()
    }

    assertSubscriberSlot(task)
    streamTaskHeaders(res)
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
        cwd: task.cwd, subDirs: task.subDirs ?? state.subDirs,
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
            const permPayload = {
              id: permId,
              question,
              tool: task.lastTool?.name ?? null,
            }
            task.pending.set(permId, { kind: 'permission', data: permPayload, resolve })
            state.pending.set(permId, { taskId: task.id, kind: 'permission', resolve })
            // 等确认期间进度会长时间不变：先标记为“等授权”，避免卡住提示误报。
            applyAwaiting(task.progress, { waiting: true, at: Date.now() })
            emit(task, E.PERMISSION, permPayload)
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
            const askPayload = {
              id: askId,
              question: question.question,
              header: question.header,
              options: question.options,
              recommendedIndex: question.recommendedIndex,
            }
            task.pending.set(askId, { kind: 'question', data: askPayload, resolve })
            state.pending.set(askId, { taskId: task.id, kind: 'question', question, resolve })
            applyAwaiting(task.progress, { waiting: true, at: Date.now() })
            emit(task, E.QUESTION, askPayload)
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
          global: routerMode && task.unassigned === true,
          runHost: runBridge.host,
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
            media: firstTurn ? media : [],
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

  const runBridge = createWebRunBridge({ state, getConfig: () => liveConfig, getRuntime: () => ready, isClosing: () => closing, sendStream })
  // O5：路由表按域拆分到 src/web-routes/*.ts；本文件保留监听、鉴权、静态资源、任务表与事件流。
  const routeApi = {
    get liveConfig() { return liveConfig },
    set liveConfig(value) { liveConfig = value },
    get activeRuntime() { return activeRuntime },
    get activeModelName() { return activeModelName },
    set activeModelName(value) { activeModelName = value },
    get languageExplicit() { return languageExplicit },
    set languageExplicit(value) { languageExplicit = Boolean(value) },
    get readyDone() { return readyDone },
    get readyError() { return readyError },
    set readyError(value) { readyError = value },
    get scheduler() { return scheduler },
    get cronRun() { return cronRun },
    config,
    cwd,
    ready,
    runtime,
    state,
    EXTENSIONS_WAIT_MS,
    IMAGE_TYPES,
    MAX_PREVIEW_BYTES,
    MAX_UPLOAD_BYTES,
    MAX_VOICE_BYTES,
    WEB_COMMANDS,
    activateEntry,
    activeEntryFrom,
    advisorPayload,
    anyRunning,
    applyThinking,
    assertCronWorkspace,
    assertDirectory,
    assistantPayload,
    contextLimit,
    decorateHistory,
    directoryListing,
    emit,
    emitProgress,
    emitQueue,
    gateMode,
    handleChat,
    handleTaskEvents,
    isInside,
    mergePricing,
    modelPricing,
    openWorkspaceFolder,
    producedContains,
    publicCronJobView,
    queueSnapshot,
    readCronInput,
    readTokenCount,
    registrySnapshot,
    rescanExtensions,
    resetExtensions,
    resolvePending,
    resolveUserPath,
    runningInside,
    runningTask,
    runningTasks,
    samePath,
    sanitizeUploadName,
    securityHeaders,
    sessionSummaries,
    sessionTimeline,
    sessionTodos,
    taskSnapshot,
    usageMeter,
    validSessionId,
    viewTask, withModelNames, runBridge,
  }
  const router = createWebRouter()
  router.addRoutes([
    ...createConfigRoutes(routeApi),
    ...createVoiceRoutes(routeApi),
    ...createModelsRoutes(routeApi),
    ...createCronRoutes(routeApi),
    ...createAgentsRoutes(routeApi),
    ...createSessionsRoutes(routeApi),
    ...createExtensionsRoutes(routeApi),
    ...createWorkspaceRoutes(routeApi),
    ...createTasksRoutes(routeApi),
    ...createAssistantRunsRoutes(routeApi),
  ])

  async function handle(req, res) {
    const method = req.method ?? 'GET'
    // 用固定安全基地址解析请求目标（不让畸形 Host 在 Host 白名单检查前先把 new URL 炸成 500）。
    let url
    let pathname
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1')
      pathname = decodeURIComponent(url.pathname)
    } catch {
      throw new HttpError(400, 'invalid request URL or URI encoding')
    }
    if (pathname.includes('\0')) throw new HttpError(400, 'request path contains null byte')
    const client = req.socket.remoteAddress ?? 'unknown'

    // Host/Origin 边界先于一切：防 DNS rebinding 与跨站写，loopback 无 token 时同样生效。
    const boundary = checkRequestBoundary({ method, host: req.headers.host ?? '', origin: req.headers.origin ?? '', boundHost: host })
    if (!boundary.ok) {
      audit(`[web] reject ${method} ${pathname} from ${client}: ${boundary.error}`)
      sendJson(res, boundary.status, { error: boundary.error })
      return
    }

    const isApi = pathname.startsWith('/api/') || pathname === '/api'
    if (isApi && !authorized(req, url)) {
      const locked = authThrottle.check(client)
      if (locked.blocked) {
        res.setHeader('retry-after', String(locked.retryAfterSec))
        sendJson(res, 429, { error: `too many failed auth attempts; retry in ${locked.retryAfterSec}s` })
        return
      }
      const failed = authThrottle.fail(client)
      audit(`[web] unauthorized ${method} ${pathname} from ${client}${failed.blocked ? ' (locked)' : ''}`)
      sendJson(res, 401, { error: 'unauthorized: missing or invalid token' })
      return
    }
    if (isApi && token) authThrottle.succeed(client)

    const match = router.match(method, pathname)
    if (match) {
      await match.handler(req, res, url, method, match.params)
      return
    }
    if (isApi) throw new HttpError(404, `no API route for ${method} ${pathname}`)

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
      runBridge.closeStreams()
      await runBridge.closeBoards()
      await new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    },
  }
}
