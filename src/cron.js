
import { open, readFile, readdir, stat, writeFile, mkdir, rename, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { CONFIG_DIR, geiniPath, sessionsDir } from './config.js'
import { MODES, parseUnattendedGrant } from './permissions.js'
import { Session, assertSessionId } from './session.js'
import { idleDue } from '../core/cron-idle.js'

const CRON_FILE = 'cron.json'
const cronFile = () => geiniPath(CRON_FILE)

// 内置任务不跑模型、不建会话：daemon 只需要一个确定性的副作用。
export const BUILTIN_JOB_KINDS = ['memory-consolidate']
// 无人值守任务默认有明确的 token 与墙钟上限；费用因模型单价/币种未知而显式记为 0（不限），可在任务上覆盖。
export const CRON_DEFAULT_BUDGETS = Object.freeze({
  turnTokenBudget: 1_000_000,
  turnCostBudget: 0,
  turnTimeBudgetMs: 30 * 60_000,
})

// 空闲间隔：空车时间超过它才跑，0 表示这不是空闲任务。
function normalizeIdle(value) {
  if (value === null || value === undefined || String(value).trim() === '') return 0
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`idleMs 必须为非负毫秒数（0 表示不使用空闲触发），收到 "${value}"`)
  }
  return Math.floor(parsed)
}

function normalizeBudget(value, key, { integer = false } = {}) {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isFinite(parsed) || parsed < 0 || (integer && !Number.isInteger(parsed))) {
    throw new Error(`${key} 必须为非负${integer ? '整数' : '数'}（0 表示不限制）`)
  }
  return parsed
}

function cronLockFile(id) {
  const key = createHash('sha256').update(String(id)).digest('hex').slice(0, 24)
  return geiniPath(`cron-${key}.lock`)
}

async function acquireJobLock(job) {
  await mkdir(CONFIG_DIR, { recursive: true })
  const file = cronLockFile(job.id)
  const staleMs = Math.max(60_000, Number(job.turnTimeBudgetMs ?? CRON_DEFAULT_BUDGETS.turnTimeBudgetMs) + 5 * 60_000)
  for (;;) {
    try {
      await writeFile(file, JSON.stringify({ id: job.id, pid: process.pid, startedAt: Date.now() }), { flag: 'wx' })
      return async () => rm(file, { force: true })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const info = await stat(file).catch(() => null)
      if (info && Date.now() - info.mtimeMs > staleMs) {
        await rm(file, { force: true })
        continue
      }
      return null
    }
  }
}

const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

function normalizeDaily(value) {
  const time = String(value).trim()
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error(`bad daily time "${time}" (use HH:MM)`)
  }
  return time
}

function normalizeMonthDay(value) {
  const day = Number(value)
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    throw new Error(`bad monthly day "${value}" (use 1-31)`)
  }
  return day
}

// 1 = 周一 … 7 = 周日。用 ISO 的编号而不是 JS 的 0 = 周日，界面上少一次换算。
function normalizeWeekday(value) {
  const weekday = Number(value)
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
    throw new Error(`bad weekly weekday "${value}" (use 1-7, Monday to Sunday)`)
  }
  return weekday
}

export function parseDuration(text) {
  const match = String(text).trim().match(/^(\d+)\s*(ms|s|m|h|d)$/i)
  if (!match) throw new Error(`bad duration "${text}" (use forms like 30m, 2h, 1d)`)
  return Number(match[1]) * UNIT_MS[match[2].toLowerCase()]
}

