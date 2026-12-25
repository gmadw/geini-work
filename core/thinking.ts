// 思考强度内核：档位是 effort 语义（默认 / 关闭 / 低 / 中 / 高 / 最高），
// 不再把「中 / 高 / 最高」写死成 8K / 16K / 32K token：2026-12 各家官方文档里，
// 除 Qwen 的 thinking_budget 外基本都只公开 effort 档位与折叠映射；只有旧版 Claude 的
// thinking.budget_tokens 需要具体数值。模型族数据在 core/thinking-profiles.js。
import {
  LEGACY_CLAUDE_BUDGETS,
  effortFor,
  levelOfEffort,
  thinkingBudgetSpec,
  thinkingProfile,
} from './thinking-profiles.ts'

export { REASONING_EFFORT_VALUES } from './thinking-profiles.ts'
export { thinkingBudgetSpec } from './thinking-profiles.ts'

export const THINKING_LEVELS = ['auto', 'off', 'low', 'medium', 'high', 'max']

// 档位 → 配置三件套。预算不跟着档位走：只有显式填写预算的模型（Qwen / 旧版 Claude）才发送预算。
export const THINKING_PATCH = {
  auto: { thinkingMode: 'auto' },
  off: { thinkingMode: 'off' },
  low: { thinkingMode: 'on', reasoningEffort: 'low' },
  medium: { thinkingMode: 'on', reasoningEffort: 'medium' },
  high: { thinkingMode: 'on', reasoningEffort: 'high' },
  max: { thinkingMode: 'on', reasoningEffort: 'max' },
}

export const THINKING_LABELS = {
  auto: '默认',
  off: '关闭',
  low: '低',
  medium: '中',
  high: '高',
  max: '最高',
}

export const THINKING_HINTS = {
  auto: '不发思考参数，按模型默认',
  off: '尽量关闭思考；始终思考的模型会降到最低档',
  low: '低强度：偏省 token 与延迟',
  medium: '中强度：日常任务平衡',
  high: '高强度：复杂推理与调试',
  max: '最高强度：使用该模型允许的最高档',
}

export function thinkingLevel(config: any = {}) {
  if (config.thinkingMode === 'off') return 'off'
  if (config.thinkingMode !== 'on') return 'auto'
  return levelOfEffort(config.reasoningEffort)
}

export function thinkingPatch(level) {
  const patch = THINKING_PATCH[level]
  if (!patch) throw new Error(`思考强度必须是以下值之一：${THINKING_LEVELS.join(', ')}`)
  return { ...patch }
}

function explicitBudget(raw, range) {
  if (!range) return null
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) return null
  if (range.max) return Math.min(range.max, Math.max(range.min, value))
  return value
}

function offChatFields(pr) {
  if (pr.off === 'thinking_disabled') return { thinking: { type: 'disabled' } }
  if (pr.off === 'enable_thinking_false') return { enable_thinking: false }
  if (pr.off === 'effort_none') return { reasoning_effort: 'none' }
  if (pr.off === 'effort_minimal') return { reasoning_effort: 'minimal' }
  if (pr.off === 'effort_low') return { reasoning_effort: 'low' }
  if (pr.off === 'effort_no_think') return { reasoning_effort: 'no_think' }
  return {}
}

function thinkingEnabled(pr: any, extra: any = {}) {
  return { type: 'enabled', ...(pr.preserve ? { clear_thinking: false } : {}), ...extra }
}

