

import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { normalizeAdvisorIdentity } from '../core/advisor.ts'
import { languageFromEnv, languageFromLocaleTag } from '../core/i18n.ts'
import { REASONING_EFFORT_VALUES } from '../core/thinking.ts'
import { VOICE_DEFAULTS, mergeVoiceConfig } from '../core/voice.ts'
import { mergeConfigPatch } from '../core/config-patch.ts'; import { ACI_DEFAULTS, validateAciConfig } from '../core/aci-config.ts'
import { atomicWriteJson, atomicWriteText, queueFileOperation } from './atomic-json.ts'
import { readJsonText } from './text-file.ts'
import { canonicalPath, pathKey } from './path-identity.ts'
import { ensurePrivateDir } from './private-fs.ts'

const DEFAULT_CONFIG_DIR = path.join(homedir(), '.geini')
export const CONFIG_DIR = process.env.GEINI_CONFIG_FILE
  ? path.dirname(process.env.GEINI_CONFIG_FILE)
  : process.env.GEINI_HOME
    ? path.resolve(process.env.GEINI_HOME)
    : DEFAULT_CONFIG_DIR
export const CONFIG_FILE = process.env.GEINI_CONFIG_FILE || path.join(CONFIG_DIR, 'config.json')

export const GEINI_HOME = CONFIG_DIR

export function geiniPath(...parts) {
  return path.join(CONFIG_DIR, ...parts)
}

function projectDirFor(dir, key) {
  const name = path
    .basename(dir)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '') || 'project'
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 8)
  return path.join(CONFIG_DIR, 'projects', `${name}-${hash}`)
}

export function projectStateDir(cwd = process.cwd()) {
  const resolved = path.resolve(cwd)
  const canonical = canonicalPath(resolved)
  const next = projectDirFor(canonical, pathKey(resolved))
  // 只有符号链接/大小写/短名会让新旧 key 不同；旧目录已存在且新目录尚未建立时继续沿用，避免会话丢失。
  if (canonical !== resolved) {
    const legacy = projectDirFor(resolved, process.platform === 'win32' ? resolved.toLowerCase() : resolved)
    if (legacy !== next && existsSync(legacy) && !existsSync(next)) return legacy
  }
  return next
}

export function sessionsDir(cwd = process.cwd()) {
  return path.join(projectStateDir(cwd), 'sessions')
}

export function sessionArtifactsDir(cwd = process.cwd(), id) {
  const safe = String(id ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '') || 'session'
  return path.join(projectStateDir(cwd), 'artifacts', safe)
}

const DEFAULT_BASE_URLS = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.siliconflow.cn/v1',
  responses: 'https://api.openai.com/v1',
  dashscope: 'https://maas.qianwenaiapi.com/api/v1',
  'zai-agent': 'https://api.z.ai/api/v1/agents',
}

export const PROVIDERS = ['anthropic', 'openai', 'responses', 'dashscope', 'zai-agent']
export const SEARCH_PROVIDERS = ['bing', 'so360', 'sogou', 'baidu', 'shenma', 'searxng']
export const THINKING_MODES = ['auto', 'off', 'on']
export const REASONING_EFFORTS = REASONING_EFFORT_VALUES
export const PROMPT_CACHING_MODES = ['auto', 'on', 'off']

// 默认界面语言跟随系统：先看 POSIX locale 环境变量，再看 Intl 解析出的区域设置。
// 中文/英文之外的区域回退中文（与历史默认一致）；C/POSIX 视为英文环境。
export function detectSystemLanguage(env: any = process.env, locale = '') {
  const fromEnv = languageFromEnv(env)
  if (fromEnv) return fromEnv
  let tag = String(locale ?? '').trim()
  if (!tag) {
    try {
      tag = Intl.DateTimeFormat().resolvedOptions().locale
    } catch {
      // 极简运行时没有 Intl：只靠环境变量/兜底。
    }
  }
  return languageFromLocaleTag(tag) ?? 'zh'
}

