// 监督指令通道：本进程 Worker 用内存队列（session 为 null），其它本地会话用会话旁的收件箱 sidecar。
// 收件箱不直接改对方 .jsonl 正文：由接收方 Agent 在自己的 end_turn 门禁里读取、去重并写入自己的上下文与账本。

import { appendFile, mkdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { sessionsDir } from './config.ts'
import { writeFileAtomic } from './fs-atomic.ts'

const memorySources = new WeakMap<object, () => any[]>()
const turnCounters = new WeakMap<object, { turn: unknown; count: number }>()
const MAX_INBOX_READ = 512 * 1024
const MAX_DELIVER_PER_TURN = 12
const MAX_SEEN_IDS = 300
const DEFAULT_MAX_AGE_MS = 12 * 60 * 60 * 1000

export function setSupervisionSource(agent, source) {
  if (!agent || typeof source !== 'function') return
  memorySources.set(agent, source)
}

export function clearSupervisionSource(agent) {
  if (agent) memorySources.delete(agent)
}

function taskQueueKey(taskId) {
  return `task:${String(taskId ?? '').trim()}`
}

// 外部监督指令写入 Router 的 state.workerInbox；Worker 在尝试 end_turn 时按 task.id + runId 认领。
export function queueWorkerDirective(state, directive: any = {}) {
  const taskId = String(directive.taskId ?? directive.task_id ?? '').trim()
  if (!taskId) throw new Error('给运行中的 Worker 发送监督指令必须指定 task_id')
  if (!state.workerInbox) state.workerInbox = new Map()
  const key = taskQueueKey(taskId)
  const queue = state.workerInbox.get(key) ?? []
  queue.push({ ...directive, taskId, id: directive.id || makeDirectiveId(), at: directive.at || new Date().toISOString() })
  while (queue.length > 30) queue.shift()
  state.workerInbox.set(key, queue)
  return queue.length
}

export function drainWorkerDirectives(state, task: any = {}, runId = '') {
  const key = taskQueueKey(task.id)
  const queue = state.workerInbox?.get(key)
  if (!queue?.length) return []
  const keep: any[] = []
  const picked: any[] = []
  for (const item of queue) {
    const belongs = (!item.runId || !runId || item.runId === runId)
    if (belongs) picked.push(item)
    else keep.push(item)
  }
  if (keep.length) state.workerInbox.set(key, keep)
  else state.workerInbox.delete(key)
  return picked
}

function assertSafeSessionId(id) {
  const value = String(id ?? '').trim()
  if (!/^[A-Za-z0-9._-]+$/.test(value) || value === '.' || value === '..') {
    throw new Error(`会话 id 不合法：${value || '(空)'}`)
  }
  return value
}

export function supervisionInboxFile(sessionFile) {
  return sessionFile ? String(sessionFile).replace(/\.jsonl$/i, '') + '.supervision.jsonl' : ''
}

function supervisionSeenFile(sessionFile) {
  return sessionFile ? String(sessionFile).replace(/\.jsonl$/i, '') + '.supervision.seen.json' : ''
}

export function sessionFileFor(cwd, sessionId) {
  return path.join(sessionsDir(cwd), `${assertSafeSessionId(sessionId)}.jsonl`)
}

export function makeDirectiveId() {
  return `sup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

// 给某个工作区的指定会话投递监督指令；会话文件必须已存在，绝不往伪造路径写文件。
export async function appendSessionDirective(cwd, sessionId, directive: any = {}) {
  const file = sessionFileFor(cwd, sessionId)
  try {
    const info = await stat(file)
    if (!info.isFile()) throw new Error('not a file')
  } catch {
    throw new Error(`找不到工作区 ${cwd} 下 id 为 "${sessionId}" 的会话文件，无法投递监督指令`)
  }
  const message = String(directive.message ?? '').trim()
  if (!message) throw new Error('监督指令 message 不能为空')
  const record = {
    id: String(directive.id || makeDirectiveId()),
    at: new Date().toISOString(),
    from: String(directive.from || 'assistant'),
    fromSession: String(directive.fromSession || ''),
    runId: String(directive.runId || ''),
    taskId: String(directive.taskId || ''),
    message: message.slice(0, 12000),
  }
  const inbox = supervisionInboxFile(file)
  await appendFile(inbox, `${JSON.stringify(record)}\n`, 'utf8')
  return { id: record.id, inbox }
}

async function readJsonLines(file, maxBytes = MAX_INBOX_READ) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  if (raw.length > maxBytes) raw = raw.slice(raw.length - maxBytes)
  const out: any[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === 'object') out.push(parsed)
    } catch {
      // 末尾半行或历史坏行跳过：收件箱是追加文件，读坏行不该阻塞主 Agent。
    }
  }
  return out
}

export async function readSessionDirectives(sessionFile, { limit = 10, maxAgeMs = DEFAULT_MAX_AGE_MS, now = Date.now() }: any = {}) {
  const rows = await readJsonLines(supervisionInboxFile(sessionFile))
  const fresh = rows.filter(item => {
    if (!item.id || !item.message) return false
    const at = Date.parse(item.at || '')
    return !Number.isFinite(at) || now - at <= maxAgeMs
  })
  return fresh.slice(-Math.max(1, limit))
}

async function readSeenIds(seenFile) {
  try {
    const parsed = JSON.parse(await readFile(seenFile, 'utf8'))
    return new Set(Array.isArray(parsed?.ids) ? parsed.ids.map(String) : [])
  } catch {
    // 首次消费或文件损坏时从空集合开始；收件箱记录本身还有 12 小时时效兜底。
    return new Set<string>()
  }
}

function normalizeItem(raw: any) {
  if (typeof raw === 'string') {
    const message = raw.trim()
    return message ? { id: makeDirectiveId(), message } : null
  }
  const message = String(raw?.message ?? '').trim()
  if (!message) return null
  return { id: String(raw.id || makeDirectiveId()), message, from: String(raw.from || '') }
}

// Agent.send() 的 end_turn 前调用：返回 true 表示已注入监督反馈、本轮必须 continue 再跑一轮模型。
export async function consumeSupervisionDirectives(agent, resetNudges = () => {}) {
  const items: any[] = []
  const memorySource = memorySources.get(agent)
  if (memorySource) {
    try {
      for (const raw of memorySource() ?? []) {
        const normalized = normalizeItem(raw)
        if (normalized) items.push(normalized)
      }
    } catch {
      // 内存队列回调异常不阻断收尾：文件收件箱仍然照常检查。
    }
  }

  const sessionFile = agent?.session?.file || ''
  const seenFile = sessionFile ? supervisionSeenFile(sessionFile) : ''
  const seen = seenFile ? await readSeenIds(seenFile).catch(() => new Set<string>()) : new Set<string>()
  const pendingIds: string[] = []
  if (sessionFile) {
    try {
      for (const raw of await readSessionDirectives(sessionFile)) {
        if (seen.has(String(raw.id))) continue
        pendingIds.push(String(raw.id))
        const normalized = normalizeItem(raw)
        if (normalized) items.push(normalized)
      }
    } catch {
      // 读收件箱失败（如文件被占用）：本次跳过，不把 IO 故障变成结束任务的理由。
    }
  }

  if (!items.length) return false

  const counters = turnCounters.get(agent) ?? { turn: undefined, count: 0 }
  if (counters.turn !== agent.turn) {
    counters.turn = agent.turn
    counters.count = 0
  }
  const budget = Math.max(0, MAX_DELIVER_PER_TURN - counters.count)
  const deliver = items.slice(0, budget)
  const consumedIds = [...pendingIds]
  // 截断到本轮上限之外的项也标记已读，避免两个进程间无限来回刷屏。
  if (pendingIds.length > deliver.length || !budget) {
    counters.count = MAX_DELIVER_PER_TURN
  } else {
    counters.count += deliver.length
  }
  turnCounters.set(agent, counters)

  if (seenFile) {
    for (const id of consumedIds) seen.add(id)
    await writeFileAtomic(seenFile, JSON.stringify({ ids: [...seen].slice(-MAX_SEEN_IDS) })).catch(() => null)
  }

  if (deliver.length) {
    const content = deliver.length === 1
      ? deliver[0].message
      : `[助理监督] 合并以下 ${deliver.length} 条监督/整改指令，请一并处理：\n\n` +
        deliver.map((item, index) => `${index + 1}. ${item.message}`).join('\n\n---\n\n')
    const message = { role: 'user', content }
    agent.messages.push(message)
    await agent.session?.appendMessage?.(message)
    await agent.logLedger?.('supervision_directive', {
      count: deliver.length,
      ids: deliver.map(item => item.id).slice(0, 20),
      from: [...new Set(deliver.map(item => item.from || 'assistant'))],
    })
    agent.print?.('\n\x1b[33m[助理监督：收到监督/整改指令，继续执行任务]\x1b[0m\n')
  }
  resetNudges()
  return true
}
