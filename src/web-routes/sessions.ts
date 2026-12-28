// Web 宿主 sessions 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { progressSnapshot } from '../../core/progress.ts'
import { transcriptText } from '../../core/transcript.ts'
import { sessionsDir } from '../config.ts'
import { historySnapshot, sessionAction, workspaceAction } from '../history.ts'
import { HttpError, readJson, sendJson } from '../http-utils.ts'
import { normalizeKey } from '../produced-files.ts'
import { Session } from '../session.ts'
import { isUnassignedWorkspace, prepareWorkspaceState, publicCwd } from '../unassigned-workspace.ts'
import { taskSnapshotFrames } from '../web-task-stream.ts'
import path from 'node:path'

export function createSessionsRoutes(api) {
  const {
    anyRunning, assertDirectory, cwd, decorateHistory, queueSnapshot, rescanExtensions, resetExtensions, runningInside,
    runningTask, runtime, samePath, sessionSummaries, sessionTimeline, sessionTodos, state, validSessionId,
    withModelNames,
  } = api
  return [
    {
      method: 'GET',
      path: '/api/sessions',
      handler: async (req, res, url, method) => {
        const snapshot = decorateHistory(await historySnapshot({ cwd: state.cwd }))
        const scope = url.searchParams.get('scope') === 'current' ? 'current' : 'all'
        sendJson(res, 200, {
          ok: true,
          cwd: publicCwd(state),
          unassigned: state.unassigned === true,
          ...snapshot,
          sessions: scope === 'current'
            ? snapshot.sessions.filter(item => (state.unassigned ? item.unassigned === true : samePath(item.cwd, state.cwd)))
            : snapshot.sessions,
        })
        return
      },
    },
    {
      method: 'GET',
      path: '/api/session',
      handler: async (req, res, url, method) => {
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
        const unassigned = isUnassignedWorkspace(found.workspace)
        sendJson(res, 200, {
          ok: true,
          id,
          cwd: unassigned ? null : found.workspace ?? null,
          unassigned,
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
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/sessions\/(archive|unarchive|rename|delete)$/,
      handler: async (req, res, url, method, sessionActionRoute) => {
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
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/workspaces\/(archive|unarchive|pin|delete|new-task)$/,
      handler: async (req, res, url, method, workspaceActionRoute) => {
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
          await prepareWorkspaceState(state, target)
          state.session = new Session(target)
          state.messages = []
          state.checkpoint = null
          state.files = new Map()
          state.advisor = false
          if (!anyRunning()) {
            await rescanExtensions(api.activeRuntime, target)
            await resetExtensions(api.activeRuntime)
          }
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
          cwd: publicCwd(state),
          unassigned: state.unassigned === true,
          subDirs: state.subDirs ?? [],
          sessionId: state.session.id,
          sessionDir: state.session.dir,
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/resume',
      handler: async (req, res, url, method) => {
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
        if (found?.workspace && !isUnassignedWorkspace(target)) {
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
        const unassigned = isUnassignedWorkspace(target)
        await prepareWorkspaceState(state, target)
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
          await rescanExtensions(api.activeRuntime, target)
          await resetExtensions(api.activeRuntime)
        }
        sendJson(res, 200, {
          ok: true,
          sessionId: id,
          cwd: unassigned ? null : target,
          unassigned,
          subDirs: state.subDirs ?? [],
          previous: isUnassignedWorkspace(previous) ? null : previous,
          switched: !samePath(target, previous),
          running: live?.busy === true,
          prompt: live?.busy ? live.prompt : null,
          base: live?.busy ? live.base : null,
          frames: live?.busy ? taskSnapshotFrames(live) : null,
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
      },
    },
  ]
}
