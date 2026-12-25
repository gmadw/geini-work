
// 输入坞左边那两颗切换按钮：当前模型与思考强度。
// 按钮上就是当前值，点开是一张自绘列表（与权限模式同一套行：名称 + 一句边界说明 + 勾选）。
// 切换写回配置，下一轮生效；模型列表每次打开都现读，终端里改过 models.json 也看得见。
import { icon, showToast } from './view.ts'
import { THINKING_HINTS, THINKING_LABELS, THINKING_LEVELS } from '/core/model-registry.ts'

const $ = selector => document.querySelector(selector)

function buildOption({ value, name, hint, selected, mono = false }) {
  const option = document.createElement('button')
  option.type = 'button'
  option.className = `switch-option${selected ? ' is-selected' : ''}`
  option.dataset.value = value
  option.setAttribute('role', 'option')
  option.setAttribute('aria-selected', String(selected))
  option.tabIndex = -1

  const mark = document.createElement('span')
  mark.className = 'switch-mark'
  if (selected) mark.append(icon('check'))
  const text = document.createElement('span')
  text.className = 'switch-text'
  const title = document.createElement('span')
  title.className = 'switch-option-name'
  title.textContent = name
  const note = document.createElement('span')
  note.className = `switch-option-hint${mono ? ' is-id' : ''}`
  note.textContent = hint
  text.append(title, note)
  option.append(mark, text)
  return option
}

// 一颗按钮 + 一张向上展开的列表。两只按钮的键盘与关闭逻辑完全一样，所以只写一份。
function createSwitch({ button, menu, onPick, render, beforeOpen = () => {} }) {
  const isOpen = () => !menu.classList.contains('hidden')

  function close({ focus = false }: any = {}) {
    if (!isOpen()) return
    menu.classList.add('hidden')
    button.setAttribute('aria-expanded', 'false')
    if (focus) button.focus()
  }

  async function open() {
    if (isOpen()) return
    // 两颗按钮共用输入坞上沿：打开一个就先收起另一个。
    beforeOpen()
    menu.classList.remove('hidden')
    button.setAttribute('aria-expanded', 'true')
    try {
      await render()
    } catch (error) {
      menu.replaceChildren()
      const failed = document.createElement('p')
      failed.className = 'switch-empty'
      failed.textContent = `读取失败：${error.message}`
      menu.append(failed)
    }
    const current = menu.querySelector('.switch-option.is-selected') ?? menu.querySelector('.switch-option')
    current?.focus()
  }

  function move(delta) {
    const options = [...menu.querySelectorAll('.switch-option')]
    if (!options.length) return
    const index = options.indexOf(document.activeElement)
    options[(index + delta + options.length) % options.length].focus()
  }

  button.addEventListener('click', () => (isOpen() ? close() : open()))
  button.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    open()
  })
  menu.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close({ focus: true })
      return
    }
    if (event.key === 'Tab') close()
  })
  menu.addEventListener('click', event => {
    const option = event.target.closest('.switch-option')
    if (!option) return
    close({ focus: true })
    onPick(option.dataset.value)
  })
  document.addEventListener('mousedown', (event: any) => {
    if (isOpen() && !event.target.closest('.dock-switch-field')) close()
  })

  return { close, isOpen }
}