export function chatThinkingFields(config: any = {}) {
  const pr = thinkingProfile('openai', config.model)
  if (!pr.controllable) return {}
  if (pr.family === 'kimi' && pr.switch === 'none') return {}
  if (config.thinkingMode === 'off') return offChatFields(pr)
  if (config.thinkingMode !== 'on') return {}
  if (pr.family === 'qwen') {
    const budget = explicitBudget(config.thinkingBudgetTokens, pr.budget)
    // qwen4-max 不能同时设置 reasoning_effort 与 thinking_budget：填了预算就只发预算。
    if (budget) return { enable_thinking: true, thinking_budget: budget }
    return { enable_thinking: true, reasoning_effort: effortFor(pr, config.reasoningEffort) }
  }
  // DeepSeek OpenAI 格式：开关走 thinking.type，强度走 reasoning_effort。
  if (pr.family === 'deepseek') {
    return { thinking: { type: 'enabled' }, reasoning_effort: effortFor(pr, config.reasoningEffort) }
  }
  // GLM：5.3/5.4 强制思考并带 clear_thinking=false；4.x/5.1 只发 thinking.type 开关。
  if (pr.family === 'glm') {
    const thinking = thinkingEnabled(pr)
    return pr.effortControl
      ? { thinking, reasoning_effort: effortFor(pr, config.reasoningEffort) }
      : { thinking }
  }
  // Kimi：K3 用 reasoning_effort；K2.6/K2.5 用 thinking.type（K2.6 额外 keep=all）。
  if (pr.family === 'kimi') {
    if (pr.switch === 'thinking') {
      return { thinking: thinkingEnabled(pr, pr.keep ? { keep: 'all' } : {}) }
    }
    return { reasoning_effort: effortFor(pr, config.reasoningEffort) }
  }
  // 豆包：显式开启 thinking.type，再按模型支持给 reasoning_effort。
  if (pr.family === 'doubao') {
    const thinking = { type: 'enabled' }
    return pr.effortControl
      ? { thinking, reasoning_effort: effortFor(pr, config.reasoningEffort) }
      : { thinking }
  }
  // MiniMax M3 使用 thinking.type=adaptive/disabled，不接收 reasoning_effort。
  if (pr.family === 'minimax') {
    if (pr.switch === 'minimax_m3') return { thinking: { type: 'adaptive' } }
    return pr.effortControl ? { reasoning_effort: effortFor(pr, config.reasoningEffort) } : {}
  }
  if (pr.effortControl === false) return {}
  return { reasoning_effort: effortFor(pr, config.reasoningEffort) }
}

export function responsesThinkingFields(config: any = {}) {
  const pr = thinkingProfile('responses', config.model)
  if (!pr.controllable || pr.switch === 'none') return {}
  if (config.thinkingMode === 'off') {
    if (pr.off === 'effort_none' || pr.off === 'thinking_disabled' || pr.off === 'enable_thinking_false' || pr.off === 'effort_no_think') {
      return { reasoning: { effort: 'none' } }
    }
    if (pr.off === 'effort_minimal') return { reasoning: { effort: 'minimal' } }
    if (pr.off === 'effort_low') return { reasoning: { effort: 'low' } }
    return {}
  }
  if (config.thinkingMode !== 'on') return {}
  if (pr.family === 'minimax' && pr.switch === 'minimax_m3') return { reasoning: { effort: 'medium' } }
  return { reasoning: { effort: effortFor(pr, config.reasoningEffort) } }
}

export function dashScopeThinkingFields(config: any = {}) {
  const pr = thinkingProfile('dashscope', config.model)
  if (!pr.controllable || pr.switch === 'none') return {}
  if (config.thinkingMode === 'off') {
    if (pr.off === 'thinking_disabled' || pr.off === 'enable_thinking_false' || pr.off === 'effort_none' || pr.off === 'effort_no_think') {
      return { enable_thinking: false }
    }
    if (pr.off === 'effort_low') {
      return pr.family === 'qwen'
        ? { enable_thinking: false }
        : { enable_thinking: true, reasoning_effort: 'low' }
    }
    if (pr.off === 'effort_minimal') return { enable_thinking: true, reasoning_effort: 'minimal' }
    return {}
  }
  if (config.thinkingMode !== 'on') return {}
  if (pr.family === 'qwen' || pr.family === 'generic') {
    const budget = explicitBudget(config.thinkingBudgetTokens, pr.budget)
    if (budget) return { enable_thinking: true, thinking_budget: budget }
    return { enable_thinking: true, reasoning_effort: effortFor(pr, config.reasoningEffort) }
  }
  if (pr.effortControl === false) return pr.alwaysThinking ? {} : { enable_thinking: true }
  const budget = explicitBudget(config.thinkingBudgetTokens, pr.budget)
  if (budget) return { enable_thinking: true, thinking_budget: budget }
  return { enable_thinking: true, reasoning_effort: effortFor(pr, config.reasoningEffort) }
}

