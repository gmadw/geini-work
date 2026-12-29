import { renderProse, relativeTime, toolLabel, formatCost, formatRate, stampTime } from './format.ts'
import { copyText } from './clipboard.ts'
import { translateWebText } from './i18n.ts'

export { toolLabel }

export function icon(name, className = 'ico') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', className)
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#i-${name}`)
  svg.append(use)
  return svg
}

// 复制按钮有两种形态：正文角上的悬浮图标（.msg-copy），和回答末尾那一行里的带字按钮。
// caption 有值时按钮里保留文字，点完把文字也换成「已复制」，比只换个图标更好确认。
function copyButton(text, label, className = 'msg-copy', caption = '') {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.title = label
  button.setAttribute('aria-label', label)
  const paint = (name, wording = caption) => {
    const parts: any[] = [icon(name)]
    if (caption) {
      const span = document.createElement('span')
      span.textContent = wording
      parts.push(span)
    }
    button.replaceChildren(...parts)
  }
  paint('copy')
  button.addEventListener('click', async () => {
    const ok = await copyText(text)
    button.classList.toggle('is-done', ok)
    paint(ok ? 'check' : 'alert', ok ? '已复制' : '失败')
    setTimeout(() => {
      // 这 1.4 秒里页面可能已经换过内容：按钮都不在文档里了就别再动它。
      if (!button.isConnected) return
      button.classList.remove('is-done')
      paint('copy')
    }, 1400)
  })
  return button
}

export { copyText }

// 朗读按钮的状态绘制：idle（朗读）→ loading（合成中）→ speaking（停止）。
// 由 app.ts 在播放/停止/失败时调用；按钮本身只管长什么样。
export function setSpeakButton(button, state = 'idle') {
  if (!button) return
  const caption = button.getAttribute?.('data-speak-caption') === '1'
  const speaking = state === 'speaking'
  const loading = state === 'loading'
  button.classList.toggle('is-speaking', speaking)
  button.classList.toggle('is-loading', loading)
  button.setAttribute('aria-pressed', String(speaking))
  button.setAttribute('aria-busy', String(loading))
  const title = speaking ? '停止朗读' : loading ? '正在合成语音…' : '朗读这条回答'
  button.title = title
  button.setAttribute('aria-label', title)
  const parts: any[] = [icon(speaking ? 'stop' : 'speaker')]
  if (caption) {
    const span = document.createElement('span')
    span.textContent = speaking ? '停止' : loading ? '合成中' : '朗读'
    parts.push(span)
  }
  button.replaceChildren(...parts)
}

// 输出文本末尾的朗读按钮：点击时把当前正文交给宿主注入的 onSpeak(text, button)。
function speakButton(getText, onSpeak, { className = 'msg-speak', caption = '' }: any = {}) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  if (caption) button.setAttribute('data-speak-caption', '1')
  setSpeakButton(button, 'idle')
  button.addEventListener('click', () => {
    const text = getText()
    if (!text?.trim()) return
    onSpeak(text, button)
  })
  return button
}

export function createUserMessage(text) {
  const node = document.createElement('div')
  node.className = 'msg user'
  const wrap = document.createElement('div')
  wrap.className = 'bubble-wrap'
  const bubble = document.createElement('div')
  bubble.className = 'bubble'
  bubble.textContent = text
  wrap.append(bubble, copyButton(text, '复制这条消息'))
  node.append(wrap)
  return node
}

export function sourceTag(source) {
  return String(source ?? '').trim().replace(/^agent:/, '') || 'agent'
}

// 相邻工具卡收进一个定高滚动框：左上角的箭头负责折叠/展开。
// 框默认收起：一轮里工具很多，全摊开会把正文挤出视野；要看细节时再点开。
function createToolGroup() {
  const node = document.createElement('div')
  node.className = 'tool-group'
  node.dataset.open = 'false'

  const head = document.createElement('button')
  head.type = 'button'
  head.className = 'tool-group-head'
  head.setAttribute('aria-expanded', 'false')

  const title = document.createElement('span')
  title.className = 'tool-group-title'
  title.textContent = '调用工具'
  const count = document.createElement('span')
  count.className = 'tool-group-count'
  count.textContent = '0'
  head.append(icon('chevron', 'ico tool-group-chev'), title, count)

  const body = document.createElement('div')
  body.className = 'tool-group-body'
  body.hidden = true

  const toggle = (open?) => {
    const next = open ?? node.dataset.open !== 'true'
    node.dataset.open = String(next)
    head.setAttribute('aria-expanded', String(next))
    body.hidden = !next
  }
  head.addEventListener('click', () => toggle())

  node.append(head, body)

  return {
    node,
    body,
    setCount(value) {
      count.textContent = String(value)
    },
    setOpen(open) {
      toggle(open)
    },
    // 只跟随贴底的视图，用户回翻查看时不抢滚动位置。
    reveal() {
      if (node.dataset.open !== 'true') return
      if (body.scrollHeight - body.scrollTop - body.clientHeight < 64) body.scrollTop = body.scrollHeight
    },
  }
}

