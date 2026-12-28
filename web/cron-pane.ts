
// 右栏「定时任务」页：两个创建入口 + 已排期列表（每行可编辑、可删除）。
import { icon, showToast } from './view.ts'
import { formatSchedule, jobState, shortDate, shortNext } from './cron-format.ts'

const $ = selector => document.querySelector(selector)
export function deleteConfirmLabel(baseLabel, confirming) {
  return confirming ? String(baseLabel).replace(/^删除/, '再按一次确认删除') : baseLabel
}

// 删除不可撤销：第一次点击只是把手，3 秒内再点一次才真删。
const CONFIRM_MS = 3000

export function createCronPane({ api, onManual, onAssistant, onEdit, onOpenSession, getActiveSessionId }) {
  const els = {
    count: $('#cron-count'),
    list: $('#cron-list'),
    refresh: $('#cron-refresh'),
    manual: $('#cron-manual'),
    assistant: $('#cron-assistant'),
    note: $('#cron-daemon-note'),
  }

  let armed = null

  function disarm() {
    if (!armed) return
    clearTimeout(armed.timer)
    if (armed.aria != null) armed.button.setAttribute('aria-label', armed.aria)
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

  // 一次运行对应一条会话记录：绑定的会话就是它本身，每次新会话的任务看 lastSessionId。
  function recordIdOf(job) {
    return job.lastSessionId || job.sessionId || ''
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
    const baseAria = button.getAttribute('aria-label') || `删除 ${labelOf(job)}`
    button.setAttribute('aria-label', deleteConfirmLabel(baseAria, true))
    armed = { button, title, aria: baseAria, timer: setTimeout(disarm, CONFIRM_MS) }
  }

  // 补跑：只补「到点没跑」的那一次，跑完照常重新排期。
  // 请求会一直等到这一轮跑完：按钮原地转圈就是它唯一的进度提示，跑完再刷新列表。
  async function runNow(job, button, stateEl = null) {
    if (button.dataset.busy === 'true') return
    button.dataset.busy = 'true'
    button.disabled = true
    button.classList.add('is-busy')
    button.setAttribute('aria-busy', 'true')
    const baseAria = button.getAttribute('aria-label')
    button.setAttribute('aria-label', `正在运行 ${labelOf(job)}`)
    if (stateEl) {
      stateEl.textContent = '运行中'
      stateEl.className = 'cron-state is-running'
    }
    try {
      await api('/api/cron/run', { method: 'POST', body: { id: job.id } })
      showToast(`已补跑：${labelOf(job)}`)
    } catch (error) {
      showToast(`补跑失败：${error.message}`)
    } finally {
      button.disabled = false
      button.classList.remove('is-busy')
      button.removeAttribute('aria-busy')
      if (baseAria != null) button.setAttribute('aria-label', baseAria)
      delete button.dataset.busy
      await refresh()
    }
  }

  function row(job, activeSessionId = '') {
    const item = document.createElement('li')
    const failed = Boolean(job.lastRun) && job.lastStatus === 'failed'
    const state = jobState(job)
    const late = state.key === 'late'
    const recordId = recordIdOf(job)
    const active = Boolean(recordId) && recordId === activeSessionId
    item.className = `cron-row ${job.enabled && job.nextRun ? 'is-on' : 'is-off'}${failed ? ' is-failed' : ''}${late ? ' is-late' : ''}${recordId ? ' is-openable' : ''}${active ? ' is-active' : ''}`
    const title = [job.prompt || job.name || '']
    if (job.cwd) title.push(`工作区：${job.cwd}`)
    if (job.lastRun) {
      title.push(`上次运行：${shortDate(job.lastRun)} ${failed ? `失败（${job.lastError || '未知错误'}）` : '成功'}`)
    }
    if (late) title.push(`已过期：原定 ${shortDate(job.nextRun)} 触发，点补跑立刻跑一次`)
    if (failed) title.push('上次执行失败，点补跑立刻再跑一次')
    title.push(recordId ? '点击查看这次运行的会话记录' : '运行一次后可点开查看会话记录')
    item.title = title.join('\n')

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
    if (job.cwd) bits.push(`工作区 ${job.cwd}`)
    if (job.model) bits.push(`模型 ${job.model}`)
    if (job.sessionId) bits.push('续跑会话')
    else bits.push('每次新会话')
    if (job.deadline) bits.push(`截止 ${shortDate(job.deadline)}`)
    if (job.lastRun) bits.push(`上次 ${shortDate(job.lastRun)} ${failed ? '失败' : '成功'}`)
    if (late) {
      const flag = document.createElement('span')
      flag.className = 'cron-meta-late'
      flag.textContent = state.label
      meta.append(flag, document.createTextNode(` · ${bits.join(' · ')}`))
    } else {
      meta.textContent = bits.join(' · ')
    }
    text.append(name, meta)

    // 状态说的是「这一轮排期跑没跑」：已执行是最近跑过，已过期是到点还没跑。
    const when = document.createElement('span')
    when.className = 'cron-when'
    const stateEl = document.createElement('span')
    stateEl.className = `cron-state is-${state.key}`
    stateEl.textContent = state.label
    const next = document.createElement('span')
    next.className = 'cron-next'
    if (job.enabled === false) next.textContent = '已停用'
    else if (job.nextRun) next.textContent = shortNext(job.nextRun)
    else next.textContent = job.idleMs ? '按空闲' : '—'
    when.append(stateEl, next)

    const label = labelOf(job)
    // 整行正文是一颗按钮：点它就像点左侧会话列表，直接打开这条任务最近一次运行的会话记录。
    const main = document.createElement('button')
    main.type = 'button'
    main.className = 'cron-main'
    main.append(dot, text, when)
    if (recordId) {
      main.setAttribute('aria-label', `查看「${label}」的会话记录`)
      main.addEventListener('click', () => onOpenSession?.(recordId, job))
    } else {
      main.setAttribute('aria-label', `${label} 还没有运行记录`)
      main.addEventListener('click', () => showToast(`「${label}」还没有会话记录，运行一次后再点这里查看`))
    }

    const tools = document.createElement('span')
    tools.className = 'cron-tools'
    // 过期未执行与执行失败的行把「补跑」放在最前：这是这一行唯一的出路，不该排在编辑、删除后面。
    if (late || failed) {
      const run = toolButton('restore', `补跑 ${label}`, 'cron-run')
      run.addEventListener('click', () => runNow(job, run, stateEl))
      tools.append(run)
    }
    // 内置任务（kind）没有 prompt，弹窗那张表单只认 prompt 任务：它只有删除。
    if (!job.kind) {
      const edit = toolButton('edit', `编辑 ${label}`, 'cron-edit')
      edit.addEventListener('click', () => onEdit?.(job))
      tools.append(edit)
    }
    const trash = toolButton('trash', `删除 ${label}`, 'cron-del')
    trash.addEventListener('click', () => askRemove(job, trash))
    tools.append(trash)

    item.append(main, tools)
    return item
  }

  async function refresh() {
    disarm()
    els.refresh.classList.add('is-busy')
    els.refresh.disabled = true
    try {
      const { jobs, scheduler } = await api('/api/cron')
      if (els.note) {
        const seconds = scheduler?.intervalMs ? Math.max(1, Math.round(scheduler.intervalMs / 1000)) : null
        els.note.textContent = scheduler?.active
          ? `当前由本机 geini web 内置调度器触发${seconds ? `（每 ${seconds} 秒检查一次）` : ''}；关掉 geini web 后任务不会触发。`
          : '当前没有调度器在跑：在终端运行 geini cron daemon，或用本机 geini web 打开后才会触发。'
      }
      const sorted = [...jobs].sort((a, b) => (a.nextRun ?? Infinity) - (b.nextRun ?? Infinity))
      const activeSessionId = getActiveSessionId?.() ?? ''
      els.count.textContent = String(sorted.length)
      if (!sorted.length) {
        els.list.replaceChildren(empty('还没有定时任务。创建后会在这里列出下一次触发时间。'))
      } else {
        els.list.replaceChildren(...sorted.map(job => row(job, activeSessionId)))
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
