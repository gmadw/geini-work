
// 「定时任务」居中弹窗：表单只负责收集一条任务，新建走 POST /api/cron，编辑走 PATCH。
import { icon } from './view.js'
import { INTERVALS, formatSchedule, pad } from './cron-format.js'

const $ = selector => document.querySelector(selector)

function timeSlots() {
  const slots = []
  for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
    slots.push(`${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`)
  }
  return slots
}

// 终端里建的任务可以落在表单没有的刻度上（09:07、每 45 分钟）：补一个选项再选中，
// 否则下拉会静默跳到第一项，保存时把调度改掉。补出来的选项带标记，新建时不带进来。
function ensureOption(select, value, label = value) {
  const text = String(value)
  if (![...select.options].some(option => option.value === text)) {
    const option = new Option(label, text)
    option.dataset.extra = 'true'
    select.append(option)
  }
  select.value = text
}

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

export function createCronModal({ api, buildPrompt, canBindSession, getCurrentModel, onOpen, onClose, onSaved }) {
  const els = {
    root: $('#cron-modal'),
    form: $('#cron-form'),
    title: $('#cron-modal-title'),
    close: $('#cron-close'),
    cancel: $('#cron-cancel'),
    submit: $('#cron-submit'),
    name: $('#cron-name'),
    kind: $('#cron-kind'),
    anchorField: $('#cron-anchor-field'),
    anchor: $('#cron-anchor'),
    date: $('#cron-date'),
    timeField: $('#cron-time-field'),
    time: $('#cron-time'),
    timing: $('#cron-timing'),
    deadlineMode: $('#cron-deadline-mode'),
    deadlineDate: $('#cron-deadline-date'),
    deadlineTimeField: $('#cron-deadline-time-field'),
    deadlineTime: $('#cron-deadline-time'),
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

  for (const field of [els.time, els.deadlineTime]) {
    field.append(...timeSlots().map(value => new Option(value, value)))
  }

  function setStatus(text, { error = false } = {}) {
    els.status.textContent = text
    els.status.classList.toggle('is-error', error)
  }

  function fillAnchor(kind) {
    const items = []
    if (kind === 'monthly') {
      for (let day = 1; day <= 31; day += 1) items.push(new Option(`${day} 日`, String(day)))
    } else if (kind === 'weekly') {
      const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
      names.forEach((label, index) => items.push(new Option(label, String(index + 1))))
    } else if (kind === 'every') {
      INTERVALS.forEach(item => items.push(new Option(item.label, String(item.ms))))
    }
    els.anchor.replaceChildren(...items)
    els.anchorField.classList.toggle('hidden', items.length === 0)
  }

  function syncKind() {
    const kind = els.kind.value
    fillAnchor(kind)
    els.date.classList.toggle('hidden', kind !== 'at')
    els.timeField.classList.toggle('hidden', kind === 'every')
    if (kind === 'weekly') els.anchor.value = String(((new Date().getDay() + 6) % 7) + 1)
    if (kind === 'monthly') els.anchor.value = '1'
    if (kind === 'every') els.anchor.value = String(3_600_000)
    if (kind === 'at' && !els.date.value) els.date.value = isoDate(1)
    const hints = {
      daily: '按本机时钟每天触发；下一次落在最近的那个时间点。',
      weekly: '按本机时钟每周触发一次；时区跟随运行 daemon 的机器。',
      monthly: '每月 31 日在没有 31 日的月份按当月最后一天跑。',
      every: '从上一次触发起算；daemon 停止期间不会补跑。',
      at: '只触发一次，跑完任务自动停用。',
    }
    els.timing.textContent = hints[kind]
  }

  function syncDeadline() {
    const picked = els.deadlineMode.value === 'date'
    els.deadlineDate.classList.toggle('hidden', !picked)
    els.deadlineTimeField.classList.toggle('hidden', !picked)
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

  function syncModelLabel() {
    els.modelLabel.textContent = modelValue || '跟随当前配置'
    els.modelMenu.classList.add('hidden')
    els.model.setAttribute('aria-expanded', 'false')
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
    for (const option of els.form.querySelectorAll('option[data-extra]')) option.remove()
    els.name.value = ''
    els.kind.value = 'daily'
    els.date.value = isoDate(1)
    els.time.value = nextSlot()
    els.deadlineMode.value = 'none'
    els.deadlineDate.value = isoDate(30)
    els.deadlineTime.value = '18:00'
    els.prompt.value = ''
    modelValue = ''
    const bindable = canBindSession?.() !== false
    newSession = bindable
    els.newSession.disabled = !bindable
    els.newSession.setAttribute('aria-checked', String(newSession))
    setStatus('')
    syncKind()
    syncDeadline()
  }

  function open(job = null) {
    if (opened) return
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
    els.note.textContent = editing ? '修改后写入 cron.json，由 geini cron daemon 触发。' : noteDefault
    if (!editing) {
      els.perm.innerHTML = permDefault
      return
    }
    els.perm.textContent = editing.unattendedApproval?.length
      ? '这条任务带着无人值守授权：always allow（只写在这一条任务上）。触发时写文件与跑命令不再等人批准。'
      : `这条任务没有无人值守授权：触发时写文件与跑命令都会被拒绝。要放行，在终端用 geini cron add --id ${editing.id} --allow-unattended bypassPermissions 重新登记。`
  }

  function fillForm(job) {
    els.name.value = job.name ?? ''
    els.prompt.value = job.prompt ?? ''
    const schedule = job.schedule ?? {}
    const kind = ['daily', 'weekly', 'monthly', 'every', 'at'].includes(schedule.type) ? schedule.type : 'daily'
    els.kind.value = kind
    syncKind()
    if (kind === 'weekly') els.anchor.value = String(schedule.weekday)
    if (kind === 'monthly') els.anchor.value = String(schedule.day)
    if (kind === 'every') ensureOption(els.anchor, schedule.ms, formatSchedule(schedule))
    if (kind === 'at') {
      const { date, time } = localParts(schedule.at)
      els.date.value = date
      ensureOption(els.time, time)
    } else if (kind !== 'every') {
      ensureOption(els.time, schedule.time)
    }
    if (job.deadline) {
      els.deadlineMode.value = 'date'
      syncDeadline()
      const { date, time } = localParts(job.deadline)
      els.deadlineDate.value = date
      ensureOption(els.deadlineTime, time)
    }
    modelValue = job.model ?? ''
    newSession = !job.sessionId
    els.newSession.disabled = canBindSession?.() === false
    els.newSession.setAttribute('aria-checked', String(newSession))
  }

  function close() {
    if (!opened) return
    opened = false
    els.root.classList.add('hidden')
    els.modelMenu.classList.add('hidden')
    els.model.setAttribute('aria-expanded', 'false')
    onClose?.()
  }

  function readSchedule() {
    const kind = els.kind.value
    if (kind === 'monthly') return { type: 'monthly', day: Number(els.anchor.value), time: els.time.value }
    if (kind === 'weekly') return { type: 'weekly', weekday: Number(els.anchor.value), time: els.time.value }
    if (kind === 'every') return { type: 'every', ms: Number(els.anchor.value) }
    if (kind === 'at') return { type: 'at', at: localIso(els.date.value, els.time.value) }
    return { type: 'daily', time: els.time.value }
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
    let schedule
    let deadline = null
    try {
      schedule = readSchedule()
      if (schedule.type === 'at' && schedule.at <= Date.now()) throw new Error('不重复的时间已经过去了：换一个未来的日期')
      if (els.deadlineMode.value === 'date') {
        deadline = localIso(els.deadlineDate.value, els.deadlineTime.value)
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
      const body = {
        name,
        schedule,
        prompt: buildPrompt(text),
        deadline: deadline === null ? null : new Date(deadline).toISOString(),
        model: modelValue,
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

  els.kind.addEventListener('change', syncKind)
  els.deadlineMode.addEventListener('change', syncDeadline)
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
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      els.modelMenu.classList.add('hidden')
      els.model.setAttribute('aria-expanded', 'false')
      els.model.focus()
    }
  })
  els.root.addEventListener('mousedown', event => {
    if (event.target === els.root) close()
    else if (!event.target.closest('.cron-model-field')) {
      els.modelMenu.classList.add('hidden')
      els.model.setAttribute('aria-expanded', 'false')
    }
  })
  els.root.addEventListener('keydown', event => {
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
