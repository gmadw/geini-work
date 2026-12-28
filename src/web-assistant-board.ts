// Web 宿主与 RunBoard 的桥：权限确认挂进 state.pending 以复用 /api/permission（含 token 校验层），
// SSE 推送看板快照与完成通知；HTTP 重试/续做在没有进行中的回合时按需构造一次不发言的助理上下文。

import { Agent } from './agent.ts'
import { enterAssistant } from './assistant.ts'
import { loadAssistantRegistry } from './assistant-config.ts'
import { boardForSession, closeAllRunBoards } from './assistant-run-hub.ts'
import { WEB_EVENTS } from '../core/protocol.ts'
import { HttpError } from './http-utils.ts'
import { Session } from './session.ts'
import { assertModeForHost } from '../core/permissions.ts'
import { isUnassignedWorkspace } from './unassigned-workspace.ts'

function checkSessionId(value) {
  const id = String(value ?? '').trim()
  if (id && (!/^[A-Za-z0-9._-]+$/.test(id) || id === '.' || id === '..')) {
    throw new HttpError(400, 'sessionId 格式不合法')
  }
  return id
}

export function createWebRunBridge({ state, getConfig, getRuntime, isClosing, sendStream }) {
  const permissionCleanups = new Map()
  const sseClients = new Set<any>()
  let registryCache = null
  let idleContext = null

  async function registryFor(unassigned = state.unassigned === true || isUnassignedWorkspace(state.cwd)) {
    if (registryCache && registryCache.unassigned === unassigned && Date.now() - registryCache.at < 5000) return registryCache.promise
    const promise = loadAssistantRegistry({ cwd: state.cwd, includeCwd: !unassigned }).catch(() => ({ projects: [], agents: [] }))
    registryCache = { at: Date.now(), unassigned, promise }
    return promise
  }

  function cleanupPermission(id) {
    permissionCleanups.get(id)?.()
  }

  const host = {
    boards: new Set<any>(),
    interactiveHost: state.interactiveHost !== false,
    requestPermission(meta) {
      if (meta.signal?.aborted) return true
      const { id, signal, settle, runId } = meta
      const entry = {
        taskId: runId,
        kind: 'permission',
        boardRun: true,
        resolve: answer => {
          cleanupPermission(id)
          settle(answer)
        },
      }
      const onAbort = () => {
        cleanupPermission(id)
        settle('n')
      }
      permissionCleanups.set(id, () => {
        permissionCleanups.delete(id)
        signal?.removeEventListener('abort', onAbort)
        if (state.pending.get(id) === entry) state.pending.delete(id)
      })
      state.pending.set(id, entry)
      signal?.addEventListener('abort', onAbort, { once: true })
      return true
    },
    permissionSettled(id) {
      cleanupPermission(id)
    },
    async ensureState(boardSessionId = '') {
      if (isClosing()) throw new Error('服务正在关闭，无法启动新的重试或续做')
      const sessionId = boardSessionId || state.session.id
      if (idleContext?.sessionId === sessionId) return idleContext.state
      const runtime = await getRuntime()
      const unattended = !state.interactiveHost
      // 与 web-server 启动及 /api/mode 同一口径：非 loopback 无授权，高权限模式在这里再次拒绝。
      assertModeForHost(state.mode, { interactive: !unattended, host: unattended ? 'geini web（非 loopback）' : 'geini web', allow: [] })
      const agent = new Agent({
        config: getConfig(),
        cwd: state.cwd,
        session: sessionId === state.session.id ? state.session : new Session(state.cwd, { id: sessionId }),
        runtime,
        mode: state.mode,
        unattended,
        allowedTools: null,
        output: () => {},
        rawOutput: () => {},
        ask: async () => 'n',
      })
      await agent.init()
      const unassigned = state.unassigned === true || isUnassignedWorkspace(state.cwd)
      const context = await enterAssistant(agent, { global: unassigned, runHost: host })
      idleContext = { sessionId: agent.session?.id ?? sessionId, agent, state: context }
      return context
    },
  }

  async function boardFor(sessionId = '') {
    const requested = checkSessionId(sessionId) || state.session.id
    const board = boardForSession(state.cwd, requested)
    if (!board) throw new HttpError(400, '缺少会话 id，无法定位运行看板')
    host.boards.add(board)
    await board.attach({ host })
    await board.ready
    const registry = await registryFor()
    if (!board.registry?.projects?.length || board.registry.projects !== registry.projects) {
      board.attach({ registry })
    }
    return board
  }

  async function snapshot(sessionId = '') {
    const board = await boardFor(sessionId)
    return { ok: true, assistantOn: state.assistant === true, board: board.snapshot() }
  }

  async function handleEvents(req, res, url) {
    const board: any = await boardFor(url.searchParams.get('sessionId') ?? '')
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders?.()

    let live = false
    const buffered = []
    const writePayload = payload => {
      if (res.writableEnded || res.destroyed) return
      // notice 帧由 emitNow 合并了 board 快照：两帧都要发，否则后台完成只弹通知、看板卡片停在运行中。
      if (payload.board) sendStream(res, WEB_EVENTS.BOARD, payload.board)
      if (payload.type === 'notice' && payload.notice) sendStream(res, WEB_EVENTS.BOARD_NOTICE, payload.notice)
    }
    const unsubscribe = board.subscribe(payload => {
      if (live) writePayload(payload)
      else buffered.push(payload)
    })
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n')
    }, 15000)
    heartbeat.unref?.()

    let closed = false
    const client: any = {
      close: () => {
        if (closed) return
        closed = true
        clearInterval(heartbeat)
        unsubscribe()
        sseClients.delete(client)
        if (!res.writableEnded) res.end()
      },
    }
    sseClients.add(client)
    res.once('close', () => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      unsubscribe()
      sseClients.delete(client)
    })

    sendStream(res, WEB_EVENTS.BOARD, board.snapshot())
    live = true
    for (const payload of buffered.splice(0)) writePayload(payload)
  }

  return {
    host,
    boardFor,
    snapshot,
    handleEvents,
    closeStreams() {
      for (const client of [...sseClients]) client.close()
    },
    async closeBoards() {
      const boards = [...host.boards]
      host.boards.clear()
      // closeAllRunBoards 覆盖全部注册表看板并关闭 worker 运行时池（含各项目 MCP 子进程），其余 board.dispose 幂等。
      await closeAllRunBoards()
      await Promise.allSettled(boards.map(board => board.dispose()))
    },
  }
}
