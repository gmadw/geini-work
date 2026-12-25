// Web 多工作区运行看板路由：全部挂在 /api/ 下，复用统一的 loopback/token 鉴权与 Host 模式闸门。

import { HttpError, readJson, sendJson } from '../http-utils.ts'

export function createAssistantRunsRoutes(api) {
  const { runBridge, validSessionId } = api

  function targetSessionId(value) {
    const id = String(value ?? '').trim()
    if (id && !validSessionId(id)) throw new HttpError(400, `会话 id「${id}」不合法`)
    return id
  }

  async function runAction(body) {
    const sessionId = targetSessionId(body?.sessionId)
    const runId = String(body?.runId ?? '').trim()
    if (!runId) throw new HttpError(400, '操作需要 runId（运行 id）')
    const action = String(body?.action ?? '').trim()
    const taskId = String(body?.taskId ?? '').trim()
    try {
      const board = await runBridge.boardFor(sessionId)
      if (action === 'cancel') {
        const result = await board.cancel(runId)
        if (!result.ok) throw new HttpError(400, result.error)
        return { ok: true, runId, board: board.snapshot() }
      }
      if (action === 'retry') {
        const run = await board.retryRun(runId, { taskId })
        return { ok: true, runId: run.id, sourceRunId: runId, board: board.snapshot() }
      }
      if (action === 'continue') {
        const run = await board.continueRun(runId, { taskId, note: String(body?.note ?? '').slice(0, 4000) })
        return { ok: true, runId: run.id, sourceRunId: runId, board: board.snapshot() }
      }
      if (action === 'merge') {
        const result = await board.mergeRun(runId, { taskId, cleanup: body?.cleanup !== false })
        return { ok: result.ok, runId, mergeSummary: result.mergeSummary, message: result.message, board: board.snapshot() }
      }
      throw new HttpError(400, `不支持的看板操作 "${action}"：可选 cancel / retry / continue / merge`)
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, error.message ?? String(error))
    }
  }

  return [
    {
      method: 'GET',
      path: '/api/assistant/runs',
      handler: async (req, res, url) => {
        const sessionId = targetSessionId(url.searchParams.get('sessionId'))
        sendJson(res, 200, await runBridge.snapshot(sessionId))
      },
    },
    {
      method: 'GET',
      path: '/api/assistant/runs/events',
      handler: async (req, res, url) => {
        targetSessionId(url.searchParams.get('sessionId'))
        await runBridge.handleEvents(req, res, url)
      },
    },
    {
      method: 'POST',
      path: '/api/assistant/runs',
      handler: async (req, res) => {
        sendJson(res, 200, await runAction(await readJson(req)))
      },
    },
  ]
}
