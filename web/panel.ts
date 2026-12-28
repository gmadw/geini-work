// 右侧检视栏：上方是产出文件，下方在「技能 / MCP」与文件预览之间切换。
// 工具事件与当前目录由 app.ts 转交进来，这里只负责这一栏自己的 DOM 与状态。
import { icon, showToast } from './view.ts'
import { createProgressView } from './progress-view.ts'
import { highlight, languageOf } from './highlight.ts'
import { createCronPane } from './cron-pane.ts'
import { createWorkspaceBoard } from './workspace-board.ts'
import { mcpTrustButton, mcpTrustField } from './mcp-trust.ts'

const WRITE_TOOLS = new Set(['Write', 'Edit'])
const TOOL_LABELS = { Write: '写入', Edit: '编辑' }
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i
const WINDOWS = /Windows/i.test(navigator.userAgent)
const SPLIT_KEY = 'geini.panel.split'
const DEFAULT_RATIO = 0.44
const MIN_TOP = 88
const MIN_BOTTOM = 132
// 与 .panel-body 第 3 行、.splitter-files 的高度一致。
const HANDLE = 13
// 高亮只是预览增强：文件过大或 token 太多时退回纯文本，避免打开一个文件就卡住页面。
const MAX_HIGHLIGHT_CHARS = 256 * 1024
const MAX_HIGHLIGHT_TOKENS = 12000

const ADD_TITLES = { skill: '添加技能', mcp: '添加 MCP' }
const ADD_NOTES = {
  skill: '拖入技能文件夹或 .zip，或点「浏览」在本机选路径。默认先做安全审查，取消勾选「安全审查」可跳过。',
  mcp: '写进用户级 mcp.json。添加后打开列表里的开关才会连接。',
}
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

function baseName(value) {
  return String(value ?? '').split(/[\\/]/).pop() || String(value ?? '')
}

// 比例的分母是「可拖动的空间」，不是整个检视栏：待办区在上面、按内容占高，旧算法把它
// 算进了分母，于是每次抓取都会往下偏一个待办区的高度。旧版本存下来的比例来自那套错误
// 换算，这里不再辨认，一律按新分母解释（最多一次性偏 10%）。
function readRatio() {
  try {
    const value = Number(localStorage.getItem(SPLIT_KEY))
    return Number.isFinite(value) && value > 0 ? clamp(value, 0.05, 0.95) : DEFAULT_RATIO
  } catch {
    return DEFAULT_RATIO
  }
}

function writeRatio(value) {
  try {
    localStorage.setItem(SPLIT_KEY, String(value))
  } catch {
  }
}