export function normalizeSchedule(raw) {
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (text.startsWith('every ')) return { type: 'every', ms: parseDuration(text.slice(6)) }
    if (text.startsWith('daily ')) return { type: 'daily', time: normalizeDaily(text.slice(6)) }
    if (text.startsWith('weekly ')) {
      const [weekday, time] = text.slice(7).trim().split(/\s+/)
      return { type: 'weekly', weekday: normalizeWeekday(weekday), time: normalizeDaily(time) }
    }
    if (text.startsWith('monthly ')) {
      const [day, time] = text.slice(8).trim().split(/\s+/)
      return { type: 'monthly', day: normalizeMonthDay(day), time: normalizeDaily(time) }
    }
    if (text.startsWith('at ')) return { type: 'at', at: new Date(text.slice(3)).toISOString() }
    throw new Error(`unrecognized schedule "${text}"`)
  }
  if (raw?.type === 'every' && Number.isFinite(raw.ms) && raw.ms > 0) return { type: 'every', ms: raw.ms }
  if (raw?.type === 'daily') return { type: 'daily', time: normalizeDaily(raw.time) }
  if (raw?.type === 'weekly') {
    return { type: 'weekly', weekday: normalizeWeekday(raw.weekday), time: normalizeDaily(raw.time) }
  }
  if (raw?.type === 'monthly') {
    return { type: 'monthly', day: normalizeMonthDay(raw.day), time: normalizeDaily(raw.time) }
  }
  if (raw?.type === 'at') return { type: 'at', at: new Date(raw.at).toISOString() }
  if (raw?.every) return { type: 'every', ms: parseDuration(raw.every) }
  if (raw?.daily) return { type: 'daily', time: normalizeDaily(raw.daily) }
  if (raw?.weekly) {
    return { type: 'weekly', weekday: normalizeWeekday(raw.weekday), time: normalizeDaily(raw.weekly) }
  }
  if (raw?.monthly) {
    return { type: 'monthly', day: normalizeMonthDay(raw.day), time: normalizeDaily(raw.monthly) }
  }
  if (raw?.at) return { type: 'at', at: new Date(raw.at).toISOString() }
  throw new Error('schedule needs one of every / daily / weekly / monthly / at')
}

function clockParts(time) {
  const [hours, minutes] = normalizeDaily(time).split(':').map(Number)
  return { hours, minutes }
}

function nextWeeklyRun(weekday, time, from) {
  const { hours, minutes } = clockParts(time)
  const next = new Date(from)
  next.setHours(hours, minutes, 0, 0)
  // 7（周日）换算成 0，其余与 Date.getDay() 一致。
  const target = weekday % 7
  let days = (target - next.getDay() + 7) % 7
  if (days === 0 && next.getTime() <= from) days = 7
  next.setDate(next.getDate() + days)
  return next.getTime()
}

// 每月 N 日：没有 N 日的月份按当月最后一天跑（31 日在二月落到 28/29 日）。
function nextMonthlyRun(day, time, from) {
  const { hours, minutes } = clockParts(time)
  const base = new Date(from)
  for (let offset = 0; offset < 24; offset += 1) {
    const year = base.getFullYear()
    const month = base.getMonth() + offset
    const lastDay = new Date(year, month + 1, 0).getDate()
    const candidate = new Date(year, month, Math.min(day, lastDay), hours, minutes, 0, 0)
    if (candidate.getTime() > from) return candidate.getTime()
  }
  return null
}

function nextRunOf(schedule, from) {
  if (schedule.type === 'every') return from + schedule.ms
  if (schedule.type === 'at') return Date.parse(schedule.at)
  if (schedule.type === 'daily') {
    const { hours, minutes } = clockParts(schedule.time)
    const next = new Date(from)
    next.setHours(hours, minutes, 0, 0)
    if (next.getTime() <= from) next.setDate(next.getDate() + 1)
    return next.getTime()
  }
  if (schedule.type === 'weekly') return nextWeeklyRun(schedule.weekday, schedule.time, from)
  if (schedule.type === 'monthly') return nextMonthlyRun(schedule.day, schedule.time, from)
  return null
}

// deadline（毫秒时间戳）之后不再排期：下一次触发越过截止日期就返回 null，任务随之停用。
export function computeNextRun(schedule, from = Date.now(), deadline = null) {
  const next = nextRunOf(schedule, from)
  if (next === null) return null
  const limit = deadline === null || deadline === undefined ? null : Number(deadline)
  if (limit !== null && Number.isFinite(limit) && next > limit) return null
  return next
}

export async function loadCron() {
  let raw
  try {
    raw = await readFile(cronFile(), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { jobs: [] }
    throw error
  }
  const parsed = JSON.parse(raw)
  if (!parsed || !Array.isArray(parsed.jobs)) throw new Error('invalid cron file: expected a jobs array')
  return { jobs: parsed.jobs }
}

export async function saveCron(data) {
  const file = cronFile()
  // 并发保存（网页请求 + 内置调度器）可能落在同一毫秒：临时名带随机后缀，避免互相覆盖。
  const temp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await mkdir(CONFIG_DIR, { recursive: true })
  await writeFile(temp, JSON.stringify(data, null, 2), 'utf8')
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temp, file)
      return
    } catch (error) {
      // Windows 上杀软或并发读可能短暂锁住目标文件：稍等重试，别把一次保存失败报给用户。
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) {
        await rm(temp, { force: true }).catch(() => {
          // 清理临时文件失败不能盖掉原始错误。
        })
        throw error
      }
      await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)))
    }
  }
}