export const DEFAULTS = { ...ACI_DEFAULTS,
  provider: 'openai',
  baseUrl: 'https://api.siliconflow.cn/v1',
  model: 'deepseek-ai/DeepSeek-V4.1-Flash',
  apiKey: '',
  // zai-agent 必填：Agent Chat 是"预置智能体对话"接口，靠 agent_id 选智能体，不传 model。
  agentId: '',
  customVariables: {},
  // 百炼多业务空间：作为 X-DashScope-WorkSpace 请求头发送。
  workspaceId: '',
  maxTokens: 128000,
  maxContextTokens: 1024000,
  // 压缩触发点占窗口的比例。吃满才压会让压缩调用自己都装不下历史，长会话质量也早就塌了。
  compactThresholdRatio: 0.5,
  // 真实 usage 逼近窗口后轮时的额外压缩阈值：常规阈值没到也要开始挤掉旧消息。
  postTurnCompactRatio: 0.7,
  // 轮预算撞墙前为收尾请求预留的比例；token 与墙钟都适用，费用按真实扣款不预留。
  wrapUpReserve: 0.1,
  permissionMode: 'default',
  thinkingMode: 'auto',
  reasoningEffort: 'medium',
  thinkingBudgetTokens: 0, // 0 = 不指定固定预算，由模型族按 effort 档位自适应；仅 Qwen / 旧版 Claude 可显式填写。
  // 显式 prompt caching：auto 只对官方 Anthropic 端点加 cache_control 断点，on / off 强制。
  promptCaching: 'auto',
  // usage 口径兜底：网关用 Anthropic 字段名报 Chat 语义（input 已含缓存读、从不报缓存写）时，
  // auto 按特征识别，true / false 强制指定，修的是缓存命中率被双计腰斩的问题。
  usageInputIncludesCache: 'auto',
  // 流式是否要求网关回传 usage（OpenAI 兼容协议默认不带，缺了就没有缓存命中率与成本）。
  streamUsage: true,
  tui: true,
  mock: false,
  // 界面语言：zh（中文）或 en（English）。默认随系统语言，由 /lang 或顶栏语言按钮写入后持久化。
  language: detectSystemLanguage(),
  searchProvider: 'bing',
  searchBaseUrl: '',
  webAllowPrivateNetwork: false,
  // 沙箱：默认 off（与历史行为一致）。Linux 用 bwrap、macOS 用 sandbox-exec；Windows 暂无内置后端。
  // require 拿不到隔离时拒绝 Bash（不降级）；auto 不可用则提示后无隔离执行。字段校验在 core/sandbox.ts。
  sandbox: { mode: 'off', network: 'host' },
  webTimeoutMs: 15_000,
  webMaxBytes: 2_000_000,
  // 数据飞轮：记忆排序、经验注入与洞察扫描的开关和预算。
  memoryRanking: true,
  memoryRankingMode: 'bm25',
  lessonsInjection: true,
  lessonBudgetChars: 600,
  insightsMaxSessions: 60,
  aciStrictEdit: false, aciEditFeedback: true,
  aciStaticDiagnostics: true,
  symbolTools: true,
  lessonsOnline: false,
  summarizerModel: '',
  verifyStrict: false,
  handoffAudit: false,
  computePolicy: false,
  computePolicyInitial: 'low',
  aspectVerifiers: false,
  verifierModel: '',
  // 双记忆：显式"记住"自动写入，以及条目膨胀时的确定性压缩。
  memoryAutoWrite: true,
  memoryAutoCompact: true,
  memoryMaxEntries: 200,
  memoryRetentionDays: 180,
  // 每个工作窗口的工具往返预算；有真实进展的窗口才自动接续。
  // maxRoundWindows 默认最多 3 个窗口；显式设为 0 表示不限窗口数，但无进展守卫仍然生效。
  maxRounds: 40,
  maxRoundWindows: 3,
  // 连续 max_tokens 截断的独立上限，不占工具轮次。
  maxOutputContinuations: 8,
  // 单轮预算墙：token / 费用 / 墙钟三把尺子，0 表示不限。轮次只是保险丝——一轮可能是几十万
  // token 的工具输出，与消耗不成线性。撞墙不掐死，改为注入收尾指令让模型自己收尾。
  turnTokenBudget: 0,
  turnCostBudget: 0,
  turnTimeBudgetMs: 0,
  // 助理（Router）闭环：每次对话的轮次预算、同时执行的执行 Agent 上限、
  // 单个任务的超时（毫秒，0 表示不限制）。
  assistantMaxCycles: 6,
  assistantMaxParallel: 3,
  assistantWorkerTimeoutMs: 0,
  // 同一轮里并行 Task 子代理的上限：与 Route 并发一样，避免一次派发放大限流、费用与负载。
  subagentMaxParallel: 4,
  // 单个 Task 子代理的超时（毫秒，0 表示不限制）；任务可用 timeout_ms 覆盖。
  subagentTimeoutMs: 0,
  // 只委托方案选择与安全审查，不提升工具权限，也不替代高危操作授权。
  assistantAutonomy: false,
  // 顾问模型选择可持久化；是否启用只属于当前会话，不在这里保存开关。
  // advisorModelKey 把登记项的名称、协议、端点与模型 ID 一并冻结，避免同名条目被改配置后静默换模型。
  advisorModel: '',
  advisorModelKey: null,
  advisorMaxCallsPerTurn: 2,
  advisorEvidenceMaxChars: 30_000,
  advisorTimeoutMs: 120_000,
  // 语音：ASR（/mic 录音转写）与 TTS（朗读），字段与校验见 core/voice.ts。
  voice: { ...VOICE_DEFAULTS },
  // SOP 执行引擎：board = 编译到统一 RunBoard/Run 持久运行（默认）；legacy = 旧的独立线性执行器（过渡回滚用）。
  sop: { engine: 'board' },
}

