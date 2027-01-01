// Web 宿主 extensions 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { addMcpServer, installSkill, reviewSkillSource } from '../extension-add.ts'
import { loadSkillOutputForUser } from '../skills.ts'
import { applyMcpTrustChange } from '../mcp-trust-command.ts'
import { HttpError, readJson, sendJson } from '../http-utils.ts'
import { SkillReviewBlocked } from '../skill-review.ts'
import { pruneStages, removeStaged, stageSkillUpload } from '../skill-stage.ts'
import path from 'node:path'

export function createExtensionsRoutes(api) {
  const {
    EXTENSIONS_WAIT_MS, config, cwd, ready, runtime, state,
  } = api
  return [
    {
      method: 'GET',
      path: '/api/extensions',
      handler: async (req, res, url, method) => {
        if (!api.readyDone && !api.readyError) {
          await Promise.race([
            ready,
            new Promise(resolve => setTimeout(resolve, EXTENSIONS_WAIT_MS)),
          ]).catch(error => {
            if (!api.readyError) api.readyError = error instanceof Error ? error : new Error(String(error))
          })
        }
        const runtimeNow = api.activeRuntime
        const warming = !api.readyDone && !api.readyError
        if (!runtimeNow) {
          sendJson(res, 200, {
            ok: true,
            ready: false,
            warming,
            error: api.readyError ? api.readyError.message : null,
            skills: [],
            plugins: [],
            mcp: { servers: [], errors: [] },
          })
          return
        }
        const skills = runtimeNow.skills instanceof Map ? [...runtimeNow.skills.values()] : []
        const plugins = runtimeNow.plugins ?? []
        const clients = runtimeNow.mcp?.clients ?? []
        const failures = runtimeNow.mcp?.errors ?? []
        const registry = runtimeNow.extensions
        if (typeof registry?.listSkills === 'function') {
          const catalog = await registry.listSkills({ describe: true })
          const servers = registry.listMcp()
          sendJson(res, 200, {
            ok: true,
            ready: api.readyDone,
            warming,
            error: api.readyError ? api.readyError.message : null,
            skills: catalog.map(skill => ({
              name: skill.name,
              description: skill.description ?? '',
              enabled: skill.enabled,
              invocation: skill.invocation ?? 'both',
              userInvocable: skill.userInvocable !== false,
              modelInvocable: skill.modelInvocable !== false,
            })),
            plugins: plugins.map(plugin => ({
              name: plugin.name,
              version: plugin.version ?? '',
              description: plugin.description ?? '',
            })),
            mcp: {
              servers: servers.map(server => {
                const config = registry.mcpCatalog?.get?.(server.name)
                return {
                  name: server.name,
                  enabled: server.enabled,
                  tools: server.tools,
                  description: server.description ?? '',
                  trustReadOnlyHint: config?.trustReadOnlyHint === true || config?.builtin === true,
                  builtin: config?.builtin === true,
                }
              }),
              errors: failures.map(item => ({
                name: item.name,
                error: String(item.error?.message ?? item.error),
              })),
            },
          })
          return
        }
        sendJson(res, 200, {
          ok: true,
          ready: api.readyDone,
          warming,
          error: api.readyError ? api.readyError.message : null,
          skills: skills.map(skill => ({
            name: skill.name,
            description: skill.description ?? '',
            enabled: true,
            invocation: skill.invocation ?? 'both',
            userInvocable: skill.userInvocable !== false,
            modelInvocable: skill.modelInvocable !== false,
          })),
          plugins: plugins.map(plugin => ({
            name: plugin.name,
            version: plugin.version ?? '',
            description: plugin.description ?? '',
          })),
          mcp: {
            servers: clients.map(client => ({
              name: client.name,
              enabled: true,
              tools: (client.tools ?? []).map(tool => tool.name),
            })),
            errors: failures.map(item => ({
              name: item.name,
              error: String(item.error?.message ?? item.error),
            })),
          },
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/extensions',
      handler: async (req, res, url, method) => {
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        if (typeof registry?.enableSkill !== 'function') {
          throw new HttpError(400, 'extensions are not available in this runtime')
        }
        const body = await readJson(req)
        const type = String(body.type ?? '')
        const name = String(body.name ?? '').trim()
        const enabled = body.enabled !== false
        const selected = body.selected === true
        if (type !== 'skill' && type !== 'mcp') throw new HttpError(400, 'type must be skill or mcp')
        if (!name) throw new HttpError(400, 'name is required')
        try {
          if (type === 'skill') {
            // enableSkill 默认 source:'user'：Web 端点击/斜杠命令都是用户显式操作，model-only 技能会被拒绝。
            if (enabled) await registry.enableSkill(name, { selected })
            else registry.disableSkill(name)
          } else if (enabled) {
            await registry.enableMcp(name, { selected })
          } else {
            await registry.disableMcp(name)
          }
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, type, name, enabled })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/extensions/skill/review',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        try {
          sendJson(res, 200, { ok: true, ...(await reviewSkillSource(body.source, { cwd: state.cwd })) })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      },
    },
    {
      method: 'POST',
      path: '/api/extensions/skill/upload',
      handler: async (req, res, url, method) => {
        const body = await readJson(req, 24 * 1024 * 1024)
        let staged
        try {
          staged = await stageSkillUpload(body)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        await pruneStages().catch(() => {})
        sendJson(res, 200, { ok: true, ...staged })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/extensions/mcp/prompt',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        if (!registry?.enabledMcp) throw new HttpError(400, 'MCP is not available in this runtime')
        const { runMcpPromptCommand } = await import('../mcp-prompt-command.ts')
        const lines: string[] = []
        // 不传 choose/insertInput：这里只做目录浏览与草稿预览，绝不自动写入或发送；插入由浏览器端用户确认后完成。
        const result = await runMcpPromptCommand(registry, String(body.arg ?? ''), { output: line => lines.push(String(line)) })
        sendJson(res, 200, { ok: true, result, output: lines.join('\n') })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/extensions/skill/load',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        if (!name) throw new HttpError(400, 'name is required')
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        const skillsMap = turnRuntime?.skills instanceof Map && turnRuntime.skills.size > 0
          ? turnRuntime.skills
          : registry?.skills instanceof Map ? registry.skills : new Map()
        try {
          const prompt = await loadSkillOutputForUser(skillsMap, name)
          sendJson(res, 200, { ok: true, name, prompt })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      },
    },
    {
      method: 'POST',
      path: '/api/extensions/skill',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        if (typeof registry?.rescan !== 'function' || typeof registry.enableSkill !== 'function') {
          throw new HttpError(400, 'extensions are not available in this runtime')
        }
        let result
        try {
          result = await installSkill(body.source, {
            cwd: state.cwd,
            target: body.target === 'project' ? 'project' : 'user',
            overwrite: body.overwrite === true,
            skipReview: body.review === false,
            frozen: body.frozen === true,
          })
        } catch (error) {
          if (error instanceof SkillReviewBlocked) {
            // 拦下时保留暂存目录：勾掉安全审查再点一次就能装，不必重新拖入。
            sendJson(res, 422, { ok: false, type: 'skill', error: error.message, review: error.review })
            return
          }
          await removeStaged(body.source)
          throw new HttpError(400, error.message)
        }
        await removeStaged(body.source)
        await registry.rescan({ cwd: state.cwd })
        let enabled = true
        let warning = result.warning ?? ''
        try {
          const skill = await registry.enableSkill(result.name, { source: 'user' })
          result.name = skill?.name || result.name
        } catch (error) {
          // 装是装上了，只是没能开启：列表里仍然能看到，原因照实回给用户。
          enabled = false
          warning = [warning, error.message].filter(Boolean).join('；')
        }
        sendJson(res, 200, { ok: true, type: 'skill', ...result, enabled, warning })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/extensions/mcp',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        if (!(registry?.mcpCatalog instanceof Map)) {
          throw new HttpError(400, 'extensions are not available in this runtime')
        }
        let added
        try {
          added = await addMcpServer({
            name: body.name,
            config: body,
            overwrite: body.overwrite === true,
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        registry.mcpCatalog.set(added.name, added.config)
        registry.version++
        sendJson(res, 200, {
          ok: true,
          type: 'mcp',
          name: added.name,
          file: added.file,
          enabled: false,
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/extensions/mcp/trust',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        if (!name) throw new HttpError(400, 'name is required')
        if (typeof body.trustReadOnlyHint !== 'boolean') {
          throw new HttpError(400, 'trustReadOnlyHint must be a boolean (true or false)')
        }
        const turnRuntime = await ready
        const registry = turnRuntime?.extensions
        if (!(registry?.mcpCatalog instanceof Map)) {
          throw new HttpError(400, 'extensions are not available in this runtime')
        }
        let result
        try {
          result = await applyMcpTrustChange({
            name,
            trustReadOnlyHint: body.trustReadOnlyHint,
            registry,
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          type: 'mcp',
          name: result.name,
          trustReadOnlyHint: result.trusted,
          reason: result.reason,
        })
        return
      },
    },
  ]
}