export function isDue(job, now = Date.now()) {
  if (job.enabled === false) return false
  if (job.nextRun === null || job.nextRun === undefined) return false
  return job.nextRun <= now
}

// 任务的工作区：新任务显式记录；旧任务没记录时，绑定了会话就去会话所属项目找，
// 找不到才退回宿主当前工作区。这样升级前建好的绑定任务不会因为宿主换目录启动就失败。
export async function resolveJobCwd(job, { fallbackCwd = process.cwd() } = {}) {
  const stored = String(job?.cwd ?? '').trim()
  if (stored) return path.resolve(stored)
  const sessionId = job?.sessionId ? String(job.sessionId) : ''
  if (sessionId) {
    try {
      const found = await Session.findWorkspace(sessionId, { currentCwd: fallbackCwd })
      if (found?.workspace) return path.resolve(found.workspace)
    } catch {
      // 旧任务没记工作区，会话也查不到归属时退回宿主工作区，由续跑逻辑报出明确错误。
    }
  }
  return path.resolve(fallbackCwd)
}

// 读会话文件第一行（turn_start 账本事件）就够判断归属，不想把整份几百 KB 的会话读进来。
async function readFirstLine(file) {
  const handle = await open(file, 'r')
  try {
    const chunks = []
    let total = 0
    const buffer = Buffer.alloc(16_384)
    while (total < 1024 * 1024) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, total)
      if (bytesRead === 0) break
      const slice = buffer.subarray(0, bytesRead)
      const newline = slice.indexOf(0x0a)
      if (newline !== -1) {
        chunks.push(Buffer.from(slice.subarray(0, newline)))
        break
      }
      chunks.push(Buffer.from(slice))
      total += bytesRead
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    await handle.close()
  }
}

// 任务最近一次运行用的会话：新任务由执行器把 session.id 记到 lastSessionId；
// 升级前的旧任务没有这个字段，就在任务工作区里按「prompt 相同 + 建会话时间贴近 lastRun」反查，
// 让列表点开旧任务也能定位到它上一次运行的会话记录。
export async function resolveJobSessionId(job, { fallbackCwd = process.cwd() } = {}) {
  const stored = String(job?.lastSessionId ?? '').trim()
  if (stored) return stored
  const bound = String(job?.sessionId ?? '').trim()
  if (bound) return bound
  const lastRun = Number(job?.lastRun)
  if (!Number.isFinite(lastRun) || lastRun <= 0) return null
  const dir = sessionsDir(await resolveJobCwd(job, { fallbackCwd }))
  let names
  try {
    names = (await readdir(dir)).filter(name => name.startsWith('cron-') && name.endsWith('.jsonl'))
  } catch {
    return null
  }
  const prompt = String(job?.prompt ?? '')
  let best = null
  for (const name of names) {
    let event
    try {
      event = JSON.parse(await readFirstLine(path.join(dir, name)))
    } catch {
      continue
    }
    if (event?.type !== 'ledger' || event.event !== 'turn_start') continue
    if (String(event.prompt ?? '') !== prompt) continue
    const ts = Date.parse(event.ts)
    if (!Number.isFinite(ts)) continue
    // 会话在任务开始之后才创建：早于 lastRun 的匹配不算；隔了半小时以上的多半是另一次运行。
    const gap = ts - lastRun
    if (gap < -5_000 || gap > 30 * 60_000) continue
    if (!best || gap < best.gap) best = { id: name.slice(0, -'.jsonl'.length), gap }
  }
  return best?.id ?? null
}

