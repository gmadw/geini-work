// F005 工作记忆协议的能力档旋钮（纯函数，平台无关）。
// 依据 docs/features/F005-working-memory-large-data.md §3.2：大小模型不是两套代码路径，
// 差异全部落在 WORKING_MEMORY_TIERS 这张表里——压缩激进度、动作集、状态卡大小、
// 历史保留轮数、验证强度都由档位联动，宿主逻辑只有一份。

import { estimateTokens } from './compact.ts'
import { WORKING_MEMORY_MODES } from './aci-config.ts'
import { COMPACT_FULL_TOOL_NAMES, compactBuiltinToolForm, indexToolForm } from './tool-aci.ts'

export const WORKING_MEMORY_TIER_NAMES = ['small', 'standard', 'large', 'xlarge']

// 冻结：档位是全局契约，resolveWorkingMemory 直接把表里的对象交给调用方，
// 不冻结的话任何一处就地改字段都会静默污染后续所有会话的预算。
export const WORKING_MEMORY_TIERS = Object.freeze({
  small: Object.freeze({
    toolOutputTokens: 1000, // 单次工具结果上限（含压缩后）
    roundEvidenceTokens: 2400, // 同一轮内所有工具结果累计上限；超出后逐次收紧
    stateCardTokens: 600, // 状态卡硬上限
    historyRounds: 1, // 请求投影保留的历史工具轮数（0 = 只留当前轮）
    dataMapTokens: 400, // DataMap 输出上限
    queryRowLimit: 20, // TableQuery 默认返回行数上限
    actionSet: 'core', // 'core' = 非核心工具只发索引形态（ToolSearch 取回）
    supportVerifier: 'strict', // 'strict' | 'standard' | 'off'
    maxSupportRetries: 2,
  }),
  standard: Object.freeze({
    toolOutputTokens: 1500,
    roundEvidenceTokens: 4000,
    stateCardTokens: 800,
    historyRounds: 1,
    dataMapTokens: 450,
    queryRowLimit: 25,
    actionSet: 'core',
    supportVerifier: 'standard',
    maxSupportRetries: 2,
  }),
  large: Object.freeze({
    toolOutputTokens: 4000,
    roundEvidenceTokens: 12000,
    stateCardTokens: 1400,
    historyRounds: 6,
    dataMapTokens: 900,
    queryRowLimit: 50,
    actionSet: 'full',
    supportVerifier: 'off',
    maxSupportRetries: 1,
  }),
  xlarge: Object.freeze({
    toolOutputTokens: 8000,
    roundEvidenceTokens: 24000,
    stateCardTokens: 2400,
    historyRounds: 12,
    dataMapTokens: 1600,
    queryRowLimit: 100,
    actionSet: 'full',
    supportVerifier: 'off',
    maxSupportRetries: 1,
  }),
})

const TIER_RANK = { small: 0, standard: 1, large: 2, xlarge: 3 }

// auto 的纯窗口分界：≤32k 走 small，≤64k 走 standard，≤128k 走 large，其余（256k 级）走 xlarge。
// 窗口未知（缺失 / 0 / 非有限）按 large 处理：不盲目给 xlarge 的 8k 输出预算，也不强加小档紧缩，
// 真正的兜底仍由既有的 lastInputTotal 与 postTurnCompactRatio 承担。
export const WORKING_MEMORY_WINDOW_BOUNDARIES = Object.freeze({ small: 32768, standard: 65536, large: 131072 })

export function workingMemoryTierForWindow(maxContextTokens) {
  const windowTokens = Number(maxContextTokens)
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) return 'large'
  if (windowTokens <= WORKING_MEMORY_WINDOW_BOUNDARIES.small) return 'small'
  if (windowTokens <= WORKING_MEMORY_WINDOW_BOUNDARIES.standard) return 'standard'
  if (windowTokens <= WORKING_MEMORY_WINDOW_BOUNDARIES.large) return 'large'
  return 'xlarge'
}

// 本地/内网端点判定（与 model-probe 的私有地址口径一致）：localhost、环回、RFC1918 私网段。
// 云端官方 API 不在这里命中，避免 auto 模式为探测给外部服务多发一次推理请求。
export function isLocalWorkingMemoryEndpoint(baseUrl) {
  let host = ''
  try {
    host = new URL(String(baseUrl ?? '')).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return false
  }
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true
  const private172 = host.match(/^172\.(\d+)\./)
  return Boolean(private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31)
}

function normalizeMode(raw) {
  if (raw === undefined || raw === null) return 'off'
  const mode = typeof raw === 'string' ? raw.trim() : raw
  if (mode === '') return 'off'
  // 非法值在 validateAciConfig 就该被拦下；这里只做运行期兜底，绝不抛错打断会话。
  return WORKING_MEMORY_MODES.includes(mode) ? mode : 'off'
}

