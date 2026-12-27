// 右栏「工作区」看板控制器：维护 EventSource 实时订阅、看板动作 API 与本地交互状态。
// DOM 渲染在 workspace-board-view.ts；文案统一用 t() 生成，不依赖文本节点替换。
import { t } from '../core/i18n.ts'
import { icon, showToast } from './view.ts'
import { captureFocusState, labelOf, paintBadge, renderBoard, summaryText } from './workspace-board-view.ts'

const RUN_KEYS = { queued: '排队中', running: '运行中', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' }
const SAFE_ID = /^[A-Za-z0-9._-]+$/

function readToken() {
  try {
    return sessionStorage.getItem('geini.token') || new URLSearchParams(location.search).get('token') || ''
  } catch {
    // 隐私模式下 sessionStorage 可能不可读：非 loopback 无 token 时服务端本来也会拒绝。
    return ''
  }
}

export function createWorkspaceBoard({ root, api, getSessionId }) {
  const pane = root.querySelector('#panel-ws')
  const badge = root.querySelector('#ws-tab-badge')
  pane.setAttribute('data-no-i18n', '')
  pane.replaceChildren()

  const summary = elP('ws-summary')
  summary.setAttribute('aria-live', 'polite')
  const refreshBtn = document.createElement('button')
  refreshBtn.type = 'button'
  refreshBtn.className = 'icon-btn ws-refresh'
  refreshBtn.append(icon('restore'))
  const toolbar = document.createElement('div')
  toolbar.className = 'ws-toolbar'
  toolbar.append(summary, refreshBtn)
  const errorLine = document.createElement('p')
  errorLine.className = 'ws-error'
  errorLine.setAttribute('role', 'status')
  errorLine.hidden = true
  const permsBox = document.createElement('div')
  permsBox.className = 'ws-perms'
  permsBox.setAttribute('role', 'region')
  const listBox = document.createElement('div')
  listBox.className = 'ws-list'
  pane.append(toolbar, errorLine, permsBox, listBox)
  const els = { pane, summary, refreshBtn, errorLine, permsBox, listBox }

  let snap = null
  let active = false
  let source = null
  let sourceKey = ''
  let retryTimer = null
  let reqSeq = 0
  const ui = { continueKey: '', drafts: new Map(), openDetails: new Set() }
  const busy = new Set()

  const sessionId = () => String(getSessionId?.() ?? '')
  const editingInput = () => {
    const node = document.activeElement
    return Boolean(node && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') && pane.contains(node))
  }

  function applySnapshot(next, focusHint = null) {
    if (!next || !Array.isArray(next.workspaces)) return
    snap = next
    errorLine.hidden = true
    paintBadge(badge, snap)
    if (!active) return
    if (editingInput()) summary.textContent = summaryText(snap)
    else renderBoard(els, snap, ui, actions, focusHint)
  }

  async function onPerm(perm, answer) {
    const key = `perm:${perm.id}`
    if (busy.has(key)) return
    busy.add(key)
    try {
      await api('/api/permission', { method: 'POST', body: { id: perm.id, answer } })
      if (snap) snap = { ...snap, pendingPermissions: snap.pendingPermissions.filter(item => item.id !== perm.id) }
      showToast(t(answer === 'n' ? '已拒绝该后台操作' : '已放行，后台任务继续执行'))
    } catch (error) {
      // 另一个标签页可能已抢先作答：按已处理收尾，与聊天确认条同一口径。
      if (/no pending permission request/.test(error.message)) {
        if (snap) snap = { ...snap, pendingPermissions: snap.pendingPermissions.filter(item => item.id !== perm.id) }
        showToast(t('这条确认已经处理过了'))
      } else showToast(error.message)
    } finally {
      busy.delete(key)
      paintBadge(badge, snap)
      if (active) renderBoard(els, snap, ui, actions)
    }
  }

  async function onRunAction(action, runId, taskId = '', note = '', button = null) {
    const key = `run:${runId}:${action}:${taskId}`
    if (busy.has(key)) return
    busy.add(key)
    const focusHint = button ? captureFocusState(els, button) : null
    if (button) button.disabled = true
    try {
      const result = await api('/api/assistant/runs', { method: 'POST', body: { action, runId, taskId, note } })
      if (continueKeyMatches(runId, taskId, action)) {
        ui.drafts.delete(`${runId}:${taskId}`)
        ui.continueKey = ''
      }
      if (result.board) applySnapshot(result.board, focusHint)
      else if (active) renderBoard(els, snap, ui, actions, focusHint)
      if (action === 'merge') {
        const counts = result.mergeSummary ?? {}
        if (!counts.total) showToast(result.message || t('没有可合并的 worktree 分支'))
        else {
          const unmerged = (counts.refused ?? 0) + (counts.failed ?? 0)
          showToast(t('合并完成：成功 {merged}，冲突 {conflict}，未合并 {unmerged}，跳过 {skipped}', {
            merged: counts.merged ?? 0,
            conflict: counts.conflict ?? 0,
            unmerged,
            skipped: counts.skipped ?? 0,
          }))
        }
      } else {
        const toast = action === 'cancel' ? '已提交取消请求' : action === 'retry' ? '已在后台开始重试' : '已在后台开始续做'
        showToast(t(toast))
      }
    } catch (error) {
      showToast(error.message)
      if (button?.isConnected) button.disabled = false
    } finally {
      busy.delete(key)
    }
  }

  function continueKeyMatches(runId, taskId, action) {
    return action === 'continue' && ui.continueKey === `${runId}:${taskId}`
  }

  const actions = {
    onPerm,
    onRunAction,
    onCloseContinue(key) {
      ui.drafts.delete(key)
      ui.continueKey = ''
      renderBoard(els, snap, ui, actions)
    },
    onToggleContinue(key) {
      ui.continueKey = ui.continueKey === key ? '' : key
      renderBoard(els, snap, ui, actions)
      if (ui.continueKey) (listBox.querySelector('.ws-input') as any)?.focus()
    },
  }

  function connect() {
    const sid = sessionId()
    const query = new URLSearchParams()
    if (sid && SAFE_ID.test(sid)) query.set('sessionId', sid)
    const token = readToken()
    if (token) query.set('token', token)
    const key = query.toString()
    if (source && sourceKey === key && source.readyState !== EventSource.CLOSED) return
    const changed = Boolean(source) && sourceKey !== key
    source?.close()
    sourceKey = key
    source = new EventSource(`/api/assistant/runs/events${key ? `?${key}` : ''}`)
    const parse = event => {
      try { return JSON.parse(event.data) } catch { return null } // 忽略坏帧：下一帧快照会自愈。
    }
    source.addEventListener('board', event => applySnapshot(parse(event)))
    source.addEventListener('board_notice', event => {
      const notice = parse(event)
      if (!notice) return
      showToast(`${t('后台运行：{status}', { status: labelOf(RUN_KEYS, notice.status) })}${notice.title ? ` · ${notice.title}` : ''}`)
    })
    source.onerror = () => {
      if (source?.readyState === EventSource.CLOSED) {
        clearTimeout(retryTimer)
        retryTimer = setTimeout(connect, 4000)
      }
    }
    if (changed && active) refresh({ manual: false })
  }

  async function refresh({ manual = false }: any = {}) {
    const seq = ++reqSeq
    const restoreRefreshFocus = document.activeElement === refreshBtn
    refreshBtn.disabled = true
    refreshBtn.classList.add('is-busy')
    try {
      const sid = sessionId()
      const query = new URLSearchParams()
      if (sid && SAFE_ID.test(sid)) query.set('sessionId', sid)
      const payload = await api(`/api/assistant/runs${query.size ? `?${query}` : ''}`)
      if (seq === reqSeq) applySnapshot(payload.board)
    } catch (error) {
      if (!snap) {
        errorLine.textContent = t('看板读取失败：{error}', { error: error.message })
        errorLine.hidden = false
      } else if (manual) showToast(error.message)
    } finally {
      refreshBtn.disabled = false
      refreshBtn.classList.remove('is-busy')
      if (restoreRefreshFocus && document.activeElement === document.body) refreshBtn.focus({ preventScroll: true })
    }
  }

  refreshBtn.addEventListener('click', () => refresh({ manual: true }))
  pane.addEventListener('focusout', event => {
    if (event.relatedTarget && pane.contains(event.relatedTarget)) return
    setTimeout(() => {
      if (active && !editingInput()) renderBoard(els, snap, ui, actions)
    }, 60)
  })
  setInterval(() => { if (active) connect() }, 3000)
  refresh({ manual: false })
  connect()

  // 标签栏宽度不够时横向滚动，把当前选中的标签滚进可视区（只动标签栏 scrollLeft，不牵动页面滚动）。
  function revealActiveTab() {
    const tabs = root.querySelector('.panel-tabs')
    const selected = tabs?.querySelector('.panel-tab[aria-selected="true"]')
    if (!tabs || !selected) return
    const box = tabs.getBoundingClientRect()
    const item = selected.getBoundingClientRect()
    if (item.left < box.left) tabs.scrollLeft += item.left - box.left
    else if (item.right > box.right) tabs.scrollLeft += item.right - box.right
  }
  if (typeof ResizeObserver === 'function') {
    const tabs = root.querySelector('.panel-tabs')
    if (tabs) new ResizeObserver(() => revealActiveTab()).observe(tabs)
  }

  return {
    setActive(next) {
      active = Boolean(next)
      if (active) {
        renderBoard(els, snap, ui, actions)
        revealActiveTab()
        connect()
        if (!source || source.readyState !== EventSource.OPEN) refresh({ manual: false })
      }
    },
    repaint() {
      if (active) {
        renderBoard(els, snap, ui, actions)
        revealActiveTab()
      }
    },
    refresh: () => refresh({ manual: true }),
  }
}

function elP(className) {
  const node = document.createElement('p')
  node.className = className
  return node
}
