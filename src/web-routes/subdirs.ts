// Web 子目录管理路由：/api/subdirs 对「当前工作区」增删查子目录，不改 cwd、不重置会话。
import { HttpError, readJson, sendJson } from '../http-utils.ts'
import { applyWorkspaceSubDirs, sameLocalPath } from '../workspace-roots.ts'

export function createSubDirsRoutes(api) {
  const { assertDirectory, resolveUserPath, state } = api

  const payload = () => ({ ok: true, cwd: state.unassigned ? null : state.cwd, unassigned: state.unassigned === true, subDirs: state.subDirs ?? [] })

  return [
    {
      method: 'GET',
      path: '/api/subdirs',
      handler: async (req, res) => {
        sendJson(res, 200, payload())
      },
    },
    {
      method: 'POST',
      path: '/api/subdirs',
      handler: async (req, res) => {
        if (state.unassigned === true) throw new HttpError(400, '当前还没有指定项目：先选择目录再管理子目录')
        const body = await readJson(req)
        const rawList = Array.isArray(body.paths) ? body.paths : [body.path]
        const requested = []
        for (const raw of rawList) {
          const text = String(raw ?? '').trim()
          if (text) requested.push(resolveUserPath(state.cwd, text))
        }
        if (!requested.length) throw new HttpError(400, 'path is required')
        for (const dir of requested) {
          if (sameLocalPath(dir, state.cwd)) throw new HttpError(400, `子目录不能与主目录相同：${dir}`)
        }
        const merged = [...(state.subDirs ?? []), ...requested]
        const next = await applyWorkspaceSubDirs(state, state.cwd, {
          subDirs: merged,
          persist: true,
          assertDir: assertDirectory,
        })
        sendJson(res, 200, { ok: true, cwd: state.cwd, subDirs: next })
      },
    },
    {
      method: 'DELETE',
      path: '/api/subdirs',
      handler: async (req, res) => {
        if (state.unassigned === true) throw new HttpError(400, '当前还没有指定项目：先选择目录再管理子目录')
        const body = await readJson(req)
        const raw = String(body.path ?? '').trim()
        if (!raw) throw new HttpError(400, 'path is required')
        const target = resolveUserPath(state.cwd, raw)
        const next = (state.subDirs ?? []).filter(dir => !sameLocalPath(dir, target))
        const saved = await applyWorkspaceSubDirs(state, state.cwd, {
          subDirs: next,
          persist: true,
          assertDir: assertDirectory,
        })
        sendJson(res, 200, { ok: true, cwd: state.cwd, subDirs: saved })
      },
    },
  ]
}
