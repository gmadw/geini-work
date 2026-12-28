
// 「定时任务」居中弹窗：表单只负责收集一条任务，新建走 POST /api/cron，编辑走 PATCH。
import { icon } from './view.ts'
import { INTERVALS, formatSchedule, pad } from './cron-format.ts'
import { createTimeField } from './time-menu.ts'
import { createSelectField } from './select-menu.ts'
import { nextOptionIndex, trapModalTab } from './focus-nav.ts'

const $ = selector => document.querySelector(selector)

const KIND_OPTIONS = [
  { value: 'monthly', label: '每月第几天' },
  { value: 'weekly', label: '每周星期几' },
  { value: 'daily', label: '每天' },
  { value: 'every', label: '间隔触发' },
  { value: 'at', label: '不重复' },
]
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const ANCHOR_LABELS = { monthly: '每月第几天', weekly: '每周星期几', every: '触发间隔' }

function localParts(at) {
  const date = new Date(at)
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  }
}

function nextSlot() {
  const date = new Date(Date.now() + 15 * 60_000)
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function isoDate(offsetDays = 0) {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function localIso(dateText, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateText)) || !/^\d{2}:\d{2}$/.test(String(time))) {
    throw new Error('日期或时间不完整')
  }
  const at = new Date(`${dateText}T${time}:00`).getTime()
  if (!Number.isFinite(at)) throw new Error('日期或时间不是合法时间')
  return at
}

function buildSwitchOption({ value, name, hint, selected }) {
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
  note.className = 'switch-option-hint'
  note.textContent = hint
  text.append(title, note)
  option.append(mark, text)
  return option
}