// 新增与编辑共用同一套校验与形状：编辑只是带着既有 id 走一遍同样的规则再覆盖回去。
// 两条路径各写一份校验，迟早会在其中一条上漏掉一条规则。
function buildJob({
  id,
  name = '',
  schedule,
  prompt,
  cwd = null,
  enabled = true,
  unattendedApproval = [],
  kind = null,
  sessionId = null,
  goal = null,
  goalContinue = false,
  maxContinues = null,
  assistant = false,
  deadline = null,
  model = null,
  permissionMode = null,
  idleMs = null,
  turnTokenBudget = null,
  turnCostBudget = null,
  turnTimeBudgetMs = null,
  createdAt = Date.now(),
}) {
  const idle = normalizeIdle(idleMs)
  // 空闲触发只给内置任务：模型任务在用户安静时自己跑一遍，多半会做用户没要求的事。
  if (idle > 0 && !kind) {
    throw new Error('idle 只能用于内置任务（例如 --kind memory-consolidate）：模型任务请用固定时间或间隔')
  }
  // 空闲任务没有固定触发点：schedule 留空，是否该跑由"用户安静了多久"决定。
  const normalized = idle > 0 ? null : normalizeSchedule(schedule)
  // 授权值在写入前就校验：存进去一个笔误（比如 "bypass"）会让运行时静默按"未授权"处理，
  // 使用者以为开关生效了，实际整轮被拒。
  const grant = parseUnattendedGrant(unattendedApproval)
  const label = String(name ?? '').trim()
  if (label.length > 80) throw new Error('任务名称不要超过 80 个字符')
  if (kind !== null && !BUILTIN_JOB_KINDS.includes(kind)) {
    throw new Error(`未知的任务类型 "${kind}"（可用：${BUILTIN_JOB_KINDS.join(', ')}）`)
  }
  if (kind && prompt) throw new Error('内置任务不跑模型：kind 与 prompt 互斥')
  if (!kind && !prompt) throw new Error('任务需要 prompt（跑模型）或 kind（内置任务）')
  if (kind && sessionId) throw new Error('内置任务没有会话：kind 与 sessionId 互斥')
  // 会话 id 现在就校验：写进 cron.json 的笔误要等到触发时才炸，等于任务静默失败。
  if (sessionId) assertSessionId(String(sessionId))
  // 目标是绑定会话的长期意图：没有会话就没有"跨轮真相"可续，因此二者必须一起给。
  const goalText = String(goal ?? '').trim()
  if (goalText.length > 2000) throw new Error('目标描述不要超过 2000 个字符')
  if (goalText && !sessionId) throw new Error('goal 需要同时给 sessionId：没有绑定会话，目标无法跨轮续跑')
  // 自动续跑同样是无人值守行为：必须有绑定会话来承载目标，也要有 job 级授权才会放行写操作。
  if (goalContinue && !sessionId) throw new Error('goalContinue 需要 sessionId：续跑依赖会话里持久的目标')
  let continues = null
  if (maxContinues !== null && maxContinues !== undefined) {
    const value = Number(maxContinues)
    if (!Number.isInteger(value) || value < 1) throw new Error('maxContinues 必须是正整数')
    continues = value
  }
  let until = null
  if (deadline !== null && deadline !== undefined && String(deadline).trim() !== '') {
    const at = typeof deadline === 'number' ? deadline : new Date(deadline).getTime()
    if (!Number.isFinite(at)) throw new Error(`截止日期不是合法时间："${deadline}"`)
    until = at
  }
  // 下一次触发就落在截止日期之后时报错：存一个永远不会跑的任务，界面上却显示已创建。
  const nextRun = normalized ? computeNextRun(normalized, Date.now(), until) : null
  if (normalized && until !== null && nextRun === null) {
    throw new Error('这个截止日期早于下一次触发时间：任务永远不会运行')
  }
  const modelName = String(model ?? '').trim()
  if (modelName.length > 60) throw new Error('模型名称不要超过 60 个字符')
  // 工作区决定任务在哪运行：会话文件、读写文件与命令都以它为准。
  // 不记录的话，宿主换个目录启动就会把绑定会话找错项目（ENOENT）。
  const cwdText = String(cwd ?? '').trim()
  if (cwdText.length > 1024) throw new Error('工作区目录不要超过 1024 个字符')
  const workspace = cwdText ? path.resolve(cwdText) : null
  if (permissionMode !== null && !MODES.includes(permissionMode)) {
    throw new Error(`任务权限模式无效："${permissionMode}"（可用：${MODES.join(', ')}）`)
  }
  const budgets = {
    turnTokenBudget: normalizeBudget(turnTokenBudget ?? CRON_DEFAULT_BUDGETS.turnTokenBudget, 'turnTokenBudget', { integer: true }),
    turnCostBudget: normalizeBudget(turnCostBudget ?? CRON_DEFAULT_BUDGETS.turnCostBudget, 'turnCostBudget'),
    turnTimeBudgetMs: normalizeBudget(turnTimeBudgetMs ?? CRON_DEFAULT_BUDGETS.turnTimeBudgetMs, 'turnTimeBudgetMs', { integer: true }),
  }
  const job = {
    id: id || `job-${Date.now().toString(36)}`,
    schedule: normalized,
    prompt,
    enabled,
    createdAt,
    nextRun,
  }
  if (label) job.name = label
  if (workspace) job.cwd = workspace
  if (grant.length) job.unattendedApproval = grant
  if (kind) job.kind = kind
  if (idle > 0) job.idleMs = idle
  if (sessionId) job.sessionId = sessionId
  if (goalText) job.goal = goalText
  if (goalContinue) job.goalContinue = true
  if (continues !== null) job.maxContinues = continues
  if (assistant) job.assistant = true
  if (until !== null) job.deadline = until
  if (modelName) job.model = modelName
  if (permissionMode) job.permissionMode = permissionMode
  if (!kind) Object.assign(job, budgets)
  return job
}

