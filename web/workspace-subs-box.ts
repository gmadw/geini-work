// #workspace 弹窗里的「子目录」区块：新建模式暂存草稿，add-subdir 模式直接读写当前工作区。
// 只操作列表与按钮，不碰路径输入框；目录路径用 textContent 渲染，绝不拼 HTML。
import { t } from '/core/i18n.ts'
import { MAX_SUB_DIRS, pathKeyOf } from '/core/workspace-roots.ts'

export function sameDirPath(a, b) {
  if (!a || !b) return false
  const fold = /^[a-z]:/i.test(String(a)) || String(a).startsWith('\\\\') || String(a).startsWith('//')
  return pathKeyOf(a, fold) === pathKeyOf(b, fold)
}

export function baseNameOf(full) {
  const parts = String(full ?? '').split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] || String(full || '')
}

export function createSubsBox({ api, state, icon, onFeedback, onRender, fallbackFocus, onExternalSync }: any) {
  const root = document.getElementById('workspace-subs')
  const title = document.getElementById('workspace-subs-title')
  const count = document.getElementById('workspace-subs-count')
  const hint = document.getElementById('workspace-subs-hint')
  const list = document.getElementById('workspace-subs-list')

  let draft = []
  let draftTouched = false
  let mode = 'create'
  let busy = false

  const isLive = () => mode === 'add-subdir'
  const liveItems = () => (Array.isArray(state.subDirs) ? state.subDirs : [])
  const items = () => (isLive() ? liveItems() : draft)

  function resetDraft() {
    draft = []
    draftTouched = false
  }

  function draftPayload(primary) {
    return {
      include: draftTouched || draft.length > 0,
      subDirs: draft.filter(dir => !sameDirPath(dir, primary)),
    }
  }

  function render(nextMode = mode) {
    mode = nextMode
    root.hidden = mode === 'picker'
    list.setAttribute('aria-label', isLive() ? t('已添加的子目录') : t('已选子目录'))
    if (mode !== 'picker') {
      title.textContent = isLive() ? t('已添加的子目录') : t('子目录（可选）')
      hint.textContent = isLive()
        ? t('改动立即生效：子目录可读可改，产出仍默认落在主项目目录；不会移动或删除文件。')
        : t('子目录可读可改，但不是默认产出位置；暂存后切换主项目目录不会丢失。')
    }

    const current = items()
    count.textContent = String(current.length)
    count.setAttribute('aria-label', t('{count} 个子目录', { count: current.length }))
    list.replaceChildren()
    if (!current.length) {
      const empty = document.createElement('li')
      empty.className = 'ws-subs-empty'
      empty.textContent = isLive()
        ? t('还没有子目录。点目录行的 + 按钮，或点下方「添加当前目录」。')
        : t('尚未添加子目录：点上方目录右侧的 + 按钮添加，可一次选多个。')
      list.append(empty)
    } else {
      current.forEach((dir, index) => {
        const li = document.createElement('li')
        li.className = 'ws-sub-item'
        const text = document.createElement('div')
        text.className = 'ws-sub-text'
        const name = document.createElement('span')
        name.className = 'ws-sub-name'
        name.textContent = baseNameOf(dir)
        const full = document.createElement('span')
        full.className = 'ws-sub-path'
        full.textContent = dir
        full.title = dir
        text.append(name, full)

        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'btn quiet ws-remove'
        remove.textContent = t('移除')
        remove.title = t('移出子目录，不删除文件')
        remove.setAttribute('aria-label', t('移除子目录 {path}', { path: dir }))
        remove.addEventListener('click', () => removeAt(index, dir))
        li.append(icon('folder'), text, remove)
        list.append(li)
      })
    }
    onRender?.(current, busy)
  }

  function focusAfterRemove(index) {
    const buttons = [...list.querySelectorAll('.ws-remove')]
    const target = buttons[Math.min(index, buttons.length - 1)] || fallbackFocus?.()
    target?.focus({ preventScroll: true })
  }

  async function addDraft(target) {
    const resolved = await api(`/api/fs?path=${encodeURIComponent(target)}`)
    if (!resolved?.path) throw new Error(t('目录不存在'))
    return resolved.path
  }

  async function add(target, primaryForCompare) {
    if (busy || !target) return
    busy = true
    onRender?.(items(), busy)
    try {
      if (!isLive()) {
        const full = await addDraft(target)
        if (sameDirPath(full, primaryForCompare)) {
          onFeedback(t('该目录就是当前主项目目录，无需添加为子目录'), false)
          return
        }
        if (draft.some(dir => sameDirPath(dir, full))) {
          onFeedback(t('已在子目录列表中：{path}', { path: full }), false)
          return
        }
        if (draft.length >= MAX_SUB_DIRS) {
          onFeedback(t('最多添加 {max} 个子目录：请先移除不再需要的子目录', { max: MAX_SUB_DIRS }), true)
          return
        }
        draft.push(full)
        draftTouched = true
        render(mode)
        onFeedback(t('已加入子目录：{path}', { path: full }), false)
        return
      }
      const result = await api('/api/subdirs', { method: 'POST', body: { path: target } })
      state.subDirs = result.subDirs ?? state.subDirs ?? []
      onExternalSync?.()
      render(mode)
      onFeedback(t('已添加子目录，当前工作区共 {count} 个子目录', { count: liveItems().length }), false)
    } catch (error) {
      onFeedback(error.message, true)
    } finally {
      busy = false
      onRender?.(items(), busy)
    }
  }

  async function removeAt(index, dir) {
    if (busy) return
    if (!isLive()) {
      draft = draft.filter(item => !sameDirPath(item, dir))
      draftTouched = true
      render(mode)
      focusAfterRemove(index)
      onFeedback(t('已移出子目录：{path}', { path: dir }), false)
      return
    }
    busy = true
    onRender?.(items(), busy)
    try {
      const result = await api('/api/subdirs', { method: 'DELETE', body: { path: dir } })
      state.subDirs = result.subDirs ?? []
      onExternalSync?.()
      render(mode)
      focusAfterRemove(index)
      onFeedback(t('已移出子目录：{path}', { path: dir }), false)
    } catch (error) {
      onFeedback(error.message, true)
    } finally {
      busy = false
      onRender?.(items(), busy)
    }
  }

  return { render, resetDraft, draftPayload, add, items }
}
