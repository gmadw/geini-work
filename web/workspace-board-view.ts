// 工作区看板的纯 DOM 渲染：输入快照与回调，产出节点，不发请求、不持有连接。
import { getLanguage, t } from '../core/i18n.ts'

const ACTIVE = new Set(['queued', 'running'])
const RUN_KEYS = { queued: '排队中', running: '运行中', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' }
const TASK_KEYS = { ...RUN_KEYS, skipped: '已跳过' }
const MERGE_KEYS = { pending: '待合并', merged: '已合并', conflict: '合并冲突', refused: '合并被拒', failed: '合并失败', none: '无待合并改动' }

const canMergeTask = task => Boolean(task.handoff?.branch) && !['merged', 'none'].includes(task.handoff?.mergeStatus)

function el(tag, className = '', text = '') {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== '') node.textContent = text
  return node
}

export const labelOf = (map, status) => t(map[status] ?? '运行中')

function statusPill(status, awaiting = false) {
  return el('span', `ws-pill is-${awaiting ? 'perm' : status}`, awaiting ? t('等待授权') : labelOf(RUN_KEYS, status))
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  return sec >= 60 ? `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s` : `${sec}s`
}

export function summaryText(snap) {
  if (!snap) return t('暂无后台运行')
  const pending = snap.pendingPermissions?.length ?? 0
  const running = snap.activeRuns ?? 0
  const totalTasks = (snap.workspaces ?? []).reduce((sum, ws) => sum + (Number(ws.counts?.total) || 0), 0)
  const parts = []
  if (running) parts.push(t('{active} 个运行中', { active: running }))
  if (pending) parts.push(t('{pending} 项待授权', { pending }))
  if (parts.length) return parts.join(' · ')
  return totalTasks > 0 ? t('共 {count} 个后台任务，当前无运行中任务', { count: totalTasks }) : t('暂无后台运行')
}

export function paintBadge(badge, snap) {
  const pending = snap?.pendingPermissions?.length ?? 0
  const running = snap?.activeRuns ?? 0
  const value = pending || running
  badge.hidden = !value
  badge.textContent = value ? String(value) : ''
  badge.classList.toggle('is-perm', pending > 0)
}

function makeButton(label, className, onClick, title = '') {
  const button = el('button', className, label)
  button.type = 'button'
  // 可访问名称保持可见文字本身（WCAG 2.5.3 Label in Name），长解释只放 title 提示。
  if (title) button.title = title
  button.addEventListener('click', onClick)
  return button
}

function permissionCard(perm, onPerm) {
  const card = el('section', 'ws-perm')
  card.dataset.wsKey = `p:${perm.id}`
  const head = el('div', 'ws-perm-head')
  head.append(statusPill('running', true), el('span', 'ws-perm-project', perm.project || ''), el('span', 'ws-perm-task', perm.taskId || ''))
  const question = el('p', 'ws-perm-q', perm.question || '')
  const actions = el('div', 'ws-perm-actions')
  card.append(head, question, actions)
  const choices = [
    [t('拒绝'), 'n', 'btn quiet ws-btn'],
    [t('始终允许'), 'a', 'btn quiet ws-btn'],
    [t('允许'), 'y', 'btn solid ws-btn'],
  ]
  for (const [label, answer, cls] of choices) {
    const button = makeButton(label, cls, () => onPerm(perm, answer, card))
    if (answer === 'a') button.title = t('本次会话内同类操作不再询问')
    actions.append(button)
  }
  return card
}

function continueForm(task, ui, actions) {
  const key = `${task.runId}:${task.id}`
  const form = el('form', 'ws-continue')
  const input = el('input', 'ws-input')
  input.type = 'text'
  input.maxLength = 2000
  input.placeholder = t('补充续做要求（可选）')
  input.setAttribute('aria-label', t('补充续做要求（可选）'))
  input.value = ui.drafts.get(key) ?? ''
  input.addEventListener('input', () => ui.drafts.set(key, input.value))
  const row = el('div', 'ws-continue-actions')
  const submit = makeButton(t('开始续做'), 'btn solid ws-btn', () => {})
  submit.type = 'submit'
  const cancel = makeButton(t('收起'), 'btn quiet ws-btn', () => actions.onCloseContinue(key))
  row.append(submit, cancel)
  form.append(input, row)
  form.addEventListener('submit', event => {
    event.preventDefault()
    actions.onRunAction('continue', task.runId, task.id, input.value.trim(), submit)
  })
  return form
}