export async function addJob(spec) {
  const job = buildJob(spec)
  const data = await loadCron()
  data.jobs = data.jobs.filter(item => item.id !== job.id).concat(job)
  await saveCron(data)
  return job
}

// 编辑一条已有任务：只换内容，id、创建时间与上次运行时间原样保留。
// 改完重新排期并重新启用——跑完的一次性任务与越过截止日期的任务都是这样停用的，
// 用户回来改时间就是想让它再跑。
export async function updateJob(id, patch) {
  const data = await loadCron()
  const current = data.jobs.find(item => item.id === id)
  if (!current) throw new Error(`没有 id 为 "${id}" 的定时任务`)
  const job = buildJob({
    ...current,
    ...patch,
    id,
    createdAt: current.createdAt ?? Date.now(),
    enabled: patch.enabled ?? true,
  })
  if (current.lastRun !== undefined) job.lastRun = current.lastRun
  for (const key of ['lastStatus', 'lastResult', 'lastError', 'lastDurationMs', 'lastSessionId']) {
    if (current[key] !== undefined) job[key] = current[key]
  }
  data.jobs = data.jobs.map(item => (item.id === id ? job : item))
  await saveCron(data)
  return job
}

export async function removeJob(id) {
  const data = await loadCron()
  const current = data.jobs.find(item => item.id === id)
  if (!current) throw new Error(`没有 id 为 "${id}" 的定时任务`)
  data.jobs = data.jobs.filter(item => item.id !== id)
  await saveCron(data)
  return current
}

// 跑完之后重排：不重复任务与越过截止日期的重复任务都停用，而不是留一个 nextRun 为空的启用任务。
function reschedule(job, from) {
  // 空闲任务没有"下一次触发时间"：跑完只更新 lastRun，下次该不该跑由安静时长与日期决定。
  if (Number(job.idleMs) > 0) {
    job.nextRun = null
    return
  }
  const schedule = normalizeSchedule(job.schedule)
  if (schedule.type === 'at') {
    job.nextRun = null
    job.enabled = false
    return
  }
  job.nextRun = computeNextRun(schedule, from, job.deadline ?? null)
  if (job.nextRun === null) job.enabled = false
}

// 忙时入队：正在跑的那次不打断，后到的请求只留一条（latest-wins）。
// 30 分钟是陈旧上限——排队太久的那次已经不代表用户当下的意图，宁可丢掉也不补跑。
export const BUSY_QUEUE_TTL_MS = 30 * 60_000

// 只保留一条，且 TTL 从第一次排队算起：反复轮询不能把过期时间无限推后。
export function enqueuePendingRun(job, now = Date.now()) {
  const previous = job.pendingRun ?? null
  const expired = !previous || Number(previous.expiresAt ?? 0) <= now
  job.pendingRun = expired ? { requestedAt: now, expiresAt: now + BUSY_QUEUE_TTL_MS } : previous
  return { queuedAt: job.pendingRun.requestedAt, replaced: Boolean(previous) && !expired }
}

// 取走排队的请求：过期的直接作废（返回 expired:true），由调用方如实记一条 skipped。
export function takePendingRun(job, now = Date.now()) {
  const pending = job.pendingRun ?? null
  if (!pending) return null
  job.pendingRun = undefined
  return { ...pending, expired: Number(pending.expiresAt ?? 0) <= now }
}

