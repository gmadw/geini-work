// Web 宿主 config 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { THINKING_LEVELS, defaultOutputTokens, isLocalBaseUrl, modelLabel, thinkingLevel } from '../../core/model-registry.ts'
import { getLanguage, parseLanguage, setLanguage } from '../../core/i18n.ts'
import { defaultCurrencyForLanguage } from '../../core/ledger.ts'
import { MODES } from '../../core/permissions.ts'
import { effectiveSandboxStatus, sandboxReport } from '../../core/sandbox.ts'
import { executionSummary } from '../../core/exec-backend.ts'
import { CONFIG_FILE, DEFAULTS, DEFAULT_BASE_URLS, PROVIDERS, REASONING_EFFORTS, THINKING_MODES, saveConfig, detectSystemLanguage } from '../config.ts'
import { resolveSandbox } from '../sandbox.ts'
import { resolveExecution } from '../execution.ts'
import { HttpError, readJson, sendJson } from '../http-utils.ts'
import { readGitBranch, emptyBranchInfo } from '../git-branch.ts'
import { ensureConfigModelRegistered, registerConfigModel } from '../model-registry.ts'
import { toolDefinitions } from '../tools.ts'
import { APP_NAME, APP_VERSION } from '../version.ts'
import { voiceStatus } from '../voice.ts'
import path from 'node:path'
import { publicCwd } from '../unassigned-workspace.ts'