function taskNode(task, run, ui, actions) {
  const item = el('div', 'ws-task')
  item.dataset.wsKey = `t:${run.id}:${task.id}`
  const top = el('div', 'ws-task-top')
  const statusText = task.awaitingPermission ? t('等待授权') : labelOf(TASK_KEYS, task.status)
  top.append(el('span', `ws-task-status is-${task.awaitingPermission ? 'perm' : task.status}`, statusText))
  top.append(el('span', 'ws-task-id', task.id))
  if (task.verification === 'verified' || task.verification === 'unverified') {
    const ok = task.verification === 'verified'
    top.append(el('span', `ws-verif ${ok ? 'is-ok' : 'is-no'}`, t(ok ? '已验证' : '未验证')))
  }
  if (task.readOnly) top.append(el('span', 'ws-verif ws-tag', t('只读侦察')))
  if (task.worktree || task.handoff?.branch) {
    const tag = el('span', 'ws-verif ws-tag is-wt', 'worktree')
    if (task.handoff?.branch) tag.title = task.handoff.branch
    top.append(tag)
  }
  const goal = el('p', 'ws-goal', task.goal || task.id)
  goal.title = task.goal || ''
  item.append(top, goal)

  const meta = el('p', `ws-task-meta${task.status === 'failed' ? ' is-error' : ''}`)
  if (task.awaitingPermission) {
    meta.textContent = task.lastProgress && task.lastProgress !== t('等待授权') ? task.lastProgress : ''
  } else if (task.status === 'running') {
    const progress = task.currentTool && task.lastProgress?.includes(task.currentTool) ? '' : task.lastProgress
    meta.textContent = task.currentTool
      ? t('当前工具 {tool}', { tool: task.currentTool }) + (progress ? ` · ${progress}` : '')
      : (progress || t('执行中'))
  } else if (task.error) meta.textContent = task.error
  else if (task.summary && task.summary !== statusText) meta.textContent = task.summary
  if (meta.textContent) {
    if (task.durationMs && task.status !== 'running' && task.status !== 'queued') {
      meta.textContent += ` · ${t('耗时 {duration}', { duration: formatDuration(task.durationMs) })}`
    }
    item.append(meta)
  }

  const handoff = task.handoff
  if (handoff && (handoff.branch || handoff.patchPath || handoff.changes?.length || handoff.patterns?.length)) {
    const facts = []
    if (handoff.branch) facts.push(t(MERGE_KEYS[handoff.mergeStatus] ?? '待合并'))
    if (handoff.files?.length) facts.push(t('改动 {count} 个文件', { count: handoff.files.length }))
    if (handoff.patchPath) facts.push(t('有补丁交接'))
    const line = el('p', `ws-task-meta${handoff.mergeStatus === 'conflict' || handoff.mergeStatus === 'refused' || handoff.mergeStatus === 'failed' ? ' is-error' : ''}`, facts.join(' · '))
    if (handoff.branch) line.title = handoff.branch
    item.append(line)
    if (handoff.mergeError) {
      const bad = handoff.mergeStatus !== 'merged' && handoff.mergeStatus !== 'none'
      item.append(el('p', `ws-task-meta${bad ? ' is-error' : ''}`, handoff.mergeError))
    }
    const detailLines = []
    const sep = getLanguage() === 'en' ? ': ' : '：'
    const joiner = getLanguage() === 'en' ? '; ' : '；'
    if (handoff.changes?.length) detailLines.push(`${t('变更说明')}${sep}${handoff.changes.join(joiner)}`)
    if (handoff.patterns?.length) detailLines.push(`${t('可借鉴做法')}${sep}${handoff.patterns.join(joiner)}`)
    if (handoff.patchPath) detailLines.push(`${t('补丁文件')}${sep}${handoff.patchPath}`)
    if (detailLines.length) {
      const key = `${run.id}:${task.id}:handoff`
      const details = el('details', 'ws-details')
      details.open = ui.openDetails.has(key)
      details.addEventListener('toggle', () => {
        if (details.open) ui.openDetails.add(key)
        else ui.openDetails.delete(key)
      })
      const summaryTag = el('summary')
      summaryTag.append(el('span', '', t('交接详情')))
      details.append(summaryTag, el('div', 'ws-result-text', detailLines.join('\n\n')))
      item.append(details)
    }
  }

  const result = task.resultText || task.summary || ''
  if (result) {
    const key = `${run.id}:${task.id}`
    const details = el('details', 'ws-details')
    details.open = ui.openDetails.has(key)
    details.addEventListener('toggle', () => {
      if (details.open) ui.openDetails.add(key)
      else ui.openDetails.delete(key)
    })
    const summaryTag = el('summary')
    summaryTag.append(el('span', '', t('结果摘要')))
    details.append(summaryTag, el('p', 'ws-result-text', result))
    item.append(details)
  }

  if (!ACTIVE.has(run.status)) {
    const row = el('div', 'ws-task-actions')
    const retry = makeButton(t('重试'), 'ws-link-btn', () => actions.onRunAction('retry', run.id, task.id, '', retry), t('只重跑此任务并继承已完成的上游结果'))
    const cont = makeButton(t('续做'), 'ws-link-btn', () => actions.onToggleContinue(`${run.id}:${task.id}`), t('在原对话记录上继续此任务'))
    row.append(retry, cont)
    if (canMergeTask(task)) {
      const merge = makeButton(t('合并'), 'ws-link-btn', () => actions.onRunAction('merge', run.id, task.id, '', merge), t('把此任务的 worktree 分支合并回原工作区；目标有未提交改动或冲突时不改动现场'))
      row.append(merge)
    }
    item.append(row)
  }
  if (ui.continueKey === `${task.runId}:${task.id}`) item.append(continueForm(task, ui, actions))
  return item
}