export function anthropicThinkingFields(config: any = {}) {
  const pr = thinkingProfile('anthropic', config.model)
  if (!pr.controllable) return {}
  // DeepSeek Anthropic 格式：thinking.type 开关 + output_config.effort；不要发送 budget_tokens。
  if (pr.family === 'deepseek') {
    if (config.thinkingMode === 'off') return { thinking: { type: 'disabled' } }
    if (config.thinkingMode !== 'on') return {}
    return { thinking: { type: 'enabled' }, output_config: { effort: effortFor(pr, config.reasoningEffort) } }
  }
  // MiniMax Anthropic 兼容端点：M3 用 adaptive/disabled；M3.1-Flash / M4 始终思考，用 output_config.effort。
  if (pr.family === 'minimax') {
    if (config.thinkingMode === 'auto') return {}
    if (pr.switch === 'minimax_m3') {
      return config.thinkingMode === 'off'
        ? { thinking: { type: 'disabled' } }
        : { thinking: { type: 'adaptive' } }
    }
    if (config.thinkingMode === 'off') return { output_config: { effort: 'low' } }
    return { output_config: { effort: effortFor(pr, config.reasoningEffort) } }
  }
  if (pr.adaptive) {
    if (config.thinkingMode === 'auto') return {}
    if (config.thinkingMode === 'off') {
      if (pr.off === 'disabled') return { thinking: { type: 'disabled' } }
      if (pr.off === 'adaptive_low') return { output_config: { effort: 'low' } }
      return {}
    }
    return {
      thinking: { type: 'adaptive' },
      output_config: { effort: effortFor(pr, config.reasoningEffort) },
    }
  }
  if (config.thinkingMode !== 'on') return {}
  const level = levelOfEffort(config.reasoningEffort)
  const explicit = Number(config.thinkingBudgetTokens)
  const requested = Number.isInteger(explicit) && explicit > 0
    ? explicit
    : LEGACY_CLAUDE_BUDGETS[level] ?? LEGACY_CLAUDE_BUDGETS.medium
  let budget = Math.max(1024, Math.floor(requested))
  const maxTokens = Number(config.maxTokens)
  // 旧式 thinking.budget_tokens 必须小于 max_tokens；边界太小就贴到 max_tokens 前一格。
  if (Number.isInteger(maxTokens) && maxTokens > 0 && budget >= maxTokens) {
    budget = Math.max(1, maxTokens - 1)
  }
  return { thinking: { type: 'enabled', budget_tokens: budget } }
}

function effortValue(fields) {
  return fields.reasoning_effort ?? fields.reasoning?.effort ?? fields.output_config?.effort ?? null
}

// 档位被模型的能力上限或官方映射压缩时，把「为什么和上一档一样」写在说明里。
function foldPrefix(pr, level, fields, label) {
  if (level === 'auto' || level === 'off') return ''
  const value = effortValue(fields)
  if (!value || value === level) return ''
  if (level === 'max') {
    return pr.family === 'generic'
      ? `未识别该模型的更高档位，按 ${value} 保守发送 · `
      : `该模型最高支持 ${value}，按 ${value} 发送 · `
  }
  return `该模型把${label}档映射为 ${value}，按 ${value} 发送 · `
}