export function createCronModal({
  api,
  buildPrompt,
  canBindSession,
  getCurrentModel,
  getCurrentWorkspace,
  pickWorkspace,
  onOpen,
  onClose,
  onSaved,
}) {
  const els = {
    root: $('#cron-modal'),
    form: $('#cron-form'),
    title: $('#cron-modal-title'),
    close: $('#cron-close'),
    cancel: $('#cron-cancel'),
    submit: $('#cron-submit'),
    name: $('#cron-name'),
    workspace: $('#cron-workspace'),
    workspaceBrowse: $('#cron-workspace-browse'),
    workspaceHint: $('#cron-workspace-hint'),
    kindField: $('#cron-kind-field'),
    anchorField: $('#cron-anchor-field'),
    date: $('#cron-date'),
    timeField: $('#cron-time-field'),
    timing: $('#cron-timing'),
    deadlineModeField: $('#cron-deadline-mode-field'),
    deadlineDate: $('#cron-deadline-date'),
    deadlineTimeField: $('#cron-deadline-time-field'),
    prompt: $('#cron-prompt'),
    model: $('#cron-model'),
    modelLabel: $('#cron-model-label'),
    modelMenu: $('#cron-model-menu'),
    newSession: $('#cron-new-session'),
    perm: $('#cron-perm'),
    note: $('#cron-note'),
    status: $('#cron-status'),
  }

  let opened = false
  let opener: any = null
  let submitting = false
  // 正在编辑的那条任务；null 表示新建。
  let editing = null
  let modelValue = ''
  let models = []
  let currentModel = ''
  let newSession = true
  // 新建时页脚那行授权说明是静态文案；编辑时要按这条任务实际带没带授权改写。
  const permDefault = els.perm.innerHTML
  const noteDefault = els.note.textContent

  // 运行时间与截止时间用的是模型面板那张时间菜单：一颗按钮显示当前时刻，点开是时分两列。
  const timePicker = createTimeField({ root: els.timeField, value: nextSlot(), label: '运行时间' })
  const deadlinePicker = createTimeField({ root: els.deadlineTimeField, value: '18:00', label: '截止时间' })
  // 触发方式、第几天/星期几/间隔、截止日期这三颗下拉也换成同一颗按钮、同一张卡：
  // 原生 select 的弹层改不了样式，混在一行里会跟时间按钮明显不是一套。
  const kindPicker = createSelectField({
    root: els.kindField,
    label: '触发方式',
    value: 'daily',
    options: KIND_OPTIONS,
    onChange: () => syncKind(),
  })
  const anchorPicker = createSelectField({ root: els.anchorField, label: '每月第几天' })
  const deadlineModePicker = createSelectField({
    root: els.deadlineModeField,
    label: '截止日期',
    value: 'none',
    options: [
      { value: 'none', label: '无截止日期' },
      { value: 'date', label: '选择日期' },
    ],
    onChange: () => syncDeadline(),
  })

  function setStatus(text, { error = false }: any = {}) {
    els.status.textContent = text
    els.status.classList.toggle('is-error', error)
  }

  const currentWorkspace = () => String(getCurrentWorkspace?.() ?? '').trim()

  // 绑定当前会话时工作区由会话决定，不能另选；要换工作区就先开启「每次运行新会话」。
  function syncWorkspaceLock() {
    const bound = !newSession
    const fixed = bound
      ? (editing?.sessionId && editing.cwd ? editing.cwd : currentWorkspace())
      : ''
    if (bound) els.workspace.value = fixed
    els.workspace.disabled = bound
    els.workspaceBrowse.disabled = bound
    els.workspaceHint.textContent = bound
      ? (editing?.sessionId
        ? '已绑定会话：任务跟随该会话所在工作区运行；要改选工作区，请开启「每次运行时都开启新会话」。'
        : '绑定当前会话：任务在当前会话所在工作区运行；要改选工作区，请开启「每次运行时都开启新会话」。')
      : '到点后在这个目录里运行：读写文件、执行命令与新建会话都以它作为工作区；任务内容里写死的绝对路径不受它约束，想让产出落在工作区，请只写相对文件名。'
  }

  function anchorOptions(kind) {
    if (kind === 'monthly') {
      return Array.from({ length: 31 }, (_, index) => ({ value: String(index + 1), label: `${index + 1} 日` }))
    }
    if (kind === 'weekly') return WEEKDAYS.map((label, index) => ({ value: String(index + 1), label }))
    if (kind === 'every') return INTERVALS.map(item => ({ value: String(item.ms), label: item.label }))
    return []
  }

  // 终端里建的任务可以落在表单没有的刻度上（09:07、每 45 分钟）：补一个选项再选中，
  // 否则下拉会静默跳到第一项，保存时把调度改掉。补出来的选项只在编辑这一条任务时存在。
  function fillAnchor(kind, selected = null) {
    const options = anchorOptions(kind)
    const text = selected === null || selected === undefined ? '' : String(selected)
    if (kind === 'every' && text && !options.some(item => item.value === text)) {
      options.push({ value: text, label: formatSchedule({ type: 'every', ms: Number(text) }) })
    }
    anchorPicker.setOptions(options)
    anchorPicker.setLabel(ANCHOR_LABELS[kind] ?? '触发时间')
    els.anchorField.classList.toggle('hidden', options.length === 0)
    if (text && options.some(item => item.value === text)) anchorPicker.value = text
    return options.length > 0
  }

  function syncKind({ anchor = null }: any = {}) {
    const kind = kindPicker.value
    const hasAnchor = fillAnchor(kind, anchor)
    els.date.classList.toggle('hidden', kind !== 'at')
    els.timeField.classList.toggle('hidden', kind === 'every')
    // 字段藏起来时浮层不会自己消失：它是 fixed 定位的。
    if (kind === 'every') timePicker.close()
    if (hasAnchor && anchor === null) {
      // 换触发方式时给锚点一个有意义的默认值：今天这个星期几、每月 1 日、每小时。
      if (kind === 'weekly') anchorPicker.value = String(((new Date().getDay() + 6) % 7) + 1)
      if (kind === 'monthly') anchorPicker.value = '1'
      if (kind === 'every') anchorPicker.value = String(3_600_000)
    }
    if (kind === 'at' && !els.date.value) els.date.value = isoDate(1)
    const hints = {
      daily: '按本机时钟每天触发；下一次落在最近的那个时间点。',
      weekly: '按本机时钟每周触发一次；时区跟随运行调度的机器。',
      monthly: '每月 31 日在没有 31 日的月份按当月最后一天跑。',
      every: '从上一次触发起算；调度器停止期间不会补跑。',
      at: '只触发一次，跑完任务自动停用。',
    }
    els.timing.textContent = hints[kind]
  }

  function syncDeadline() {
    const picked = deadlineModePicker.value === 'date'
    els.deadlineDate.classList.toggle('hidden', !picked)
    els.deadlineTimeField.classList.toggle('hidden', !picked)
    if (!picked) deadlinePicker.close()
    if (picked && !els.deadlineDate.value) els.deadlineDate.value = isoDate(30)
  }

  function renderModelMenu() {
    const options = [
      buildSwitchOption({
        value: '',
        name: '跟随当前配置',
        hint: currentModel ? `运行时使用当前模型 · ${currentModel}` : '运行时使用 geini 当前模型',
        selected: modelValue === '',
      }),
      ...models.map(entry =>
        buildSwitchOption({
          value: entry.name,
          name: entry.name,
          hint: `${entry.model} · ${entry.provider}`,
          selected: modelValue === entry.name,
        }),
      ),
    ]
    els.modelMenu.replaceChildren(...options)
  }

  function closeModelMenu() {
    els.modelMenu.classList.add('hidden')
    els.model.setAttribute('aria-expanded', 'false')
  }

  function syncModelLabel() {
    els.modelLabel.textContent = modelValue || '跟随当前配置'
    closeModelMenu()
  }

  async function loadModels() {
    currentModel = getCurrentModel() || ''
    try {
      const payload = await api('/api/model-registry')
      models = payload.models ?? []
    } catch {
      models = []
    }
    renderModelMenu()
    syncModelLabel()
  }

  function resetForm() {
    els.form.reset()
    els.name.value = ''
    kindPicker.value = 'daily'
    els.date.value = isoDate(1)
    timePicker.value = nextSlot()
    deadlineModePicker.value = 'none'
    els.deadlineDate.value = isoDate(30)
    deadlinePicker.value = '18:00'
    els.prompt.value = ''
    modelValue = ''
    const bindable = canBindSession?.() !== false
    newSession = bindable
    els.newSession.disabled = !bindable
    els.newSession.setAttribute('aria-checked', String(newSession))
    els.workspace.value = currentWorkspace()
    syncWorkspaceLock()
    setStatus('')
    syncKind()
    syncDeadline()
  }

  function open(job = null) {
    if (opened) return
    const active = document.activeElement
    if (active && active !== document.body) opener = active
    opened = true
    editing = job
    resetForm()
    if (job) fillForm(job)
    paintMode()
    els.root.classList.remove('hidden')
    loadModels()
    onOpen?.()
    setTimeout(() => els.name.focus(), 0)
  }

  // 标题、按钮与两行说明跟着「新建 / 编辑」走：授权那行必须说这条任务实际带没带授权，
  // 不能对着一条终端建的、没授权的任务继续写「always allow」。
  function paintMode() {
    els.title.textContent = editing ? '编辑定时任务' : '新建定时任务'
    els.submit.textContent = editing ? '保存修改' : '创建任务'
    els.note.textContent = editing ? '修改后写入 cron.json，由本机 geini web、geini TUI/REPL 或 geini cron daemon 触发。' : noteDefault
    if (!editing) {
      els.perm.innerHTML = permDefault
      return
    }
    els.perm.textContent = editing.unattendedApproval?.length
      ? '这条任务带着无人值守授权：always allow（只写在这一条任务上）。触发时写文件与跑命令不再等人批准。'
      : `这条任务没有无人值守授权：触发时写文件与跑命令都会被拒绝。要放行且不改动任务内容，在终端运行 geini cron grant ${editing.id} --allow-unattended bypassPermissions --mode bypassPermissions。`
  }

  function fillForm(job) {
    els.name.value = job.name ?? ''
    els.prompt.value = job.prompt ?? ''
    const schedule = job.schedule ?? {}
    const kind = ['daily', 'weekly', 'monthly', 'every', 'at'].includes(schedule.type) ? schedule.type : 'daily'
    kindPicker.value = kind
    let anchor = null
    if (kind === 'weekly') anchor = String(schedule.weekday)
    if (kind === 'monthly') anchor = String(schedule.day)
    if (kind === 'every') anchor = String(schedule.ms)
    syncKind({ anchor })
    if (kind === 'at') {
      const parts = localParts(schedule.at)
      els.date.value = parts.date
      timePicker.value = parts.time
    } else if (kind !== 'every') {
      timePicker.value = schedule.time
    }
    if (job.deadline) {
      deadlineModePicker.value = 'date'
      syncDeadline()
      const parts = localParts(job.deadline)
      els.deadlineDate.value = parts.date
      deadlinePicker.value = parts.time
    }
    modelValue = job.model ?? ''
    newSession = !job.sessionId
    els.newSession.disabled = canBindSession?.() === false
    els.newSession.setAttribute('aria-checked', String(newSession))
    if (job.cwd) els.workspace.value = job.cwd
    syncWorkspaceLock()
  }

  function close() {
    if (!opened) return
    opened = false
    timePicker.close()
    deadlinePicker.close()
    kindPicker.close()
    anchorPicker.close()
    deadlineModePicker.close()
    els.root.classList.add('hidden')
    closeModelMenu()
    onClose?.()
    const target = opener && typeof opener.focus === 'function' ? opener : document.querySelector('#cron-manual')
    opener = null
    target?.focus?.({ preventScroll: true })
  }

  function readSchedule() {
    const kind = kindPicker.value
    if (kind === 'monthly') return { type: 'monthly', day: Number(anchorPicker.value), time: timePicker.value }
    if (kind === 'weekly') return { type: 'weekly', weekday: Number(anchorPicker.value), time: timePicker.value }
    if (kind === 'every') return { type: 'every', ms: Number(anchorPicker.value) }
    if (kind === 'at') return { type: 'at', at: localIso(els.date.value, timePicker.value) }
    return { type: 'daily', time: timePicker.value }
  }

  async function submit() {
    if (submitting) return
    const name = els.name.value.trim()
    const text = els.prompt.value.trim()
    if (!name) {
      setStatus('先给任务起个名字。', { error: true })
      els.name.focus()
      return
    }
    if (!text) {
      setStatus('写下你希望 geini work 做什么。', { error: true })
      els.prompt.focus()
      return
    }
    const workspace = els.workspace.value.trim()
    if (newSession && !workspace) {
      setStatus('先选择任务运行的工作区目录。', { error: true })
      els.workspace.focus()
      return
    }
    let schedule
    let deadline = null
    try {
      schedule = readSchedule()
      if (schedule.type === 'at' && schedule.at <= Date.now()) throw new Error('不重复的时间已经过去了：换一个未来的日期')
      if (deadlineModePicker.value === 'date') {
        deadline = localIso(els.deadlineDate.value, deadlinePicker.value)
        if (deadline <= Date.now()) throw new Error('截止日期已经过去了')
        if (schedule.type === 'at' && deadline <= schedule.at) throw new Error('截止日期要晚于任务触发时间')
      }
    } catch (error) {
      setStatus(error.message, { error: true })
      return
    }

    submitting = true
    els.submit.disabled = true
    els.submit.textContent = editing ? '保存中…' : '创建中…'
    setStatus('')
    try {
      const body: any = {
        name,
        schedule,
        prompt: buildPrompt(text),
        deadline: deadline === null ? null : new Date(deadline).toISOString(),
        model: modelValue,
        cwd: workspace,
      }
      // 编辑时只有开关与原来不一样才动会话绑定：绑在旧会话上的任务不该悄悄改绑到当前会话。
      const bound = !newSession
      if (!editing || bound !== Boolean(editing.sessionId)) body.newSession = newSession
      const payload = await api('/api/cron', {
        method: editing ? 'PATCH' : 'POST',
        body: editing ? { id: editing.id, ...body } : body,
      })
      const updated = Boolean(editing)
      close()
      onSaved?.(payload.job, { updated })
    } catch (error) {
      setStatus(error.message, { error: true })
    } finally {
      submitting = false
      els.submit.disabled = false
      paintMode()
    }
  }

  els.form.addEventListener('submit', event => {
    event.preventDefault()
    submit()
  })
  els.close.addEventListener('click', close)
  els.cancel.addEventListener('click', close)
  els.newSession.addEventListener('click', () => {
    if (els.newSession.disabled) return
    newSession = !newSession
    els.newSession.setAttribute('aria-checked', String(newSession))
    if (!newSession) els.workspace.value = currentWorkspace()
    syncWorkspaceLock()
  })
  els.workspaceBrowse.addEventListener('click', async () => {
    if (els.workspaceBrowse.disabled) return
    const picked = await pickWorkspace?.(els.workspace.value.trim() || currentWorkspace())
    if (!opened) return
    if (picked) els.workspace.value = picked
    els.workspaceBrowse.focus()
  })
  els.model.addEventListener('click', event => {
    event.stopPropagation()
    const isHidden = els.modelMenu.classList.contains('hidden')
    els.modelMenu.classList.toggle('hidden', !isHidden)
    els.model.setAttribute('aria-expanded', String(isHidden))
    if (isHidden) {
      const current = els.modelMenu.querySelector('.switch-option.is-selected') ?? els.modelMenu.querySelector('.switch-option')
      current?.focus()
    }
  })
  els.modelMenu.addEventListener('click', event => {
    const option = event.target.closest('.switch-option')
    if (!option) return
    modelValue = option.dataset.value
    renderModelMenu()
    syncModelLabel()
    els.model.focus()
  })
  els.modelMenu.addEventListener('keydown', event => {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      const options = [...els.modelMenu.querySelectorAll('.switch-option')]
      const next = nextOptionIndex(options.indexOf(document.activeElement), options.length, event.key)
      if (next >= 0 && options[next]) options[next].focus()
      return
    }
    if (event.key === 'Tab' || event.key === 'Escape') {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
      closeModelMenu()
      if (event.key === 'Escape') els.model.focus()
    }
  })
  els.root.addEventListener('mousedown', event => {
    if (event.target === els.root) close()
    else if (!event.target.closest('.cron-model-field')) {
      closeModelMenu()
    }
  })
  els.root.addEventListener('keydown', event => {
    if (trapModalTab(event, els.root)) return
    if (event.key === 'Escape' && els.modelMenu.classList.contains('hidden')) {
      event.stopPropagation()
      close()
    }
  })

  return {
    open,
    close,
    isOpen: () => opened,
  }
}