function runNode(run, ui, actions) {
  const block = el('section', 'ws-run')
  block.dataset.wsKey = `r:${run.id}`
  const head = el('div', 'ws-run-head')
  const title = el('span', 'ws-run-title', run.title || run.id)
  title.title = run.summary || run.title || ''
  const buttons = el('div', 'ws-run-actions')
  if (ACTIVE.has(run.status)) {
    const cancel = makeButton(t('取消'), 'ws-link-btn is-danger', () => actions.onRunAction('cancel', run.id, '', '', cancel), t('取消这次后台运行'))
    buttons.append(cancel)
  } else {
    if ((run.tasks ?? []).some(task => task.status === 'failed' || task.status === 'interrupted' || task.status === 'cancelled')) {
      const retry = makeButton(t('重试未完成'), 'ws-link-btn', () => actions.onRunAction('retry', run.id, '', '', retry), t('重跑这次运行中未完成的任务'))
      buttons.append(retry)
    }
    if ((run.tasks ?? []).some(canMergeTask)) {
      const mergeAll = makeButton(t('合并全部'), 'ws-link-btn', () => actions.onRunAction('merge', run.id, '', '', mergeAll), t('合并这次运行所有待合并的 worktree 分支'))
      buttons.append(mergeAll)
    }
  }
  head.append(statusPill(run.status), title, buttons)
  block.append(head)
  for (const task of run.tasks ?? []) block.append(taskNode(task, run, ui, actions))
  return block
}

export function workspaceChipData(ws) {
  const c = ws?.counts ?? {}
  const rows = [
    ['running', '运行中', c.running, 'is-running'],
    ['interrupted', '已中断', c.interrupted, 'is-interrupted'],
    ['failed', '失败', c.failed, 'is-failed'],
    ['cancelled', '已取消', c.cancelled, 'is-cancelled'],
    ['completed', '已完成', c.completed, 'is-completed'],
  ]
  return rows.filter(([, , value]) => Number(value) > 0).map(([key, labelKey, value, cls]) => ({ key, labelKey, value, cls }))
}