function node(tag, className, text?) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function describeSize(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

// token 只带类型与原文，DOM 一律用 textContent 写入：预览的是任意本地文件，不能走 innerHTML。
function codePreview(text, language) {
  const pre = node('pre', 'preview-text')
  if (!language || text.length > MAX_HIGHLIGHT_CHARS) {
    pre.textContent = text
    return { view: pre, highlighted: false }
  }
  const tokens = highlight(text, language)
  if (tokens.length > MAX_HIGHLIGHT_TOKENS) {
    pre.textContent = text
    return { view: pre, highlighted: false }
  }
  for (const token of tokens) {
    if (token.type === 'plain') pre.append(document.createTextNode(token.text))
    else pre.append(node('span', `tok-${token.type}`, token.text))
  }
  return { view: pre, highlighted: true }
}

export function createSidePanel({
  root,
  api,
  headers,
  getCwd,
  getSessionId,
  onExtensionsChanged,
  onManualCron,
  onAssistantCron,
  onEditCron,
  onOpenCronSession,
}) {
  const els = {
    body: root.querySelector('#panel-body'),
    tabTodo: root.querySelector('#panel-tab-todo'),
    tabOutput: root.querySelector('#panel-tab-output'),
    tabCron: root.querySelector('#panel-tab-cron'), tabWs: root.querySelector('#panel-tab-ws'),
    todoPane: root.querySelector('#panel-todo'), wsPane: root.querySelector('#panel-ws'),
    cronPane: root.querySelector('#panel-cron'),
    divider: root.querySelector('#split-files'),
    files: root.querySelector('#file-list'),
    fileCount: root.querySelector('#file-count'),
    tasks: root.querySelector('#tasks'),
    todoCount: root.querySelector('#todo-count'),
    todoList: root.querySelector('#todo-list'),
    taskBar: root.querySelector('#task-bar'),
    taskFill: root.querySelector('#task-fill'),
    taskStatus: root.querySelector('#task-status'),
    taskElapsed: root.querySelector('#task-elapsed'),
    extras: root.querySelector('#extras'),
    preview: root.querySelector('#preview'),
    previewBack: root.querySelector('#preview-back'),
    previewName: root.querySelector('#preview-name'),
    previewNote: root.querySelector('#preview-note'),
    previewBody: root.querySelector('#preview-body'),
    skills: root.querySelector('#skill-list'),
    skillCount: root.querySelector('#skill-count'),
    mcp: root.querySelector('#mcp-list'),
    mcpCount: root.querySelector('#mcp-count'),
    skillAdd: root.querySelector('#skill-add'),
    mcpAdd: root.querySelector('#mcp-add'),
    addForm: root.querySelector('#ext-add'),
    addBack: root.querySelector('#ext-add-back'),
    addTitle: root.querySelector('#ext-add-title'),
    addFields: root.querySelector('#ext-add-fields'),
    addNote: root.querySelector('#ext-add-note'),
    addStatus: root.querySelector('#ext-add-status'),
    addSubmit: root.querySelector('#ext-add-submit'),
    addOverwrite: root.querySelector('#ext-add-overwrite'),
    addReview: root.querySelector('#ext-add-review'),
    addReviewWrap: root.querySelector('#ext-add-review-wrap'),
    addFindings: root.querySelector('#ext-add-findings'),
    addStage: root.querySelector('#ext-add-stage'),
    addStageName: root.querySelector('#ext-add-stage-name'),
    addStageClear: root.querySelector('#ext-add-stage-clear'),
    addDrop: root.querySelector('#ext-add-drop'),
    addPickDir: root.querySelector('#ext-pick-dir'),
    addPickFile: root.querySelector('#ext-pick-file'),
  }

  // 产出文件按路径去重；pending 只记住还没有结果的写入，被拒绝时不落进列表。
  // touched 只收集本轮任务碰过的路径：新出现的文件，和本轮重新写过的老文件都算。
  const files = new Map()
  const pending = new Map()
  const touched = new Set()
  let taskBase = new Set()
  const state = {
    ratio: readRatio(),
    ext: null,
    extError: '',
    extWarming: false,
    extLoading: false,
    extRequest: 0,
    previewPath: '',
    previewRequest: 0,
    objectUrl: '',
    toggling: new Set(),
    // 当前打开的是哪个添加选项卡：'' 表示技能/MCP 列表还在，'skill' / 'mcp' 表示表单占位。
    addTab: '',
    addBusy: false,
    // 拖进来的文件夹先落在服务端临时目录，这里记它的路径与摘要。
    addStage: null,
    addReview: null,
    addReviewed: false,
  }

  // 栏眉四个标签页：待办、产出、定时任务，以及多工作区后台运行看板。
  const TABS = ['todo', 'output', 'cron', 'ws']
  const tabButtons = { todo: els.tabTodo, output: els.tabOutput, cron: els.tabCron, ws: els.tabWs }
  const tabPanes = { todo: els.todoPane, output: els.body, cron: els.cronPane, ws: els.wsPane }
  let tab = 'output'
  let taskRunning = false
  const cronPane = createCronPane({
    api,
    onManual: () => onManualCron?.(),
    onAssistant: () => onAssistantCron?.(),
    onEdit: job => onEditCron?.(job),
    onOpenSession: (id, job) => onOpenCronSession?.(id, job),
    getActiveSessionId: () => getSessionId?.() ?? '',
  })
  const workspaceBoard = createWorkspaceBoard({ root, api, getSessionId })

  function setTab(next, { focus = false }: any = {}) {
    tab = TABS.includes(next) ? next : 'output'
    root.dataset.tab = tab
    for (const name of TABS) {
      const button = tabButtons[name]
      const active = name === tab
      button.setAttribute('aria-selected', String(active))
      button.tabIndex = active ? 0 : -1
      tabPanes[name].setAttribute('aria-hidden', String(!active))
    }
    if (focus) tabButtons[tab].focus()
    workspaceBoard.setActive(tab === 'ws')
    if (tab === 'cron') cronPane.refresh()
    else if (tab === 'output') paintSplit()
  }
  for (const name of TABS) tabButtons[name].tabIndex = name === tab ? 0 : -1
  els.todoPane.setAttribute('aria-hidden', 'true')
  els.cronPane.setAttribute('aria-hidden', 'true')
  els.wsPane.setAttribute('aria-hidden', 'true')

  // 任务开跑就自动翻到待办页，收工再翻回产出页；用户自己切去看定时任务时不抢回来。
  function setTaskRunning(running) {
    const next = running === true
    if (next === taskRunning) return
    taskRunning = next
    if (next) setTab('todo')
    else if (tab === 'todo') setTab('output')
  }

  // 客户端拿到的路径可能是相对 cwd 的；统一成绝对路径，才能和服务器发来的产出条目去重。
  function cleanPath(value) {
    const raw = String(value ?? '').replace(/\\/g, '/').trim()
    if (!raw) return ''
    const absolute = raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)
    const parts = []
    for (const part of raw.split('/')) {
      if (!part || part === '.') continue
      if (part === '..') {
        parts.pop()
        continue
      }
      parts.push(part)
    }
    const drive = parts[0] && /^[A-Za-z]:$/.test(parts[0])
    return `${absolute && !drive ? '/' : ''}${parts.join('/')}`
  }

  function resolvePath(value) {
    const raw = String(value ?? '').replace(/\\/g, '/').trim()
    if (!raw) return ''
    if (/^[A-Za-z]:\//.test(raw) || raw.startsWith('/')) return cleanPath(raw)
    const cwd = String(getCwd() ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
    if (!cwd) return raw
    return cleanPath(`${cwd}/${raw}`)
  }

  function keyOf(value) {
    const path = resolvePath(value)
    return WINDOWS ? path.toLowerCase() : path
  }

  function relativePath(value) {
    const path = resolvePath(value)
    const cwd = String(getCwd() ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
    if (!cwd) return path
    const lower = path.toLowerCase()
    const root = cwd.toLowerCase()
    if (lower === root) return baseName(path)
    if (lower.startsWith(`${root}/`)) return path.slice(cwd.length + 1)
    return path
  }

  function addFile(raw, tool) {
    const path = resolvePath(raw)
    if (!path) return
    const rel = relativePath(path)
    touched.add(keyOf(path))
    files.set(keyOf(path), {
      path,
      rel,
      name: baseName(rel),
      tool,
      kind: IMAGE_FILE.test(path) ? 'image' : 'file',
      at: Date.now(),
    })
    paintFiles()
  }

  // full = 服务端给的是整份清单（临时文件与被删掉的文件已经不在里面）：
  // 本地也要跟着消失，否则只做过增量的右栏会一直挂着那一行。
  function mergeFiles(list, { full = false }: any = {}) {
    if (!Array.isArray(list)) return
    let changed = false
    if (full) {
      const keep = new Set()
      for (const file of list) {
        if (file && typeof file.path === 'string') keep.add(keyOf(file.path))
      }
      for (const key of [...files.keys()]) {
        if (keep.has(key)) continue
        files.delete(key)
        changed = true
      }
      const previewKey = state.previewPath ? keyOf(state.previewPath) : ''
      if (previewKey && !keep.has(previewKey)) closePreview()
    } else if (!list.length) {
      return
    }
    for (const file of list) {
      if (!file || typeof file.path !== 'string') continue
      const path = resolvePath(file.path)
      if (!path) continue
      const key = keyOf(path)
      if (!taskBase.has(key)) touched.add(key)
      const rel = file.rel ? String(file.rel).replace(/\\/g, '/') : relativePath(path)
      const existing = files.get(key)
      files.set(key, {
        path,
        rel,
        name: file.name || baseName(rel),
        kind: file.kind || (IMAGE_FILE.test(path) ? 'image' : 'file'),
        tool: file.tool || existing?.tool || '产出',
        at: file.at || existing?.at || Date.now(),
      })
      changed = true
    }
    if (changed) paintFiles()
  }

  // 任务开始时记下基线，结束时把碰过的文件交给回答末尾的汇总框。
  function beginTask() {
    taskBase = new Set(files.keys())
    touched.clear()
    // 切到一个已在跑的任务时 busy 可能一直是 true，没有发生翻转：这里也回到待办页。
    setTaskRunning(true)
    if (tab !== 'todo') setTab('todo')
  }

  function taskFiles() {
    return [...files.values()].filter(entry => touched.has(keyOf(entry.path)))
  }

  function paintFiles() {
    els.fileCount.textContent = String(files.size)
    els.files.replaceChildren()
    if (!files.size) {
      els.files.append(node('li', 'panel-empty', '产出文件（含图片），点击可预览。'))
      return
    }
    for (const entry of files.values()) {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'file-row'
      button.setAttribute('aria-selected', String(keyOf(entry.path) === keyOf(state.previewPath)))
      button.title = entry.path
      button.append(icon(entry.kind === 'image' ? 'image' : 'clip'))
      const text = node('span', 'file-text')
      text.append(node('span', 'file-name', entry.name))
      if (entry.rel !== entry.name) text.append(node('span', 'file-path', entry.rel))
      button.append(text)
      button.append(node('span', 'file-tag', TOOL_LABELS[entry.tool] ?? entry.tool))
      button.addEventListener('click', () => openPreview(entry.path))
      item.append(button)
      els.files.append(item)
    }
  }

  function startTool(id, name, input) {
    if (!WRITE_TOOLS.has(name)) return
    const path = input?.file_path
    if (typeof path !== 'string' || !path.trim()) return
    pending.set(id, { path: resolvePath(path), name })
  }

  function endTool(id, isError) {
    const call = pending.get(id)
    if (!call) return
    pending.delete(id)
    if (isError) return
    addFile(call.path, call.name)
  }

  function noteTool(name, input) {
    if (!WRITE_TOOLS.has(name)) return
    const path = input?.file_path
    if (typeof path !== 'string' || !path.trim()) return
    addFile(path, name)
  }

  function resetFiles() {
    const hadFiles = files.size > 0
    files.clear()
    pending.clear()
    touched.clear()
    taskBase = new Set()
    if (hadFiles) paintFiles()
    closePreview()
  }

  // 待办与实时进度的绘制都在 ./progress-view.ts，这里只做接线。
  const progressView = createProgressView({ els })

  const setProgress = snapshot => progressView.set(snapshot)
  const setPlan = todos => progressView.setPlan(todos)
  const resetProgress = () => progressView.reset()

  function paintExtensions() {
    const data = state.ext
    const skills = data?.skills ?? []
    const servers = data?.mcp?.servers ?? []
    const failures = data?.mcp?.errors ?? []
    const skillsOn = skills.filter(skill => skill.enabled !== false).length
    const serversOn = servers.filter(server => server.enabled !== false).length
    els.skillCount.textContent = skills.length ? `${skillsOn}/${skills.length}` : '0'
    els.mcpCount.textContent = servers.length ? `${serversOn}/${servers.length}` : '0'
    els.skills.replaceChildren()
    els.mcp.replaceChildren()

    if (!data) {
      const skillsEmpty = node('li', 'panel-empty', state.extError
        ? `没能读到技能与 MCP：${state.extError}`
        : state.extLoading ? '正在读取技能与 MCP…' : '还没连上运行时。')
      if (state.extError) {
        const retry = node('button', 'panel-retry', '重新读取')
        retry.type = 'button'
        retry.addEventListener('click', () => loadExtensions())
        skillsEmpty.append(retry)
      }
      els.skills.append(skillsEmpty)
      els.mcp.append(node('li', 'panel-empty', state.extWarming ? '运行时还在加载…' : '—'))
      return
    }

    const waiting = state.extWarming ? '运行时还在加载…' : ''
    if (!skills.length) els.skills.append(node('li', 'panel-empty', waiting || '还没有安装技能。'))
    else for (const skill of skills) {
      els.skills.append(extensionRow({
        name: skill.name,
        desc: skill.description,
        on: skill.enabled !== false,
        type: 'skill',
      }))
    }

    if (!servers.length) els.mcp.append(node('li', 'panel-empty', waiting || '没有配置 MCP 服务器。'))
    else for (const server of servers) {
      els.mcp.append(extensionRow({
        name: server.name,
        desc: `${server.description ? `${server.description} · ` : ''}${server.enabled === false ? '未连接 · 打开后自动连接' : `${server.tools.length} 个工具`}`,
        on: server.enabled !== false,
        type: 'mcp',
        server,
      }))
    }
    for (const failure of failures) {
      els.mcp.append(extensionRow({ name: failure.name, desc: failure.error, error: true }))
    }
  }

  function extensionRow({ name, desc, on = false, error = false, type, server }: any) {
    const item = node('li', `ext-row${on ? ' is-on' : ''}${error ? ' is-error' : ''}`)
    item.title = desc ? `${name} · ${desc}` : name
    const text = node('span', 'ext-text')
    text.append(node('span', 'ext-name', name))
    if (desc) text.append(node('span', 'ext-desc', desc))
    item.append(text)
    if (error) return item

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'ext-switch'
    toggle.setAttribute('role', 'switch')
    toggle.setAttribute('aria-checked', String(on))
    const label = `${on ? '关闭' : '开启'}${type === 'skill' ? '技能' : 'MCP'} ${name}`
    toggle.setAttribute('aria-label', label)
    toggle.title = label
    toggle.addEventListener('click', event => {
      event.stopPropagation()
      toggleExtensionItem(type, name, !on, toggle)
    })
    if (type === 'mcp' && server && !server.builtin) item.append(mcpTrustButton(server, api, () => loadExtensions({ silent: true })))
    item.append(toggle)
    return item
  }

  async function toggleExtensionItem(type, name, enabled, button) {
    const key = `${type}:${name}`
    if (state.toggling.has(key)) return
    state.toggling.add(key)
    button.disabled = true
    button.setAttribute('data-pending', 'true')
    try {
      await api('/api/extensions', { method: 'POST', body: { type, name, enabled } })
      if (typeof onExtensionsChanged === 'function') onExtensionsChanged(type, name, enabled)
      await loadExtensions({ silent: true })
    } catch (error) {
      showToast(`切换失败：${error.message}`)
    } finally {
      state.toggling.delete(key)
      button.disabled = false
      button.removeAttribute('data-pending')
    }
  }

  // 添加技能 / 添加 MCP：栏眉的按钮把下半栏从列表切成表单，返回按钮切回来。
  // 表单字段按选项卡现建：两个表单的字段集合完全不同，固定模板只会留下用不上的输入。
  function labeled(label, control, forId = control.id) {
    const wrap = node('div', 'ext-field')
    const text = document.createElement('label')
    text.className = 'ext-field-label'
    text.textContent = label
    if (forId) text.htmlFor = forId
    wrap.append(text, control)
    return wrap
  }
  function addInput(name, placeholder) {
    const input = document.createElement('input')
    input.type = 'text'
    input.id = `ext-add-${name}`
    input.name = name
    input.placeholder = placeholder ?? ''
    input.autocomplete = 'off'
    input.spellcheck = false
    return input
  }

  function addTextarea(name, rows, placeholder) {
    const area = document.createElement('textarea')
    area.id = `ext-add-${name}`
    area.name = name
    area.rows = rows
    area.placeholder = placeholder ?? ''
    area.spellcheck = false
    return area
  }

  function addSelect(name, options) {
    const select = document.createElement('select')
    select.id = `ext-add-${name}`
    select.name = name
    for (const option of options) {
      const item = document.createElement('option')
      item.value = option.value
      item.textContent = option.label
      select.append(item)
    }
    return select
  }

  function buildSkillFields() {
    const source = addInput('source', '技能目录或 .zip，也可以直接拖进来')
    source.addEventListener('input', () => {
      clearStage()
      resetReview()
    })
    const browse = node('button', 'ext-field-btn', '浏览')
    browse.type = 'button'
    browse.setAttribute('aria-label', '浏览本机，选择技能文件夹或压缩包')
    browse.addEventListener('click', event => {
      event.stopPropagation()
      togglePickMenu(browse)
    })
    const row = node('div', 'ext-field-row')
    row.append(source, browse)
    return [
      labeled('来源', row, source.id),
      labeled('安装到', addSelect('dest', [
        { value: 'user', label: '用户级 · 所有工作区' },
        { value: 'project', label: '当前工作区 skills/' },
      ])),
    ]
  }

  function buildMcpFields() {
    const fields = [
      labeled('名称', addInput('name', 'my-server')),
      labeled('连接方式', addSelect('transport', [
        { value: 'stdio', label: '本地命令（stdio）' },
        { value: 'http', label: '远程地址（http）' },
      ])),
    ]
    const stdio = node('div', 'ext-add-group')
    stdio.dataset.transport = 'stdio'
    stdio.append(
      labeled('命令', addInput('command', 'npx')),
      labeled('参数', addTextarea('args', 2, '每行一个，例如 -y')),
      labeled('环境变量', addTextarea('env', 2, 'KEY=VALUE，每行一个')),
    )
    const http = node('div', 'ext-add-group hidden')
    http.dataset.transport = 'http'
    http.append(
      labeled('地址', addInput('url', 'https://example.com/mcp')),
      labeled('请求头', addTextarea('headers', 2, 'Header: value，每行一个')),
    )
    fields.push(stdio, http, mcpTrustField())
    return fields
  }

  function paintTransport() {
    const value = els.addFields.querySelector('[name="transport"]')?.value ?? 'stdio'
    for (const group of els.addFields.querySelectorAll('.ext-add-group')) {
      group.classList.toggle('hidden', group.dataset.transport !== value)
    }
  }

  function setAddStatus(text, kind = '') {
    els.addStatus.textContent = text
    els.addStatus.className = `ext-add-status${kind ? ` is-${kind}` : ''}`
  }

  function setBusy(busy) {
    state.addBusy = busy
    els.addSubmit.disabled = busy
    if (busy) els.addSubmit.setAttribute('aria-busy', 'true')
    else els.addSubmit.removeAttribute('aria-busy')
  }

  // 页面是热更新的、进程不是：旧进程没有新接口时，直接说清要重启，别让人猜 404。
  function apiHint(error) {
    const message = error?.message ?? String(error)
    if (/no API route/.test(message)) return '这个页面连的 geini web 还是旧进程，重启后再试。'
    if (/Failed to fetch|NetworkError|load failed/i.test(message)) return '连不上 geini web 服务，确认它还在运行。'
    return message
  }

  // 来源只认两处：手填的路径，或「浏览/拖入」暂存在服务端的那份。
  function sourceValue() {
    if (state.addStage?.source) return state.addStage.source
    return (els.addFields.querySelector('[name="source"]')?.value ?? '').trim()
  }

  function clearStage() {
    state.addStage = null
    els.addStage.classList.add('hidden')
    els.addStageName.textContent = ''
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  }

  function showStage(staged) {
    state.addStage = staged
    const input = els.addFields.querySelector('[name="source"]')
    if (input) input.value = ''
    els.addStageName.textContent = `${staged.name} · ${staged.files} 个文件 · ${formatBytes(staged.bytes)}`
    els.addStage.classList.remove('hidden')
    resetReview()
  }

  function closePickMenu() {
    els.addFields.querySelector('.ext-pick-menu')?.remove()
  }

  function togglePickMenu(anchor) {
    if (els.addFields.querySelector('.ext-pick-menu')) {
      closePickMenu()
      return
    }
    const menu = node('div', 'ext-pick-menu')
    menu.setAttribute('role', 'menu')
    for (const [label, mode] of [['选择文件夹…', 'folder'], ['选择 .zip 文件…', 'zip']]) {
      const item: any = node('button', 'ext-pick-item', label)
      item.type = 'button'
      item.setAttribute('role', 'menuitem')
      item.addEventListener('click', event => {
        event.stopPropagation()
        closePickMenu()
        void pickSource(mode)
      })
      menu.append(item)
    }
    anchor.parentElement.append(menu)
    menu.querySelector('button')?.focus()
  }

  async function pickSource(mode) {
    if (state.addBusy) return
    // 用浏览器自己的文件框：和「+ → 上传文件」同一条路，弹得出来、看得见。
    // 服务端弹框在后台进程里没有前台窗口，用户只会看到按钮一直转圈。
    const input = mode === 'zip' ? els.addPickFile : els.addPickDir
    if (!input) {
      setAddStatus('这个浏览器没有文件选择框，请直接填写路径。', 'error')
      return
    }
    setAddStatus(mode === 'zip' ? '在系统窗口里挑一个 .zip…' : '在系统窗口里挑技能文件夹…')
    input.value = ''
    input.click()
  }

  function setDragging(on) {
    els.addDrop.classList.toggle('hidden', !on)
    els.addFields.classList.toggle('is-dragover', on)
  }

  function readAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const value = String(reader.result ?? '')
        resolve(value.slice(value.indexOf(',') + 1))
      }
      reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
      reader.readAsDataURL(file)
    })
  }

  // readEntries 每次最多给 100 条，必须读到空数组才算读完。
  async function collectEntry(entry, prefix, out) {
    if (out.length >= 800) throw new Error('文件太多（上限 800 个）')
    if (entry.isFile) {
      const file: any = await new Promise((resolve, reject) => entry.file(resolve, reject))
      out.push({ path: `${prefix}${entry.name}`, file })
      return
    }
    if (!entry.isDirectory) return
    const reader = entry.createReader()
    for (;;) {
      const batch: any = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
      if (!batch.length) break
      for (const child of batch) await collectEntry(child, `${prefix}${entry.name}/`, out)
    }
  }

  // 拖入和「浏览」共用一条链路：浏览器拿到 File 列表 → 暂存到服务端 → 表单里挂一条来源。
  // 以前「浏览」走服务端 powershell 弹框，后台进程没有前台窗口，用户看不到框、按钮还一直被禁用。
  async function uploadSource(entries) {
    if (state.addBusy || state.addTab !== 'skill' || !entries.length) return
    if (entries.length === 1 && !/\.zip$/i.test(entries[0].path)) {
      setAddStatus('只接受文件夹或 .zip：单个文件没法当技能。', 'error')
      return
    }
    setBusy(true)
    try {
      const payload = []
      let bytes = 0
      for (const item of entries) {
        bytes += item.file.size
        if (bytes > 20 * 1024 * 1024) throw new Error('内容超过 20 MB，请只放技能目录或压缩包')
        payload.push({ path: item.path, data: await readAsBase64(item.file) })
      }
      setAddStatus(`正在接收 ${payload.length} 个文件…`)
      const staged = await api('/api/extensions/skill/upload', { method: 'POST', body: { files: payload } })
      showStage(staged)
      setAddStatus(`已收到 ${staged.name}，点「确定安装」继续。`)
    } catch (error) {
      setAddStatus(`读取来源失败：${apiHint(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  function wirePickers() {
    for (const input of [els.addPickDir, els.addPickFile]) {
      input?.addEventListener('change', () => {
        const picked: any[] = Array.from(input.files ?? [])
        if (!picked.length) {
          setAddStatus('没有选择来源。')
          return
        }
        void uploadSource(picked.map(file => ({ path: file.webkitRelativePath || file.name, file })))
      })
    }
  }

  async function acceptDrop(transfer) {
    if (state.addBusy || !transfer || state.addTab !== 'skill') return
    try {
      const files: any[] = []
      const entries: any[] = []
      for (const item of Array.from(transfer.items ?? []) as any[]) {
        const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
        if (entry) entries.push(entry)
      }
      if (entries.length) {
        for (const entry of entries) await collectEntry(entry, '', files)
      } else {
        for (const file of Array.from(transfer.files ?? []) as any[]) {
          files.push({ path: file.webkitRelativePath || file.name, file })
        }
      }
      if (!files.length) {
        setAddStatus('没有读到文件：拖一个技能文件夹或 .zip 进来。', 'error')
        return
      }
      await uploadSource(files)
    } catch (error) {
      setAddStatus(`拖入失败：${apiHint(error)}`, 'error')
    }
  }

  function resetReview() {
    state.addReview = null
    state.addReviewed = false
    els.addFindings.replaceChildren()
    els.addFindings.classList.add('hidden')
    els.addSubmit.textContent = state.addTab === 'mcp' ? '添加' : '确定安装'
  }

  function renderFindings(review) {
    const list = els.addFindings
    list.replaceChildren()
    const items = review.findings.slice(0, 8)
    for (const item of items) {
      const row = node('li', `ext-finding is-${item.level}`)
      row.append(
        node('span', 'ext-finding-head', item.message),
        node('span', 'ext-finding-where', `${item.file}:${item.line}`),
      )
      const snippet = document.createElement('code')
      snippet.className = 'ext-finding-snippet'
      snippet.textContent = item.snippet
      row.append(snippet)
      list.append(row)
    }
    if (review.findings.length > items.length) {
      list.append(node('li', 'ext-finding ext-finding-more', `还有 ${review.findings.length - items.length} 条未显示`))
    }
    list.classList.toggle('hidden', !review.findings.length)
  }

  async function runReview(source) {
    setBusy(true)
    setAddStatus('正在做安全审查…')
    els.addFindings.replaceChildren()
    els.addFindings.classList.add('hidden')
    try {
      const review = await api('/api/extensions/skill/review', { method: 'POST', body: { source } })
      state.addReview = review
      renderFindings(review)
      const blocked = review.findings.filter(item => item.level === 'block').length
      if (blocked) {
        setAddStatus(`安全审查拦下 ${blocked} 处高风险：取消勾选「安全审查」后可仍然安装。`, 'error')
        return
      }
      state.addReviewed = true
      els.addSubmit.textContent = '确认安装'
      setAddStatus(
        review.verdict === 'warn'
          ? `审查有 ${review.findings.length} 条提醒，确认无误后点「确认安装」。`
          : `审查通过（${review.scanned.files} 个文件），点「确认安装」写入。`,
        review.verdict === 'warn' ? 'warn' : 'ok',
      )
    } catch (error) {
      setAddStatus(`审查失败：${apiHint(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function submitSkill() {
    const source = sourceValue()
    if (!source) {
      setAddStatus('先填技能目录或压缩包路径，或把文件夹拖进来。', 'error')
      return
    }
    const target = els.addFields.querySelector('[name="dest"]')?.value || 'user'
    const overwrite = els.addOverwrite.checked
    const review = els.addReview.checked
    if (review && !state.addReviewed) {
      await runReview(source)
      return
    }

    setBusy(true)
    setAddStatus(review ? '正在安装（含安全审查）…' : '正在安装（已跳过安全审查）…')
    try {
      const result = await api('/api/extensions/skill', { method: 'POST', body: { source, target, overwrite, review } })
      await loadExtensions({ silent: true })
      if (typeof onExtensionsChanged === 'function') onExtensionsChanged('skill', result.name, result.enabled === true)
      const notes = result.review?.findings?.length ?? 0
      closeAdd()
      showToast(result.warning
        ? `已添加技能 ${result.name}，但没能开启：${result.warning}`
        : notes
          ? `已添加技能 ${result.name}（${notes} 条审查提醒）`
          : `已添加技能 ${result.name}`)
    } catch (error) {
      setAddStatus(`安装失败：${error.message}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function submitMcp() {
    const text = name => (els.addFields.querySelector(`[name="${name}"]`)?.value ?? '').trim()
    const raw = name => els.addFields.querySelector(`[name="${name}"]`)?.value ?? ''
    const body = {
      name: text('name'),
      transport: text('transport') || 'stdio',
      command: text('command'),
      args: raw('args'),
      env: raw('env'),
      url: text('url'),
      headers: raw('headers'),
      trustReadOnlyHint: els.addFields.querySelector('[name="trustReadOnlyHint"]')?.checked === true,
      overwrite: els.addOverwrite.checked,
    }
    if (!body.name) {
      setAddStatus('先给这台 MCP 起个名字。', 'error')
      return
    }

    setBusy(true)
    setAddStatus('正在写入 mcp.json…')
    try {
      const result = await api('/api/extensions/mcp', { method: 'POST', body })
      await loadExtensions({ silent: true })
      if (typeof onExtensionsChanged === 'function') onExtensionsChanged('mcp', result.name, result.enabled === true)
      closeAdd()
      showToast(`已添加 MCP ${result.name}，打开开关后连接`)
    } catch (error) {
      setAddStatus(`添加失败：${error.message}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function submitAdd() {
    if (state.addBusy || !state.addTab) return
    if (state.addTab === 'skill') await submitSkill()
    else await submitMcp()
  }

  function openAdd(tab) {
    if (tab !== 'skill' && tab !== 'mcp') return
    resetPreview()
    closePickMenu()
    state.addTab = tab
    state.addStage = null
    els.addTitle.textContent = ADD_TITLES[tab]
    els.addNote.textContent = ADD_NOTES[tab]
    els.addOverwrite.checked = false
    els.addReview.checked = true
    els.addReviewWrap.classList.toggle('hidden', tab !== 'skill')
    els.addStage.classList.add('hidden')
    els.addStageName.textContent = ''
    setAddStatus('')
    els.addFields.replaceChildren(...(tab === 'skill' ? buildSkillFields() : buildMcpFields()))
    resetReview()
    if (tab === 'mcp') els.addFields.querySelector('[name="transport"]').addEventListener('change', paintTransport)
    els.extras.classList.add('hidden')
    els.addForm.classList.remove('hidden')
    const first = els.addFields.querySelector('input, select, textarea')
    if (first) first.focus()
  }

  function closeAdd() {
    if (!state.addTab) return
    closePickMenu()
    setDragging(false)
    state.addTab = ''
    state.addStage = null
    state.addReview = null
    state.addReviewed = false
    els.addForm.classList.add('hidden')
    els.extras.classList.remove('hidden')
    els.addFields.replaceChildren()
    els.addOverwrite.checked = false
    els.addReview.checked = true
    els.addStage.classList.add('hidden')
    els.addStageName.textContent = ''
    els.addFindings.replaceChildren()
    els.addFindings.classList.add('hidden')
    els.addSubmit.textContent = '确定安装'
    setAddStatus('')
  }

  function wireDrop() {
    els.addForm.addEventListener('dragenter', event => {
      if (state.addTab !== 'skill') return
      if (!event.dataTransfer?.types?.includes('Files')) return
      event.preventDefault()
      setDragging(true)
    })
    els.addForm.addEventListener('dragover', event => {
      if (state.addTab !== 'skill') return
      if (!event.dataTransfer?.types?.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setDragging(true)
    })
    els.addForm.addEventListener('dragleave', event => {
      if (event.relatedTarget && els.addForm.contains(event.relatedTarget)) return
      setDragging(false)
    })
    els.addForm.addEventListener('drop', event => {
      if (state.addTab !== 'skill') return
      event.preventDefault()
      setDragging(false)
      void acceptDrop(event.dataTransfer)
    })
  }

  async function loadExtensions({ silent = false }: any = {}) {
    if (state.extLoading && !silent) return
    const token = ++state.extRequest
    if (!silent) {
      state.extLoading = true
      if (!state.ext) paintExtensions()
    }
    let info
    try {
      info = await api('/api/extensions')
    } catch (error) {
      info = { ok: false, error: error.message }
    }
    if (token !== state.extRequest) return
    state.extLoading = false
    if (info?.ok === true) {
      state.ext = info
      state.extError = info.ready === true ? '' : (info.error || '')
      state.extWarming = info.ready !== true
    } else {
      state.extError = info?.error || '接口没有返回内容'
      state.extWarming = false
    }
    paintExtensions()
  }

  function releaseObjectUrl() {
    if (!state.objectUrl) return
    URL.revokeObjectURL(state.objectUrl)
    state.objectUrl = ''
  }

  // 预览占的是同一块位置：收起时如果添加表单还开着，就不能把列表重新放出来。
  function resetPreview() {
    state.previewRequest += 1
    state.previewPath = ''
    releaseObjectUrl()
    els.preview.classList.add('hidden')
    if (!state.addTab) els.extras.classList.remove('hidden')
    els.previewName.textContent = ''
    els.previewName.title = ''
    els.previewNote.textContent = ''
    els.previewBody.replaceChildren()
    paintFiles()
  }

  function closePreview() {
    resetPreview()
  }

  function openPreview(path) {
    closeAdd()
    const token = ++state.previewRequest
    state.previewPath = path
    releaseObjectUrl()
    els.extras.classList.add('hidden')
    els.preview.classList.remove('hidden')
    els.previewName.textContent = baseName(path)
    els.previewName.title = path
    els.previewNote.textContent = ''
    els.previewBody.replaceChildren(node('p', 'preview-message', '正在读取…'))
    paintFiles()
    loadPreview(path, token)
  }

  function sessionQuery() {
    const id = typeof getSessionId === 'function' ? String(getSessionId() ?? '').trim() : ''
    return id ? `&session=${encodeURIComponent(id)}` : ''
  }

  async function loadPreview(path, token) {
    try {
      const data = await api(`/api/file?path=${encodeURIComponent(path)}${sessionQuery()}`)
      if (token !== state.previewRequest) return
      if (data.kind === 'text') {
        const text = String(data.text ?? '')
        const language = languageOf(data.path || path)
        const preview = codePreview(text, language)
        els.previewBody.replaceChildren(preview.view)
        let note = describeSize(data.size)
        if (data.truncated) note += ' · 只显示前 512 KB'
        if (language && !preview.highlighted) note += ' · 未高亮'
        els.previewNote.textContent = note
        return
      }
      if (data.kind === 'image') {
        await paintImage(data, token)
        return
      }
      const ext = (String(data.path ?? data.name ?? '').match(/\.[^.\\/]+$/) ?? [''])[0].toLowerCase()
      els.previewBody.replaceChildren(
        node('p', 'preview-message', `不支持预览${ext ? ` ${ext} ` : '这种'}格式：这是二进制或特殊格式文件，可用默认程序打开。`),
      )
    } catch (error) {
      if (token !== state.previewRequest) return
      els.previewBody.replaceChildren(node('p', 'preview-message is-error', `读取失败：${error.message}`))
    }
  }

  async function paintImage(data, token) {
    const response = await fetch(
      `/api/file?path=${encodeURIComponent(data.path)}&raw=1${sessionQuery()}`,
      { headers: headers() },
    )
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
    const blob = await response.blob()
    if (token !== state.previewRequest) return
    releaseObjectUrl()
    state.objectUrl = URL.createObjectURL(blob)
    const image = document.createElement('img')
    image.className = 'preview-image'
    image.src = state.objectUrl
    image.alt = data.name
    els.previewBody.replaceChildren(image)
  }

  // 分隔条上方的实际占用：产出文件区加分隔条自身。待办已挪到独立标签页，不再占这一栏的网格行。
  function metrics() {
    const body = els.body.getBoundingClientRect()
    return { body, usable: body.height - HANDLE }
  }

  function bounds(usable) {
    if (usable <= MIN_TOP + MIN_BOTTOM) return { low: 0.05, high: 0.95 }
    return { low: MIN_TOP / usable, high: 1 - MIN_BOTTOM / usable }
  }

  function paintSplit() {
    const { body, usable } = metrics()
    if (body.height <= 0 || usable <= 0) return

    const { low, high } = bounds(usable)
    state.ratio = clamp(state.ratio, low, high)
    const split = Math.round(state.ratio * usable)
    els.body.style.setProperty('--panel-top', `${split}px`)
    els.divider.setAttribute('aria-valuenow', String(split))
    els.divider.setAttribute('aria-valuemax', String(Math.round(Math.max(MIN_TOP, usable - MIN_BOTTOM))))
  }

  // px 是本行的目标高度（不是分隔条的纵坐标），上下限也只针对这段可拖动空间。
  function setSplit(px, usable) {
    const { low, high } = bounds(usable)
    const top = clamp(px, MIN_TOP, Math.max(MIN_TOP, usable - MIN_BOTTOM))
    state.ratio = clamp(top / usable, low, high)
    paintSplit()
  }

  function currentSplit(usable) {
    const painted = Number.parseFloat(els.body.style.getPropertyValue('--panel-top'))
    return Number.isFinite(painted) ? painted : Math.round(state.ratio * usable)
  }

  function wire() {
    for (const name of TABS) {
      const button = tabButtons[name]
      button.addEventListener('click', () => setTab(name))
      button.addEventListener('keydown', event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const delta = event.key === 'ArrowRight' ? 1 : -1
        const index = (TABS.indexOf(tab) + delta + TABS.length) % TABS.length
        setTab(TABS[index], { focus: true })
      })
    }
    els.previewBack.addEventListener('click', closePreview)
    els.skillAdd.addEventListener('click', () => openAdd('skill'))
    els.mcpAdd.addEventListener('click', () => openAdd('mcp'))
    els.addBack.addEventListener('click', closeAdd)
    els.addForm.addEventListener('submit', event => {
      event.preventDefault()
      submitAdd()
    })
    els.addStageClear.addEventListener('click', () => {
      clearStage()
      setAddStatus('')
    })
    els.addReview.addEventListener('change', () => {
      state.addReviewed = false
      if (state.addTab === 'skill') els.addSubmit.textContent = '确定安装'
      setAddStatus(
        els.addReview.checked ? '' : '已取消安全审查：再点「确定安装」会直接写入。',
        els.addReview.checked ? '' : 'warn',
      )
    })
    document.addEventListener('click', event => {
      if (!(event.target as any).closest?.('.ext-pick-menu, .ext-field-btn')) closePickMenu()
    })
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') closePickMenu()
    })
    wireDrop()
    wirePickers()

    els.divider.addEventListener('pointerdown', event => {
      if (event.button !== 0) return
      event.preventDefault()
      // 先把当前布局归一化（待办区可能刚变过高度），再按「指针走多少、分隔条走多少」拖动。
      paintSplit()
      const start = metrics()
      if (start.body.height <= 0 || start.usable <= 0) return
      const startTop = currentSplit(start.usable)
      const startY = event.clientY
      els.divider.setPointerCapture(event.pointerId)
      els.divider.classList.add('is-live')
      document.documentElement.classList.add('is-resizing-rows')

      const move = e => {
        const { usable } = metrics()
        if (usable <= 0) return
        setSplit(startTop + (e.clientY - startY), usable)
      }
      const stop = () => {
        els.divider.removeEventListener('pointermove', move)
        els.divider.removeEventListener('pointerup', stop)
        els.divider.removeEventListener('pointercancel', stop)
        els.divider.classList.remove('is-live')
        document.documentElement.classList.remove('is-resizing-rows')
        writeRatio(state.ratio)
      }
      els.divider.addEventListener('pointermove', move)
      els.divider.addEventListener('pointerup', stop)
      els.divider.addEventListener('pointercancel', stop)
    })

    els.divider.addEventListener('dblclick', () => {
      state.ratio = DEFAULT_RATIO
      paintSplit()
      writeRatio(state.ratio)
      showToast('已恢复默认高度')
    })

    els.divider.addEventListener('keydown', event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      const { usable } = metrics()
      if (usable <= 0) return
      const step = (event.shiftKey ? 96 : 24) * (event.key === 'ArrowDown' ? 1 : -1)
      setSplit(state.ratio * usable + step, usable)
      writeRatio(state.ratio)
    })
  }

  wire()
  paintSplit()
  paintFiles()
  paintExtensions()
  progressView.paint()
  progressView.start()

  return {
    startTool,
    endTool,
    noteTool,
    mergeFiles,
    resetFiles,
    beginTask,
    taskFiles,
    setProgress,
    setPlan,
    resetProgress,
    loadExtensions,
    paintSplit,
    closePreview,
    refreshCron: cronPane.refresh,
    setTab,
    setTaskRunning,
    repaint() {
      progressView.paint()
      workspaceBoard.repaint()
      paintSplit()
    },
  }
}