// 正文与工具按事件顺序落进同一个内容列：文本出现就把前后工具切分到不同的框，
// 连续的工具（无论名字是否相同）都收进同一个框。
function turnApi(node, content, options: any = {}) {
  let text = ''
  let caret = null
  let metaRow = null
  let tail = null // { kind: 'text', el, value } | { kind: 'tools', host, group }
  const groups = []
  const speakAction = typeof options?.onSpeak === 'function'
    ? (className, caption) => speakButton(() => text, options.onSpeak, { className, caption })
    : null

  const placeCaret = () => {
    if (!caret || tail?.kind !== 'text') return
    const last = tail.el.lastElementChild
    if (last && /^(P|LI|H[1-4])$/.test(last.tagName)) last.append(caret)
    else tail.el.append(caret)
  }

  const openText = () => {
    const el = document.createElement('div')
    el.className = 'prose'
    content.append(el)
    tail = { kind: 'text', el, value: '' }
    placeCaret()
    return tail
  }

  const appendText = chunk => {
    if (!chunk) return
    // 纯空白（模型停顿时的换行、空格）不算自然语言，不能把工具框切开。
    if (!chunk.trim() && tail?.kind !== 'text') return
    const block = tail?.kind === 'text' ? tail : openText()
    block.value += chunk
    block.el.replaceChildren(renderProse(block.value))
    text += chunk
    placeCaret()
  }

  const addTool = card => {
    let host
    if (tail?.kind === 'tools') {
      host = tail.host
    } else {
      host = document.createElement('div')
      host.className = 'tools'
      content.append(host)
      tail = { kind: 'tools', host, group: null }
    }
    if (tail.group) {
      tail.group.body.append(card.node)
      tail.group.setCount(tail.group.body.children.length)
      tail.group.reveal()
      return
    }
    const direct = host.querySelectorAll(':scope > .tool')
    if (direct.length === 0) {
      host.append(card.node)
      return
    }
    const group = createToolGroup()
    for (const child of direct) group.body.append(child)
    host.append(group.node)
    group.body.append(card.node)
    group.setCount(group.body.children.length)
    tail.group = group
    groups.push(group)
    group.reveal()
  }

  return {
    node,
    addTool,
    get text() {
      return text
    },
    appendText,
    streaming(on) {
      if (on) {
        if (!caret) {
          caret = document.createElement('span')
          caret.className = 'stream-caret'
        }
        placeCaret()
      } else if (caret) {
        caret.remove()
        caret = null
      }
    },
    attachCopy() {
      // 末尾那一行里已经有复制按钮了，别再在角上挂一个。
      if (node.querySelector('.turn-meta-copy') || node.querySelector('.msg-copy')) return
      if (speakAction) node.append(speakAction('msg-speak', ''))
      node.append(copyButton(text, '复制这条回答'))
    },
    // 回答末尾那一行：复制、模型、输出速率、费用、完成时间。
    // 缺的数字按「—」占位，绝不把未知画成 0；它排在正文之后、本轮改动之前。
    attachMeta(meta) {
      if (!meta) return
      if (!metaRow) {
        metaRow = document.createElement('div')
        metaRow.className = 'turn-meta'
        content.append(metaRow)
      }
      const parts: any[] = [copyButton(text, '复制这条回答', 'turn-meta-copy', '复制')]
      if (speakAction) parts.push(speakAction('turn-meta-speak', '朗读'))
      const cell = (className, value, title) => {
        if (!value) return
        const span = document.createElement('span')
        span.className = `turn-meta-item ${className}`
        span.textContent = value
        if (title) span.title = title
        parts.push(span)
      }
      // 显示名优先：登记过的模型用名称（如「龙猫」），没登记退到服务端补的 ID 末段。
      // 完整模型 ID 留在悬停提示里，不占正文这一行。
      const modelId = String(meta.model ?? '').trim()
      const model = String(meta.modelName || modelId).trim()
      if (model) cell('turn-meta-model', model, modelId && modelId !== model ? `模型：${model}（${modelId}）` : `模型：${model}`)
      const ms = Number(meta.ms) || 0
      // 一秒以内换成毫秒：极快的回合写成「0.0 秒」看不出时间，速率也就没了参照。
      const took = ms < 950 ? `${Math.round(ms)} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`
      if (Number(meta.output) > 0) cell('turn-meta-rate', formatRate(meta.rate), `${Math.round(meta.output)} 个输出词元 / ${took}`)
      cell('turn-meta-cost', formatCost(meta.cost) || '—', formatCost(meta.cost) ? '本轮费用' : '这个模型没配单价，算不出费用')
      // 顾问单独一格：主模型的速率和费用不能被顾问消耗污染，否则看不出顾问值不值。
      if (meta.advisor) {
        const advisor = meta.advisor
        const bits = []
        if (Number(advisor.output) > 0) bits.push(`${Math.round(advisor.output)} tok`)
        const advisorCost = formatCost(advisor.cost)
        if (advisorCost) bits.push(advisorCost)
        if (Number(advisor.ms) > 0) bits.push(`${(Number(advisor.ms) / 1000).toFixed(1)} 秒`)
        const detail = [
          (advisor.modelName || advisor.model) ? `顾问 ${advisor.modelName || advisor.model}` : '',
          Number(advisor.input) > 0 ? `输入 ${Math.round(advisor.input)} tok` : '',
          Number(advisor.output) > 0 ? `输出 ${Math.round(advisor.output)} tok` : '',
          advisorCost ? `费用 ${advisorCost}` : '',
          Number(advisor.ms) > 0 ? `耗时 ${(Number(advisor.ms) / 1000).toFixed(1)} 秒` : '',
        ].filter(Boolean).join(' · ')
        if (bits.length > 0) cell('turn-meta-advisor', `顾问 ${bits.join(' · ')}`, detail || '顾问用量')
      }
      const stamp = stampTime(meta.at)
      if (stamp) cell('turn-meta-time', stamp, new Date(meta.at).toLocaleString('zh-CN'))
      metaRow.replaceChildren(...parts)
    },
    // 一轮任务结束时收起所有工具框，避免一长串已完成的调用占着屏幕。
    collapseTools() {
      for (const group of groups) group.setOpen(false)
    },
  }
}

