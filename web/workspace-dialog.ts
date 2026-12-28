// #workspace 工作区目录对话框：create（主目录+暂存子目录）、picker（单目录选择）、add-subdir（创建后即时增删子目录）。
import { t } from '/core/i18n.ts'
import { pathKeyOf } from '/core/workspace-roots.ts'
import { createSubsBox, sameDirPath } from './workspace-subs-box.ts'

const $ = (id): any => document.getElementById(id)

export function createWorkspaceDialog({ api, state, icon, changeDirectory, onExternalSync }: any) {
  const els: any = {
    root: $('workspace'),
    title: $('workspace-title'),
    close: $('workspace-close'),
    primaryBar: $('workspace-primary-bar'),
    primaryLabel: $('workspace-primary-label'),
    primaryHint: $('workspace-primary-hint'),
    form: $('workspace-form'),
    input: $('workspace-input'),
    visit: $('workspace-visit'),
    up: $('workspace-up'),
    home: $('workspace-home'),
    here: $('workspace-here'),
    list: $('workspace-list'),
    note: $('workspace-note'),
    cancel: $('workspace-cancel'),
    go: $('workspace-go'),
  }

  let mode = 'create'
  let dirToken = 0
  let busy = false
  let returnFocus = null
  let rowButtons = []

  function setNote(text, isError = false) {
    els.note.classList.toggle('is-error', isError)
    els.note.textContent = text
  }

  const subsBox = createSubsBox({
    api,
    state,
    icon,
    onFeedback: setNote,
    onExternalSync,
    onRender: () => {
      updateRowButtons()
      syncGoState()
    },
    fallbackFocus: () => (mode === 'create' ? els.input : els.go),
  })

  const isOpen = () => !els.root.classList.contains('hidden')
  const browseTarget = () => els.input.value.trim() || state.workspaceDir || state.cwd || ''
  const primaryForCompare = () => (mode === 'create' ? browseTarget() : String(state.cwd || ''))

  function paintLabels() {
    els.close.setAttribute('aria-label', t('关闭'))
    els.close.title = t('关闭')
    els.visit.textContent = t('前往')
    els.up.textContent = t('上一级')
    els.home.textContent = t('用户目录')
    els.home.title = t('打开系统用户目录 (~)')
    els.here.textContent = t('当前会话目录')
    els.here.hidden = !state.cwd
    els.list.setAttribute('aria-label', t('子目录列表'))
    els.input.placeholder = t('输入路径，回车前往')
    els.root.classList.toggle('is-picker', mode === 'picker')
    els.root.classList.toggle('is-add-subdir', mode === 'add-subdir')
    els.root.classList.toggle('is-create', mode === 'create')
    els.primaryBar.hidden = mode === 'picker'

    if (mode === 'picker') {
      els.title.textContent = t('选择工作区目录')
      els.input.setAttribute('aria-label', t('目录路径'))
      els.cancel.textContent = t('取消')
      els.go.textContent = t('选择这个目录')
    } else if (mode === 'add-subdir') {
      els.title.textContent = t('添加子目录')
      els.primaryLabel.textContent = t('浏览目录')
      els.primaryHint.textContent = t('当前主项目目录：{path}（保持不变）', { path: state.cwd || '—' })
      els.primaryHint.title = String(state.cwd || '')
      els.input.setAttribute('aria-label', t('目录路径'))
      els.go.textContent = t('添加当前目录')
      els.cancel.textContent = t('完成')
    } else {
      els.title.textContent = t('新建工作区')
      els.primaryLabel.textContent = t('主项目目录')
      els.primaryHint.textContent = t('默认工作目录；相对路径与新产出优先落在这里')
      els.primaryHint.title = ''
      els.input.setAttribute('aria-label', t('主项目目录路径'))
      els.cancel.textContent = t('取消')
      els.go.textContent = t('在这里新建会话')
    }
    subsBox.render(mode)
  }

  function syncGoState() {
    let reason = ''
    if (mode === 'add-subdir' && !busy) {
      const candidate = browseTarget()
      const live = Array.isArray(state.subDirs) ? state.subDirs : []
      if (candidate && sameDirPath(candidate, state.cwd)) reason = t('这就是当前主项目目录，无需添加为子目录')
      else if (candidate && live.some(dir => sameDirPath(dir, candidate))) reason = t('该目录已在子目录中，无需重复添加')
    }
    els.go.setAttribute('aria-disabled', String(busy || Boolean(reason)))
    els.go.title = busy
      ? t('正在处理…')
      : reason || (mode === 'add-subdir' ? t('添加当前浏览的目录为子目录') : '')
  }

  function updateRowButtons() {
    const items = subsBox.items()
    const primary = primaryForCompare()
    for (const row of rowButtons) {
      const { button, path, name } = row
      if (!button.isConnected) continue
      const isPrimary = sameDirPath(path, primary) || (mode === 'create' && pathKeyOf(path, true) === pathKeyOf(primary, true))
      const added = !isPrimary && items.some(dir => sameDirPath(dir, path))
      button.classList.toggle('is-added', added)
      button.classList.toggle('is-primary', isPrimary)
      button.replaceChildren(icon(added ? 'check' : 'plus'))
      button.setAttribute('aria-label', isPrimary
        ? t('{name} 是当前主项目目录', { name })
        : added ? t('{name} 已添加为子目录', { name }) : t('把 {name} 添加为子目录', { name }))
      button.title = isPrimary ? t('当前主项目目录，无需重复添加') : added ? t('已添加为子目录') : t('添加为子目录（不进入该目录）')
      button.dataset.inactive = String(isPrimary || added)
    }
  }

  function renderList(data) {
    rowButtons = []
    els.list.replaceChildren()
    const entries = [...(data.dirs ?? [])]
    for (const root of data.roots ?? []) entries.push({ name: root, path: root, isRoot: true })
    if (!entries.length) {
      const empty = document.createElement('li')
      empty.className = 'workspace-empty'
      empty.textContent = t('这个目录下没有子目录，可直接选用当前目录')
      els.list.append(empty)
      return
    }
    for (const entry of entries) {
      const item = document.createElement('li')
      item.className = entry.isRoot ? 'ws-dir-li is-root' : 'ws-dir-li'
      const open = document.createElement('button')
      open.type = 'button'
      open.className = 'workspace-item'
      open.title = entry.path
      const name = document.createElement('span')
      name.className = 'workspace-item-name'
      name.textContent = entry.name
      open.append(icon('folder'), name)
      open.addEventListener('click', () => loadWorkspaceDir(entry.path))

      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'ws-row-add'
      add.addEventListener('click', () => {
        if (add.dataset.inactive === 'true') return
        if (mode === 'create') subsBox.add(entry.path, browseTarget())
        else if (mode === 'add-subdir') subsBox.add(entry.path, state.cwd)
      })
      item.append(open)
      if (!entry.isRoot) {
        rowButtons.push({ path: entry.path, name: entry.name, button: add })
        item.append(add)
      }
      els.list.append(item)
    }
    updateRowButtons()
  }

  async function loadWorkspaceDir(target) {
    const token = ++dirToken
    setNote(t('读取中…'))
    try {
      const data = await api(`/api/fs?path=${encodeURIComponent(target || state.cwd || '')}`)
      if (token !== dirToken) return
      state.workspaceDir = data.path
      state.workspaceParent = data.parent ?? ''
      els.input.value = data.path
      els.up.disabled = !data.parent
      renderList(data)
      if (!data.dirs?.length) {
        setNote(mode === 'add-subdir' ? t('这个目录下没有子目录，可直接添加当前目录') : t('没有子目录，可以就在这里新建会话'))
      } else {
        const parts = [t('子文件夹：{count}', { count: data.dirs.length })]
        if (data.truncated) parts.push(t('只显示前 200 个'))
        setNote(parts.join(' · '))
      }
    } catch (error) {
      if (token !== dirToken) return
      state.workspaceDir = ''
      rowButtons = []
      els.list.replaceChildren()
      setNote(error.message, true)
    }
  }

  function show(nextMode) {
    dirToken += 1
    busy = false
    mode = nextMode
    returnFocus = document.activeElement || null
    if (mode !== 'picker') state.workspacePicker = null
    if (mode === 'create') subsBox.resetDraft()
    els.root.classList.remove('hidden')
    paintLabels()
  }

  function openCreate() {
    show('create')
    loadWorkspaceDir(state.cwd || '').then(() => {
      if (isOpen() && mode === 'create') {
        els.input.focus()
        els.input.select()
      }
    })
  }

  function openSubDirs() {
    show('add-subdir')
    loadWorkspaceDir(state.cwd || '').then(() => {
      if (isOpen() && mode === 'add-subdir') {
        els.input.focus()
        els.input.select()
      }
    })
  }

  function openPicker(initial) {
    return new Promise(resolve => {
      show('picker')
      state.workspacePicker = resolve
      loadWorkspaceDir(initial || state.cwd || '')
      setTimeout(() => {
        if (isOpen() && mode === 'picker') {
          els.input.focus()
          els.input.select()
        }
      }, 0)
    })
  }

  function close(value = null) {
    if (!isOpen()) return
    const picker = state.workspacePicker
    dirToken += 1
    state.workspacePicker = null
    busy = false
    els.root.classList.add('hidden')
    els.root.classList.remove('is-picker', 'is-add-subdir', 'is-create')
    const target = returnFocus
    returnFocus = null
    if (picker) picker(value)
    if (target?.isConnected) target.focus({ preventScroll: true })
    else $('workspace-open')?.focus({ preventScroll: true })
  }

  async function choose() {
    if (busy) return
    if (els.go.getAttribute('aria-disabled') === 'true') {
      if (mode === 'add-subdir' && els.go.title) setNote(els.go.title)
      return
    }
    const target = browseTarget()
    if (!target) return
    if (mode === 'add-subdir') {
      await subsBox.add(target, state.cwd)
      return
    }
    busy = true
    syncGoState()
    try {
      if (mode === 'picker') {
        const data = await api(`/api/fs?path=${encodeURIComponent(target)}`)
        close(data.path)
        return
      }
      const sub = subsBox.draftPayload(target)
      const payload: any = { keep: false }
      if (sub.include) payload.subDirs = sub.subDirs
      await changeDirectory(target, payload)
      close(null)
    } catch (error) {
      setNote(error.message, true)
    } finally {
      busy = false
      syncGoState()
    }
  }

  els.close.addEventListener('click', () => close(null))
  els.cancel.addEventListener('click', () => close(null))
  els.go.addEventListener('click', choose)
  els.root.addEventListener('click', event => {
    if (event.target === els.root) close(null)
  })
  els.up.addEventListener('click', () => loadWorkspaceDir(state.workspaceParent || state.cwd))
  els.home.addEventListener('click', () => loadWorkspaceDir('~'))
  els.here.addEventListener('click', () => loadWorkspaceDir(state.cwd))
  els.form.addEventListener('submit', event => {
    event.preventDefault()
    loadWorkspaceDir(browseTarget())
  })
  els.input.addEventListener('input', () => {
    updateRowButtons()
    syncGoState()
  })
  els.root.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return
    const focusable: any[] = [...els.root.querySelectorAll('button, input, [href], [tabindex]:not([tabindex="-1"])')]
      .filter((node: any) => !node.disabled && node.getClientRects().length > 0)
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || !els.root.contains(active))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (active === last || !els.root.contains(active))) {
      event.preventDefault()
      first.focus()
    }
  })

  return { openCreate, openSubDirs, openPicker, close, loadWorkspaceDir, isOpen, paintLabels }
}
