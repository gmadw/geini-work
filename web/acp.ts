// ACP 协作面板：左页看已有的 runner，右页添一条（同名覆盖 = 编辑）。
// 读写的是终端助手同一份 acp_runners.json，面板本身不缓存任何东西。
import { icon, showToast } from './view.ts'
import { trapModalTab } from './focus-nav.ts'
const $ = selector => document.querySelector(selector)
function badge(text, kind = '') {
  const node = document.createElement('span')
  node.className = `acp-badge${kind ? ` ${kind}` : ''}`
  node.textContent = text
  return node
}

export function createAcpPanel({ api }) {
  const els = {
    trigger: $('#acp'),
    panel: $('#acp-panel'),
    x: $('#acp-x'),
    close: $('#acp-close'),
    tabList: $('#acp-tab-list'),
    tabAdd: $('#acp-tab-add'),
    paneList: $('#acp-pane-list'),
    paneAdd: $('#acp-pane-add'),
    status: $('#acp-status'),
    list: $('#acp-runners'),
    footList: $('#acp-foot-list'),
    footAdd: $('#acp-foot-add'),
    newButton: $('#acp-new'),
    back: $('#acp-back'),
    save: $('#acp-save'),
    note: $('#acp-note'),
    name: $('#acp-name'),
    command: $('#acp-command'),
    args: $('#acp-args'),
    cwd: $('#acp-cwd'),
    env: $('#acp-env'),
    timeout: $('#acp-timeout'),
    approve: $('#acp-approve'),
    desc: $('#acp-desc'),
  }

  let runners = []
  let tab = 'list'
  let removeTimer: ReturnType<typeof setTimeout> | undefined

  function setStatus(text, kind = '') {
    els.status.textContent = text
    els.status.className = `provider-status${kind ? ` is-${kind}` : ''}`
  }

  function switchTab(next, { focus = false }: any = {}) {
    tab = next === 'add' ? 'add' : 'list'
    const onList = tab === 'list'
    els.tabList.setAttribute('aria-selected', String(onList))
    els.tabAdd.setAttribute('aria-selected', String(!onList))
    els.tabList.tabIndex = onList ? 0 : -1
    els.tabAdd.tabIndex = onList ? -1 : 0
    els.paneList.classList.toggle('hidden', !onList)
    els.paneAdd.classList.toggle('hidden', onList)
    els.footList.classList.toggle('hidden', !onList)
    els.footAdd.classList.toggle('hidden', onList)
    requestAnimationFrame(updateMore)
    if (focus) (onList ? els.tabList : els.tabAdd).focus()
  }

  const approveOn = () => els.approve.getAttribute('aria-checked') === 'true'

  // 当前这页比弹层高时，页脚上方浮一层渐隐，提示下面还有字段。
  function updateMore() {
    const pane = tab === 'list' ? els.paneList : els.paneAdd
    const more = pane.scrollHeight - pane.scrollTop - pane.clientHeight > 2
    els.panel.classList.toggle('is-more', more)
  }

  function fillForm(runner = null) {
    els.name.value = runner?.name ?? ''
    els.command.value = runner?.command ?? ''
    els.args.value = (runner?.args ?? []).join('\n')
    els.cwd.value = runner?.cwd ?? ''
    els.env.value = Object.entries(runner?.env ?? {}).map(([key, value]) => `${key}=${value}`).join('\n')
    els.timeout.value = runner ? String(runner.timeoutMs) : ''
    els.desc.value = runner?.description ?? ''
    els.approve.setAttribute('aria-checked', String(runner?.autoApprove === true))
  }

  function buildRow(runner) {
    const row = document.createElement('article')
    row.className = `acp-row${runner.enabled ? '' : ' is-off'}`
    row.dataset.name = runner.name
    row.tabIndex = 0
    row.title = '点击编辑'

    const head = document.createElement('div')
    head.className = 'acp-row-head'
    const name = document.createElement('span')
    name.className = 'acp-name'
    name.textContent = runner.name
    head.append(name)
    if (runner.autoApprove) head.append(badge('自动批准', 'is-on'))
    if (!runner.enabled) head.append(badge('已停用'))

    const actions = document.createElement('span')
    actions.className = 'acp-actions'
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'ext-switch'
    toggle.setAttribute('role', 'switch')
    toggle.setAttribute('aria-checked', String(runner.enabled))
    toggle.setAttribute('aria-label', `${runner.enabled ? '停用' : '启用'} ${runner.name}`)
    toggle.addEventListener('click', event => {
      event.stopPropagation()
      toggleRunner(runner).catch(error => setStatus(error.message, 'error'))
    })
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'icon-btn acp-del'
    remove.title = '删除'
    remove.setAttribute('aria-label', `删除 ${runner.name}`)
    remove.append(icon('trash'))
    remove.addEventListener('click', event => {
      event.stopPropagation()
      askRemove(runner, remove)
    })
    actions.append(toggle, remove)
    head.append(actions)

    const cmd = document.createElement('p')
    cmd.className = 'acp-cmd'
    cmd.textContent = [runner.command, ...runner.args].join(' ')
    cmd.title = cmd.textContent
    row.append(head, cmd)
    if (runner.description) {
      const desc = document.createElement('p')
      desc.className = 'acp-desc'
      desc.textContent = runner.description
      row.append(desc)
    }

    row.addEventListener('click', () => {
      fillForm(runner)
      switchTab('add')
      setStatus(`正在编辑 ${runner.name}：改完「保存这条」覆盖它。`)
      els.name.focus()
    })
    row.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      row.click()
    })
    return row
  }

  function renderRows() {
    els.list.replaceChildren()
    if (!runners.length) {
      const empty = document.createElement('p')
      empty.className = 'acp-empty'
      empty.textContent = '还没有 ACP runner。点右下「添加一条」，填名称与启动命令即可。'
      els.list.append(empty)
      return
    }
    for (const runner of runners) els.list.append(buildRow(runner))
  }

  // 删除是不可撤销的写操作，第一次点击只是把手，3 秒内再点才真删。
  function askRemove(runner, button) {
    if (button.dataset.confirm === 'true') {
      delete button.dataset.confirm
      button.title = '删除'
      removeRunner(runner.name).catch(error => setStatus(`删除失败：${error.message}`, 'error'))
      return
    }
    button.dataset.confirm = 'true'
    button.title = '再点一次确认删除'
    setStatus(`再点一次删除 ${runner.name}。`)
    clearTimeout(removeTimer)
    removeTimer = setTimeout(() => {
      delete button.dataset.confirm
      button.title = '删除'
    }, 3000)
  }

  async function refresh({ silent = false }: any = {}) {
    const info = await api('/api/acp')
    runners = info.runners ?? []
    els.note.textContent = `写入 ${info.file.split(/[\\/]/).pop()}，与终端共用。`
    els.note.title = info.file ? `配置文件：${info.file}` : ''
    const timeoutMs = info.defaults?.timeoutMs
    if (timeoutMs) els.timeout.placeholder = String(timeoutMs)
    renderRows()
    requestAnimationFrame(updateMore)
    if (!silent) {
      setStatus(runners.length ? `${runners.length} 条 runner · 点一行编辑` : '')
    }
    return runners
  }

  async function open() {
    els.panel.classList.remove('hidden')
    els.trigger.setAttribute('aria-expanded', 'true')
    switchTab('list')
    fillForm(null)
    setStatus('读取中…')
    try {
      await refresh()
    } catch (error) {
      runners = []
      renderRows()
      setStatus(`读取失败：${error.message}`, 'error')
    }
    els.tabList.focus()
  }

  function close({ focus = true }: any = {}) {
    els.panel.classList.add('hidden')
    els.trigger.setAttribute('aria-expanded', 'false')
    if (!focus) return
    // 触发按钮收在折叠组里时，把焦点还给那颗组按钮，别让键盘用户丢位置。
    const target = els.trigger.offsetParent ? els.trigger : els.trigger.closest('.head-cluster')?.querySelector('.head-cluster-toggle')
    target?.focus()
  }

  async function toggleRunner(runner) {
    const saved = await api('/api/acp', { method: 'POST', body: { ...runner, enabled: !runner.enabled } })
    runners = saved.runners ?? []
    renderRows()
    setStatus(`${runner.name} 已${runner.enabled ? '停用' : '启用'}`, 'ok')
  }

  async function removeRunner(name) {
    const saved = await api('/api/acp', { method: 'DELETE', body: { name } })
    runners = saved.runners ?? []
    renderRows()
    setStatus(`已移除 ${name}`, 'ok')
    showToast(`已移除 ${name}`)
  }

  function parseLines(text) {
    return String(text ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  }

  function parseEnv(text) {
    const env: any = {}
    for (const line of parseLines(text)) {
      const at = line.indexOf('=')
      if (at <= 0) throw new Error(`环境变量这一行看不懂：「${line}」，要写成 KEY=VALUE。`)
      env[line.slice(0, at).trim()] = line.slice(at + 1).trim()
    }
    return env
  }

  async function save(event) {
    event?.preventDefault()
    const name = els.name.value.trim()
    if (!name) {
      setStatus('名称不能为空。', 'error')
      els.name.focus()
      return
    }
    const command = els.command.value.trim()
    if (!command) {
      setStatus('命令不能为空，例如 npx 或 runner.exe 的完整路径。', 'error')
      els.command.focus()
      return
    }
    let env
    try {
      env = parseEnv(els.env.value)
    } catch (error) {
      setStatus(error.message, 'error')
      els.env.focus()
      return
    }
    const rawTimeout = els.timeout.value.trim()
    if (rawTimeout && (!Number.isInteger(Number(rawTimeout)) || Number(rawTimeout) <= 0)) {
      setStatus('超时必须是正整数毫秒，留空用默认值。', 'error')
      els.timeout.focus()
      return
    }
    const existing = runners.find(runner => runner.name === name)
    const body = {
      name,
      command,
      args: parseLines(els.args.value),
      env,
      cwd: els.cwd.value.trim(),
      timeoutMs: rawTimeout === '' ? '' : Number(rawTimeout),
      autoApprove: approveOn(),
      // 编辑时保留原来的启停状态：表单里没有这个开关。
      enabled: existing?.enabled ?? true,
      description: els.desc.value.trim(),
    }
    els.save.disabled = true
    try {
      await api('/api/acp', { method: 'POST', body })
      await refresh({ silent: true })
      switchTab('list')
      fillForm(null)
      setStatus(`已保存 ${name}`, 'ok')
      showToast(existing ? `已更新 ${name}` : `已添加 ${name}`)
    } catch (error) {
      setStatus(`保存失败：${error.message}`, 'error')
    } finally {
      els.save.disabled = false
    }
  }

  els.trigger.addEventListener('click', open)
  els.x.addEventListener('click', () => close())
  els.close.addEventListener('click', () => close())
  els.newButton.addEventListener('click', () => {
    fillForm(null)
    switchTab('add')
    setStatus('')
    els.name.focus()
  })
  els.back.addEventListener('click', () => {
    switchTab('list')
    setStatus(runners.length ? `${runners.length} 条 runner · 点一行编辑` : '')
  })
  els.paneAdd.addEventListener('submit', save)
  els.approve.addEventListener('click', () => {
    els.approve.setAttribute('aria-checked', String(!approveOn()))
  })
  els.panel.addEventListener('keydown', event => { trapModalTab(event, els.panel) })
  els.tabList.addEventListener('click', () => switchTab('list'))
  els.tabAdd.addEventListener('click', () => switchTab('add'))
  // 两页之间的箭头切换：tablist 的常规键盘约定。
  for (const [node, next] of [[els.tabList, 'add'], [els.tabAdd, 'list']]) {
    node.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      switchTab(next, { focus: true })
    })
  }
  for (const pane of [els.paneList, els.paneAdd]) {
    pane.addEventListener('scroll', updateMore, { passive: true })
  }
  window.addEventListener('resize', () => {
    if (!els.panel.classList.contains('hidden')) updateMore()
  })
  els.panel.addEventListener('click', event => {
    if (event.target === els.panel) close()
  })

  return {
    open,
    close,
    isOpen: () => !els.panel.classList.contains('hidden'),
  }
}
