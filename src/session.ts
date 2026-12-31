import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { repairInterruptedToolUses } from '../core/session/repair.ts'
import { appendSessionWal, commitSessionWal, readSessionWal, sessionWalFile, writeForkedWal } from './session-wal.ts'
import { checkpointsFromEvents, compactCheckpointProblem } from '../core/session/checkpoints.ts'
import { summarizeEvents } from '../core/session/events.ts'
import { migrateSession, stampSessionEvent } from '../core/session/format.ts'
import { CONFIG_DIR, projectStateDir, sessionArtifactsDir, sessionsDir } from './config.ts'
import { readState, readWorkspace } from './workspace-state.ts'
import { producedFromEvents, pruneProducedFiles } from './produced-files.ts'
import { addCost, addUsage, buildTurnMeta } from '../core/ledger.ts'
import { writeFileAtomic } from './fs-atomic.ts'
import { appendSessionEvent, createWriteQueue } from './session-append.ts'
import { ensurePrivateDir } from './private-fs.ts'
import { maybeSealSession, readTranscriptText, sealThresholdBytes } from './session-segments.ts'

const SAFE_ID = /^[A-Za-z0-9._-]+$/

export function assertSessionId(id) {
  if (!SAFE_ID.test(id) || id === '.' || id === '..') throw new Error(`会话 id 无效：${id}（只允许字母、数字、. _ -）`)
}

async function ensureWorkspaceFile(cwd) {
  const file = path.join(projectStateDir(cwd), 'workspace.json')
  try {
    await writeFile(
      file,
      JSON.stringify({ workspace: path.resolve(cwd), updatedAt: new Date().toISOString() }) + '\n',
      { encoding: 'utf8', flag: 'wx' },
    )
  } catch (error) {
    if (error.code !== 'EEXIST') return
  }
}

function sessionMeta(state, id) {
  return state?.sessions?.[id] ?? {}
}

// "停在第 turn 轮结束处"：第 turn+1 个 turn_start 之前的事件全部保留。
function cutAtTurn(events, turn) {
  let seen = 0
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event?.type !== 'ledger' || event.event !== 'turn_start') continue
    seen += 1
    if (seen > turn) return events.slice(0, index)
  }
  return events
}

async function summariesInDir(dir, { limit = 30, state = null, includeArchived = false }: any = {}) {
  let names
  try {
    names = (await readdir(dir)).filter(name => name.endsWith('.jsonl'))
  } catch {
    return []
  }

  const files = await Promise.all(
    names.map(async name => {
      const file = path.join(dir, name)
      try {
        const info = await stat(file)
        return { id: name.slice(0, -'.jsonl'.length), file, updatedAt: info.mtime }
      } catch {
        return null
      }
    }),
  )

  const picked = files
    .filter(Boolean)
    .filter(item => includeArchived || sessionMeta(state, item.id).archived !== true)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(1, limit))

  return Promise.all(
    picked.map(async item => {
      const meta = sessionMeta(state, item.id)
      try {
        const summary = summarizeEvents(await readTranscriptText(item.file))
        return {
          ...item,
          ...summary,
          title: meta.title || summary.title || '',
          archived: meta.archived === true,
        }
      } catch {
        return { ...item, messages: 0, title: meta.title || '', archived: meta.archived === true }
      }
    }),
  )
}

export class Session {
  declare id: any
  declare cwd: any
  declare sealBytes: any
  declare dir: any
  declare file: any
  declare walFile: any
  declare artifactsDir: any
  declare ready: any
  declare enqueue: any