export function createAssistantTurn(options?) {
  const node = document.createElement('div')
  node.className = 'msg assistant'

  const avatar = document.createElement('div')
  avatar.className = 'avatar'
  avatar.setAttribute('aria-hidden', 'true')
  avatar.append(icon('lines', 'ico-avatar'))

  const body = document.createElement('div')
  body.className = 'body'
  const content = document.createElement('div')
  content.className = 'turn-content'
  body.append(content)
  node.append(avatar, body)

  return turnApi(node, content, options)
}

// 执行 Agent 的输出块：与 Router 的回答同一条时间线，但每块都带来源标识。
export function createAgentTurn(source, options) {
  const node = document.createElement('div')
  node.className = 'msg assistant agent'

  const avatar = document.createElement('div')
  avatar.className = 'avatar'
  avatar.setAttribute('aria-hidden', 'true')
  avatar.append(icon('agent', 'ico-avatar'))

  const body = document.createElement('div')
  body.className = 'body'

  const head = document.createElement('p')
  head.className = 'agent-head'
  const tag = document.createElement('span')
  tag.className = 'agent-tag'
  tag.textContent = sourceTag(source)
  const note = document.createElement('span')
  note.className = 'agent-note'
  note.textContent = '执行 Agent'
  head.append(tag, note)

  const content = document.createElement('div')
  content.className = 'turn-content'
  body.append(head, content)
  node.append(avatar, body)

  return turnApi(node, content, options)
}

