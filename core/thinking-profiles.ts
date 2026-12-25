// 模型族思考能力表：按 2026-12 各厂商官方文档整理 effort 折叠规则、关闭方式与预算支持，
// 供 core/thinking.js 拼请求参数、界面生成实际请求说明；纯数据与纯函数，不碰网络与文件。

export const QWEN_BUDGET = { min: 1, max: 262144 }
export const LEGACY_CLAUDE_BUDGETS = { low: 1024, medium: 8192, high: 16384, max: 32768 }
export const REASONING_EFFORT_VALUES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function profile(data) {
  return {
    controllable: true,
    adaptive: false,
    legacyBudget: false,
    budget: null,
    off: 'omit',
    family: 'generic',
    label: 'OpenAI-compatible',
    ...data,
  }
}

function tail(model) {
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

function gptProfile(id) {
  const match = /^(?:gpt|chatgpt)-(\d+)(?:[.-](\d+))?/.exec(id)
  if (!match) {
    if (/^o[134](?:[-.]|$)/.test(id)) {
      return profile({
        family: 'openai',
        label: 'OpenAI',
        efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
        off: 'effort_low',
      })
    }
    return null
  }
  const major = Number(match[1])
  const minor = Number(match[2] ?? 0)
  if (major >= 6) {
    return profile({
      family: 'openai',
      label: 'OpenAI',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      // GPT-6.3-Astra 不支持 none，关闭时只能压到最低档 low。
      off: /astra/.test(id) ? 'effort_low' : 'effort_none',
    })
  }
  if (major === 5 && minor >= 2) {
    return profile({
      family: 'openai',
      label: 'OpenAI',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      off: 'effort_none',
    })
  }
  if (major === 5 && minor === 1) {
    return profile({
      family: 'openai',
      label: 'OpenAI',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      off: 'effort_none',
    })
  }
  if (major === 5) {
    return profile({
      family: 'openai',
      label: 'OpenAI',
      efforts: { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      off: 'effort_minimal',
    })
  }
  return profile({
    family: 'openai',
    label: 'OpenAI',
    efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
    off: 'effort_low',
  })
}

function grokProfile(id) {
  if (!/^grok/.test(id)) return null
  const match = /^grok-(\d+)(?:[.-](\d+))?/.exec(id)
  const major = match ? Number(match[1]) : 4
  const minor = match && match[2] ? Number(match[2]) : 0
  if (major === 4 && minor >= 6) {
    return profile({
      family: 'grok',
      label: 'Grok',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      off: 'effort_low',
    })
  }
  if (major === 4 && minor === 3) {
    return profile({
      family: 'grok',
      label: 'Grok',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      off: 'effort_none',
    })
  }
  return profile({
    family: 'grok',
    label: 'Grok',
    efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
    off: 'effort_low',
  })
}

function claudeInfo(id) {
  if (!id.includes('claude')) return null
  const match = /claude-(?:(?:opus|sonnet|haiku|fable|mythos)[-.]?)?(\d+)(?:[.-](\d{1,2})(?!\d))?/.exec(id)
  const role = /(opus|sonnet|haiku|fable|mythos)/.exec(id)?.[1] ?? ''
  const major = match ? Number(match[1]) : (/fable|mythos/.test(id) ? 5 : 4)
  const minor = match && match[2] ? Number(match[2]) : 0
  const modern = major > 4 || (major === 4 && minor >= 7)
  if (!modern) return { adaptive: false }
  let off = 'omit'
  if (role === 'fable' || role === 'mythos') off = 'adaptive_low'
  else if (major === 5) off = role === 'sonnet' && minor === 0 ? 'disabled' : 'adaptive_low'
  return { adaptive: true, off }
}

function claudeProfile(id) {
  const info = claudeInfo(id)
  if (!info) {
    // 未知的 Anthropic 兼容端点：沿用旧式 budget_tokens，用户可显式填写预算覆盖档位默认值。
    return profile({
      family: 'anthropic',
      label: 'Anthropic-compatible',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      off: 'omit',
      legacyBudget: true,
    })
  }
  if (info.adaptive) {
    return profile({
      family: 'claude',
      label: 'Claude',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      off: info.off,
      adaptive: true,
    })
  }
  return profile({
    family: 'claude',
    label: 'Claude',
    efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
    off: 'omit',
    legacyBudget: true,
  })
}

function minimaxProfile() {
  return profile({
    family: 'minimax',
    label: 'MiniMax',
    controllable: false,
    off: 'omit',
    efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'max' },
  })
}

function qwenProfile() {
  return profile({
    family: 'qwen',
    label: 'Qwen',
    efforts: { minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
    off: 'enable_thinking_false',
    budget: QWEN_BUDGET,
  })
}

function deepseekProfile() {
  return profile({
    family: 'deepseek',
    label: 'DeepSeek',
    efforts: { minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
    off: 'thinking_disabled',
  })
}

function chatProfile(model) {
  const id = tail(model)
  if (!id) {
    return profile({
      family: 'generic',
      label: 'OpenAI-compatible',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      off: 'effort_none',
    })
  }
  if (/minimax|abab/.test(id)) return minimaxProfile()
  if (/deepseek/.test(id)) return deepseekProfile()
  if (/glm/.test(id)) {
    if (/glm[-_.]?5[-_.]?[34]/.test(id)) {
      return profile({
        family: 'glm',
        label: 'GLM',
        efforts: { minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
        off: 'effort_low',
      })
    }
    if (/glm[-_.]?5[-_.]?2/.test(id)) {
      return profile({
        family: 'glm',
        label: 'GLM',
        efforts: { minimal: 'high', low: 'high', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
        off: 'thinking_disabled',
      })
    }
    return profile({
      family: 'glm',
      label: 'GLM',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      off: 'thinking_disabled',
    })
  }
  if (/qwen|qwq|qvq/.test(id)) return qwenProfile()
  if (/kimi|moonshot/.test(id)) {
    const flash = /k3[.-]?2.*flash/.test(id)
    return profile({
      family: 'kimi',
      label: 'Kimi',
      efforts: flash
        ? { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
        : { minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
      off: 'effort_low',
    })
  }
  if (/doubao|seed-evolving/.test(id)) {
    if (/seed-evolving/.test(id)) {
      return profile({
        family: 'doubao',
        label: 'Doubao',
        efforts: { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
        off: 'thinking_disabled',
      })
    }
    return profile({
      family: 'doubao',
      label: 'Doubao',
      efforts: { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      off: 'thinking_disabled',
    })
  }
  return gptProfile(id) ?? grokProfile(id) ?? profile({
    family: 'generic',
    label: 'OpenAI-compatible',
    efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
    off: 'effort_none',
  })
}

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
  if (kind === 'dashscope') return qwenProfile()
  if (kind === 'anthropic') {
    const id = tail(model)
    if (/minimax|abab/.test(id)) return minimaxProfile()
    // DeepSeek 的 Anthropic 兼容端点用自己的 output_config.effort，不是 Claude 的 budget_tokens。
    if (/deepseek/.test(id)) return deepseekProfile()
    return claudeProfile(id)
  }
  return chatProfile(model)
}

export function thinkingBudgetSpec(provider, model) {
  const pr = thinkingProfile(provider, model)
  if (pr.budget) return { ...pr.budget, legacy: false }
  if (pr.legacyBudget) return { min: 1024, max: null, legacy: true }
  return null
}