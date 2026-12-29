// 模型面板的左页：已登记的模型。点一行切换过去，右侧两枚按钮分别是编辑与删除。
// 读写的是 ~/.geini/models.json（服务端代劳），面板自己不缓存条目。
import { icon, showToast } from './view.ts'
import { THINKING_LABELS, displayNameFor } from '/core/model-registry.ts'

const $ = selector => document.querySelector(selector)

export const PROVIDER_LABELS = {
  anthropic: 'Anthropic',
  openai: 'OpenAI 兼容',
  responses: 'OpenAI Responses',
  dashscope: 'DashScope 原生',
  'zai-agent': 'Agent Chat',
}

const hostOf = url => String(url ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '')

// 每一段各放一个文本节点：界面翻译按节点查表，把整行拼成一个字符串会让「思考 默认」这类片段匹配不到。
function metaLine(parts) {
  const meta = document.createElement('p')
  meta.className = 'model-meta'
  parts.forEach((part, index) => {
    if (index) meta.append(' · ')
    meta.append(String(part))
  })
  return meta
}

function badge(text, kind = '') {
  const node = document.createElement('span')
  node.className = `model-badge${kind ? ` ${kind}` : ''}`
  node.textContent = text
  return node
}

export function createModelRegistry({ api, onEdit, onChanged }) {
  const els = {
    list: $('#provider-registry'),
    status: $('#provider-list-status'),
  }

  let models = []
  let activeName = null
  let current = null
  let removeTimer: any = 0

  function setStatus(text, kind = '') {
    els.status.textContent = text
    els.status.className = `provider-status${kind ? ` is-${kind}` : ''}`
  }

  function buildRow(entry) {
    const row = document.createElement('article')
    const isActive = entry.name === activeName
    row.className = `model-row${isActive ? ' is-active' : ''}`
    row.dataset.name = entry.name
    row.tabIndex = 0
    row.title = isActive ? '当前正在使用这一条' : `点击切换到 ${entry.name}`

    const head = document.createElement('div')
    head.className = 'model-row-head'
    const name = document.createElement('span')
    name.className = 'model-name'
    name.textContent = entry.name
    head.append(name)
    if (isActive) head.append(badge('当前', 'is-on'))
    if (entry.supportsImages) head.append(badge('视觉'))
    if (!entry.apiKeySet) head.append(badge('无密钥'))

    const actions = document.createElement('span')
    actions.className = 'model-actions'
    const edit = document.createElement('button')
    edit.type = 'button'
    edit.className = 'icon-btn model-edit'
    edit.title = '编辑'
    edit.setAttribute('aria-label', `编辑 ${entry.name}`)
    edit.append(icon('edit'))
    edit.addEventListener('click', event => {
      event.stopPropagation()
      onEdit(entry)
    })
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'icon-btn model-del'
    remove.title = '删除'
    remove.setAttribute('aria-label', `删除 ${entry.name}`)
    remove.append(icon('trash'))
    remove.addEventListener('click', event => {
      event.stopPropagation()
      askRemove(entry, remove)
    })
    actions.append(edit, remove)
    head.append(actions)

    const id = document.createElement('p')
    id.className = 'model-id'
    id.textContent = entry.model
    id.title = entry.model

    const meta = metaLine([
      PROVIDER_LABELS[entry.provider] ?? entry.provider,
      hostOf(entry.baseUrl),
      `思考 ${THINKING_LABELS[entry.thinking] ?? entry.thinking}`,
    ])

    row.append(head, id, meta)
    row.addEventListener('click', () => activate(entry))
    row.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      activate(entry)
    })
    return row
  }

  // 当前配置不在登记表里：照样给它一行，点一下就能把它登记成一条新模型。
  // 名字按模型 ID 的末段显示（和管理页的命名规则一致），否则这一行只有「当前配置」四个字，
  // 用户看不出它在用哪个模型，会以为凭空多了一条没配好的条目。
  function buildUnregisteredRow() {
    const row = document.createElement('article')
    row.className = 'model-row is-active is-unregistered'
    row.tabIndex = 0
    row.title = '这套配置还没登记：点一下把它存成一条模型'

    const head = document.createElement('div')
    head.className = 'model-row-head'
    const name = document.createElement('span')
    name.className = 'model-name'
    const modelId = String(current.model ?? '').trim()
    name.textContent = displayNameFor(modelId) || '当前配置'
    head.append(name, badge('未登记'))

    const id = document.createElement('p')
    id.className = 'model-id'
    id.textContent = current.model
    id.title = current.model

    const meta = metaLine([
      PROVIDER_LABELS[current.provider] ?? current.provider,
      hostOf(current.baseUrl),
    ])

    row.append(head, id, meta)
    row.addEventListener('click', () => onEdit(current))
    row.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      onEdit(current)
    })
    return row
  }

  function render() {
    els.list.replaceChildren()
    if (!activeName && current) els.list.append(buildUnregisteredRow())
    for (const entry of models) els.list.append(buildRow(entry))
    if (!models.length) {
      const empty = document.createElement('p')
      empty.className = 'model-empty'
      empty.textContent = '还没有登记模型。点右下「添加模型」填一条，或点上面这行把当前配置登记进去。'
      els.list.append(empty)
    }
  }

  // 删除是不可撤销的写操作，第一次点击只是把手，3 秒内再点才真删。
  function askRemove(entry, button) {
    if (button.dataset.confirm === 'true') {
      delete button.dataset.confirm
      button.title = '删除'
      remove(entry.name).catch(error => setStatus(`删除失败：${error.message}`, 'error'))
      return
    }
    button.dataset.confirm = 'true'
    button.title = '再点一次确认删除'
    setStatus(`再点一次删除 ${entry.name}。`)
    clearTimeout(removeTimer)
    removeTimer = setTimeout(() => {
      delete button.dataset.confirm
      button.title = '删除'
    }, 3000)
  }

  async function activate(entry) {
    if (entry.name === activeName) {
      setStatus(`已经在用 ${entry.name}。`)
      return
    }
    setStatus(`正在切换到 ${entry.name}…`)
    try {
      const saved = await api('/api/model-registry/activate', { method: 'POST', body: { name: entry.name } })
      activeName = entry.name
      setStatus(`已切换到 ${entry.name}`, 'ok')
      showToast(saved.applied === 'next-turn' ? `下一轮使用：${entry.name}` : `模型已切换：${entry.name}`)
      await refresh({ silent: true })
      onChanged(saved)
    } catch (error) {
      setStatus(`切换失败：${error.message}`, 'error')
    }
  }

  async function remove(name) {
    const saved = await api('/api/model-registry', { method: 'DELETE', body: { name } })
    await refresh({ silent: true })
    setStatus(`已移除 ${name}`, 'ok')
    showToast(`已移除 ${name}`)
    onChanged(saved)
  }

  async function refresh({ silent = false }: any = {}) {
    const info = await api('/api/model-registry')
    models = info.models ?? []
    activeName = info.active ?? null
    current = info.current ?? null
    render()
    if (!silent) {
      setStatus(models.length ? `${models.length} 条模型 · 点一行切换` : '')
    }
    return models
  }

  async function load() {
    setStatus('读取中…')
    try {
      await refresh()
    } catch (error) {
      models = []
      activeName = null
      current = null
      els.list.replaceChildren()
      setStatus(`读取失败：${error.message}`, 'error')
    }
  }

  return { load, refresh, setStatus, names: () => models.map(entry => entry.name) }
}