export function createToolCard({ name, label, source }: any) {
  const node = document.createElement('div')
  node.className = 'tool'
  node.dataset.state = 'run'

  const head = document.createElement('button')
  head.type = 'button'
  head.className = 'tool-head'
  head.setAttribute('aria-expanded', 'false')

  const dot = document.createElement('span')
  dot.className = 'tool-dot'
  const title = document.createElement('span')
  title.className = 'tool-name'
  title.textContent = name
  const arg = document.createElement('span')
  arg.className = 'tool-arg'
  arg.textContent = label ?? ''
  const state = document.createElement('span')
  state.className = 'tool-state'
  state.textContent = '运行中'
  head.append(dot, title, arg)
  if (source) {
    const tag = document.createElement('span')
    tag.className = 'tool-source'
    tag.textContent = sourceTag(source)
    head.append(tag)
  }
  head.append(state, icon('chevron', 'ico tool-chev'))

  const body = document.createElement('div')
  body.className = 'tool-body'
  body.hidden = true
  const pre = document.createElement('pre')
  body.append(pre)

  const toggle = (open?) => {
    const next = open ?? head.getAttribute('aria-expanded') !== 'true'
    head.setAttribute('aria-expanded', String(next))
    body.hidden = !next
  }
  head.addEventListener('click', () => toggle())

  node.append(head, body)

  return {
    node,
    setRunning() {
      node.dataset.state = 'run'
      state.textContent = '运行中'
    },
    finish({ isError, preview }) {
      node.dataset.state = isError ? 'err' : 'ok'
      state.textContent = isError ? '失败' : '完成'
      if (preview) {
        // 失败也不自动展开：卡片一律收起，细节由用户点开看。
        pre.textContent = preview
      } else {
        head.disabled = true
        node.querySelector('.tool-chev')?.remove()
      }
    },
  }
}

function rowAction({ action, title, symbol, id, path }: any) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'icon-btn row-btn'
  button.dataset.action = action
  if (id) button.dataset.id = id
  if (path) button.dataset.path = path
  button.title = title
  button.setAttribute('aria-label', title)
  button.append(icon(symbol))
  return button
}

function sessionNode(item, { activeId, archived = false, restore = true }) {
  const row = document.createElement('div')
  row.className = 'session-row'
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'session'
  button.dataset.id = item.id
  if (archived) button.dataset.archived = 'true'
  button.setAttribute('aria-current', item.id === activeId ? 'true' : 'false')
  button.title = `${item.title || translateWebText('(未命名会话)')} · ${item.messages ?? 0} 条${item.cwd ? `\n${item.cwd}` : ''}`

  const title = document.createElement('span')
  title.className = 'session-title'
  title.textContent = item.title || translateWebText('(未命名会话)')
  const time = document.createElement('span')
  time.className = 'session-time'
  time.textContent = relativeTime(item.updatedAt)
  button.append(title)
  if (item.running) {
    // 任务切到后台还在跑：侧边栏要能一眼看出来，点进来就能接回实时输出。
    button.classList.add('is-running')
    const live = document.createElement('span')
    live.className = 'session-live'
    live.textContent = '运行中'
    button.append(live)
  }
  button.append(time)
  row.append(button)
  if (item.id === activeId) row.classList.add('is-active')

  // 动作按钮平时不占宽度：标题与时间铺满整行，悬停/聚焦时才浮在上面。
  const tools = document.createElement('div')
  tools.className = 'session-tools'
  if (archived) {
    if (restore) tools.append(rowAction({ action: 'session-restore', title: '恢复这个会话', symbol: 'restore', id: item.id }))
  } else {
    tools.append(
      rowAction({ action: 'session-rename', title: '重命名会话', symbol: 'edit', id: item.id }),
      rowAction({ action: 'session-archive', title: '归档会话', symbol: 'archive', id: item.id }),
      rowAction({ action: 'session-delete', title: '删除会话', symbol: 'trash', id: item.id }),
    )
  }
  if (tools.childElementCount > 0) row.append(tools)
  return row
}