// 并发轮询会各拿着一份 cron.json 副本：排队请求是唯一会被"别人"写的字段，
// 保存时以磁盘上的为准（除非本次调用明确取走或重排了它），否则先跑完的那次会把队列冲掉。
async function saveCronChanges(data, pendingWrites) {
  let fresh
  try {
    fresh = await loadCron()
  } catch {
    fresh = { jobs: [] }
  }
  const mine = new Map(data.jobs.map(job => [job.id, job]))
  const mergePending = (job, diskJob) => {
    const next = { ...job }
    if (pendingWrites.has(job.id)) {
      const pending = pendingWrites.get(job.id)
      if (pending) next.pendingRun = pending
      else delete next.pendingRun
    } else if (diskJob?.pendingRun) {
      next.pendingRun = diskJob.pendingRun
    }
    return next
  }
  const jobs = fresh.jobs.map(diskJob => {
    const updated = mine.get(diskJob.id)
    if (!updated) return diskJob
    return mergePending(updated, diskJob)
  })
  const known = new Set(fresh.jobs.map(job => job.id))
  for (const job of data.jobs) {
    if (!known.has(job.id)) jobs.push(mergePending(job, null))
  }
  await saveCron({ ...fresh, jobs })
}

const LAST_TEXT_MAX = 500
function clip(text) {
  const value = String(text ?? '')
  return value.length > LAST_TEXT_MAX ? `${value.slice(0, LAST_TEXT_MAX - 1)}…` : value
}

// 最近一次结果写回任务本身：网页与 `cron list` 不必翻会话文件就能看出上次跑没跑成。
function recordOutcome(job, { ok, output, error, durationMs }) {
  job.lastStatus = ok ? 'ok' : 'failed'
  job.lastDurationMs = Math.max(0, Math.round(Number(durationMs) || 0))
  if (ok) {
    delete job.lastError
    if (output === undefined || output === null) delete job.lastResult
    else job.lastResult = clip(output)
  } else {
    delete job.lastResult
    job.lastError = clip(error ?? 'failed')
  }
}

