
// 右栏「定时任务」页：两个创建入口 + 已排期列表（每行可编辑、可删除）。
import { icon, showToast } from './view.js'
import { formatSchedule, shortDate, shortNext } from './cron-format.js'

const $ = selector => document.querySelector(selector)
// 删除不可撤销：第一次点击只是把手，3 秒内再点一次才真删。
const CONFIRM_MS = 3000

export function createCronPane({ api, onManual, onAssistant, onEdit }) {
  const els = {
    count: $('#cron-count'),
    list: $('#cron-list'),
    refresh: $('#cron-refresh'),
    manual: $('#cron-manual'),
    assistant: $('#cron-assistant'),
  }

  let armed = null

  function disarm() {
    if (!armed) return
    clearTimeout(armed.timer)
    delete armed.button.dataset.confirm
    armed.button.title = armed.title
    armed = null
  }

  function empty(text) {
    const item = document.createElement('li')
    item.className = 'cron-empty'
    item.textContent = text
    return item
  }

  function labelOf(job) {
    return job.name || String(job.prompt || job.kind || '未命名任务').slice(0, 28)
  }

  function toolButton(name, label, className) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `row-btn ${className}`
    button.title = label
    button.setAttribute('aria-label', label)
    button.append(icon(name))
    return button
  }

  async function remove(job) {
    try {
      await api('/api/cron', { method: 'DELETE', body: { id: job.id } })
      showToast(`已删除定时任务：${labelOf(job)}`)
    } catch (error) {
      showToast(`删除失败：${error.message}`)
    }
    await refresh()
  }

  function askRemove(job, button) {
    if (button.dataset.confirm === 'true') {
      disarm()
      remove(job)
      return
    }
    disarm()
    const title = button.title
    button.dataset.confirm = 'true'
    button.title = '再点一次确认删除'
    armed = { button, title, timer: setTimeout(disarm, CONFIRM_MS) }
  }

  function row(job) {
    const item = document.createElement('li')
    item.className = `cron-row ${job.enabled && job.nextRun ? 'is-on' : 'is-off'}`
    item.title = job.prompt || job.name || ''

    const dot = document.createElement('span')
    dot.className = 'cron-dot'
    dot.setAttribute('aria-hidden', 'true')

    const text = document.createElement('span')
    text.className = 'cron-item-text'
    const name = document.createElement('span')
    name.className = 'cron-name'
    name.textContent = labelOf(job)
    const meta = document.createElement('span')
    meta.className = 'cron-meta'
    const bits = [formatSchedule(job.schedule)]
    if (job.model) bits.push(`模型 ${job.model}`)
    if (job.sessionId) bits.push('续跑会话')
    else bits.push('每次新会话')
    if (job.deadline) bits.push(`截止 ${shortDate(job.deadline)}`)
    meta.textContent = bits.join(' · ')
    text.append(name, meta)

    const next = document.createElement('span')
    next.className = 'cron-next'
    next.textContent = job.enabled && job.nextRun ? shortNext(job.nextRun) : '已停'

    const tools = document.createElement('span')
    tools.className = 'cron-tools'
    const label = labelOf(job)
    // 内置任务（kind）没有 prompt，弹窗那张表单只认 prompt 任务：它只有删除。
    if (!job.kind) {
      const edit = toolButton('edit', `编辑 ${label}`, 'cron-edit')
      edit.addEventListener('click', () => onEdit?.(job))
      tools.append(edit)
    }
    const trash = toolButton('trash', `删除 ${label}`, 'cron-del')
    trash.addEventListener('click', () => askRemove(job, trash))
    tools.append(trash)

    item.append(dot, text, next, tools)
    return item
  }

  async function refresh() {
    disarm()
    els.refresh.classList.add('is-busy')
    els.refresh.disabled = true
    try {
      const { jobs } = await api('/api/cron')
      const sorted = [...jobs].sort((a, b) => (a.nextRun ?? Infinity) - (b.nextRun ?? Infinity))
      els.count.textContent = String(sorted.length)
      if (!sorted.length) {
        els.list.replaceChildren(empty('还没有定时任务。创建后会在这里列出下一次触发时间。'))
      } else {
        els.list.replaceChildren(...sorted.map(row))
      }
    } catch (error) {
      els.list.replaceChildren(empty(`读不到 cron.json：${error.message}`))
    } finally {
      els.refresh.classList.remove('is-busy')
      els.refresh.disabled = false
    }
  }

  els.manual.addEventListener('click', onManual)
  els.assistant.addEventListener('click', onAssistant)
  els.refresh.addEventListener('click', refresh)
  return { refresh }
}