function workspaceNode(group, { activeId, collapsed, filter, searchCollapsed = new Set(), archived = false }) {
  const node = document.createElement('section')
  node.className = 'workspace-group'
  if (group.pinned) node.classList.add('is-pinned')
  if (archived) node.classList.add('is-archived')
  const key = `${archived ? 'a:' : ''}${group.id}`
  // 搜索时默认展开，否则结果只剩工作区标题、看不到目标会话；搜索期间仍可手动折叠。
  const isClosed = filter ? searchCollapsed.has(key) : collapsed.has(key)
  node.dataset.workspace = key

  const head = document.createElement('div')
  head.className = 'workspace-head'
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'workspace-toggle'
  toggle.dataset.action = 'workspace-toggle'
  toggle.dataset.id = key
  toggle.setAttribute('aria-expanded', isClosed ? 'false' : 'true')
  const caret = icon('chevron', 'ico workspace-caret')
  if (!isClosed) caret.classList.add('is-open')
  const name = document.createElement('span')
  name.className = 'workspace-name'
  name.textContent = group.unassigned ? translateWebText(group.name || '未指定项目') : group.name || '(未知工作区)'
  const count = document.createElement('span')
  count.className = 'workspace-count'
  count.textContent = String(group.sessions.length + (filter ? 0 : (group.archivedCount ?? 0)))
  if (filter) count.title = `${group.sessions.length} 个匹配会话`
  toggle.append(caret, name, count)
  head.append(toggle)

  const actions = document.createElement('span')
  actions.className = 'workspace-actions'
  if (archived) {
    actions.append(rowAction({ action: 'workspace-restore', title: '恢复整个工作区', symbol: 'restore', path: group.path, id: group.id }))
  } else {
    actions.append(
      rowAction({ action: 'workspace-new-task', title: '在这个工作区新建任务', symbol: 'plus', path: group.path, id: group.id }),
      rowAction({ action: 'workspace-pin', title: group.pinned ? '取消置顶' : '置顶工作区', symbol: 'pin', path: group.path, id: group.id }),
      rowAction({ action: 'workspace-archive', title: '归档工作区及其任务', symbol: 'archive', path: group.path, id: group.id }),
      rowAction({ action: 'workspace-delete', title: '删除工作区及其全部任务', symbol: 'trash', path: group.path, id: group.id }),
    )
  }
  head.append(actions)
  head.title = group.unassigned ? translateWebText(group.name || '未指定项目') : group.path || '工作区路径已不可读取'
  node.append(head)

  if (!isClosed) {
    const list = document.createElement('div')
    list.className = 'workspace-tasks'
    for (const item of group.sessions) list.append(sessionNode(item, { activeId, archived, restore: !archived }))
    if (group.sessions.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'session-empty'
      empty.textContent = filter ? '这个工作区没有匹配的会话。' : '这个工作区暂时没有可见的任务。'
      list.append(empty)
    }
    node.append(list)
  }
  return node
}

export function renderSessions(container, history, {
  activeId = '',
  filter = '',
  currentCwd = '',
  collapsed = new Set(),
  searchCollapsed = new Set(),
  showArchived = false,
}: any = {}) {
  const needle = filter.trim().toLowerCase()
  const options = { activeId, collapsed, searchCollapsed, filter: needle }
  const matched = group => !needle || `${group.name} ${group.path ?? ''}`.toLowerCase().includes(needle)
  const matchSession = item =>
    !needle || `${item.title} ${item.id} ${item.workspaceName ?? ''}`.toLowerCase().includes(needle)
  const narrow = group => ({
    ...group,
    sessions: group.sessions.filter(matchSession),
  })
  const active = (history?.workspaces ?? []).filter(group => matched(group) || group.sessions.some(matchSession))

  container.replaceChildren()
  if (active.length === 0 && !showArchived) {
    const empty = document.createElement('p')
    empty.className = 'session-empty'
    empty.textContent = needle ? '没有匹配的会话，换个关键词试试。' : '还没有历史会话。发第一条消息后，这里会按工作区分组。'
    container.append(empty)
    return
  }

  for (const group of active) {
    container.append(workspaceNode(matched(group) ? group : narrow(group), options))
  }

  if (showArchived) {
    const section = document.createElement('section')
    section.className = 'archived-section'
    const heading = document.createElement('p')
    heading.className = 'group-label'
    heading.textContent = '已归档（只读，可恢复）'
    section.append(heading)
    const loose = (history?.archivedSessions ?? []).filter(matchSession)
    for (const item of loose) section.append(sessionNode(item, { activeId, archived: true }))
    for (const group of history?.archivedWorkspaces ?? []) {
      if (needle && !matched(group) && !group.sessions.some(matchSession)) continue
      section.append(workspaceNode(matched(group) ? group : narrow(group), { ...options, archived: true }))
    }
    if (loose.length === 0 && (history?.archivedWorkspaces ?? []).length === 0) {
      const empty = document.createElement('p')
      empty.className = 'session-empty'
      empty.textContent = '没有归档记录。'
      section.append(empty)
    }
    container.append(section)
  }
}