export function createConfigRoutes(api) {
  const {
    advisorPayload, anyRunning, applyThinking, config, contextLimit, cwd, mergePricing, modelPricing,
    readTokenCount, ready, registrySnapshot, runningTasks, sessionTodos, state, usageMeter, viewTask,
  } = api
  setLanguage(api.liveConfig?.language ?? detectSystemLanguage())
  return [
    {
      method: 'GET',
      path: '/health',
      handler: async (req, res, url, method) => {
        sendJson(res, 200, { status: 'ok', busy: Boolean(viewTask()), sessionId: state.session.id })
        return
      },
    },
    {
      method: 'GET',
      path: '/api/version',
      handler: async (req, res, url, method) => {
        sendJson(res, 200, { ok: true, name: APP_NAME, version: APP_VERSION, node: process.version })
        return
      },
    },
    {
      method: 'GET',
      path: '/api/state',
      handler: async (req, res, url, method) => {
        // 登记表读坏了不能让整个工作台起不来：顶栏退回模型 ID，错误留给模型面板去说。
        let modelName = modelLabel(null, api.liveConfig.model)
        try {
          modelName = (await registrySnapshot()).name
        } catch {
          // 见上：这里只吞掉读取失败，不吞掉别的。
        }
        const usage = await usageMeter.sync(state.session.id, state.session.file)
        sendJson(res, 200, {
          ok: true,
          name: 'geini',
          app: { name: APP_NAME, version: APP_VERSION },
          cwd: publicCwd(state),
          unassigned: state.unassigned === true,
          subDirs: state.subDirs ?? [],
          // 工作区当前所在的 git 分支：顶栏在目录旁展示，非仓库或未指定项目时为 repo:false。
          branch: state.unassigned ? emptyBranchInfo() : await readGitBranch(state.cwd),
          model: api.liveConfig.model,
          modelName,
          thinking: thinkingLevel(api.liveConfig),
          provider: api.liveConfig.provider,
          mode: state.mode,
          // 沙箱状态跟着进程配置走：Windows 上 mode=require 且后端不可用时 refusal 非空，前端/脚本据此知道 Bash 会被拒。
          sandbox: sandboxReport(effectiveSandboxStatus(resolveSandbox(api.liveConfig.sandbox), resolveExecution(api.liveConfig.execution))),
          // Bash 执行后端（local / docker / ssh）：只暴露后端类型、可用性与镜像/目标，不含任何凭据。
          execution: executionSummary(resolveExecution(api.liveConfig.execution)),
          assistant: state.assistant,
          assistantAutonomy: api.liveConfig.assistantAutonomy === true,
          advisor: await advisorPayload().catch(() => ({
            enabled: state.advisor === true,
            modelName: api.liveConfig.advisorModel || '',
            model: '',
            provider: '',
            baseUrl: '',
            missing: Boolean(api.liveConfig.advisorModel),
          })),
          mock: api.liveConfig.mock === true,
          language: api.liveConfig.language ?? detectSystemLanguage(),
          languageExplicit: api.languageExplicit === true,
          busy: Boolean(viewTask()),
          tasks: runningTasks().map(task => ({
            id: task.id,
            cwd: task.cwd,
            startedAt: task.startedAt,
            prompt: task.prompt.slice(0, 120),
          })),
          ready: api.readyDone,
          starting: !api.readyDone && !api.readyError,
          runtimeError: api.readyError ? api.readyError.message : null,
          sessionId: state.session.id,
          // 空闲时右栏也要看得见“还剩什么没做”：清单落盘在会话旁边，不跟着某一轮消失。
          todos: await sessionTodos(state.session.file),
          // 状态栏：刷新页面也要看到这一轮已经花掉的词元，而不是从零开始。
          usage: { ...usage, maxContextTokens: contextLimit() },
          files: [...state.files.values()],
          modes: MODES,
          voice: voiceStatus(api.liveConfig),
          tools: toolDefinitions(api.activeRuntime?.registry).filter(tool => tool.name !== 'Advisor' || (state.advisor === true && state.assistant !== true)).map(tool => ({
            name: tool.name,
            description: tool.description,
            readOnly: tool.readOnly === true,
          })),
        })
        return
      },
    },
    {
      method: 'GET',
      path: '/api/config',
      handler: async (req, res, url, method) => {
        const snapshot = await registrySnapshot().catch(() => null)
        sendJson(res, 200, {
          ok: true,
          provider: api.liveConfig.provider,
          baseUrl: api.liveConfig.baseUrl,
          model: api.liveConfig.model,
          // 登记过就叫名字，没登记过就退到模型 ID 的末段；完整的 ID 仍在 model 里。
          modelName: snapshot?.name ?? modelLabel(null, api.liveConfig.model),
          // 面板与输入坞按钮都认档位，不各自从三件套里猜一遍。
          thinking: thinkingLevel(api.liveConfig),
          // 密钥只报告“有没有”，原文永远不出主机。
          apiKeySet: Boolean(api.liveConfig.apiKey),
          providers: PROVIDERS,
          baseUrls: DEFAULT_BASE_URLS,
          configFile: CONFIG_FILE,
          running: anyRunning(),
          // 长度与思考：面板要能回显当前值，也要知道「留空」落回哪个默认值。
          maxContextTokens: api.liveConfig.maxContextTokens,
          maxTokens: api.liveConfig.maxTokens,
          thinkingMode: api.liveConfig.thinkingMode,
          reasoningEffort: api.liveConfig.reasoningEffort,
          thinkingBudgetTokens: api.liveConfig.thinkingBudgetTokens,
          pricing: modelPricing(api.liveConfig),
          defaults: {
            maxContextTokens: DEFAULTS.maxContextTokens,
            maxTokens: DEFAULTS.maxTokens,
            thinkingMode: DEFAULTS.thinkingMode,
            // 默认计价币种随界面语言：中文人民币，英文美元；配置里显式写的币种优先。
            currency: api.liveConfig.currency ?? defaultCurrencyForLanguage(api.liveConfig.language ?? getLanguage()),
            configCurrency: api.liveConfig.currency ?? '',
          },
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/config',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const patch: any = {}
        if (body.provider !== undefined) {
          const provider = String(body.provider).trim()
          if (!PROVIDERS.includes(provider)) {
            throw new HttpError(400, `API 类型必须是以下值之一：${PROVIDERS.join(', ')}`)
          }
          patch.provider = provider
        }
        if (body.baseUrl !== undefined) patch.baseUrl = String(body.baseUrl).trim()
        if (body.model !== undefined) patch.model = String(body.model).trim()
        // 同 provider 留空表示“不改”；跨 provider 没给新密钥则明确清空，避免串用旧凭据。
        if (typeof body.apiKey === 'string' && body.apiKey.trim() !== '') patch.apiKey = body.apiKey.trim()
        else if (patch.provider && patch.provider !== api.liveConfig.provider) patch.apiKey = ''
        if (patch.provider && patch.baseUrl === undefined) patch.baseUrl = DEFAULT_BASE_URLS[patch.provider]
        // 长度：字段存在但为空 = 回到默认值，用户清空输入就是在说「按默认来」。
        if (body.maxContextTokens !== undefined) {
          patch.maxContextTokens =
            readTokenCount(body.maxContextTokens, '上下文长度') ?? DEFAULTS.maxContextTokens
        }
        if (body.maxTokens !== undefined) {
          const context = patch.maxContextTokens ?? api.liveConfig.maxContextTokens ?? DEFAULTS.maxContextTokens
          const local = isLocalBaseUrl(patch.baseUrl ?? api.liveConfig.baseUrl)
          patch.maxTokens = readTokenCount(body.maxTokens, '输出长度') ?? (local ? defaultOutputTokens(context) : DEFAULTS.maxTokens)
        }
        // 思考强度：三件套由面板按档位一起写，服务端只校验取值。
        if (body.thinkingMode !== undefined) {
          const mode = String(body.thinkingMode).trim()
          if (!THINKING_MODES.includes(mode)) {
            throw new HttpError(400, `思考模式必须是以下值之一：${THINKING_MODES.join(', ')}`)
          }
          patch.thinkingMode = mode
        }
        if (body.reasoningEffort !== undefined) {
          const effort = String(body.reasoningEffort).trim()
          if (!REASONING_EFFORTS.includes(effort)) {
            throw new HttpError(400, `思考强度必须是以下值之一：${REASONING_EFFORTS.join(', ')}`)
          }
          patch.reasoningEffort = effort
        }
        if (body.thinkingBudgetTokens !== undefined) {
          const raw = body.thinkingBudgetTokens
          const budget = raw === '' || raw === null ? 0 : Number(raw)
          if (!Number.isInteger(budget) || budget < 0) {
            throw new HttpError(400, '思考预算必须是非负整数（0 表示不指定固定预算）')
          }
          patch.thinkingBudgetTokens = budget
        }
        // 单价跟着模型走：面板只提交当前模型的这一条，其余模型与 default 兜底行原样保留。
        if (body.pricing !== undefined) {
          const target = String(patch.model ?? api.liveConfig.model).trim()
          patch.pricing = mergePricing(body.pricing, api.liveConfig, target)
        }
        if (Object.keys(patch).length === 0) throw new HttpError(400, '没有要保存的配置')
        const identityChanged = ['provider', 'baseUrl', 'model', 'apiKey'].some(key => patch[key] !== undefined)
        let saved
        try {
          if (identityChanged && !api.liveConfig.mock) await ensureConfigModelRegistered(api.liveConfig)
          saved = await saveConfig(patch)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        // 换一个新对象而不是就地改：正在跑的任务捕获的是旧对象，不会被中途换掉模型。
        const next = { ...api.liveConfig }
        for (const key of Object.keys(patch)) next[key] = saved[key]
        api.liveConfig = next
        if (!api.liveConfig.mock) {
          try {
            await registerConfigModel(api.liveConfig)
          } catch (error) {
            throw new HttpError(400, `配置已保存，但同步模型登记表失败：${error.message}`)
          }
        }
        sendJson(res, 200, {
          ok: true,
          provider: api.liveConfig.provider,
          baseUrl: api.liveConfig.baseUrl,
          model: api.liveConfig.model,
          apiKeySet: Boolean(api.liveConfig.apiKey),
          maxContextTokens: api.liveConfig.maxContextTokens,
          maxTokens: api.liveConfig.maxTokens,
          thinkingMode: api.liveConfig.thinkingMode,
          reasoningEffort: api.liveConfig.reasoningEffort,
          thinkingBudgetTokens: api.liveConfig.thinkingBudgetTokens,
          pricing: modelPricing(api.liveConfig),
          applied: anyRunning() ? 'next-turn' : 'now',
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/language',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const parsed = parseLanguage(body.language ?? body.lang)
        if (!parsed) throw new HttpError(400, 'language must be zh or en')
        let saved
        try {
          saved = await saveConfig({ language: parsed })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        const next = { ...api.liveConfig, language: saved.language ?? parsed }
        api.liveConfig = next
        api.languageExplicit = true
        setLanguage(next.language)
        sendJson(res, 200, { ok: true, language: next.language })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/thinking',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const level = String(body.level ?? '').trim()
        if (!THINKING_LEVELS.includes(level)) {
          throw new HttpError(400, `思考强度必须是以下值之一：${THINKING_LEVELS.join(', ')}`)
        }
        let result
        try {
          result = await applyThinking(level)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          thinking: level,
          model: api.liveConfig.model,
          modelName: modelLabel(result.active, api.liveConfig.model),
          applied: result.applied,
        })
        return
      },
    },
  ]
}