function envBool(raw, fallback) {
  if (raw === undefined || raw === '') return fallback
  return /^(1|true|yes|on)$/i.test(raw.trim())
}

export async function readUserConfig() {
  let raw
  try {
    raw = await readJsonText(CONFIG_FILE)
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error(`无法读取配置文件 ${CONFIG_FILE}：${error.message}`)
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`配置文件 ${CONFIG_FILE} 不是有效的 JSON：${error.message}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`配置文件 ${CONFIG_FILE} 的内容必须是 JSON 对象`)
  }
  return parsed
}

const PRICE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite']
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/

// 单价表只做形状校验：非负数、币种非空、谷时段是 HH:MM。
// 具体怎么算留给 core/ledger.ts 的 resolvePricing，配置层不重复实现计价。
function validatePricing(pricing) {
  if (pricing === undefined || pricing === null) return
  if (typeof pricing !== 'object' || Array.isArray(pricing)) {
    throw new Error('pricing 必须是 JSON 对象：{ "模型名": { "input": 2, "output": 8 } }')
  }
  for (const [model, entry] of Object.entries(pricing as Record<string, any>)) {
    const where = `pricing.${model || 'default'}`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${where} 必须是对象`)
    }
    for (const field of PRICE_FIELDS) {
      if (entry[field] === undefined || entry[field] === null || entry[field] === '') continue
      const value = Number(entry[field])
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`${where}.${field} 必须是非负数（每百万 token 单价）`)
      }
      entry[field] = value
    }
    if (entry.currency !== undefined && (typeof entry.currency !== 'string' || !entry.currency.trim())) {
      throw new Error(`${where}.currency 必须是非空字符串，例如 CNY`)
    }
    const offPeak = entry.offPeak
    if (offPeak === undefined || offPeak === null) continue
    if (typeof offPeak !== 'object') {
      throw new Error(`${where}.offPeak 必须是对象或数组：{ "from": "00:30", "to": "08:30" }`)
    }
    // 一段就是一个对象；多段用数组。单段的老写法与数组在这里同等对待，只校验不改形。
    const slots = Array.isArray(offPeak) ? offPeak : [offPeak]
    for (const [index, slot] of slots.entries()) {
      if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
        throw new Error(`${where}.offPeak[${index}] 必须是对象`)
      }
      for (const field of PRICE_FIELDS) {
        if (slot[field] === undefined || slot[field] === null || slot[field] === '') continue
        const value = Number(slot[field])
        if (!Number.isFinite(value) || value < 0) {
          throw new Error(`${where}.offPeak[${index}].${field} 必须是非负数（每百万 token 单价）`)
        }
        slot[field] = value
      }
      // 两段时间要么都写、要么都不写：只写一半的窗口不会生效，宁可当场报出来。
      if (slot.from !== undefined || slot.to !== undefined) {
        for (const field of ['from', 'to']) {
          const text = String(slot[field] ?? '').trim()
          if (!CLOCK.test(text)) throw new Error(`${where}.offPeak[${index}].${field} 必须是 HH:MM`)
          slot[field] = text
        }
      }
    }
  }
}