export function createDockSwitch({ api, onChanged, onAdvisorChanged = () => {} }: any) {
  const els = {
    toggleButton: $('#dock-switch-toggle'),
    toggleLabel: $('#dock-switch-toggle-label'),
    modelButton: $('#dock-model'),
    modelLabel: $('#dock-model-label'),
    modelMenu: $('#dock-model-menu'),
    thinkingButton: $('#dock-thinking'),
    thinkingLabel: $('#dock-thinking-label'),
    thinkingMenu: $('#dock-thinking-menu'),
    advisorButton: $('#dock-advisor'),
    advisorLabel: $('#dock-advisor-label'),
    advisorMenu: $('#dock-advisor-menu'),
  }

  let modelName = '—'
  let modelId = ''
  let thinking = 'auto'
  let advisor = { enabled: false, modelName: '', baseUrl: '' }

  function paint() {
    els.modelLabel.textContent = modelName
    els.modelButton.title = `模型：${modelName}${modelId && modelId !== modelName ? `（${modelId}）` : ''} · 点击切换`
    els.thinkingLabel.textContent = THINKING_LABELS[thinking] ?? thinking
    els.thinkingButton.title = `思考强度：${THINKING_LABELS[thinking]} · 点击切换`
    els.advisorLabel.textContent = advisor.enabled ? advisor.modelName || '未选择' : '关'
    els.advisorButton.setAttribute('aria-pressed', String(advisor.enabled))
    els.advisorButton.title = advisor.enabled
      ? `顾问：${advisor.modelName} · 证据发送到 ${advisor.baseUrl || '已配置端点'} · 点击更换或关闭`
      : '顾问协作：默认关闭 · 点击选择只读顾问模型'
    // 输入坞窄到折叠时，这颗按钮就是那一组的全部信息，模型名跟着上面那颗一起走。
    els.toggleLabel.textContent = modelName
    els.toggleButton.title = `模型：${modelName} · 思考 ${THINKING_LABELS[thinking] ?? thinking} · 顾问 ${advisor.enabled ? advisor.modelName || '开' : '关'}`
  }

  const modelSwitch = createSwitch({
    button: els.modelButton,
    menu: els.modelMenu,
    beforeOpen: () => {
      thinkingSwitch.close()
      advisorSwitch.close()
    },
    render: async () => {
      const info = await api('/api/model-registry')
      els.modelMenu.replaceChildren()
      const models = info.models ?? []
      if (!models.length) {
        const empty = document.createElement('p')
        empty.className = 'switch-empty'
        empty.textContent = '还没有登记模型。点顶栏的模型按钮添加一条。'
        els.modelMenu.append(empty)
        return
      }
      for (const entry of models) {
        els.modelMenu.append(
          buildOption({
            value: entry.name,
            name: entry.name,
            hint: entry.model,
            mono: true,
            selected: entry.name === info.active,
          }),
        )
      }
    },
    onPick: async name => {
      try {
        const saved = await api('/api/model-registry/activate', { method: 'POST', body: { name } })
        setModel(saved.modelName, saved.model)
        setThinking(saved.thinking)
        showToast(saved.applied === 'next-turn' ? `下一轮使用：${name}` : `模型已切换：${name}`)
        onChanged(saved)
      } catch (error) {
        showToast(`切换模型失败：${error.message}`)
      }
    },
  })

  const thinkingSwitch = createSwitch({
    button: els.thinkingButton,
    menu: els.thinkingMenu,
    beforeOpen: () => {
      modelSwitch.close()
      advisorSwitch.close()
    },
    render: async () => {
      els.thinkingMenu.replaceChildren()
      for (const level of THINKING_LEVELS) {
        els.thinkingMenu.append(
          buildOption({
            value: level,
            name: THINKING_LABELS[level],
            hint: THINKING_HINTS[level],
            selected: level === thinking,
          }),
        )
      }
    },
    onPick: async level => {
      try {
        const saved = await api('/api/thinking', { method: 'POST', body: { level } })
        setThinking(saved.thinking)
        showToast(
          saved.applied === 'next-turn'
            ? `下一轮思考强度：${THINKING_LABELS[level]}`
            : `思考强度：${THINKING_LABELS[level]}`,
        )
        onChanged(saved)
      } catch (error) {
        showToast(`切换思考强度失败：${error.message}`)
      }
    },
  })

  const advisorSwitch = createSwitch({
    button: els.advisorButton,
    menu: els.advisorMenu,
    beforeOpen: () => {
      modelSwitch.close()
      thinkingSwitch.close()
    },
    render: async () => {
      const info = await api('/api/advisor')
      setAdvisor(info)
      els.advisorMenu.replaceChildren()
      els.advisorMenu.append(buildOption({
        value: '__off__',
        name: '关闭顾问协作',
        hint: '只使用当前主模型，不发送顾问证据包',
        selected: !info.enabled,
      }))
      for (const entry of info.models ?? []) {
        els.advisorMenu.append(buildOption({
          value: entry.name,
          name: entry.name,
          hint: `${entry.model} · ${entry.baseUrl}`,
          mono: true,
          selected: info.enabled && entry.name === info.modelName,
        }))
      }
    },
    onPick: async value => {
      try {
        const off = value === '__off__'
        const saved = await api('/api/advisor', {
          method: 'POST',
          body: off ? { on: false } : { on: true, model: value },
        })
        setAdvisor(saved)
        onAdvisorChanged(saved)
        showToast(off
          ? '顾问协作已关闭'
          : `顾问已开启：${saved.modelName} · 证据发送到 ${saved.baseUrl}${saved.applied === 'next-turn' ? ' · 下一轮生效' : ''}`)
      } catch (error) {
        showToast(`切换顾问失败：${error.message}`)
      }
    },
  })

  function setAdvisor(info: any = {}) {
    advisor = {
      enabled: info.enabled === true,
      modelName: info.modelName ?? advisor.modelName ?? '',
      baseUrl: info.baseUrl ?? advisor.baseUrl ?? '',
    }
    paint()
  }

  function setModel(name, id) {
    modelName = name || '—'
    modelId = id ?? modelId
    paint()
  }

  function setThinking(level) {
    thinking = THINKING_LEVELS.includes(level) ? level : 'auto'
    paint()
  }

  return {
    setModel,
    setThinking,
    setAdvisor,
    closeMenus: () => {
      modelSwitch.close()
      thinkingSwitch.close()
      advisorSwitch.close()
    },
    menuOpen: () => modelSwitch.isOpen() || thinkingSwitch.isOpen() || advisorSwitch.isOpen(),
  }
}