function workspaceCard(ws, ui, actions) {
  const card = el('article', 'ws-card')
  const head = el('div', 'ws-card-head')
  head.append(el('h4', 'ws-card-name workspace-name', ws.name || ws.path))
  const path = el('p', 'ws-card-path workspace-name', ws.path || '')
  path.title = ws.path || ''
  head.append(path)
  const badges = el('div', 'ws-counts')
  for (const chip of workspaceChipData(ws)) {
    badges.append(el('span', `ws-count-chip ${chip.cls}`, `${t(chip.labelKey)} ${chip.value}`))
  }
  if (!badges.childNodes.length) badges.append(el('span', 'ws-count-idle', t('暂无后台运行')))
  head.append(badges)
  card.append(head)

  if (ws.runs?.length) {
    const runsBox = el('div', 'ws-runs')
    for (const run of ws.runs) runsBox.append(runNode(run, ui, actions))
    card.append(runsBox)
  } else {
    card.append(el('p', 'ws-card-empty', t('还没有运行记录：在对话里让助理用后台 Route 并行派发任务，进度会实时更新到这里。')))
  }
  return card
}

// replaceChildren 会销毁当前聚焦节点（按钮禁用也会先把焦点掉到 body），重绘后按稳定 key + 文案找回原控件或同容器内等价控件。
export function captureFocusState(els, node = document.activeElement) {
  const active = node
  if (!active || (!els.listBox.contains(active) && !els.permsBox.contains(active))) return null
  const scope: any = active.closest('[data-ws-key]')
  if (!scope) return null
  const selector = active.tagName === 'SUMMARY' ? 'summary' : active.tagName === 'INPUT' ? 'input' : 'button'
  const inContinue = Boolean(active.closest('.ws-continue'))
  const text = inContinue ? t('续做') : active.textContent
  const siblings = [...scope.querySelectorAll(selector)]
  const runScope: any = scope.dataset.wsKey.startsWith('t:') ? scope.closest('.ws-run') : scope
  return { key: scope.dataset.wsKey, runKey: runScope?.dataset.wsKey || scope.dataset.wsKey, selector, text, index: siblings.indexOf(active) }
}

function restoreFocus(els, saved) {
  if (!saved) return
  const current = document.activeElement
  if (current && current !== document.body && current.isConnected) return
  const scope = els.listBox.querySelector(`[data-ws-key="${CSS.escape(saved.key)}"]`)
  if (scope) {
    const candidates = [...scope.querySelectorAll(saved.selector)]
    const target = candidates.find(node => node.textContent === saved.text) || candidates[saved.index] || scope.querySelector('button, summary, input')
    if (target) {
      target.focus({ preventScroll: true })
      return
    }
  }
  const runScope = els.listBox.querySelector(`[data-ws-key="${CSS.escape(saved.runKey)}"]`)
  const fallback = runScope?.querySelector('button, summary, input') || els.listBox.querySelector('button, summary, input') || els.refreshBtn
  fallback?.focus({ preventScroll: true })
}

export function renderBoard(els, snap, ui, actions, focusHint = null) {
  const scrollTop = els.pane.scrollTop
  const focusSaved = focusHint || captureFocusState(els)
  els.summary.textContent = summaryText(snap)
  els.refreshBtn.title = t('刷新工作区看板')
  els.refreshBtn.setAttribute('aria-label', t('刷新工作区看板'))
  els.permsBox.setAttribute('aria-label', t('后台任务待授权'))
  els.listBox.setAttribute('aria-label', t('多工作区运行列表'))

  els.permsBox.replaceChildren(...(snap?.pendingPermissions ?? []).map(perm => permissionCard(perm, actions.onPerm)))
  els.permsBox.hidden = !els.permsBox.childNodes.length

  const workspaces = snap?.workspaces ?? []
  if (!workspaces.length) {
    const empty = el('div', 'ws-empty')
    empty.append(
      el('p', 'ws-empty-title', t('还没有已注册的工作区。')),
      el('p', 'ws-empty-hint', t('在助理模式里让它把目录加入工作区，或直接让它「同时在几个工作区推进任务」，这里就会实时显示进度、授权请求与结果。')),
    )
    els.listBox.replaceChildren(empty)
  } else {
    els.listBox.replaceChildren(...workspaces.map(ws => workspaceCard(ws, ui, actions)))
  }
  els.pane.scrollTop = scrollTop
  restoreFocus(els, focusSaved)
}
