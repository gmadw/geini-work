// 各模型族的思考能力档案（2026-12 官方文档）：只描述参数形态与映射，不发送请求。
import { profile, tail } from './thinking-profile-base.ts'

const STD = { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' }
const STD_MAX = { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
const LOW_TO_HIGH = { minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' }

function gptProfile(id) {
  const match = /^(?:gpt|chatgpt)-(\d+)(?:[.-](\d+))?/.exec(id)
  if (!match) {
    if (/^o[134](?:[-.]|$)/.test(id)) return profile({ family: 'openai', label: 'OpenAI', efforts: STD, off: 'effort_low' })
    return null
  }
  const major = Number(match[1])
  const minor = Number(match[2] ?? 0)
  if (major >= 6) {
    return profile({
      family: 'openai',
      label: 'OpenAI',
      efforts: STD_MAX,
      // GPT-6.3-Astra 不支持 none，关闭时只能压到最低档 low。
      off: /astra/.test(id) ? 'effort_low' : 'effort_none',
    })
  }
  if (major === 5 && minor >= 2) {
    return profile({ family: 'openai', label: 'OpenAI', efforts: { ...STD, xhigh: 'xhigh', max: 'xhigh' }, off: 'effort_none' })
  }
  if (major === 5 && minor === 1) return profile({ family: 'openai', label: 'OpenAI', efforts: STD, off: 'effort_none' })
  if (major === 5) {
    return profile({ family: 'openai', label: 'OpenAI', efforts: { ...STD, minimal: 'minimal' }, off: 'effort_minimal' })
  }
  return profile({ family: 'openai', label: 'OpenAI', efforts: STD, off: 'effort_low' })
}

function grokProfile(id) {
  if (!/^grok/.test(id)) return null
  const match = /^grok-(\d+)(?:[.-](\d+))?/.exec(id)
  const major = match ? Number(match[1]) : 4
  const minor = match && match[2] ? Number(match[2]) : 0
  if (major === 4 && minor >= 6) {
    return profile({ family: 'grok', label: 'Grok', alwaysThinking: true, efforts: { ...STD, xhigh: 'xhigh', max: 'xhigh' }, off: 'effort_low' })
  }
  if (major === 4 && minor === 3) return profile({ family: 'grok', label: 'Grok', efforts: STD, off: 'effort_none' })
  return profile({ family: 'grok', label: 'Grok', alwaysThinking: true, efforts: STD, off: 'effort_low' })
}

function claudeProfile(id) {
  const match = /claude-(?:(?:opus|sonnet|haiku|fable|mythos)[-.]?)?(\d+)(?:[.-](\d{1,2})(?!\d))?/.exec(id)
  const role = /(opus|sonnet|haiku|fable|mythos)/.exec(id)?.[1] ?? ''
  const major = match ? Number(match[1]) : (/fable|mythos/.test(id) ? 5 : 4)
  const minor = match && match[2] ? Number(match[2]) : 0
  const modern = major > 4 || (major === 4 && minor >= 7)
  if (!modern) {
    // 旧版 Claude 用 thinking.budget_tokens，用户可显式填写预算覆盖档位默认值。
    return profile({ family: 'claude', label: 'Claude', efforts: STD, off: 'omit', legacyBudget: true })
  }
  let off = 'omit'
  if (role === 'fable' || role === 'mythos') off = 'adaptive_low'
  else if (major === 5) off = role === 'sonnet' && minor === 0 ? 'disabled' : 'adaptive_low'
  return profile({ family: 'claude', label: 'Claude', efforts: STD_MAX, off, adaptive: true })
}

// Anthropic 兼容端点上的未知模型：沿用旧式 budget_tokens，不误当成 Claude adaptive。
function unknownAnthropicProfile() {
  return profile({ family: 'anthropic', label: 'Anthropic-compatible', efforts: STD, off: 'omit', legacyBudget: true })
}

function minimaxProfile(id = '') {
  // M3.1-Flash / M4 始终思考但支持 low..max；M3 只用 adaptive/disabled；M2.x 无参数。
  if (/m3[.-]?1|m4/.test(id) && /^(?:minimax[-_.]?)?m[34](?:$|[-_.])/.test(id)) {
    return profile({ family: 'minimax', label: 'MiniMax', alwaysThinking: true, efforts: STD_MAX, off: 'effort_low' })
  }
  if (/^(?:minimax[-_.]?)?m3(?:$|[-_.])/.test(id)) {
    return profile({ family: 'minimax', label: 'MiniMax', effortControl: false, switch: 'minimax_m3', off: 'thinking_disabled', efforts: STD_MAX })
  }
  if (/^(?:minimax[-_.]?)?m4(?:$|[-_.])/.test(id)) {
    return profile({ family: 'minimax', label: 'MiniMax', alwaysThinking: true, efforts: STD_MAX, off: 'effort_low' })
  }
  return profile({ family: 'minimax', label: 'MiniMax', controllable: false, alwaysThinking: true, off: 'omit', efforts: STD_MAX })
}

function qwenProfile() {
  return profile({
    family: 'qwen',
    label: 'Qwen',
    efforts: { minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
    off: 'enable_thinking_false',
    budget: { min: 1, max: 262144 },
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

// GLM：5.3/5.4 强制思考且支持 low/high/max；5.2 支持开关与 effort；5.x 早期/4.x 只支持 thinking 开关。
function glmProfile(id) {
  const match = /glm[-_.]?(\d+)(?:[.-](\d+))?/.exec(id)
  const major = match ? Number(match[1]) : 4
  const minor = match && match[2] ? Number(match[2]) : 0
  if (major >= 5 && minor >= 3) {
    return profile({
      family: 'glm',
      label: 'GLM',
      alwaysThinking: true,
      preserve: true,
      efforts: { minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      off: 'effort_low',
    })
  }
  if (major === 5 && minor === 2) {
    return profile({
      family: 'glm',
      label: 'GLM',
      preserve: true,
      efforts: { minimal: 'high', low: 'high', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      off: 'thinking_disabled',
    })
  }
  return profile({ family: 'glm', label: 'GLM', effortControl: false, preserve: major >= 5, efforts: STD, off: 'thinking_disabled' })
}

// Kimi：K3 始终思考并用 reasoning_effort；K2.6 用 thinking.keep=all；K2.7 Code 始终思考无参数；K2.5 只支持开关。
function kimiProfile(id) {
  if (/k3[.-]?2.*flash/.test(id)) {
    return profile({
      family: 'kimi',
      label: 'Kimi',
      switch: 'effort',
      efforts: { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      off: 'effort_low',
    })
  }
  if (/k2[.-]?7[.-]?code/.test(id)) {
    return profile({ family: 'kimi', label: 'Kimi', alwaysThinking: true, effortControl: false, switch: 'none', off: 'omit', efforts: LOW_TO_HIGH })
  }
  if (/k2[.-]?6/.test(id)) {
    return profile({ family: 'kimi', label: 'Kimi', effortControl: false, switch: 'thinking', keep: true, off: 'thinking_disabled', efforts: LOW_TO_HIGH })
  }
  if (/k2[.-]?5/.test(id)) {
    return profile({ family: 'kimi', label: 'Kimi', effortControl: false, switch: 'thinking', off: 'thinking_disabled', efforts: LOW_TO_HIGH })
  }
  if (/^(?:kimi[-_.]?)?k3(?:$|[-_.])/.test(id)) {
    return profile({ family: 'kimi', label: 'Kimi', alwaysThinking: true, switch: 'effort', efforts: LOW_TO_HIGH, off: 'effort_low' })
  }
  if (/^moonshot-v1/.test(id)) {
    return profile({ family: 'moonshot', label: 'Moonshot', controllable: false, off: 'omit', efforts: STD })
  }
  return profile({ family: 'kimi', label: 'Kimi', effortControl: false, switch: 'thinking', off: 'thinking_disabled', efforts: LOW_TO_HIGH })
}

// 豆包：显式 thinking.type 开关 + reasoning_effort；seed-evolving / 2.2 / 2.1 / 2.0 的 max 都折叠到 high。
function doubaoProfile() {
  return profile({
    family: 'doubao',
    label: 'Doubao',
    switch: 'thinking',
    efforts: { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
    off: 'thinking_disabled',
  })
}

// Google Gemini 3/4：reasoning_effort 映射到 thinking_level；始终思考，off 降到 low。
function geminiProfile(id) {
  if (!/^gemini/.test(id)) return null
  if (/^gemini[-_.]?4[-_.]?(?:hydrogen|neon)/.test(id)) {
    return profile({ family: 'gemini', label: 'Gemini', alwaysThinking: true, efforts: { ...STD, xhigh: 'xhigh' }, off: 'effort_low' })
  }
  const pro3 = /^gemini[-_.]?3[-_.]?pro(?:$|[-_.])/.test(id) && !/3[.-]?1/.test(id)
  return profile({
    family: 'gemini',
    label: 'Gemini',
    alwaysThinking: true,
    efforts: pro3 ? { ...STD, medium: 'high' } : STD,
    off: 'effort_low',
  })
}

// 腾讯 TokenHub 混元 Hy3/Hy4：reasoning_effort 支持 high/low/no_think。
function hunyuanProfile(id) {
  if (/^hy4(?:$|[-_.])/.test(id)) {
    const high = { minimal: 'high', low: 'high', medium: 'high', high: 'high', xhigh: 'high', max: 'high' }
    return profile({ family: 'hunyuan', label: 'Hunyuan', efforts: high, off: 'effort_no_think' })
  }
  if (/^hy3(?:$|[-_.])/.test(id)) {
    return profile({
      family: 'hunyuan',
      label: 'Hunyuan',
      efforts: { minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'high' },
      off: 'effort_no_think',
    })
  }
  return null
}

// 文心 ERNIE 5.x：官方仅允许开启、不可关闭且 effort 不可调。
function ernieProfile(id) {
  if (!/^ernie[-_.]?5(?:$|[-_.])/.test(id)) return null
  return profile({ family: 'ernie', label: 'ERNIE', controllable: false, alwaysThinking: true, off: 'omit', efforts: STD })
}

// Mistral：Large 4 / Magistral 支持 low..high；Medium 3.5 / Small 4 仅公开 high/none。
function mistralProfile(id) {
  if (!/^(?:mistral|magistral|devstral|codestral)/.test(id)) return null
  if (/^(?:mistral-large-4|magistral)/.test(id)) return profile({ family: 'mistral', label: 'Mistral', efforts: STD, off: 'effort_none' })
  const high = { minimal: 'high', low: 'high', medium: 'high', high: 'high', xhigh: 'high', max: 'high' }
  return profile({ family: 'mistral', label: 'Mistral', efforts: high, off: 'effort_none' })
}

export function chatModelProfile(model) {
  const id = tail(model)
  if (!id) return profile({ family: 'generic', label: 'OpenAI-compatible', efforts: STD, off: 'effort_none' })
  if (/minimax|abab/.test(id)) return minimaxProfile(id)
  if (/deepseek/.test(id)) return deepseekProfile()
  if (/glm/.test(id)) return glmProfile(id)
  if (/qwen|qwq|qvq/.test(id)) return qwenProfile()
  if (/kimi|moonshot/.test(id)) return kimiProfile(id)
  if (/doubao|seed-evolving/.test(id)) return doubaoProfile()
  const special = geminiProfile(id) ?? hunyuanProfile(id) ?? ernieProfile(id) ?? mistralProfile(id)
  if (special) return special
  return gptProfile(id) ?? grokProfile(id) ?? profile({ family: 'generic', label: 'OpenAI-compatible', efforts: STD, off: 'effort_none' })
}

export { claudeProfile, deepseekProfile, minimaxProfile, qwenProfile, unknownAnthropicProfile }