// Web 宿主 models 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { modelLabel, normalizeModelEntry, redactEntry, thinkingLevel } from '../../core/model-registry.ts'
import { listModelDetails } from '../../core/model-probe.ts'
import { PROVIDERS } from '../config.ts'
import { HttpError, readJson, sendJson } from '../http-utils.ts'
import { loadModelRegistry, removeModelEntry, upsertModelEntry } from '../model-registry.ts'
import { setWorkspaceModel } from '../workspace-model.ts'
import path from 'node:path'

export function createModelsRoutes(api) {
  const {
    activateEntry, activeEntryFrom, cwd, modelPricing, registrySnapshot, state,
  } = api
  return [
    {
      method: 'GET',
      path: '/api/model-registry',
      handler: async (req, res, url, method) => {
        let snapshot
        try {
          snapshot = await registrySnapshot()
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          file: snapshot.file,
          exists: snapshot.exists,
          models: snapshot.models.map(redactEntry),
          active: snapshot.active?.name ?? null,
          modelName: snapshot.name,
          thinking: thinkingLevel(api.liveConfig),
          // 当前配置不在登记表里时，左页要照样列出它，右页也能直接把它填进表单；密钥仍然只报告「有没有」。
          current: {
            provider: api.liveConfig.provider,
            baseUrl: api.liveConfig.baseUrl,
            model: api.liveConfig.model,
            apiKeySet: Boolean(api.liveConfig.apiKey),
            maxContextTokens: api.liveConfig.maxContextTokens,
            maxTokens: api.liveConfig.maxTokens,
            thinking: thinkingLevel(api.liveConfig),
            thinkingBudgetTokens: Number(api.liveConfig.thinkingBudgetTokens) > 0 ? api.liveConfig.thinkingBudgetTokens : null,
            pricing: modelPricing(api.liveConfig),
          },
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/model-registry',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        const loaded = await loadModelRegistry()
        const existing = loaded.models.find(entry => entry.name === name)
        let entry
        try {
          entry = normalizeModelEntry(name, {
            ...body,
            // 只有同 provider、同端点编辑才允许留空沿用；跨 provider 绝不能继承旧密钥。
            apiKey:
              typeof body.apiKey === 'string' && body.apiKey.trim()
                ? body.apiKey.trim()
                : (existing?.provider === String(body.provider ?? '').trim()
                    && existing.baseUrl === String(body.baseUrl ?? '').trim().replace(/\/+$/, '')
                    ? existing.apiKey
                    : ''),
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        if (!PROVIDERS.includes(entry.provider)) {
          throw new HttpError(400, `API 类型必须是以下值之一：${PROVIDERS.join(', ')}`)
        }
        let saved
        try {
          saved = await upsertModelEntry(entry)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        // 面板的「保存并应用」就是保存后立刻用上它；只想登记不切换时显式传 activate: false。
        const applied = body.activate === false ? null : await activateEntry(entry)
        sendJson(res, 200, {
          ok: true,
          file: saved.file,
          models: saved.models.map(redactEntry),
          active: applied ? entry.name : (activeEntryFrom(saved.models)?.name ?? null),
          modelName: applied ? entry.name : modelLabel(activeEntryFrom(saved.models), api.liveConfig.model),
          thinking: thinkingLevel(api.liveConfig),
          // 换模型可能连上下文长度一起换：状态栏的占比要跟着新上限重算。
          maxContextTokens: api.liveConfig.maxContextTokens,
          applied: applied?.applied ?? null,
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/model-registry/activate',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        if (!name) throw new HttpError(400, '要切换到哪个模型？请在 name 里写明')
        const loaded = await loadModelRegistry()
        const entry = loaded.models.find(item => item.name === name)
        if (!entry) throw new HttpError(404, `登记表里没有名为「${name}」的模型`)
        const { applied } = await activateEntry(entry)
        sendJson(res, 200, {
          ok: true,
          model: api.liveConfig.model,
          provider: api.liveConfig.provider,
          modelName: entry.name,
          thinking: thinkingLevel(api.liveConfig),
          maxContextTokens: api.liveConfig.maxContextTokens,
          applied,
        })
        return
      },
    },
    {
      method: 'DELETE',
      path: '/api/model-registry',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const name = String(body.name ?? '').trim()
        if (!name) throw new HttpError(400, '要删除哪个模型？请在 name 里写明')
        let removed
        try {
          removed = await removeModelEntry(name)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        // 删掉正在用的那条不会改当前配置：模型照旧可用，只是回到「未登记」状态。
        if (removed.removed === api.activeModelName) {
          api.activeModelName = null
          try {
            await setWorkspaceModel(state.cwd, '')
          } catch {
            // 工作区记忆清理失败不影响删除结果。
          }
        }
        const active = activeEntryFrom(removed.models)
        sendJson(res, 200, {
          ok: true,
          file: removed.file,
          removed: removed.removed,
          models: removed.models.map(redactEntry),
          active: active?.name ?? null,
          modelName: modelLabel(active, api.liveConfig.model),
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/models',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const provider = String(body.provider ?? api.liveConfig.provider).trim()
        if (!PROVIDERS.includes(provider)) {
          throw new HttpError(400, `API 类型必须是以下值之一：${PROVIDERS.join(', ')}`)
        }
        const baseUrl = String(body.baseUrl ?? api.liveConfig.baseUrl).trim()
        if (!baseUrl) throw new HttpError(400, '接口地址不能为空')
        const normalizedUrl = baseUrl.replace(/\/+$/, '')
        const requestedName = String(body.name ?? '').trim()
        const registry = await loadModelRegistry().catch(() => ({ models: [] }))
        const existing = registry.models.find(entry =>
          entry.name === requestedName && entry.provider === provider && entry.baseUrl === normalizedUrl,
        )
        const sameCurrent = provider === api.liveConfig.provider
          && normalizedUrl === String(api.liveConfig.baseUrl ?? '').trim().replace(/\/+$/, '')
        const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim()
          ? body.apiKey.trim()
          : (existing?.apiKey ?? (sameCurrent ? api.liveConfig.apiKey : ''))
        try {
          const details = await listModelDetails({ provider, baseUrl, apiKey })
          sendJson(res, 200, { ok: true, models: details.map(item => item.id), details })
        } catch (error) {
          // 探测失败是可预期的用户输入问题，交给面板就地显示，不抛 500。
          sendJson(res, 200, { ok: false, models: [], details: [], error: error.message })
        }
        return
      },
    },
  ]
}
