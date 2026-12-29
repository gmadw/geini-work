// 模型面板的「自动探测」结果：渲染候选模型行，并管理探测到的上下文长度。
// /api/models 的 details 里每个模型带 maxContextTokens（没有为 null）；选中或手填模型 ID 时
// 把它填进「上下文长度」字段作为默认值，保存后成为这条模型的 maxContextTokens。
// 只覆盖留空或上次自动填入的值，人手填过的、编辑旧条目带来的显式值不覆盖。
export function createModelDetect({ container, tuning, contextInput }) {
  let items = []
  let contextAuto = false

  function clearAutoContext() {
    if (!contextAuto) return
    tuning.setContextValue('')
    contextAuto = false
  }

  function reset() {
    items = []
    clearAutoContext()
    container.replaceChildren()
    container.classList.add('hidden')
  }

  function load(payload) {
    const contexts = new Map()
    for (const item of payload?.details ?? []) {
      const id = String(item?.id ?? '').trim()
      const context = Number(item?.maxContextTokens)
      if (id) contexts.set(id, Number.isFinite(context) && context > 0 ? Math.floor(context) : 0)
    }
    items = (payload?.models ?? []).map(id => ({ id, maxContextTokens: contexts.get(id) || null }))
    return items
  }

  function find(id) {
    return items.find(item => item.id === id) ?? null
  }

  function count() {
    return items.length
  }

  function withContext() {
    return items.filter(item => item.maxContextTokens).length
  }

  function applyContext(value) {
    const next = Number(value) > 0 ? Math.floor(Number(value)) : 0
    if (!contextAuto && tuning.contextValue().trim()) return null
    if (!next) {
      clearAutoContext()
      return null
    }
    tuning.setContextValue(next)
    contextAuto = true
    return next
  }

  function markCurrent(id) {
    for (const node of container.children) node.classList.toggle('is-current', node.dataset.model === id)
  }

  function render(picked, onPick) {
    container.replaceChildren()
    for (const item of items) {
      const { id } = item
      const context = Number(item.maxContextTokens) > 0 ? Math.floor(Number(item.maxContextTokens)) : null
      const button = document.createElement('button')
      button.type = 'button'
      button.className = `provider-model${id === picked ? ' is-current' : ''}`
      button.dataset.model = id
      button.title = context ? `${id} · 上下文长度 ${context}` : id
      const label = document.createElement('span')
      label.textContent = id
      button.append(label)
      button.addEventListener('click', () => onPick(id, context))
      container.append(button)
    }
    container.classList.toggle('hidden', items.length === 0)
  }

  function resetContextAuto() {
    contextAuto = false
  }

  // 人手改过上下文长度后，探测值不再覆盖它。
  contextInput?.addEventListener('input', resetContextAuto)

  return { reset, load, find, count, withContext, applyContext, render, markCurrent, resetContextAuto }
}