export function resolveWorkingMemory(config: any = {}, { toolCalling = null }: any = {}) {
  const mode = normalizeMode(config?.workingMemoryMode)
  if (mode === 'off') {
    return { enabled: false, mode: 'off', tier: null, knobs: null, cappedByWindow: false }
  }
  const windowTier = workingMemoryTierForWindow(config?.maxContextTokens)
  if (mode === 'auto') {
    // 工具调用探测（宿主层实测后传入）：不支持原生工具调用时档位不低于 standard，
    // 并把动作集收回 core、开启支撑核验；探测未知（null）只按窗口选档，不误伤本地大模型。
    if (toolCalling === false) {
      const tier = TIER_RANK[windowTier] < TIER_RANK.standard ? 'standard' : windowTier
      const base = WORKING_MEMORY_TIERS[tier]
      const knobs = Object.freeze({
        ...base,
        actionSet: 'core',
        supportVerifier: base.supportVerifier === 'off' ? 'standard' : base.supportVerifier,
        maxSupportRetries: Math.max(1, base.maxSupportRetries),
      })
      return { enabled: true, mode, tier, knobs, baseTier: windowTier, toolCalling: false, cappedByWindow: false }
    }
    return {
      enabled: true,
      mode,
      tier: windowTier,
      knobs: WORKING_MEMORY_TIERS[windowTier],
      baseTier: windowTier,
      toolCalling: toolCalling === true ? true : null,
      cappedByWindow: false,
    }
  }
  // 显式档位直接生效，不做静默降档：用户点名 small 就是 small。
  // cappedByWindow 只如实标注"这个档位比窗口自动选出来的更宽"，供提示与账本使用。
  const tier = WORKING_MEMORY_TIER_NAMES.includes(mode) ? mode : 'off'
  if (tier === 'off') {
    return { enabled: false, mode: 'off', tier: null, knobs: null, cappedByWindow: false }
  }
  return {
    enabled: true,
    mode,
    tier,
    knobs: WORKING_MEMORY_TIERS[tier],
    cappedByWindow: TIER_RANK[tier] > TIER_RANK[windowTier],
  }
}

// §9.1 固定文案：提示词与后续工具输出共用同一份常量，避免两处漂移。
export const WORKING_MEMORY_PROMPT_LINES = Object.freeze([
  '## 工作记忆协议（宿主已启用）',
  '- 历史对话不会保留在后续请求里：每次请求只带「工作记忆状态卡」+ 上一轮工具结果。需要旧信息用 Recall（会话原文）或重新读取数据，不要凭记忆编造。',
  '- 数据默认不进上下文：先用 DataMap 看数据地图，再用 TableQuery / Grep / Read(offset, limit) 取需要的片段；不要整文件 Read 进上下文。',
  '- 工具结果被压缩时末尾有输出句柄（如 o7）：需要更多内容用 OutputFetch(handle="o7", offset=0) 分页读，不要把同一命令重跑一遍。',
  '- 检索 0 命中按固定顺序：① 放宽条件 ② 用 DataMap 核对字段名与取值 ③ 换工具 ④ 停止检索并报告缺口（说明试过的条件）。',
  '- 只有状态卡「已确认事实」与本轮工具结果可以当作已确认证据；推断必须标注“未验证”。',
  '- 每完成一步或改变计划，用 TodoWrite 更新待办——它就是状态卡里的「下一步」。',
])

// 仅 small 档追加：小窗口下并行工具调用会把本轮证据预算一次吃光。
export const WORKING_MEMORY_SMALL_EXTRA_LINE = '- 一次只发起 1–2 个工具调用，先取证据再回答。'

export function workingMemoryPromptBlock(knobs) {
  if (!knobs) return ''
  const isSmall = Number(knobs.toolOutputTokens) <= WORKING_MEMORY_TIERS.small.toolOutputTokens
  const lines = [...WORKING_MEMORY_PROMPT_LINES]
  if (isSmall) lines.push(WORKING_MEMORY_SMALL_EXTRA_LINE)
  return lines.join('\n')
}

// 问题难度只按确定性特征判定（不调模型）：难度决定"不支撑时还能再检索几次"。
const HARD_KEYWORDS = /(比较|对比|区别|差异|统计|汇总|全部|所有|每个|逐一|趋势|原因|为什么|分析|排查|审计|compare|all|each|every|summary|trend)/i
const SEGMENT_SPLIT = /[？?。；;\n]|此外|同时|并且|以及|然后|分别|逐一/
const HARD_TOKENS = 120
const SIMPLE_TOKENS = 40

export function questionDepth(question) {
  const text = String(question ?? '')
  const segments = text.split(SEGMENT_SPLIT).map(part => part.trim()).filter(Boolean)
  if (estimateTokens(text) >= HARD_TOKENS) return 'hard'
  if (segments.length >= 3) return 'hard'
  if (HARD_KEYWORDS.test(text)) return 'hard'
  if (estimateTokens(text) <= SIMPLE_TOKENS && segments.length <= 1) return 'simple'
  return 'normal'
}

export function supportRetryBudget(question, knobs) {
  const max = Number(knobs?.maxSupportRetries)
  const cap = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0
  // 简单/普通问题只给一次再检索：反复重查小问题比直接如实回答更贵。
  if (questionDepth(question) === 'hard') return cap
  return Math.min(1, cap)
}

// actionSet='core' 的线表核心集（只影响下发 schema，不删工具）。
// 注：规格 §5 核心集列了 DataMap，但 §6 绑定用例明确要求 small 档下 DataMap 被精简并带 ToolSearch 提示；
// 这里以 §6 的具体验收断言为准让 DataMap 走精简形态（反正 DataMap 无必填参数，精简后 properties={}），
// 其它检索入口（TableQuery / OutputFetch / Recall / Memory / Digest）保留完整参数表。
export const WORKING_MEMORY_CORE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...COMPACT_FULL_TOOL_NAMES,
  'TableQuery',
  'OutputFetch',
  'Recall',
  'Memory',
  'Digest',
])

export function applyWorkingActionSet(tools, { actionSet = 'full', compactBuiltins = false }: any = {}) {
  const list = Array.isArray(tools) ? tools : []
  if (actionSet !== 'core') return list.map(tool => indexToolForm(tool, { compactBuiltins }))
  return list.map(tool => {
    if (!tool) return tool
    if (tool.name.startsWith('mcp__')) return indexToolForm(tool, { compactBuiltins })
    if (WORKING_MEMORY_CORE_TOOL_NAMES.has(tool.name)) return indexToolForm(tool, { compactBuiltins })
    return compactBuiltinToolForm(tool)
  })
}