function describeFields(pr, fields, level) {
  if (pr.alwaysThinking && Object.keys(fields).length === 0) {
    return '该模型始终思考，不支持思考开关、档位或预算'
  }
  if (level === 'off') {
    if (fields.thinking?.type === 'disabled') return '发送 thinking.type=disabled'
    if (fields.enable_thinking === false) return '发送 enable_thinking=false'
    if (fields.reasoning_effort === 'none') return '发送 reasoning_effort=none'
    if (fields.reasoning_effort === 'minimal') return '发送 reasoning_effort=minimal'
    if (fields.reasoning_effort === 'no_think') return '发送 reasoning_effort=no_think'
    if (fields.reasoning_effort === 'low') return '该模型始终思考，将按最低档 low 发送'
    if (fields.reasoning?.effort === 'none') return '发送 reasoning.effort=none'
    if (fields.reasoning?.effort === 'minimal' || fields.reasoning?.effort === 'low') {
      return `该模型始终思考，将按最低档 ${fields.reasoning.effort} 发送`
    }
    if (fields.output_config?.effort === 'low') return '该模型始终思考，将按最低档 low 发送'
    return '不发送思考参数，模型默认不思考'
  }
  if (fields.thinking?.type === 'adaptive') {
    return fields.output_config?.effort
      ? `adaptive thinking · output_config.effort=${fields.output_config.effort}（官方不公开 token 预算）`
      : 'thinking.type=adaptive（官方不公开 token 预算）'
  }
  if (fields.thinking?.type === 'enabled' && fields.output_config?.effort) {
    return `thinking.type=enabled · output_config.effort=${fields.output_config.effort}（官方不公开 token 预算）`
  }
  if (fields.thinking?.type === 'enabled' && fields.reasoning_effort) {
    const clear = fields.thinking.clear_thinking === false ? ' · clear_thinking=false' : ''
    return `thinking.type=enabled${clear} · reasoning_effort=${fields.reasoning_effort}（官方不公开 token 预算）`
  }
  if (fields.thinking?.type === 'enabled' && fields.thinking.keep === 'all') {
    return 'thinking.type=enabled · keep=all（官方不公开 token 预算）'
  }
  if (fields.thinking?.type === 'enabled') return 'thinking.type=enabled（官方不公开 token 预算）'
  if (fields.thinking?.budget_tokens) return `thinking.budget_tokens=${fields.thinking.budget_tokens} tokens`
  if (fields.thinking_budget) {
    return `enable_thinking=true · thinking_budget=${fields.thinking_budget} tokens（填写预算时不发送 reasoning_effort）`
  }
  if (fields.enable_thinking === true && fields.reasoning_effort) {
    return `enable_thinking=true · reasoning_effort=${fields.reasoning_effort}（不发送固定 token 预算）`
  }
  if (fields.reasoning?.effort) {
    return `reasoning.effort=${fields.reasoning.effort}（官方不公开 token 预算）`
  }
  if (fields.reasoning_effort) {
    return `reasoning_effort=${fields.reasoning_effort}（官方不公开 token 预算）`
  }
  return '不发送思考参数，按模型默认'
}

// 模型面板里那句实际请求说明：把档位、模型与预算折算成会发出去的参数，不再写死假预算数字。
export function describeThinking({ provider = '', model = '', level = 'auto', budgetTokens = 0, maxTokens }: any = {}) {
  const safeLevel = THINKING_LEVELS.includes(level) ? level : 'auto'
  const label = THINKING_LABELS[safeLevel]
  if (safeLevel === 'auto') return `${label}：不发思考参数，按模型默认。`
  const pr = thinkingProfile(provider, model)
  const config: any = {
    model,
    maxTokens,
    thinkingMode: safeLevel === 'off' ? 'off' : 'on',
    reasoningEffort: safeLevel === 'off' ? 'medium' : safeLevel,
    thinkingBudgetTokens: Number(budgetTokens) || 0,
  }
  let fields = {}
  if (provider === 'anthropic') fields = anthropicThinkingFields(config)
  else if (provider === 'dashscope') fields = dashScopeThinkingFields(config)
  else if (provider === 'responses') fields = responsesThinkingFields(config)
  else if (provider === 'zai-agent') fields = {}
  else fields = chatThinkingFields(config)
  return `${label}：${foldPrefix(pr, safeLevel, fields, label)}${describeFields(pr, fields, safeLevel)}。`
}
