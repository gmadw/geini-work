// 会话级运行看板：同时承载前台与后台 Route 运行，脱离单回合 Agent/signal/ask 存活。
// Web 每回合新建 Agent 或恢复出新 Session 对象时，只要 cwd + session.id 不变就复用同一块看板。

import { boardSnapshot, isRunActive, normalizeStoredRun } from '../core/assistant/runs.ts'
import { loadRunRecords, saveRunRecord } from './assistant-run-store.ts'
import { prepareDispatch } from './assistant-dispatch.ts'
import { deriveContinueSpecs, deriveRetrySpecs, makeTaskStates } from './assistant-run-plans.ts'
import { executeRunDispatch } from './assistant-run-executor.ts'
import { enqueueBoardAsk } from './assistant-run-permission.ts'
import { launchSopOnBoard, startSopRunOnBoard } from './sop-board-launch.ts'

const MAX_KEPT_RUNS = 40
const rerunInflight = new WeakMap()

function makeRunId(board) {
  board.seq += 1
  return `run-${Date.now().toString(36)}-${board.seq.toString(36).padStart(2, '0')}-${Math.random().toString(36).slice(2, 6)}`
}

export class RunBoard {
  declare sessionId: any
  declare state: any
  declare pendingPermissions: any

  declare cwd: any
  declare runs: any
  declare seq: any
  declare agent: any
  declare host: any
  declare registry: any
  declare listeners: any
  declare closing: any
  declare cancelRequested: any
  declare disposed: any
  declare emitTimer: any
  declare ready: any
  declare persistTimers: any
  declare cleanups: any
  declare controllers: any
  declare promises: any
  declare askChains: any
  declare onDispose: any

  constructor({ cwd, sessionId }) {
    this.cwd = cwd
    this.sessionId = sessionId
    this.runs = []
    this.seq = 0
    this.agent = null
    this.state = null
    this.host = null
    this.registry = { projects: [], agents: [] }
    this.listeners = new Set()
    for (const field of ["controllers", "promises", "askChains", "pendingPermissions", "persistTimers", "cleanups"]) this[field] = new Map()
    this.closing = false
    this.cancelRequested = new Set()
    this.disposed = false
    this.emitTimer = null
    this.ready = loadRunRecords(cwd, { sessionId: this.sessionId })
      .then(runs => {
        this.runs = runs
        this.emitNow()
        return runs
      })
      .catch(() => {
        this.runs = []
        return this.runs
      })
  }

  attach({ agent = null, state = null, registry = null, host = undefined }: any = {}) {
    if (agent) this.agent = agent
    if (state) this.state = state
    if (registry) this.registry = registry
    if (host !== undefined) this.host = host
    this.host?.boards?.add?.(this)
    return this.ready
  }

