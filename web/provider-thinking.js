// 模型设置里「思考强度 + 可选预算」这一小组：单选档位、预算输入与说明文字。
// 独立成模块，provider-tuning 保持在既有行数基线内；说明按模型族实际发送的参数生成。
import { describeThinking, thinkingBudgetSpec } from '/core/thinking.ts'

export function createThinkingControls({ body, budget, note, type, modelInput }) {
  const radios = () => [...body.querySelectorAll('input[type="radio"]')]
  let modelInfo = { provider: '', model: '' }
  let budgetSpec = null

  const selectedLevel = () => radios().find(radio => radio.checked)?.value ?? 'auto'

  function refreshNote() {
    const raw = budget?.value.trim() ?? ''
    const budgetTokens = /^\d+$/.test(raw) ? Number(raw) : 0
    note.textContent = describeThinking({
      provider: modelInfo.provider,
      model: modelInfo.model,
      level: selectedLevel(),
      budgetTokens,
    })
  }

  function setThinking(level) {
    for (const radio of radios()) radio.checked = radio.value === level
    refreshNote()
  }

  // 换了模型 / 协议，预算输入是否可用、能填多少都跟着模型族走。
  function setModel(provider, modelId) {
    modelInfo = { provider: String(provider ?? ''), model: String(modelId ?? '') }
    budgetSpec = thinkingBudgetSpec(modelInfo.provider, modelInfo.model)
    if (budget) {
      budget.disabled = !budgetSpec
      budget.placeholder = budgetSpec
        ? (budgetSpec.legacy ? '留空按档位默认' : '由模型决定')
        : '该模型不支持自定义预算'
      if (budgetSpec) {
        budget.min = String(budgetSpec.min)
        if (budgetSpec.max) budget.max = String(budgetSpec.max)
        else budget.removeAttribute('max')
      } else {
        budget.value = ''
      }
    }
    refreshNote()
  }

  function setBudget(tokens) {
    if (budget) budget.value = Number(tokens) > 0 ? String(tokens) : ''
  }

  function readBudget() {
    if (!budget || budget.disabled) return null
    const text = budget.value.trim()
    if (!text) return null
    const value = Number(text)
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error('思考预算必须是正整数，留空则由模型决定。')
    }
    if (budgetSpec?.min && value < budgetSpec.min) {
      throw new Error(`思考预算不能小于 ${budgetSpec.min}。`)
    }
    if (budgetSpec?.max && value > budgetSpec.max) {
      throw new Error(`思考预算不能超过 ${budgetSpec.max}。`)
    }
    return value
  }

  function bind() {
    for (const radio of radios()) {
      radio.addEventListener('change', () => setThinking(selectedLevel()))
    }
    budget?.addEventListener('input', refreshNote)
    type?.addEventListener('change', () => setModel(type.value, modelInput?.value.trim() ?? ''))
    modelInput?.addEventListener('input', () => setModel(type?.value ?? '', modelInput.value.trim()))
  }

  return { selectedLevel, setThinking, setModel, setBudget, readBudget, bind }
}