function validate(config) {
  if (!PROVIDERS.includes(config.provider)) {
    throw new Error(`provider 必须是以下值之一：${PROVIDERS.join(', ')}`)
  }
  if (typeof config.agentId !== 'string') throw new Error('agentId 必须是字符串')
  if (config.customVariables !== null && (typeof config.customVariables !== 'object' || Array.isArray(config.customVariables))) {
    throw new Error('customVariables 必须是对象')
  }
  if (typeof config.workspaceId !== 'string') throw new Error('workspaceId 必须是字符串')
  if (config.provider === 'zai-agent' && !config.agentId.trim()) {
    throw new Error('zai-agent 需要 agentId：geini config --set agentId=<智能体 ID>')
  }
  if (!SEARCH_PROVIDERS.includes(config.searchProvider)) {
    throw new Error(`searchProvider 必须是以下值之一：${SEARCH_PROVIDERS.join(', ')}`)
  }
  if (!THINKING_MODES.includes(config.thinkingMode)) {
    throw new Error(`thinkingMode 必须是以下值之一：${THINKING_MODES.join(', ')}`)
  }
  if (!REASONING_EFFORTS.includes(config.reasoningEffort)) {
    throw new Error(`reasoningEffort 必须是以下值之一：${REASONING_EFFORTS.join(', ')}`)
  }
  if (!PROMPT_CACHING_MODES.includes(config.promptCaching)) {
    throw new Error(`promptCaching 必须是以下值之一：${PROMPT_CACHING_MODES.join(', ')}`)
  }
  if (config.usageInputIncludesCache === 'true') config.usageInputIncludesCache = true
  if (config.usageInputIncludesCache === 'false') config.usageInputIncludesCache = false
  if (!['auto', true, false].includes(config.usageInputIncludesCache)) throw new Error('usageInputIncludesCache 必须是 auto / true / false')
  if (!['default', 'acceptEdits', 'bypassPermissions', 'plan'].includes(config.permissionMode)) {
    throw new Error('permissionMode 无效')
  }
  if (typeof config.tui !== 'boolean') throw new Error('tui 必须是布尔值')
  if (typeof config.mock !== 'boolean') throw new Error('mock 必须是布尔值')
  if (!['zh', 'en'].includes(config.language)) throw new Error('language 必须是 zh 或 en')
  if (typeof config.webAllowPrivateNetwork !== 'boolean') {
    throw new Error('webAllowPrivateNetwork 必须是布尔值')
  }
  for (const key of ['maxTokens', 'maxContextTokens', 'webTimeoutMs', 'webMaxBytes', 'lessonBudgetChars', 'insightsMaxSessions', 'memoryMaxEntries', 'memoryRetentionDays', 'maxRounds', 'maxOutputContinuations', 'assistantMaxCycles', 'assistantMaxParallel', 'subagentMaxParallel', 'advisorMaxCallsPerTurn', 'advisorEvidenceMaxChars', 'advisorTimeoutMs']) {
    const raw = config[key]
    const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new Error(`${key} 必须为正整数`)
    }
    config[key] = value
  }
  for (const key of ['maxRoundWindows', 'assistantWorkerTimeoutMs', 'subagentTimeoutMs', 'turnTokenBudget', 'turnTimeBudgetMs', 'thinkingBudgetTokens']) {
    // 0 对窗口数表示不限窗口，对超时与预算表示不限时；思考预算 0 表示不指定固定预算；负数与小数始终非法。
    const raw = config[key]
    const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(`${key} 必须为非负整数（0 表示${key === 'thinkingBudgetTokens' ? '不指定固定预算' : '不限制'}）`)
    }
    config[key] = value
  }
  {
    // 费用是浮点数：整数校验会把 0.5 元这类预算拒掉。
    const raw = config.turnCostBudget
    const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error('turnCostBudget 必须为非负数（0 表示不限制）')
    }
    config.turnCostBudget = value
  }
  for (const key of ['memoryRanking', 'lessonsInjection', 'memoryAutoWrite', 'memoryAutoCompact', 'streamUsage', 'assistantAutonomy', 'aciStrictEdit', 'aciEditFeedback', 'aciStaticDiagnostics', 'symbolTools', 'lessonsOnline', 'verifyStrict', 'handoffAudit', 'computePolicy', 'aspectVerifiers']) {
    if (typeof config[key] !== 'boolean') throw new Error(`${key} 必须是布尔值`)
  }
  if (!['legacy', 'bm25'].includes(config.memoryRankingMode)) throw new Error('memoryRankingMode 必须是 legacy 或 bm25')
  {
    const raw = config.compactThresholdRatio
    const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
      throw new Error('compactThresholdRatio 必须是 (0, 1] 之间的数')
    }
    config.compactThresholdRatio = value
  }
  {
    const raw = config.postTurnCompactRatio
    const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
      throw new Error('postTurnCompactRatio 必须是 (0, 1] 之间的数')
    }
    config.postTurnCompactRatio = value
  }
  {
    const raw = config.wrapUpReserve
    const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) {
      throw new Error('wrapUpReserve 必须是 [0, 1) 之间的数')
    }
    config.wrapUpReserve = value
  }

  const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : ''
  if (!baseUrl) throw new Error('baseUrl 不能为空')
  let parsed
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new Error('baseUrl 必须是合法的 HTTP/HTTPS URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('baseUrl 必须是合法的 HTTP/HTTPS URL')
  }
  config.baseUrl = baseUrl.replace(/\/+$/, '')

  config.model = typeof config.model === 'string' ? config.model.trim() : ''
  if (!config.model) throw new Error('model 不能为空')
  if (typeof config.advisorModel !== 'string') throw new Error('advisorModel 必须是模型登记表里的名称')
  if (typeof config.summarizerModel !== 'string') throw new Error('summarizerModel 必须是模型登记表里的名称')
  if (typeof config.verifierModel !== 'string') throw new Error('verifierModel 必须是模型登记表里的名称')
  if (!['low', 'medium', 'high', 'max'].includes(config.computePolicyInitial)) throw new Error('computePolicyInitial 必须是 low / medium / high / max')
  config.advisorModel = config.advisorModel.trim()
  config.advisorModelKey = normalizeAdvisorIdentity(config.advisorModelKey)
  config.voice = mergeVoiceConfig(config.voice)
  {
    const sopRaw = config.sop && typeof config.sop === 'object' && !Array.isArray(config.sop) ? config.sop : {}
    const engine = String(sopRaw.engine ?? 'board').trim().toLowerCase() || 'board'
    if (!['board', 'legacy'].includes(engine)) {
      throw new Error(`sop.engine 必须是 board 或 legacy（当前 "${sopRaw.engine}"）`)
    }
    config.sop = { ...sopRaw, engine }
  }
  validatePricing(config.pricing); validateAciConfig(config)
  return config
}

