// 模型族思考能力入口：按协议分派到对应厂商档案；具体映射与参数形态见 thinking-families.ts。
import {
  QWEN_BUDGET,
  LEGACY_CLAUDE_BUDGETS,
  REASONING_EFFORT_VALUES,
  profile,
  tail,
  effortFor,
  levelOfEffort,
} from './thinking-profile-base.ts'
import {
  chatModelProfile,
  claudeProfile,
  deepseekProfile,
  minimaxProfile,
  qwenProfile,
  unknownAnthropicProfile,
} from './thinking-families.ts'

export { QWEN_BUDGET, LEGACY_CLAUDE_BUDGETS, REASONING_EFFORT_VALUES, effortFor, levelOfEffort }

export function thinkingProfile(provider, model) {
  const kind = String(provider ?? '').trim()
  if (kind === 'zai-agent') {
    return profile({
      family: 'unmanaged',
      label: 'Agent Chat',
      controllable: false,
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
    })
  }
  if (kind === 'dashscope') {
    const id = tail(model)
    if (/qwen|qwq|qvq|deepseek|glm|kimi|moonshot|minimax|abab/.test(id)) return chatModelProfile(model)
    return qwenProfile()
  }
  if (kind === 'anthropic') {
    const id = tail(model)
    if (/minimax|abab/.test(id)) return minimaxProfile(id)
    // DeepSeek 的 Anthropic 兼容端点用自己的 output_config.effort，不是 Claude 的 budget_tokens。
    if (/deepseek/.test(id)) return deepseekProfile()
    if (id.includes('claude')) return claudeProfile(id)
    return unknownAnthropicProfile()
  }
  return chatModelProfile(model)
}

export function thinkingBudgetSpec(provider, model) {
  const pr = thinkingProfile(provider, model)
  if (pr.budget) return { ...pr.budget, legacy: false }
  if (pr.legacyBudget) return { min: 1024, max: null, legacy: true }
  return null
}