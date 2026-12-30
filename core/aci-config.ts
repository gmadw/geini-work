// 第 3 批 ACI 与本地小模型配置：默认值、严格校验、本地窗口预设与探测推荐（纯函数，平台无关）。

export const PROMPT_PROFILES = ['full', 'compact']
export const TOOL_PROFILES = ['full', 'compact']
export const SELF_CORRECTION_MODES = ['off', 'direct', 'feedback-refine']
export const LOCAL_WINDOW_PRESET_NAMES = ['4k', '8k', '32k']
// 工作记忆协议（F005）：默认 off —— 不开启时旧行为逐字节不变；auto 按窗口与工具调用探测自动选档。
export const WORKING_MEMORY_MODES = ['off', 'auto', 'small', 'standard', 'large', 'xlarge']

export const ACI_DEFAULTS = {
  promptProfile: 'full',
  toolProfile: 'full',
  inputCoercion: true,
  toolSchemaPrecheck: true,
  textToolFallback: true,
  localWindowPreset: '',
  workingMemoryMode: 'off',
  selfCorrectionMode: 'off',
  selfCorrectionMaxRounds: 2,
  selfCorrectionVerifyCommand: '',
  selfCorrectionFeedbackModel: '',
}

// 小窗口预设：必须让“输入 + 预留输出”落在窗口内，并默认搭配 compact prompt 与精简工具表。
// 实测全量 BASE_PROMPT + 内置工具 schema 约 11k+ tokens：不配 compact 档，8k 窗口首轮必溢出。
export const LOCAL_WINDOW_PRESETS = {
  '4k': {
    maxContextTokens: 4096,
    maxTokens: 1024,
    compactThresholdRatio: 0.45,
    postTurnCompactRatio: 0.65,
    promptProfile: 'compact',
    toolProfile: 'compact',
  },
  '8k': {
    maxContextTokens: 8192,
    maxTokens: 2048,
    compactThresholdRatio: 0.45,
    postTurnCompactRatio: 0.65,
    promptProfile: 'compact',
    toolProfile: 'compact',
  },
  '32k': {
    maxContextTokens: 32768,
    maxTokens: 4096,
    compactThresholdRatio: 0.5,
    postTurnCompactRatio: 0.7,
    promptProfile: 'compact',
    toolProfile: 'compact',
  },
}

export const GLOBAL_WINDOW_BASELINE = {
  maxContextTokens: 1024000,
  maxTokens: 128000,
  compactThresholdRatio: 0.5,
  postTurnCompactRatio: 0.7,
}

function normalizePresetName(value) {
  if (value === undefined || value === null || value === false) return ''
  const name = String(value).trim().toLowerCase()
  if (!name || name === 'off' || name === 'none' || name === 'false' || name === '0') return ''
  return name
}

export function localWindowPresetPatch(name) {
  const key = String(name ?? '').trim().toLowerCase()
  const preset = LOCAL_WINDOW_PRESETS[key]
  if (!preset) throw new Error(`localWindowPreset 必须是 ${LOCAL_WINDOW_PRESET_NAMES.map(item => `"${item}"`).join(' / ')} 之一（或留空关闭预设），收到 "${name}"`)
  return { localWindowPreset: key, ...preset }
}

// 用户手写 config.json 只写 localWindowPreset 时：仍为全局默认值的窗口字段套用预设；显式改过的数字保留。
function applyPresetDefaultsForLoad(config, presetName) {
  const preset = localWindowPresetPatch(presetName)
  for (const key of ['maxContextTokens', 'maxTokens', 'compactThresholdRatio', 'postTurnCompactRatio']) {
    if (config[key] === undefined || config[key] === GLOBAL_WINDOW_BASELINE[key]) config[key] = preset[key]
  }
  if (config.promptProfile === undefined || config.promptProfile === 'full') config.promptProfile = preset.promptProfile
  if (config.toolProfile === undefined || config.toolProfile === 'full') config.toolProfile = preset.toolProfile
}

