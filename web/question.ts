// 提问卡片：一次一题、2–4 个选项、恰好一个推荐项，宿主固定追加「其他（自己输入）」。
// 卡片与权限确认条同位置，但样式与交互完全独立：琥珀色是权限确认的专属色，这里只用纸面与松绿。
// 文案全部来自模型，所以只走 createElement + textContent，绝不当 HTML 插入。

const DEFAULT_TITLE = '需要你决定'
const OTHER_LABEL = '其他（自己输入）'

function el(tag, className?, text?) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function key(text) {
  return el('kbd', '', text)
}

function isEditable(node) {
  if (!(node instanceof HTMLElement)) return false
  return node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.isContentEditable
}

// submit(body) 由 app.js 提供：它统一带 token 头并 POST /api/question，卡片不自己发请求。
// onError(message) 用来把提交失败说到对话里；卡片本身不弹提示，避免两种报错并存。
export function createQuestionCard({ root, submit, onError = () => {} }: any) {
  let current = null
  let rows = []
  let active = 0
  let typing = false
  let sending = false
  let restoreFocus = null
  let input = null
  let box = null

  function build({ question, header, options }) {
    const list = Array.isArray(options) ? options : []
    const title = el('p', 'question-title', String(header ?? '').trim() || DEFAULT_TITLE)
    title.id = 'question-title'
    const text = el('p', 'question-text', String(question ?? ''))

    const group = el('div', 'question-options')
    group.setAttribute('role', 'radiogroup')
    group.setAttribute('aria-labelledby', 'question-title')

    rows = list.map(option => {
      const row = el('button', 'question-option')
      row.type = 'button'
      row.setAttribute('role', 'radio')
      row.dataset.index = String(option.index)
      if (option.recommended === true) row.classList.add('is-recommended')
      row.append(el('span', 'question-chip', String(option.index)))
      const main = el('span', 'question-main')
      main.append(el('span', 'question-label', String(option.label ?? '')))
      if (option.description) main.append(el('span', 'question-desc', String(option.description)))
      row.append(main)
      if (option.recommended === true) row.append(el('span', 'question-badge', '推荐'))
      return { node: row, index: Number(option.index), other: false }
    })

    const other = el('button', 'question-option question-option-other')
    other.type = 'button'
    other.setAttribute('role', 'radio')
    other.append(el('span', 'question-chip', '…'))
    const otherMain = el('span', 'question-main')
    otherMain.append(el('span', 'question-label', OTHER_LABEL))
    other.append(otherMain)
    rows.push({ node: other, index: 0, other: true })

    box = el('div', 'question-other hidden')
    input = el('input', 'question-input')
    input.type = 'text'
    input.autocomplete = 'off'
    input.setAttribute('aria-label', '自定义答案')
    input.placeholder = '写下你的答案…'
    const confirm = el('button', 'btn solid question-confirm', '确认')
    confirm.type = 'button'
    box.append(input, confirm)

    const foot = el('div', 'question-foot')
    const hint = el('span', 'question-hint')
    hint.append(key('1'), '–', key(String(Math.max(list.length, 1))), ' 选择 · ', key('↑'), key('↓'), ' 移动 · ', key('Enter'), ' 确认 · ', key('Esc'), ' 取消')
    const cancel = el('button', 'btn quiet question-cancel', '取消')
    cancel.type = 'button'
    foot.append(hint, cancel)

    // 监听只挂在本次渲染出来的节点上：hide() 时节点整体丢弃，监听随之失效，不留悬挂引用。
    rows.forEach((row, position) => {
      row.node.addEventListener('click', () => activate(position))
    })
    confirm.addEventListener('click', () => confirmOther())
    cancel.addEventListener('click', () => send({ kind: 'cancel' }))
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault()
        confirmOther()
      }
    })
    input.addEventListener('input', () => input.removeAttribute('aria-invalid'))

    root.replaceChildren(title, text, group, box, foot)
    group.append(...rows.map(row => row.node))
  }

  // aria-checked 与 tabindex 一起走：屏幕阅读器读到的选中项、键盘焦点、视觉高亮必须是同一个。
  function paint() {
    rows.forEach((row, position) => {
      const selected = position === active
      row.node.setAttribute('aria-checked', selected ? 'true' : 'false')
      row.node.tabIndex = selected ? 0 : -1
      row.node.classList.toggle('is-active', selected)
    })
  }

  function focusRow() {
    rows[active]?.node.focus()
  }

  function move(step) {
    if (rows.length === 0) return
    active = (active + step + rows.length) % rows.length
    paint()
    focusRow()
  }

  function activate(position) {
    const row = rows[position]
    if (!row) return
    active = position
    paint()
    if (row.other) expandOther()
    else send({ kind: 'option', index: row.index })
  }

  function expandOther() {
    // 已经展开时再点一次「其他」只把焦点放回输入框：写了一半的答案不能被第二次点击清掉。
    if (typing) {
      input.focus()
      return
    }
    typing = true
    box.classList.remove('hidden')
    root.classList.add('is-typing')
    input.removeAttribute('aria-invalid')
    input.value = ''
    input.focus()
  }

  // 输入态按 Esc 回到选项列表而不是直接取消：写了一半的答案不该因为一次误触就整题丢掉。
  function collapseOther() {
    typing = false
    box.classList.add('hidden')
    root.classList.remove('is-typing')
    focusRow()
  }

  function confirmOther() {
    const text = input.value.trim()
    if (!text) {
      input.setAttribute('aria-invalid', 'true')
      input.focus()
      return
    }
    send({ kind: 'other', text })
  }

  async function send(body) {
    // 一次只发一个答案：连点两下选项时第二次会被服务端判成 404，卡片却已经收起来了。
    if (!current || sending) return
    sending = true
    const id = current.id
    try {
      await submit({ id, ...body })
      if (current?.id === id) hide()
    } catch (error) {
      onError(`提交回答失败：${error.message}`)
    } finally {
      sending = false
    }
  }

  function onKeyDown(event) {
    if (!current || event.isComposing) return
    const target = event.target
    const inside = root.contains(target)
    // 卡片外的输入框（输入坞、搜索框）里的按键不抢：用户在那里打字时卡片不该吃掉数字键。
    if (!inside && isEditable(target)) return
    if (event.ctrlKey || event.metaKey || event.altKey) return

    if (typing) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        collapseOther()
      }
      return
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Enter') {
      // 焦点在按钮上时浏览器自己会派发 click，交给它，避免一次按键提交两遍。
      if (inside && target instanceof HTMLButtonElement) return
      event.preventDefault()
      activate(active)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      send({ kind: 'cancel' })
      return
    }
    if (/^[1-9]$/.test(event.key)) {
      const position = rows.findIndex(row => row.index === Number(event.key))
      if (position === -1) return
      event.preventDefault()
      activate(position)
    }
  }

  function show(payload) {
    const id = String(payload?.id ?? '')
    // SSE 重连会重放同一帧：同一题已经在等回答就保持现状，别把用户写了一半的答案清掉。
    if (current?.id === id) return
    if (current) hide()
    restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    current = { id }
    build(payload ?? {})
    const recommended = (payload?.options ?? []).findIndex(option => option.index === payload?.recommendedIndex)
    active = recommended > 0 ? recommended : 0
    paint()
    root.classList.remove('hidden')
    document.addEventListener('keydown', onKeyDown, true)
    focusRow()
  }

  function hide() {
    if (!current) return
    current = null
    typing = false
    rows = []
    active = 0
    input = null
    box = null
    document.removeEventListener('keydown', onKeyDown, true)
    root.classList.remove('is-typing')
    root.classList.add('hidden')
    root.replaceChildren()
    // 焦点归位：卡片收起后键盘用户要回到原来按着的地方，而不是掉到 body 上。
    const target = restoreFocus
    restoreFocus = null
    if (target && document.contains(target)) target.focus()
  }

  // 只收起指定 id 的卡片：别的条目结束时不能误关正在等答案的这一题。
  function hideIf(id) {
    if (current && current.id === String(id ?? '')) hide()
  }

  return { show, hide, hideIf, isOpen: () => current !== null }
}
