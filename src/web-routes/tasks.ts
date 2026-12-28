// Web 宿主 tasks 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { argumentChoices, commandList } from '../../core/commands.ts'
import { MODES } from '../../core/permissions.ts'
import { applyAwaiting } from '../../core/progress.ts'
import { WEB_EVENTS as E, normalizePermissionAnswer } from '../../core/protocol.ts'
import { normalizeQuestionAnswer } from '../../core/question.ts'
import { HttpError, readBody, readJson, sendJson } from '../http-utils.ts'
import { Session } from '../session.ts'
import { tightenAgentMode } from '../agent/mode-control.ts'
import { prepareWorkspaceState, publicCwd, unassignedWorkspaceDir } from '../unassigned-workspace.ts'
import path from 'node:path'

export function createTasksRoutes(api) {
  const {
    WEB_COMMANDS, anyRunning, cwd, emit, emitProgress, emitQueue, gateMode, handleChat,
    handleTaskEvents, queueSnapshot, resetExtensions, resolvePending, runningTask, runningTasks, runtime, state,
    taskSnapshot,
  } = api
  return [
    {
      method: 'GET',
      path: '/api/commands',
      handler: async (req, res, url, method) => {
        const choices = {
          mode: argumentChoices('mode', api.activeRuntime),
          worktree: argumentChoices('worktree', api.activeRuntime),
          skills: argumentChoices('skills', api.activeRuntime),
          mcp: api.activeRuntime ? argumentChoices('mcp', api.activeRuntime) ?? [] : null,
          read: argumentChoices('read'),
        }
        sendJson(res, 200, {
          ok: true,
          modes: MODES,
          choices,
          commands: commandList(api.activeRuntime).map(command => ({
            ...command,
            web: WEB_COMMANDS.has(command.name),
          })),
        })
        return
      },
    },
    {
      method: 'GET',
      path: '/api/ledger',
      handler: async (req, res, url, method) => {
        const { buildReport } = await import('../ledger.ts')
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
      },
    },
    {
      method: 'GET',
      path: '/api/task',
      handler: async (req, res, url, method) => {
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
      },
    },
    {
      method: 'GET',
      path: '/api/events',
      handler: async (req, res, url, method) => {
        await handleTaskEvents(req, res, url)
        return
      },
    },
    {
      method: 'POST',
      path: '/api/chat',
      handler: async (req, res, url, method) => {
        await handleChat(req, res, url)
        return
      },
    },
    {
      method: 'POST',
      path: '/api/queue',
      handler: async (req, res, url, method) => {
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
      },
    },
    {
      method: 'POST',
      path: '/api/permission',
      handler: async (req, res, url, method) => {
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
      },
    },
    {
      method: 'POST',
      path: '/api/question',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const askId = String(body.id ?? '')
        const entry = state.pending.get(askId)
        if (!entry) throw new HttpError(404, 'no pending question with that id')
        if (entry.kind !== 'question') throw new HttpError(400, '这个条目是权限确认，不是提问：请提交到 /api/permission')
        // 越界序号、空文本、未知 kind 都在内核里判定，四个宿主才会用同一套说法。
        const check: any = normalizeQuestionAnswer(body, entry.question)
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
      },
    },
    {
      method: 'POST',
      path: '/api/abort',
      handler: async (req, res, url, method) => {
        let target = String(url.searchParams.get('id') ?? '').trim()
        if (!target) {
          // 只有空体或 {} 才默认停当前会话：坏 JSON/标量/数组/超限 body 明确报错，不能“报错吞掉顺手杀任务”。
          const raw = String(await readBody(req))
          if (raw.trim()) {
            let body
            try {
              body = JSON.parse(raw)
            } catch {
              throw new HttpError(400, 'invalid JSON body')
            }
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'request body must be a JSON object')
            target = String(body.id ?? '').trim()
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
      },
    },
    {
      method: 'POST',
      path: '/api/mode',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const mode = String(body.mode ?? '')
        if (!MODES.includes(mode)) throw new HttpError(400, `mode must be one of: ${MODES.join(', ')}`)
        // 运行中切换同样要过闸门：否则远端浏览器可以在启动之后把权限面抬上去。
        const nextMode = gateMode(mode)
        state.mode = nextMode
        // 运行中收紧权限也要落到正在执行的任务与它的子代理，否则旧 Agent 会继续用切模式前的权限跑完本轮。
        for (const task of runningTasks()) {
          task.mode = nextMode
          tightenAgentMode(task.agent, nextMode)
        }
        sendJson(res, 200, { ok: true, mode: state.mode })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/clear',
      handler: async (req, res, url, method) => {
        // 运行中也可以新建会话：旧任务留在 state.tasks 里继续跑，新会话直接开一条新的。
        // 只有当前页的指向变了，任务本身与它的队列都不受影响。
        const body = await readJson(req)
        // 未指定项目的新会话用固定锚点落盘；显式传 false 时回到宿主启动目录，避免把配置目录当成工作区。
        const wantsUnassigned = typeof body.unassigned === 'boolean' ? body.unassigned : state.unassigned === true
        const target = wantsUnassigned ? unassignedWorkspaceDir() : (state.unassigned ? cwd : state.cwd)
        await prepareWorkspaceState(state, target)
        state.session = new Session(state.cwd)
        state.messages = []
        state.checkpoint = null
        state.files = new Map()
        state.advisor = false
        // 共享 runtime 正在被后台任务使用，不能在这时重置技能/MCP 开关。
        if (!anyRunning()) await resetExtensions(api.activeRuntime)
        sendJson(res, 200, {
          ok: true,
          cwd: publicCwd(state),
          unassigned: state.unassigned === true,
          assistant: state.assistant === true,
          sessionId: state.session.id,
          tasks: runningTasks().map(task => ({
            id: task.id,
            cwd: task.cwd,
            startedAt: task.startedAt,
            prompt: task.prompt.slice(0, 120),
          })),
        })
        return
      },
    },
  ]
}
