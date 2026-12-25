// 思考档案的共享常量与纯函数：只放基础结构和档位换算，厂商差异在 thinking-families.ts。
export const QWEN_BUDGET = { min: 1, max: 262144 }
export const LEGACY_CLAUDE_BUDGETS = { low: 1024, medium: 8192, high: 16384, max: 32768 }
export const REASONING_EFFORT_VALUES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function profile(data) {
  return {
    controllable: true,
    effortControl: true,
    alwaysThinking: false,
    adaptive: false,
    legacyBudget: false,
    budget: null,
    off: 'omit',
    family: 'generic',
    label: 'OpenAI-compatible',
    ...data,
  }
}

export function tail(model) {
  return String(model ?? '').trim().toLowerCase().split('/').pop() || ''
}

export function levelOfEffort(raw) {
  const effort = String(raw ?? 'medium').trim().toLowerCase()
  if (effort === 'low' || effort === 'minimal') return 'low'
  if (effort === 'high') return 'high'
  if (effort === 'xhigh' || effort === 'max') return 'max'
  return 'medium'
}

function effortKey(raw) {
  const value = String(raw ?? 'medium').trim().toLowerCase()
  return REASONING_EFFORT_VALUES.includes(value) ? value : 'medium'
}

export function effortFor(pr, raw) {
  const key = effortKey(raw)
  if (pr.efforts?.[key] !== undefined) return pr.efforts[key]
  if (pr.efforts?.low !== undefined && key === 'minimal') return pr.efforts.low
  return pr.efforts?.high ?? pr.efforts?.medium ?? 'medium'
}