export async function loadConfig(overrides: any = {}) {
  const file = await readUserConfig()
  const provider = overrides.provider || process.env.GEINI_PROVIDER || file.provider || DEFAULTS.provider
  const sameProviderFile = !file.provider || file.provider === provider
  const openAiLike = provider === 'openai' || provider === 'responses'
  const providerBaseEnv = openAiLike ? process.env.OPENAI_BASE_URL : process.env.ANTHROPIC_BASE_URL
  const providerKeyEnv = provider === 'anthropic'
    ? process.env.ANTHROPIC_API_KEY
    : process.env.OPENAI_API_KEY
  // 配置文件里明确写过的端点与密钥优先于厂商环境变量：ANTHROPIC_BASE_URL 这类变量常被
  // Claude Code 等工具长期设在系统里，若让它盖过配置，网页里换的模型到命令行就会悄悄失效
  // （地址还在旧端点，密钥也是旧的，一开就是 401）。要临时覆盖用 GEINI_BASE_URL / GEINI_API_KEY。
  const fileBaseUrl = typeof file.baseUrl === 'string' && file.baseUrl.trim() ? file.baseUrl.trim() : undefined
  const fileApiKey = typeof file.apiKey === 'string' ? file.apiKey.trim() : ''
  // 空字符串当作「没设置」：shell 里 export GEINI_BASE_URL= 这种写法不该把地址清成空值。
  const firstText = (...values) => values.find(value => typeof value === 'string' && value.trim())
  const baseUrl = firstText(
    overrides.baseUrl,
    process.env.GEINI_BASE_URL,
    sameProviderFile ? fileBaseUrl : undefined,
    providerBaseEnv,
    DEFAULT_BASE_URLS[provider],
  )

  const merged = {
    ...DEFAULTS,
    ...file,
    ...overrides,
    provider,
    apiKey:
      overrides.apiKey ||
      process.env.GEINI_API_KEY ||
      (sameProviderFile ? fileApiKey : '') ||
      providerKeyEnv ||
      '',
    baseUrl,
    model: overrides.model ?? process.env.GEINI_MODEL ?? file.model ?? DEFAULTS.model,
    maxContextTokens:
      overrides.maxContextTokens ?? file.maxContextTokens ?? DEFAULTS.maxContextTokens,
    compactThresholdRatio:
      overrides.compactThresholdRatio ?? file.compactThresholdRatio ?? DEFAULTS.compactThresholdRatio,
    postTurnCompactRatio:
      overrides.postTurnCompactRatio ?? file.postTurnCompactRatio ?? DEFAULTS.postTurnCompactRatio,
    wrapUpReserve: overrides.wrapUpReserve ?? file.wrapUpReserve ?? DEFAULTS.wrapUpReserve,
    maxTokens: overrides.maxTokens ?? file.maxTokens ?? DEFAULTS.maxTokens,
    thinkingMode: overrides.thinkingMode ?? file.thinkingMode ?? DEFAULTS.thinkingMode,
    reasoningEffort: overrides.reasoningEffort ?? file.reasoningEffort ?? DEFAULTS.reasoningEffort,
    thinkingBudgetTokens:
      overrides.thinkingBudgetTokens ?? file.thinkingBudgetTokens ?? DEFAULTS.thinkingBudgetTokens,
    permissionMode: overrides.permissionMode ?? file.permissionMode ?? DEFAULTS.permissionMode,
    tui: overrides.tui ?? file.tui ?? DEFAULTS.tui,
    mock: overrides.mock ?? file.mock ?? DEFAULTS.mock,
    language: overrides.language ?? file.language ?? detectSystemLanguage(),
    searchProvider:
      overrides.searchProvider ?? process.env.GEINI_SEARCH_PROVIDER ?? file.searchProvider ?? DEFAULTS.searchProvider,
    searchBaseUrl:
      overrides.searchBaseUrl ?? process.env.GEINI_SEARCH_BASE_URL ?? file.searchBaseUrl ?? '',
    webAllowPrivateNetwork: overrides.webAllowPrivateNetwork ?? envBool(process.env.GEINI_WEB_ALLOW_PRIVATE, file.webAllowPrivateNetwork ?? DEFAULTS.webAllowPrivateNetwork),
    webTimeoutMs: overrides.webTimeoutMs ?? process.env.GEINI_WEB_TIMEOUT_MS ?? file.webTimeoutMs ?? DEFAULTS.webTimeoutMs,
    webMaxBytes:
      overrides.webMaxBytes ?? process.env.GEINI_WEB_MAX_BYTES ?? file.webMaxBytes ?? DEFAULTS.webMaxBytes,
    memoryRanking: overrides.memoryRanking ?? file.memoryRanking ?? DEFAULTS.memoryRanking,
    memoryRankingMode: overrides.memoryRankingMode ?? (process.env.GEINI_MEMORY_RANKING ? String(process.env.GEINI_MEMORY_RANKING).trim().toLowerCase() : (file.memoryRankingMode ?? DEFAULTS.memoryRankingMode)),
    // GEINI_LESSONS=0 可以做注入效果的 A/B 对照，不必改配置文件。
    lessonsInjection:
      overrides.lessonsInjection ??
      (process.env.GEINI_LESSONS === undefined
        ? (file.lessonsInjection ?? DEFAULTS.lessonsInjection)
        : envBool(process.env.GEINI_LESSONS, DEFAULTS.lessonsInjection)),
    lessonBudgetChars:
      overrides.lessonBudgetChars ??
      (process.env.GEINI_LESSON_BUDGET
        ? Number(process.env.GEINI_LESSON_BUDGET)
        : (file.lessonBudgetChars ?? DEFAULTS.lessonBudgetChars)),
    insightsMaxSessions:
      overrides.insightsMaxSessions ?? file.insightsMaxSessions ?? DEFAULTS.insightsMaxSessions,
    memoryAutoWrite:
      overrides.memoryAutoWrite ??
      envBool(process.env.GEINI_MEMORY_AUTO_WRITE, file.memoryAutoWrite ?? DEFAULTS.memoryAutoWrite),
    memoryAutoCompact:
      overrides.memoryAutoCompact ??
      envBool(process.env.GEINI_MEMORY_AUTO_COMPACT, file.memoryAutoCompact ?? DEFAULTS.memoryAutoCompact),
    memoryMaxEntries:
      overrides.memoryMaxEntries ??
      process.env.GEINI_MEMORY_MAX_ENTRIES ??
      file.memoryMaxEntries ??
      DEFAULTS.memoryMaxEntries,
    memoryRetentionDays:
      overrides.memoryRetentionDays ??
      process.env.GEINI_MEMORY_RETENTION_DAYS ??
      file.memoryRetentionDays ??
      DEFAULTS.memoryRetentionDays,
    assistantAutonomy: overrides.assistantAutonomy ?? file.assistantAutonomy ?? DEFAULTS.assistantAutonomy,
    turnTokenBudget: overrides.turnTokenBudget ?? file.turnTokenBudget ?? DEFAULTS.turnTokenBudget,
    turnCostBudget: overrides.turnCostBudget ?? file.turnCostBudget ?? DEFAULTS.turnCostBudget,
    turnTimeBudgetMs: overrides.turnTimeBudgetMs ?? file.turnTimeBudgetMs ?? DEFAULTS.turnTimeBudgetMs,
    voice: mergeVoiceConfig(file.voice, overrides.voice),
  }
  const languageSource = overrides.language !== undefined && overrides.language !== null && overrides.language !== ''
    ? 'override'
    : file.language !== undefined && file.language !== null && file.language !== ''
      ? 'file'
      : 'default'
  const validated = validate(merged)
  // 非枚举元信息：Web 用它在用户没有显式选择过语言时，让浏览器按自己的系统语言默认。
  try {
    Object.defineProperty(validated, 'languageSource', { value: languageSource, enumerable: false, configurable: true })
  } catch {
    // 冻结对象等特殊返回形态下忽略元信息，不影响配置本身。
  }
  return validated
}

export function saveConfig(patch) {
  return queueFileOperation(CONFIG_FILE, async () => {
    const next = mergeConfigPatch(await readUserConfig(), patch, DEFAULTS, validate)
    await ensurePrivateDir(CONFIG_DIR)
    await atomicWriteJson(CONFIG_FILE, next)
    return next
  })
}

export async function restoreUserConfig(backupRaw) {
  return queueFileOperation(CONFIG_FILE, () => atomicWriteText(CONFIG_FILE, backupRaw ?? '{}\n'))
}

export function redactConfig(config) {
  const voice = config.voice && typeof config.voice === 'object'
    ? { ...config.voice, apiKey: config.voice.apiKey ? '***' : '' }
    : config.voice
  return { ...config, apiKey: config.apiKey ? '***' : '', ...(voice ? { voice } : {}) }
}

export { DEFAULT_BASE_URLS }