  constructor(cwd, { id, sealBytes }: any = {}) {
    if (id !== undefined) assertSessionId(String(id))
    this.cwd = cwd
    this.id = id ?? `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
    this.sealBytes = sealThresholdBytes(sealBytes)
    this.dir = sessionsDir(cwd)
    this.file = path.join(this.dir, `${this.id}.jsonl`)
    this.walFile = sessionWalFile(this.file)
    this.artifactsDir = sessionArtifactsDir(cwd, this.id)
    this.ready = ensurePrivateDir(this.dir).then(() => ensureWorkspaceFile(this.cwd))
    this.enqueue = createWriteQueue(() => this.ready)
  }

  append(event) {
    return this.enqueue(async () => {
      await appendSessionEvent(this.file, event)
      await maybeSealSession(this.file, { maxBytes: this.sealBytes }).catch(() => {
        // 封存失败不丢已写入事件：活跃文件仍完整，下次追加或读取会重试恢复。
      })
    })
  }

  appendMessage(message) {
    return this.enqueue(async () => {
      await appendSessionEvent(this.file, { type: 'message', message })
      await commitSessionWal(this.walFile, message)
      await maybeSealSession(this.file, { maxBytes: this.sealBytes }).catch(() => {
        // 同上：封存是存储治理旁路，失败不影响本轮消息已持久化。
      })
    })
  }

  appendCheckpoint(event) {
    return this.enqueue(() => appendSessionWal(this.walFile, event))
  }

  static async load(cwd, id) {
    const file = path.join(sessionsDir(cwd), `${id}.jsonl`)
    const raw = await readTranscriptText(file)
    let droppedLines = 0
    const events = raw
      .split('\n')
      .filter(Boolean)
      .map(line => {
        try {
          return JSON.parse(line)
        } catch {
          // 无法解析的行计入 droppedLines 并跳过，交由调用方决定是否需要告警。
          droppedLines += 1
          return null
        }
      })
      .filter(Boolean)
    const session = new Session(cwd, { id })
    session.file = file
    // 版本先判后读：未来版本必须当场拒绝，不能按旧含义解释新文件。
    const migrated = migrateSession(events, { id, file })
    const wal = migrateSession(await readSessionWal(session.walFile), { id, file: session.walFile })
    return { session, events: migrated.events, walEvents: wal.events, format: migrated.from, droppedLines }
  }

  // 会话分叉：从某一段历史另起一个会话，原会话一个字节都不动。
  // turn 按账本里的 turn_start 计数，不按消息下标——压缩会改下标，事件流不会。
  static async fork(cwd, id, { turn = null } = {}) {
    assertSessionId(String(id))
    const cut = turn === null || turn === undefined ? null : Number(turn)
    if (cut !== null && (!Number.isInteger(cut) || cut < 1)) {
      throw new Error(`--turn 需要正整数，收到 "${turn}"`)
    }
    const { events, walEvents = [] } = await Session.load(cwd, id)
    const kept = cut === null ? events : cutAtTurn(events, cut)
    const next = new Session(cwd)
    await next.ready
    const body = kept.map(event => JSON.stringify(event)).join('\n')
    await writeFileAtomic(next.file, kept.length ? `${body}\n` : '')
    // 分叉常发生在崩溃复盘时：WAL 里已完成工具的真实结果必须跟着新会话走，否则会被误判成“未开始、可重试”。
    const walCount = await writeForkedWal(next.walFile, walEvents, cut)
    return { id: next.id, events: kept.length, total: events.length, turn: cut, walEvents: walCount }
  }

  // 就地回滚：保留前 turn 轮，其余事件截断。原文件整份备份，回滚本身也作为一条 rewind 事件留在新时间线上。
  // 与 fork 的分工：fork 另起一条线、原会话一个字节不动；rewind 是"退回到第 n 轮重来"，id 不变。
  static async rewind(cwd, id, { turn = null } = {}) {
    assertSessionId(String(id))
    const cut = turn === null || turn === undefined ? null : Number(turn)
    if (cut === null || !Number.isInteger(cut) || cut < 1) {
      throw new Error(`--turn 需要正整数（保留前 n 轮），收到 "${turn}"`)
    }
    const { events } = await Session.load(cwd, id)
    const kept = cutAtTurn(events, cut)
    if (kept.length >= events.length) {
      throw new Error(`第 ${cut} 轮之后没有可回滚的内容（会话共 ${events.length} 条事件）`)
    }
    const dir = sessionsDir(cwd)
    const backupDir = path.join(dir, 'rewinds')
    await mkdir(backupDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    // 备份放进 rewinds/ 子目录：直接放 sessions/ 里会被会话列表当成一个新会话（id 里允许点号）。
    const backup = path.join(backupDir, `${id}.${stamp}.jsonl`)
    await writeFileAtomic(backup, `${events.map(event => JSON.stringify(event)).join('\n')}\n`)
    const audit = {
      ts: new Date().toISOString(),
      type: 'rewind',
      turn: cut,
      kept: kept.length,
      removed: events.length - kept.length,
      backup: `rewinds/${path.basename(backup)}`,
    }
    const next = [...kept, stampSessionEvent(audit)]
    const targetFile = path.join(dir, `${id}.jsonl`)
    await writeFileAtomic(targetFile, `${next.map(event => JSON.stringify(event)).join('\n')}\n`)
    // 回滚把完整保留事件重写到活跃文件；旧封存段/旁车索引必须一起清掉，否则再次加载会把旧段与全文重复拼接。
    await rm(path.join(dir, `${id}.segments`), { recursive: true, force: true }).catch(() => {})
    await rm(path.join(dir, `${id}.recall-idx`), { force: true }).catch(() => {})
    // 回滚后旧时间线可能残留已完成工具的 sidecar WAL；不清理会在下次恢复时把已截断轮次的结果又拼回去。
    await rm(sessionWalFile(targetFile), { force: true }).catch(() => {})
    return { id, turn: cut, kept: kept.length, removed: events.length - kept.length, backup }
  }

  static async producedFiles(cwd, id) {
    assertSessionId(String(id))
    try {
      const { events } = await Session.load(cwd, id)
      return await producedFromEvents(events, { cwd })
    } catch {
      return []
    }
  }

  // 恢复历史时把每轮产出按消息位置一起带出来：会话文件里的 produced 事件记的是
  // “这一轮改了哪些文件”，只给扁平列表的话，中间栏就再也画不出分轮的改动汇总。
  static async resumeWithProduced(cwd, id, { allowArchived = false } = {}) {
    assertSessionId(String(id))
    if (!allowArchived) {
      const state = await readState(projectStateDir(cwd))
      if (state.archived === true || state.sessions[id]?.archived === true) {
        throw new Error('会话已归档，不能继续交互；请先恢复该会话或工作区')
      }
    }
    const { events, walEvents = [] } = await Session.load(cwd, id)
    const startedToolUseIds = new Set()
    for (const event of events) {
      if (event?.type === 'tool_started' && event.id) startedToolUseIds.add(event.id)
    }
    const raw = []
    const turns = []
    let checkpoint = null
    let latestCompact = null
    for (const event of events) {
      if (event?.type === 'compact') latestCompact = event
    }
    // 回答末尾那一行的原料：账本里记的模型、每个 model_response 的生成耗时、费用与收尾时间。
    const metas = []
    let model = ''
    let modelMs = 0
    let advisorUsage = null
    let advisorCost = null
    let advisorMs = 0
    let advisorModel = ''
    let hasProducedEvent = false
    for (const event of events) {
      if (event.type === 'ledger') {
        if (event.event === 'turn_start') {
          model = event.model ?? ''
          modelMs = 0
          advisorUsage = null
          advisorCost = null
          advisorMs = 0
          advisorModel = ''
        } else if (event.event === 'advisor_response') {
          if (event.usage) advisorUsage = addUsage(advisorUsage, event.usage)
          if (event.cost) advisorCost = addCost(advisorCost, event.cost)
          advisorMs += Number(event.durationMs) || 0
          if (event.modelName) advisorModel = event.modelName
        } else if (event.event === 'model_response') {
          modelMs += Number(event.durationMs) || 0
        } else if (event.event === 'turn_end') {
          const mainUsage = event.mainUsage ?? null
          const mainCost = event.mainCost ?? event.cost ?? null
          const mainMs = event.mainMs ?? modelMs
          const advisor = {
            input: event.advisorUsage?.input ?? advisorUsage?.input ?? 0,
            output: event.advisorUsage?.output ?? advisorUsage?.output ?? 0,
            total: event.advisorUsage?.total ?? advisorUsage?.total ?? 0,
            cost: event.advisorCost ?? advisorCost,
            ms: event.advisorMs ?? advisorMs,
            model: advisorModel || null,
          }
          metas.push({
            // 用“这一轮最后一条消息”当锚点：压缩会改动下标，对象身份不会。
            anchor: raw[raw.length - 1] ?? null,
            meta: {
              ...buildTurnMeta({
                model,
                output: mainUsage?.output ?? event.usage?.output,
                ms: mainMs,
                cost: mainCost,
                at: event.ts ?? null,
              }),
              ...(advisor.total > 0 || advisor.cost || advisor.ms > 0 ? { advisor } : {}),
            },
          })
        }
        continue
      }
      if (event.type === 'message') raw.push(event.message)
      else if (event.type === 'compact') {
        // 只有最新的 compact 是权威快照：它坏了必须报错，不能悄悄退回更旧的消息和授权快照。
        // 更早的 compact 若损坏，本身不会成为恢复结果；后面的有效快照会覆盖它。
        const problem = compactCheckpointProblem(event)
        if (problem) {
          if (event !== latestCompact) continue
          throw new Error(
            `会话 ${id} 的最新 compact 检查点不可用：${problem}。` +
            '为避免回退到更旧的消息或 grant，已拒绝恢复；请用 --fork/--rewind 从更早轮次恢复。',
          )
        }
        if (event === latestCompact) {
          checkpoint = {
            window: event.window ?? null,
            prefillInputTotal: event.prefillInputTotal ?? null,
            model: event.model ?? null,
            tools: event.tools ?? null,
            grants: event.grants ?? null,
          }
        }
        raw.splice(0, raw.length, ...event.messages)
      } else if (event.type === 'produced' && Array.isArray(event.files)) {
        hasProducedEvent = true
        // 历史清单同样要过一遍：临时文件本来就不该出现，删掉的文件也不能凭空复活。
        const files = await pruneProducedFiles(event.files.filter(file => file?.path), { cwd })
        if (files.length) turns.push({ at: raw.length, files })
      }
    }
    if (!hasProducedEvent) {
      // 旧会话（升级前跑的定时任务、终端会话）没有 produced 事件：从账本里的 Write/Edit
      // 补救一份交付清单，锚在最后一条消息后面，和普通会话末尾的「产出文件」放同一处。
      const files = await producedFromEvents(events, { cwd })
      if (files.length) turns.push({ at: raw.length, files })
    }
    const messages = repairInterruptedToolUses(raw, {
      checkpoints: [...checkpointsFromEvents(events), ...checkpointsFromEvents(walEvents)],
      startedToolUseIds,
    })
    // 不改变数组的 JSON 形状：把 checkpoint 作为不可枚举属性挂在消息数组上，
    // 既能让 restoreMessages 恢复压缩基线，又不会把元数据混进聊天消息。
    if (checkpoint) Object.defineProperty(messages, 'checkpoint', { value: checkpoint, enumerable: false })
    // 修复会插入合成的工具结果，按对象身份把每轮产出对回新下标。
    const index = new Map(messages.map((message, i) => [message, i]))
    const produced = turns.map(turn => {
      for (let i = turn.at - 1; i >= 0; i--) {
        if (index.has(raw[i])) return { after: index.get(raw[i]), files: turn.files }
      }
      return { after: -1, files: turn.files }
    })
    const turnMeta = []
    for (const item of metas) {
      if (!item.anchor) continue
      const after = index.get(item.anchor)
      if (after !== undefined) turnMeta.push({ after, meta: item.meta })
    }
    return { messages, produced, turns: turnMeta, checkpoint }
  }

  static async resumeMessages(cwd, id, { allowArchived = false } = {}) {
    return (await Session.resumeWithProduced(cwd, id, { allowArchived })).messages
  }

  static async list(cwd) {
    const dir = sessionsDir(cwd)
    try {
      const files = await readdir(dir)
      return files.filter(f => f.endsWith('.jsonl')).sort().reverse()
    } catch {
      return []
    }
  }

  static async summaries(cwd, { limit = 20, includeArchived = false } = {}) {
    const projectDir = projectStateDir(cwd)
    const state = await readState(projectDir)
    return summariesInDir(sessionsDir(cwd), { limit, state, includeArchived })
  }

  static async summariesInProject(projectDir, { limit = 20, includeArchived = false, state = null } = {}) {
    const meta = state ?? (await readState(projectDir))
    return summariesInDir(path.join(projectDir, 'sessions'), { limit, state: meta, includeArchived })
  }

  static async summariesAll({ limit = 40, includeArchived = false } = {}) {
    const root = path.join(CONFIG_DIR, 'projects')
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      return []
    }
    const groups = await Promise.all(
      entries
        .filter(entry => entry.isDirectory())
        .map(async entry => {
          const projectDir = path.join(root, entry.name)
          const [workspace, state] = await Promise.all([readWorkspace(projectDir), readState(projectDir)])
          const items = await Session.summariesInProject(projectDir, { limit, state, includeArchived })
          return items.map(item => ({ ...item, workspace, projectDir }))
        }),
    )
    return groups
      .flat()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.max(1, limit))
  }

  static async findWorkspace(id, { currentCwd = null, current = null } = {}) {
    assertSessionId(String(id))
    const root = path.join(CONFIG_DIR, 'projects')
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      return null
    }
    const dirs = entries.filter(entry => entry.isDirectory()).map(entry => path.join(root, entry.name))
    const hits = []
    for (const projectDir of dirs) {
      const file = path.join(projectDir, 'sessions', `${id}.jsonl`)
      try {
        await stat(file)
      } catch {
        continue
      }
      hits.push({ projectDir, workspace: await readWorkspace(projectDir) })
    }
    if (hits.length === 0) return null
    const currentPath = current ?? (currentCwd ? projectStateDir(currentCwd) : null)
    const same = currentPath ? hits.find(hit => hit.projectDir === currentPath) : null
    return same ?? hits[0]
  }
}