  snapshot() {
    return boardSnapshot(this.runs, {
      sessionId: this.sessionId,
      projects: this.registry?.projects ?? [],
      pendingPermissions: [...this.pendingPermissions.values()].map(item => item.meta),
      limit: 30,
    })
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emitNow(extra = {}) {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer)
      this.emitTimer = null
    }
    const payload = { type: 'board', board: this.snapshot(), ...extra }
    for (const listener of this.listeners) {
      try { listener(payload) } catch { /* 单个订阅者异常不影响其它订阅者与任务本身 */ }
    }
  }

  scheduleEmit() {
    if (this.emitTimer || this.disposed) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      this.emitNow()
    }, 150)
    this.emitTimer.unref?.()
  }

  async persistNow(run) {
    const timer = this.persistTimers.get(run.id)
    if (timer) clearTimeout(timer)
    this.persistTimers.delete(run.id)
    if (!this.disposed) await saveRunRecord(this.cwd, run).catch(() => null)
  }

  persistLater(run) {
    if (this.persistTimers.has(run.id) || this.disposed) return
    const timer = setTimeout(() => {
      this.persistTimers.delete(run.id)
      if (!this.disposed) saveRunRecord(this.cwd, run).catch(() => null)
    }, 1200)
    timer.unref?.()
    this.persistTimers.set(run.id, timer)
  }

  findRun(runId) {
    const id = String(runId ?? '').trim()
    return this.runs.find(run => run.id === id) ?? null
  }

  async start(prepared, { state = this.state, ctx = null, background = true, action = 'route', sourceRunId = '', title = '', initialInherited = {}, initialHandoffs = {}, continuesMap = {} }: any = {}) {
    await this.ready
    if (this.disposed) throw new Error('运行看板已关闭，无法继续派发')
    if (!state) throw new Error('当前会话还没有可用的助理上下文：先进入助理模式或先发起一轮对话')
    this.attach({ agent: state.agent, state, registry: state.registry })
    if (background && action === 'route') {
      for (const task of prepared.tasks) {
        const target = prepared.targets.get(task.id)
        const duplicate = this.runs.filter(run => isRunActive(run.status))
          .flatMap(run => run.tasks.map(entry => ({ run, entry })))
          .find(({ entry }) => entry.projectPath === target.project.path && entry.spec.goal === task.goal && entry.status !== 'failed')
        if (duplicate) {
          throw new Error(`任务「${task.id}」与正在运行的 ${duplicate.run.id}/${duplicate.entry.id} 目标完全相同：请先取消原运行或修改 goal`)
        }
      }
    }
    const now = Date.now()
    const id = makeRunId(this)
    const run = normalizeStoredRun({
      id,
      sessionId: this.sessionId,
      title: title || prepared.tasks[0].goal.slice(0, 60) || `${prepared.tasks.length} 个任务`,
      background,
      action,
      sourceRunId,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      summary: `排队中（${prepared.tasks.length} 个任务）`,
      tasks: makeTaskStates(prepared, id, continuesMap),
    })
    const controller = new AbortController()
    const routerSignal = state.agent?.signal
    if (!background && routerSignal?.addEventListener) {
      const onAbort = () => controller.abort()
      if (routerSignal.aborted) controller.abort()
      else routerSignal.addEventListener("abort", onAbort, { once: true })
      this.cleanups.set(id, () => routerSignal.removeEventListener("abort", onAbort))
    }
    this.controllers.set(id, controller)
    this.runs.unshift(run)
    this.#prune()
    await this.persistNow(run)
    this.emitNow()

    const done = executeRunDispatch({
      run,
      prepared,
      state,
      ctx,
      controller,
      background,
      initialInherited,
      initialHandoffs,
      isClosing: () => this.closing,
      isCancelled: () => this.cancelRequested.has(run.id),
      enqueueAsk: (task, question) => {
        const entry = run.tasks.find(item => item.id === task.id) ?? task
        return enqueueBoardAsk(this, run, entry, controller.signal, state, question)
      },
      persistNow: target => this.persistNow(target),
      persistLater: target => this.persistLater(target),
      scheduleEmit: () => this.scheduleEmit(),
    }).then(result => {
      this.#settleRun(run, background)
      return result
    }, async error => {
      run.status = 'failed'
      run.error = error.message ?? String(error)
      run.summary = '运行异常终止'
      run.finishedAt = Date.now()
      run.updatedAt = run.finishedAt
      await this.persistNow(run)
      this.#settleRun(run, false)
      return { run, report: `${run.title}：${run.error}` }
    })
    this.promises.set(id, done)
    return { run, done }
  }

  // SOP 编译到统一 Run/RunBoard：创建 status=queued 的 Run 记录，阶段状态迁移由 executeSopRun 原子持久化。
  async startSop(prepared, { state = this.state, ctx = null, background = false, sop = null, title = '' }: any = {}) {
    return startSopRunOnBoard(this, prepared, {
      state, ctx, background, sop, title,
      settle: (run, bg) => this.#settleRun(run, bg),
    })
  }

  // 续做已有 SOP Run：沿用同一个 runId 与持久化记录，重新挂载 AbortController 并执行未完成阶段。
  async resumeSop(run, prepared, { state = this.state, ctx = null, background = false, sop = null }: any = {}) {
    await this.ready
    if (this.disposed) throw new Error('运行看板已关闭，无法续做')
    if (!state) throw new Error('当前会话还没有可用的助理上下文：先进入助理模式或先发起一轮对话')
    this.attach({ agent: state.agent, state, registry: state.registry })
    if (!this.runs.includes(run)) this.runs.unshift(run)
    return launchSopOnBoard(this, run, prepared, {
      state, ctx, background, sop,
      settle: (target, bg) => this.#settleRun(target, bg),
    })
  }

  pruneRuns() {
    this.#prune()
  }

  #settleRun(run, background) {
    this.controllers.delete(run.id)
    this.cancelRequested.delete(run.id)
    this.cleanups.get(run.id)?.()
    this.cleanups.delete(run.id)
    const notice = background ? { runId: run.id, status: run.status, title: run.title, summary: run.summary } : null
    this.emitNow(notice ? { type: 'notice', notice } : {})
    if (notice) {
      try {
        this.host?.onNotice?.(notice)
      } catch {
        // 宿主通知失败不影响已落盘的运行结果。
      }
    }
  }

  async cancel(runId) {
    await this.ready
    const run = this.findRun(runId)
    if (!run) return { ok: false, error: `找不到运行 "${runId}"` }
    if (!isRunActive(run.status)) return { ok: false, error: `运行 ${run.id} 已结束（${run.status}），不能重复取消` }
    this.cancelRequested.add(run.id)
    this.controllers.get(run.id)?.abort(new Error('cancelled'))
    for (const item of [...this.pendingPermissions.values()]) {
      if (item.meta.runId === run.id) item.settle('n')
    }
    const now = Date.now()
    for (const entry of run.tasks) {
      if (entry.status === 'queued' || entry.status === 'running' || entry.status === 'gate_pending') {
        entry.status = 'cancelled'
        entry.ok = false
        entry.error = '已取消'
        entry.awaitingPermission = false
        entry.finishedAt = now
        entry.updatedAt = now
      }
    }
    for (const ticket of run.sop?.approvals ?? []) {
      if (ticket.status === 'pending') {
        ticket.status = 'expired'
        ticket.decidedAt = now
        ticket.source = 'cancelled'
      }
    }
    run.status = 'cancelled'
    run.updatedAt = now
    run.summary = `${run.tasks.filter(item => item.ok).length}/${run.tasks.length} 个任务完成，运行已取消`
    await this.persistNow(run)
    this.emitNow()
    return { ok: true, run }
  }

  async #rerun(kind, runId, { taskId = '', note = '', state = null, supervise = undefined } = {}) {
    await this.ready
    // 并发重复 retry/continue 共享同一个在途 Promise：只发起一次新运行，幂等返回同一结果；发起完成后再请求仍可重试。
    const key = `${kind}:${runId}:${taskId}`
    let boardMap = rerunInflight.get(this)
    if (boardMap?.has(key)) return boardMap.get(key)
    const job = (async () => {
      const source = this.findRun(runId)
      if (!source) throw new Error(`找不到运行 "${runId}"`)
      if (isRunActive(source.status)) throw new Error(`运行 ${source.id} 仍在进行中：先取消再${kind === 'retry' ? '重试' : '续做'}，避免同一工作重复执行`)
      const targetState = state ?? this.state ?? await this.host?.ensureState?.(this.sessionId)
      if (!targetState) throw new Error('当前会话还没有可用的助理上下文：先发起一轮助理对话再操作')
      const derived = kind === 'retry' ? deriveRetrySpecs(source, taskId) : deriveContinueSpecs(source, { taskId, note })
      const prepared = await prepareDispatch(targetState, { tasks: derived.specs, supervise }, { checkRepeats: false })
      const { run } = await this.start(prepared, {
        state: targetState,
        background: true,
        action: kind,
        sourceRunId: source.id,
        title: `${kind === 'retry' ? '重试' : '续做'}：${source.title}`.slice(0, 100),
        initialInherited: derived.initialInherited,
        initialHandoffs: derived.initialHandoffs,
        continuesMap: derived.continuesMap,
      })
      return run
    })()
    if (!boardMap) {
      boardMap = new Map()
      rerunInflight.set(this, boardMap)
    }
    boardMap.set(key, job)
    try {
      return await job
    } finally {
      if (boardMap.get(key) === job) boardMap.delete(key)
    }
  }

  async retryRun(runId, options = {}) {
    return this.#rerun('retry', runId, options)
  }

  async continueRun(runId, options = {}) {
    return this.#rerun('continue', runId, options)
  }

  async mergeRun(runId, options = {}) {
    const { mergeRunWorktrees } = await import('./assistant-merge.ts')
    return mergeRunWorktrees(this, runId, options)
  }

  async waitFor(runId) {
    await this.ready
    await this.promises.get(runId)
    return this.findRun(runId)
  }

  #prune() {
    const extra = this.runs.filter(run => !isRunActive(run.status)).slice(MAX_KEPT_RUNS)
    if (!extra.length) return
    const drop = new Set(extra.map(run => run.id))
    this.runs = this.runs.filter(run => !drop.has(run.id))
    for (const id of drop) {
      this.promises.delete(id)
      this.askChains.delete(id)
    }
  }

  async dispose() {
    if (this.disposed || this.closing) return
    this.closing = true
    const now = Date.now()
    for (const run of this.runs) {
      if (!isRunActive(run.status)) continue
      this.cancelRequested.add(run.id)
      this.controllers.get(run.id)?.abort(new Error('board disposed'))
      const gated = run.status === 'gate_pending' || run.tasks.some(entry => entry.status === 'gate_pending')
      if (gated) {
        // 持久审批票据：宿主关闭不把等待中的闸门标成 interrupted，保留 gate_pending 与 pending 票据等 resume 重发。
        for (const entry of run.tasks) {
          if (entry.status !== 'running') continue
          entry.status = 'interrupted'
          entry.ok = false
          entry.error = '宿主关闭导致运行中断，未自动重放'
          entry.finishedAt = entry.finishedAt || now
          entry.updatedAt = now
        }
        run.status = 'gate_pending'
        run.updatedAt = now
        continue
      }
      for (const entry of run.tasks) {
        if (entry.status !== 'queued' && entry.status !== 'running') continue
        entry.status = 'interrupted'
        entry.ok = false
        entry.error = '宿主关闭导致运行中断，未自动重放'
        entry.awaitingPermission = false
        entry.finishedAt = entry.finishedAt || now
        entry.updatedAt = now
      }
      run.status = 'interrupted'
      run.error = '宿主关闭导致运行中断，未自动重放'
      run.summary = '运行中断，未自动重放'
      run.finishedAt = run.finishedAt || now
      run.updatedAt = now
    }
    for (const item of this.pendingPermissions.values()) item.settle('n')
    this.pendingPermissions.clear()
    for (const timer of this.persistTimers.values()) clearTimeout(timer)
    this.persistTimers.clear()
    if (this.emitTimer) clearTimeout(this.emitTimer)
    this.emitTimer = null
    // 先落 disposed 再写盘：关闭期间在飞任务的中止收尾不能再往磁盘写回半截状态覆盖中断快照。
    this.disposed = true
    await Promise.all(this.runs.map(run => saveRunRecord(this.cwd, run).catch(() => null)))
    // 给已中止的在跑任务一个收尾窗口：避免 dispose 返回后 worker 还在释放 runtime 或写会话文件。
    const inflight = [...this.promises.values()]
    if (inflight.length) await Promise.race([Promise.allSettled(inflight), new Promise(resolve => { setTimeout(resolve, 2000).unref?.() })])
    for (const cleanup of this.cleanups.values()) cleanup()
    this.cleanups.clear()
    this.controllers.clear()
    this.promises.clear()
    this.listeners.clear()
    this.onDispose?.()
  }
}