// 由探测到的实际上下文窗口推荐一组安全的小模型窗口参数（不编造未探测到的窗口：null 直接返回 null）。
export function recommendLocalWindow(probedMaxContextTokens) {
  const n = Number(probedMaxContextTokens)
  if (!Number.isFinite(n) || n < 1024) return null
  const windowTokens = Math.floor(n)
  const presetName = windowTokens <= 4096 ? '4k' : windowTokens <= 8192 ? '8k' : '32k'
  const preset = LOCAL_WINDOW_PRESETS[presetName]
  const maxContextTokens = Math.min(windowTokens, preset.maxContextTokens)
  const maxTokens = Math.max(256, Math.min(preset.maxTokens, Math.floor(maxContextTokens * 0.25)))
  return {
    preset: presetName,
    probedMaxContextTokens: windowTokens,
    patch: {
      maxContextTokens,
      maxTokens,
      compactThresholdRatio: preset.compactThresholdRatio,
      postTurnCompactRatio: preset.postTurnCompactRatio,
      promptProfile: 'compact',
      toolProfile: 'compact',
    },
  }
}

// 能力边界提醒（不改校验成败，只给可照做的说明）。
export function providerCapabilityWarnings(config: any = {}) {
  const warnings = []
  if (config.provider === 'zai-agent') {
    warnings.push(
      'provider="zai-agent"（智谱 Agent Chat 协议）只发送 agent_id 与文本、不发送 tools 字段，响应也只映射 text：' +
      '编码工具循环、Bash/Edit 与 MCP 都无法通过它工作，不适合编码智能体主循环。本地或自建模型请改用 provider="openai" 指向 OpenAI 兼容端点（如 Ollama 的 http://127.0.0.1:11434/v1、vLLM 的 /v1）。',
    )
  }
  const windowTokens = Number(config.maxContextTokens)
  if (Number.isFinite(windowTokens) && windowTokens > 0 && windowTokens <= 16384) {
    if (config.promptProfile !== 'compact' || config.toolProfile !== 'compact') {
      warnings.push(
        `当前 maxContextTokens=${Math.floor(windowTokens)} 属于小窗口，但 promptProfile=${config.promptProfile ?? 'full'}、toolProfile=${config.toolProfile ?? 'full'}：` +
        '默认全量系统提示与工具 schema 合计超过 11k tokens，首轮就可能溢出或频繁压缩。建议设置 localWindowPreset="4k"/"8k" 或把 promptProfile、toolProfile 设为 "compact"。',
      )
    }
  }
  if (config.selfCorrectionMode && config.selfCorrectionMode !== 'off' && !config.selfCorrectionVerifyCommand) {
    warnings.push(
      `selfCorrectionMode="${config.selfCorrectionMode}" 已开启，但未配置 selfCorrectionVerifyCommand 且宿主未注入验证函数时不会触发外部验证重试（selfCorrection 只依据外部验证器结果，不做模型自评式伪验证）。`,
    )
  }
  // 小窗口 + 工作记忆关闭：历史与工具输出会很快挤爆上下文。opt-in 开关不自动打开，只提醒。
  // 32768 与 working-memory.ts 的 small 档窗口上界一致（不 import 那边以免与它的 aci-config 导入成环）。
  const workingMemoryOff = !config.workingMemoryMode || config.workingMemoryMode === 'off'
  const presetName = typeof config.localWindowPreset === 'string' ? config.localWindowPreset.trim().toLowerCase() : ''
  const smallWindow = (Number.isFinite(windowTokens) && windowTokens > 0 && windowTokens <= 32768) || presetName === '4k' || presetName === '8k'
  if (workingMemoryOff && smallWindow) {
    warnings.push(
      '当前窗口 ≤32k 且 workingMemoryMode="off"：小窗口下历史和工具输出会很快挤爆上下文，建议设为 "auto"（数据不进上下文 + 状态卡 + 工具输出预算）。',
    )
  }
  return warnings
}

