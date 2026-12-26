// 顶栏与首屏的子目录入口：按钮计数、#dirs-pop 快速管理浮层（增删即时生效）与首屏管理入口。
// 容器带 data-no-i18n，文案统一走 t() 绘制并在语言切换时重绘；动态重绘后妥善安置焦点。
import { t } from '/core/i18n.ts'
import { baseNameOf } from './workspace-subs-box.ts'

const $ = (id): any => document.getElementById(id)

export function createWorkspaceDirs({ api, state, icon, showToast, onOpenManager, onChanged }: any) {
  const wrap = $('thread-dirs-wrap')
  const toggle = $('thread-dirs')
  const label = $('thread-dirs-label')
  const pop = $('dirs-pop')
  const popClose = $('dirs-pop-close')
  const primaryLabel = $('dirs-primary-label')
  const primaryPath = $('dirs-primary-path')
  const subLabel = $('dirs-sub-label')
  const subCount = $('dirs-sub-count')
  const list = $('dirs-pop-list')
  const note = $('dirs-pop-note')
  const errorLine = $('dirs-pop-error')
  const addBtn = $('dirs-pop-add')
  const introSubs = $('intro-subs')

  let busy = false
  const subs = () => (Array.isArray(state.subDirs) ? state.subDirs : [])
  const isOpen = () => Boolean(pop && !pop.hidden)

  function showError(message) {
    errorLine.textContent = String(message ?? '')
    errorLine.hidden = !errorLine.textContent
  }

  function place() {
    if (!isOpen()) return
    const rect = toggle.getBoundingClientRect()
    const width = Math.min(340, window.innerWidth - 24)
    const left = Math.max(12, Math.min(rect.left - 6, window.innerWidth - width - 12))
    pop.style.width = `${width}px`
    pop.style.left = `${left}px`
    pop.style.top = `${Math.round(rect.bottom + 6)}px`
  }

  function renderPopover() {
    if (!pop) return
    $('dirs-pop-title').textContent = t('主目录与子目录')
    popClose.setAttribute('aria-label', t('关闭'))
    popClose.title = t('关闭')
    primaryLabel.textContent = t('主项目目录')
    primaryPath.textContent = state.cwd || '—'
    primaryPath.title = String(state.cwd || '')
    subLabel.textContent = t('子目录')
    const items = subs()
    subCount.textContent = t('{count} 个', { count: items.length })
    list.setAttribute('aria-label', t('已添加的子目录'))
    addBtn.textContent = t('添加子目录')
    note.textContent = t('子目录可读可改，但不是默认产出位置；移除子目录不会删除任何文件。')

    list.replaceChildren()
    if (!items.length) {
      const empty = document.createElement('li')
      empty.className = 'dirs-empty'
      empty.textContent = t('还没有子目录。添加后，agent 可在这些目录读写。')
      list.append(empty)
      return
    }
    items.forEach((dir, index) => {
      const li = document.createElement('li')
      li.className = 'dirs-pop-item'
      const text = document.createElement('div')
      text.className = 'dirs-item-text'
      const name = document.createElement('span')
      name.className = 'dirs-item-name'
      name.textContent = baseNameOf(dir)
      const full = document.createElement('span')
      full.className = 'dirs-item-path'
      full.textContent = dir
      full.title = dir
      text.append(name, full)

      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'btn quiet dirs-remove'
      remove.textContent = t('移除')
      remove.title = t('移出子目录，不删除文件')
      remove.setAttribute('aria-label', t('移除子目录 {path}', { path: dir }))
      remove.dataset.index = String(index)
      remove.addEventListener('click', () => removeOne(index, dir))
      li.append(text, remove)
      list.append(li)
    })
  }

  function paint() {
    const items = subs()
    const count = items.length
    const hasCwd = Boolean(state.cwd)
    if (toggle) {
      toggle.disabled = !hasCwd
      label.textContent = count ? t('子目录 {count}', { count }) : t('子目录')
      toggle.title = count
        ? t('管理子目录：当前 {count} 个子目录，点击添加或移除', { count })
        : t('管理子目录：为当前工作区添加子目录')
      toggle.setAttribute('aria-label', toggle.title)
      toggle.setAttribute('aria-expanded', String(isOpen()))
    }
    if (introSubs) {
      introSubs.hidden = !hasCwd
      introSubs.textContent = count
        ? t('{count} 个子目录 · 管理', { count })
        : t('添加子目录')
      introSubs.title = t('查看、添加或移除当前工作区的子目录')
    }
    if (isOpen()) renderPopover()
  }

  function open() {
    if (!state.cwd || isOpen()) return
    showError('')
    renderPopover()
    pop.hidden = false
    toggle.setAttribute('aria-expanded', 'true')
    place()
  }

  function close({ focus = false }: any = {}) {
    if (!isOpen()) return false
    pop.hidden = true
    toggle.setAttribute('aria-expanded', 'false')
    showError('')
    if (focus) toggle.focus({ preventScroll: true })
    return true
  }

  async function removeOne(index, dir) {
    if (busy) return
    busy = true
    showError('')
    try {
      const result = await api('/api/subdirs', { method: 'DELETE', body: { path: dir } })
      state.subDirs = result.subDirs ?? []
      onChanged?.()
      renderPopover()
      if (isOpen()) {
        const buttons: any[] = [...list.querySelectorAll('.dirs-remove')]
        const next = buttons[Math.min(index, buttons.length - 1)] || addBtn
        next?.focus({ preventScroll: true })
      }
      showToast?.(t('已移出子目录，文件保持不变'))
    } catch (error) {
      showError(error.message)
    } finally {
      busy = false
    }
  }

  toggle.addEventListener('click', () => {
    if (isOpen()) close({ focus: true })
    else open()
  })
  popClose.addEventListener('click', () => close({ focus: true }))
  addBtn.addEventListener('click', () => {
    close()
    onOpenManager()
  })
  introSubs.addEventListener('click', () => {
    close()
    onOpenManager()
  })

  // 与顶栏分支浮层同一套关闭规则：Esc 捕获阶段只关本浮层；Tab 焦点离开容器即收起；窗口缩放重算位置。
  wrap.addEventListener('focusout', event => {
    if (!event.relatedTarget || wrap.contains(event.relatedTarget)) return
    close()
  })
  document.addEventListener('mousedown', event => {
    if (isOpen() && !wrap.contains(event.target)) close()
  }, true)
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !isOpen()) return
    event.stopPropagation()
    event.preventDefault()
    close({ focus: true })
  }, true)
  window.addEventListener('resize', place)

  return { paint, open, close, isOpen }
}
