// 顶栏工作区栏：目录按钮（打开工作区）与右侧的 git 分支按钮（显示当前分支，点开新建并切换）。
// 两个按钮紧挨在 .thread-meta 里，样式复用 .thread-path；分支状态在本模块内维护，不往 app.ts 里堆细节。

export function createThreadBar({ api, showToast, addNote, addError, shortPath, getCwd, isUnassigned = () => false, pickWorkspace = () => {} }: any) {
  const pathButton = document.querySelector('#thread-path') as any
  const pathText = document.querySelector('#session-sub')
  const branchWrap = document.querySelector('#thread-branch-wrap') as any
  const branchButton = document.querySelector('#thread-branch') as any
  const branchName = document.querySelector('#thread-branch-name') as any
  const pop = document.querySelector('#branch-pop') as any
  const popClose = document.querySelector('#branch-pop-close')
  const popNote = document.querySelector('#branch-note')
  const form = document.querySelector('#branch-form') as any
  const input = document.querySelector('#branch-input') as any
  const errorLine = document.querySelector('#branch-error') as any
  const cancel = document.querySelector('#branch-cancel')
  const submit = document.querySelector('#branch-submit') as any

  let current: any = null
  let submitting = false

  function paintPath(text, { actionable = true }: any = {}) {
    pathText.textContent = text
    const unassigned = isUnassigned() === true
    const canOpen = actionable && (unassigned || Boolean(getCwd()))
    pathButton.disabled = !canOpen
    pathButton.title = !canOpen ? '' : unassigned ? '未指定项目 · 点击选择目录' : `在文件管理器中打开 ${getCwd()}`
  }

  pathButton.addEventListener('click', async () => {
    if (isUnassigned()) {
      pickWorkspace()
      return
    }
    if (!getCwd()) return
    pathButton.disabled = true
    try {
      const result = await api('/api/open-workspace', { method: 'POST' })
      showToast(`已打开 ${shortPath(result.path ?? getCwd())}`)
    } catch (error) {
      addError(`打开工作区失败：${error.message}`)
    } finally {
      pathButton.disabled = !(isUnassigned() || getCwd())
    }
  })

  function isOpen() {
    return !pop.hidden
  }

  function paintBranch(branch) {
    const label = String(branch?.label ?? '').trim()
    current = label ? branch : null
    branchWrap.classList.toggle('hidden', !label)
    if (!label) {
      close()
      return
    }
    branchName.textContent = label
    // 游离 HEAD 没有分支名，标题里点名 detached，免得把 HEAD@<sha> 当成真实分支去切。
    if (branch.detached) {
      branchButton.title = `HEAD 游离在 ${branch.head} · 点击新建分支`
      branchButton.setAttribute('aria-label', `HEAD 游离在 ${branch.head}，点击新建分支`)
    } else {
      branchButton.title = `当前分支 ${label} · 点击新建分支`
      branchButton.setAttribute('aria-label', `当前分支 ${label}，点击新建分支`)
    }
  }

  function place() {
    const rect = branchButton.getBoundingClientRect()
    const width = Math.min(300, window.innerWidth - 24)
    const left = Math.max(12, Math.min(rect.left - 6, window.innerWidth - width - 12))
    pop.style.width = `${width}px`
    pop.style.left = `${Math.round(left)}px`
    pop.style.top = `${Math.round(rect.bottom + 6)}px`
  }

  function open() {
    if (!current?.label || isOpen()) return
    input.value = ''
    errorLine.hidden = true
    errorLine.textContent = ''
    popNote.textContent = `从 ${current.label} 创建并切换`
    pop.hidden = false
    branchButton.setAttribute('aria-expanded', 'true')
    place()
    input.focus()
  }

  function close({ focus = false }: any = {}) {
    if (!isOpen()) return
    pop.hidden = true
    branchButton.setAttribute('aria-expanded', 'false')
    if (focus) branchButton.focus()
  }

  function showError(message) {
    errorLine.textContent = String(message ?? '')
    errorLine.hidden = !errorLine.textContent
  }

  async function onSubmit(event) {
    event?.preventDefault?.()
    if (submitting) return
    const name = input.value.trim()
    if (!name) {
      showError('请输入新分支名')
      input.focus()
      return
    }
    submitting = true
    submit.disabled = true
    try {
      const result = await api('/api/branch', { method: 'POST', body: { name } })
      paintBranch(result)
      close()
      showToast(`已创建并切换到分支 ${result.label}`)
      branchButton.focus()
    } catch (error) {
      showError(error.message)
      input.focus()
    } finally {
      submitting = false
      submit.disabled = false
    }
  }

  // 任务结束后重读分支：Agent 可能自己在任务里切了分支。失败不提示，下一次状态刷新会再读。
  async function refreshBranch() {
    try {
      const info = await api('/api/branch')
      if (info?.ok) paintBranch(info)
    } catch {
      // 读不到分支只是顶栏少一颗按钮；不影响当前会话。
    }
  }

  // 浏览器会话里的 /branch：裸参数看当前分支，带名字直接创建并切换。
  async function command(rawArg) {
    const wanted = String(rawArg ?? '').trim()
    if (!wanted) {
      addNote({
        title: 'Git 分支',
        lines: [{
          key: current?.label || '—',
          value: current?.label ? '输入 /branch <新分支名> 创建并切换' : '当前工作区不是 Git 仓库',
        }],
      })
      return
    }
    try {
      const result = await api('/api/branch', { method: 'POST', body: { name: wanted } })
      paintBranch(result)
      showToast(`已创建并切换到分支 ${result.label}`)
      addNote({ title: 'Git 分支', lines: [{ key: result.label, value: '已创建并切换' }] })
    } catch (error) {
      addError(error.message)
    }
  }

  branchButton.addEventListener('click', () => {
    if (isOpen()) close()
    else open()
  })
  popClose.addEventListener('click', () => close({ focus: true }))
  cancel.addEventListener('click', () => close({ focus: true }))
  form.addEventListener('submit', onSubmit)
  // 浮层与按钮同在一个容器里：Tab 焦点走出容器才收起；点浮层内部空白处（relatedTarget 为空）不算。
  branchWrap.addEventListener('focusout', (event: any) => {
    if (!event.relatedTarget || branchWrap.contains(event.relatedTarget)) return
    close()
  })
  // 点外面收起；Esc 收起并把焦点还给按钮。用捕获阶段先于页面其他浮层处理，避免一次 Esc 连关两层。
  document.addEventListener('mousedown', (event: any) => {
    if (isOpen() && !branchWrap.contains(event.target)) close()
  }, true)
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !isOpen()) return
    event.stopPropagation()
    close({ focus: true })
  }, true)
  window.addEventListener('resize', () => {
    if (isOpen()) place()
  })

  return { paintPath, paintBranch, refreshBranch, command, isOpen, place }
}