export function validateAciConfig(config) {
  if (config.promptProfile === undefined) config.promptProfile = 'full'
  if (!PROMPT_PROFILES.includes(config.promptProfile)) throw new Error(`promptProfile 必须是 "full" 或 "compact"，收到：${JSON.stringify(config.promptProfile)}`)

  if (config.toolProfile === undefined) config.toolProfile = 'full'
  if (!TOOL_PROFILES.includes(config.toolProfile)) throw new Error(`toolProfile 必须是 "full" 或 "compact"，收到：${JSON.stringify(config.toolProfile)}`)

  for (const key of ['inputCoercion', 'toolSchemaPrecheck', 'textToolFallback']) {
    if (config[key] === undefined) config[key] = ACI_DEFAULTS[key]
    if (typeof config[key] !== 'boolean') throw new Error(`${key} 必须是布尔值 true 或 false，收到：${JSON.stringify(config[key])}`)
  }

  const presetName = normalizePresetName(config.localWindowPreset)
  if (presetName && !LOCAL_WINDOW_PRESET_NAMES.includes(presetName)) {
    throw new Error(`localWindowPreset 必须是 "4k" / "8k" / "32k" 之一（或 "" 关闭），收到：${JSON.stringify(config.localWindowPreset)}`)
  }
  config.localWindowPreset = presetName
  if (presetName) {
    applyPresetDefaultsForLoad(config, presetName)
    const windowTokens = Number(config.maxContextTokens)
    const maxTokens = Number(config.maxTokens)
    if (Number.isFinite(windowTokens) && Number.isFinite(maxTokens) && maxTokens >= windowTokens) {
      throw new Error(`localWindowPreset="${presetName}" 下 maxTokens=${maxTokens} 必须小于 maxContextTokens=${windowTokens}（输出预留会吃光整个上下文窗口）；请调小 maxTokens 或换更大预设`)
    }
  }

  if (config.workingMemoryMode === undefined || config.workingMemoryMode === null || config.workingMemoryMode === '') {
    config.workingMemoryMode = 'off'
  }
  if (!WORKING_MEMORY_MODES.includes(config.workingMemoryMode)) {
    throw new Error(
      'workingMemoryMode 必须是 "off"（关闭）、"auto"（按窗口与工具探测自动选档）或 "small" / "standard" / "large" / "xlarge" 之一，收到：' +
      JSON.stringify(config.workingMemoryMode),
    )
  }

  if (config.selfCorrectionMode === undefined || config.selfCorrectionMode === '') config.selfCorrectionMode = 'off'
  if (!SELF_CORRECTION_MODES.includes(config.selfCorrectionMode)) {
    throw new Error(`selfCorrectionMode 必须是 "off"（不自纠重试）、"direct"（P11 原上下文直接重试）或 "feedback-refine"（P15 独立结构化反馈+精炼）之一，收到：${JSON.stringify(config.selfCorrectionMode)}`)
  }

  if (config.selfCorrectionMaxRounds === undefined) config.selfCorrectionMaxRounds = 2
  if (!Number.isInteger(config.selfCorrectionMaxRounds) || config.selfCorrectionMaxRounds < 1 || config.selfCorrectionMaxRounds > 10) {
    throw new Error(`selfCorrectionMaxRounds 必须是 1–10 的整数，收到：${JSON.stringify(config.selfCorrectionMaxRounds)}`)
  }

  for (const key of ['selfCorrectionVerifyCommand', 'selfCorrectionFeedbackModel']) {
    if (config[key] === undefined || config[key] === null) config[key] = ''
    if (typeof config[key] !== 'string') throw new Error(`${key} 必须是字符串，收到：${typeof config[key]}`)
  }

  return config
}