export function renderPalette(list, items, index) {
  list.replaceChildren()
  if (!items.length) {
    const empty = document.createElement('li')
    empty.className = 'palette-empty'
    empty.textContent = '没有匹配项'
    list.append(empty)
    return
  }
  items.forEach((item, position) => {
    const row = document.createElement('li')
    row.className = 'palette-item'
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', String(position === index))
    row.dataset.index = String(position)

    const name = document.createElement('span')
    name.className = 'palette-name'
    name.textContent = item.title
    const desc = document.createElement('span')
    desc.className = 'palette-desc'
    desc.textContent = item.desc ?? ''
    row.append(name, desc)
    if (item.tag) {
      const tag = document.createElement('span')
      tag.className = 'palette-tag'
      tag.textContent = item.tag
      row.append(tag)
    }
    if (item.hint) row.title = item.hint
    if (item.title && item.title.length > 120) row.title = item.title
    list.append(row)
  })
}

const FILE_TAGS = { Write: '写入', Edit: '编辑' }

// 任务收尾的改动汇总：回答末尾一张带框清单，点一行用系统默认程序打开。
export function createFileSummary(files, { onOpen }: any = {}) {
  const node = document.createElement('section')
  node.className = 'file-summary'
  node.setAttribute('aria-label', '本轮改动')

  const head = document.createElement('div')
  head.className = 'file-summary-head'
  const title = document.createElement('span')
  title.className = 'file-summary-title'
  title.textContent = '本轮改动'
  const count = document.createElement('span')
  count.className = 'file-summary-count'
  count.textContent = `${files.length} 个文件`
  const hint = document.createElement('span')
  hint.className = 'file-summary-hint'
  hint.textContent = '点击用默认程序打开'
  head.append(icon('file', 'ico file-summary-ico'), title, count, hint)

  const list = document.createElement('ul')
  list.className = 'file-summary-list'
  for (const file of files) {
    const item = document.createElement('li')
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'file-summary-row'
    row.title = file.path
    row.append(icon(file.kind === 'image' ? 'image' : 'file', 'ico file-summary-ico'))

    const text = document.createElement('span')
    text.className = 'file-summary-text'
    const name = document.createElement('span')
    name.className = 'file-summary-name'
    name.textContent = file.name || file.rel
    text.append(name)
    if (file.rel && file.rel !== file.name) {
      const rel = document.createElement('span')
      rel.className = 'file-summary-path'
      rel.textContent = file.rel
      text.append(rel)
    }
    row.append(text)

    const tag = document.createElement('span')
    tag.className = 'file-summary-tag'
    tag.textContent = FILE_TAGS[file.tool] ?? '产出'
    row.append(tag, icon('open', 'ico file-summary-open'))
    row.addEventListener('click', () => onOpen?.(file))
    item.append(row)
    list.append(item)
  }

  node.append(head, list)
  return node
}

export function createNote({ title, lines = [], links = [] }) {  const node = document.createElement('div')
  node.className = 'note'
  if (title) {
    const heading = document.createElement('p')
    heading.className = 'note-title'
    heading.textContent = title
    node.append(heading)
  }
  if (lines.length) {
    const list = document.createElement('ul')
    list.className = 'note-lines'
    for (const line of lines) {
      const item = document.createElement('li')
      const key = document.createElement('span')
      key.className = 'note-key'
      key.textContent = line.key
      const value = document.createElement('span')
      value.className = 'note-value'
      value.textContent = line.value ?? ''
      item.append(key, value)
      list.append(item)
    }
    node.append(list)
  }
  if (links.length) {
    const row = document.createElement('div')
    row.className = 'note-links'
    for (const link of links) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'note-link'
      button.textContent = link.label
      button.addEventListener('click', link.onClick)
      row.append(button)
    }
    node.append(row)
  }
  return node
}

let toastTimer: any = 0

export function showToast(text) {
  const node = document.querySelector('#toast')
  if (!node) return
  node.textContent = text
  node.classList.add('is-shown')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => node.classList.remove('is-shown'), 1600)
}
