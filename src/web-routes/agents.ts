// Web 宿主 agents 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { advisorIdentity } from '../../core/advisor.ts'
import { loadAcpRunners, normalizeRunner, removeAcpRunner, saveAcpRunners } from '../acp-runners.ts'
import { DEFAULT_RUNNER_TIMEOUT_MS } from '../acp-stdio-client.ts'
import { resolveAdvisorEntry } from '../advisor.ts'
import { saveConfig } from '../config.ts'
import { HttpError, readJson, sendJson } from '../http-utils.ts'
import { loadModelRegistry } from '../model-registry.ts'
import path from 'node:path'

export function createAgentsRoutes(api) {
  const {
    advisorPayload, anyRunning, assistantPayload, cwd, state,
  } = api
  return [
    {
      method: 'GET',
      path: '/api/acp',
      handler: async (req, res, url, method) => {
        let loaded
        try {
          loaded = await loadAcpRunners()
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          file: loaded.file,
          exists: loaded.exists,
          runners: loaded.runners,
          defaults: { timeoutMs: DEFAULT_RUNNER_TIMEOUT_MS },
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/acp',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        let runner
        try {
          runner = normalizeRunner(body.name, {
            command: body.command,
            args: Array.isArray(body.args) ? body.args.map(item => String(item)) : [],
            env: body.env && typeof body.env === 'object' && !Array.isArray(body.env) ? body.env : {},
            cwd: body.cwd ? String(body.cwd).trim() : undefined,
            // 空串表示「用默认超时」，不是 0。
            timeoutMs: body.timeoutMs === '' || body.timeoutMs === null ? undefined : body.timeoutMs,
            autoApprove: body.autoApprove === true,
            enabled: body.enabled === undefined ? true : Boolean(body.enabled),
            description: typeof body.description === 'string' ? body.description : '',
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        let saved
        try {
          // 同名即覆盖：面板的「编辑」走的就是这条路，不需要额外的 PATCH。
          const loaded = await loadAcpRunners()
          const next = loaded.runners.filter(item => item.name !== runner.name)
          next.push(runner)
          next.sort((a, b) => a.name.localeCompare(b.name))
          saved = await saveAcpRunners(next)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, file: saved.file, runners: saved.runners })
        return
      },
    },
    {
      method: 'DELETE',
      path: '/api/acp',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        if (!name) throw new HttpError(400, '要删除哪个 runner？请在 name 里写明')
        let removed
        try {
          removed = await removeAcpRunner(name)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, file: removed.file, removed: removed.removed, runners: removed.runners })
        return
      },
    },
    {
      method: 'GET',
      path: '/api/advisor',
      handler: async (req, res, url, method) => {
        sendJson(res, 200, { ok: true, ...(await advisorPayload({ includeModels: true })) })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/advisor',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const enabled = typeof body.on === 'boolean' ? body.on : state.advisor === true
        const model = body.model === undefined ? api.liveConfig.advisorModel : String(body.model ?? '').trim()
        try {
          let selected = null
          if (enabled || body.model !== undefined) {
            const registry = await loadModelRegistry()
            // 显式点选模型才允许重钉身份；单纯开启必须校验已保存身份。
            selected = resolveAdvisorEntry({ advisorModel: model, advisorModelKey: api.liveConfig.advisorModelKey }, registry.models, {
              checkIdentity: body.model === undefined,
            })
          }
          const patch: any = {}
          if (model !== api.liveConfig.advisorModel) patch.advisorModel = model
          if (selected) patch.advisorModelKey = advisorIdentity(selected)
          if (Object.keys(patch).length > 0) {
            const saved = await saveConfig(patch)
            api.liveConfig = { ...api.liveConfig, ...patch }
            if (Object.hasOwn(saved, 'advisorModelKey')) api.liveConfig.advisorModelKey = saved.advisorModelKey
          }
          state.advisor = enabled
          sendJson(res, 200, {
            ok: true,
            ...(await advisorPayload({ includeModels: true })),
            applied: anyRunning() ? 'next-turn' : 'now',
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      },
    },
    {
      method: 'GET',
      path: '/api/assistant',
      handler: async (req, res, url, method) => {
        sendJson(res, 200, { ok: true, ...(await assistantPayload()) })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/assistant',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        if (typeof body.autonomy === 'boolean') api.liveConfig.assistantAutonomy = body.autonomy
        // 只改全权代理时不碰助理开关；两个字段都没写才是切换助理模式。
        const nextAssistant = typeof body.on === 'boolean'
          ? body.on
          : typeof body.autonomy === 'boolean' ? state.assistant : !state.assistant
        // 未指定项目的会话没有普通 Agent 可用的工作区，不能关掉助理模式。
        if (state.unassigned === true && nextAssistant !== true) {
          throw new HttpError(400, '未指定项目的会话需要开启助理模式；先选择项目目录，或新建工作区会话')
        }
        state.assistant = nextAssistant
        sendJson(res, 200, { ok: true, ...(await assistantPayload()) })
        return
      },
    },
  ]
}