export async function runDueJobs({ run, now = Date.now(), persist = true, lastActivityAt = 0, signal = null }) {
  const data = await loadCron()
  const results = []
  const pendingWrites = new Map()
  const aborted = () => Boolean(signal?.aborted)

  for (const job of data.jobs) {
    if (aborted()) break
    // 固定时刻与空闲触发是两条独立入口：前者看 nextRun，后者看"用户安静了多久 + 今天跑过没有"。
    // 每个任务有自己的工作区：空闲时长按任务工作区算；调用方也可以直接传数值。
    const activityAt = typeof lastActivityAt === 'function'
      ? (Number(job.idleMs) > 0 ? await lastActivityAt(job) : 0)
      : lastActivityAt
    const idle = idleDue(job, { now, lastActivityAt: activityAt })
    const due = isDue(job, now) || idle.due
    const queuedBefore = job.pendingRun ?? null
    if (!due && !queuedBefore) continue
    const release = await acquireJobLock(job)
    if (!release) {
      // 只在"这次本来就该跑"时入队：排队中的请求等锁释放后再补，不重复排队。
      if (!due) continue
      const queued = enqueuePendingRun(job, now)
      pendingWrites.set(job.id, job.pendingRun)
      results.push({ id: job.id, ok: false, queued: 'busy', replaced: queued.replaced })
      continue
    }
    try {
      if (!due) {
        // 锁空着、这一轮本不该再跑，但还留着上次忙时入队的请求：补跑一次，过期就作废。
        const pending = takePendingRun(job, now)
        pendingWrites.set(job.id, null)
        if (pending.expired) {
          results.push({ id: job.id, ok: false, skipped: 'queue_expired', queuedAt: pending.requestedAt })
          continue
        }
        const queuedStarted = Date.now()
        try {
          const output = await run(job.prompt, { job })
          const durationMs = Date.now() - queuedStarted
          recordOutcome(job, { ok: true, output, durationMs })
          results.push({ id: job.id, ok: true, queued: true, started: queuedStarted, durationMs, output })
        } catch (error) {
          if (aborted()) {
            // 宿主关闭打断了这次补跑：还原排队请求，任务保持到期，下次宿主起来再补。
            job.pendingRun = { requestedAt: pending.requestedAt, expiresAt: pending.expiresAt }
            pendingWrites.delete(job.id)
            results.push({ id: job.id, ok: false, aborted: true })
            continue
          }
          recordOutcome(job, { ok: false, error: error.message, durationMs: Date.now() - queuedStarted })
          results.push({ id: job.id, ok: false, queued: true, error: error.message })
        }
        job.lastRun = queuedStarted
        reschedule(job, Math.max(now, Date.now()))
        continue
      }
      const started = Date.now()
      let completed = false
      try {
        const output = await run(job.prompt, { job })
        const durationMs = Date.now() - started
        recordOutcome(job, { ok: true, output, durationMs })
        completed = true
        results.push({
          id: job.id,
          ok: true,
          started,
          durationMs,
          output,
          trigger: idle.due ? 'idle' : 'schedule',
        })
        // 本轮收尾后把排队的那次补上：只补一次，过期的直接作废。
        const pending = takePendingRun(job)
        if (pending) pendingWrites.set(job.id, null)
        if (pending?.expired) {
          results.push({ id: job.id, ok: false, skipped: 'queue_expired', queuedAt: pending.requestedAt })
        } else if (pending) {
          if (aborted()) {
            job.pendingRun = { requestedAt: pending.requestedAt, expiresAt: pending.expiresAt }
            pendingWrites.delete(job.id)
          } else {
            const queuedStarted = Date.now()
            try {
              const queuedOutput = await run(job.prompt, { job })
              const queuedDurationMs = Date.now() - queuedStarted
              recordOutcome(job, { ok: true, output: queuedOutput, durationMs: queuedDurationMs })
              results.push({ id: job.id, ok: true, queued: true, started: queuedStarted, durationMs: queuedDurationMs, output: queuedOutput })
            } catch (error) {
              if (aborted()) {
                job.pendingRun = { requestedAt: pending.requestedAt, expiresAt: pending.expiresAt }
                pendingWrites.delete(job.id)
                results.push({ id: job.id, ok: false, aborted: true })
              } else {
                recordOutcome(job, { ok: false, error: error.message, durationMs: Date.now() - queuedStarted })
                results.push({ id: job.id, ok: false, queued: true, error: error.message })
              }
            }
          }
        }
      } catch (error) {
        if (aborted()) {
          // 宿主关闭打断了这次执行：不写 lastRun/结果，也不重排，任务保持到期交给下个宿主。
          results.push({ id: job.id, ok: false, aborted: true })
          continue
        }
        recordOutcome(job, { ok: false, error: error.message, durationMs: Date.now() - started })
        results.push({ id: job.id, ok: false, started, durationMs: Date.now() - started, error: error.message })
        // 失败也要清掉队列：否则一次坏任务会让"待补跑"永远挂着。
        job.pendingRun = undefined
        pendingWrites.set(job.id, null)
      } finally {
        if (completed || !aborted()) {
          job.lastRun = started
          reschedule(job, Math.max(now, Date.now()))
        }
      }
    } finally {
      await release()
    }
  }

  if (persist && results.length > 0) await saveCronChanges(data, pendingWrites)
  return results
}

export async function runJobById({ id, run }) {
  const data = await loadCron()
  const job = data.jobs.find(item => item.id === id)
  if (!job) throw new Error(`no cron job "${id}"`)
  const release = await acquireJobLock(job)
  if (!release) throw new Error(`cron 任务 "${id}" 正在运行，不能重入`)
  const started = Date.now()
  try {
    try {
      const output = await run(job.prompt, { job })
      const durationMs = Date.now() - started
      job.lastRun = started
      recordOutcome(job, { ok: true, output, durationMs })
      reschedule(job, Date.now())
      await saveCron(data)
      return { id: job.id, started, durationMs, output }
    } catch (error) {
      job.lastRun = started
      recordOutcome(job, { ok: false, error: error.message, durationMs: Date.now() - started })
      // 失败也要留痕：手动触发失败时任务仍保持到期，下一次轮询会再试。
      await saveCron(data).catch(() => {
        // 保存失败不能盖掉真正的执行错误。
      })
      throw error
    }
  } finally {
    await release()
  }
}

// 最近一次用户活动：会话文件的修改时间是最便宜的信号，不需要额外埋点。
// 空闲任务靠它判断"用户已经安静多久"，读不到就当一直安静（返回 0）。
export async function latestActivityAt(cwd) {
  const dir = sessionsDir(cwd)
  let newest = 0
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const info = await stat(path.join(dir, entry.name)).catch(() => null)
      if (info && info.mtimeMs > newest) newest = info.mtimeMs
    }
  } catch {
    // 还没有会话目录：没有活动就是没有活动，静默任务到点会自己跑。
  }
  return newest
}