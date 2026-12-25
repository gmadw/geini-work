// 下拉菜单：和时分菜单同一颗按钮、同一张卡、同一套定位，只是表体换成一行一个选项。
// 定时任务的「触发方式 / 每月第几天 / 每周星期几 / 截止日期」都用它，
// 浏览器原生 select 的弹层改不了样式，所以整颗换成自绘的。
import { icon } from './view.ts'
import { placeMenu } from './menu-place.ts'

let uid = 0

export function createSelectField({ root, label = '选择', value = '', options = [], onChange = () => {} }: any) {
  const menuId = `pick-menu-${(uid += 1)}`
  let items = []
  let current = ''
  let opened = false
  let openedAt = 0

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'time-trigger pick-trigger'
  trigger.setAttribute('aria-haspopup', 'listbox')
  trigger.setAttribute('aria-expanded', 'false')
  trigger.setAttribute('aria-controls', menuId)
  const display = document.createElement('span')
  display.className = 'pick-trigger-val'
  const caret = icon('chevron', 'ico time-trigger-caret')
  trigger.append(display, caret)

  const menu = document.createElement('div')
  menu.className = 'time-menu pick-menu hidden'
  // listbox 挂在真正滚动的那层上：读屏软件才会把 31 个日期报成「可滚动的列表」，
  // 而不是一张 8 行高、里面还套着个列表的卡片。
  const list = document.createElement('div')
  list.id = menuId
  list.className = 'pick-list'
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', label)
  menu.append(list)
  root.append(trigger, menu)

  let cells = []

  function selectedIndex() {
    return Math.max(0, items.findIndex(item => item.value === current))
  }

  function paint() {
    const picked = items[selectedIndex()]
    display.textContent = picked ? picked.label : '—'
    trigger.setAttribute('aria-label', `${label}：${picked ? picked.label : '未选择'}`)
    for (const cell of cells) {
      const selected = cell.dataset.value === current
      cell.classList.toggle('is-selected', selected)
      cell.setAttribute('aria-selected', String(selected))
    }
  }

  function build() {
    cells = items.map(item => {
      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'pick-cell'
      cell.dataset.value = item.value
      cell.setAttribute('role', 'option')
      cell.setAttribute('aria-selected', 'false')
      cell.tabIndex = -1
      cell.textContent = item.label
      return cell
    })
    list.replaceChildren(...cells)
  }

  function reveal() {
    const cell = cells[selectedIndex()]
    if (!cell) return
    const listRect = list.getBoundingClientRect()
    const cellRect = cell.getBoundingClientRect()
    // 和时分菜单同一手法：打开时让选中项落在列表中间，不用先滚一段才看见现在选的是哪个。
    list.scrollTop += cellRect.top - listRect.top - list.clientHeight / 2 + cellRect.height / 2
  }

  function place() {
    // 一行 30 + 1 间距 = 31；浮层的表头没有，只有 6+6 的内边距和一像素边框。
    placeMenu({ menu, trigger, lists: [list], rowHeight: 31, chrome: 14, minRows: 3, maxRows: 8 })
  }

  function close({ focus = false }: any = {}) {
    if (!opened) return
    opened = false
    menu.classList.add('hidden')
    trigger.setAttribute('aria-expanded', 'false')
    if (focus) trigger.focus()
  }

  function open() {
    if (opened || !items.length) return
    opened = true
    openedAt = Date.now()
    paint()
    menu.classList.remove('hidden')
    trigger.setAttribute('aria-expanded', 'true')
    place()
    reveal()
    cells[selectedIndex()]?.focus()
  }

  function setValue(next, { silent = false }: any = {}) {
    const text = String(next ?? '')
    // 不在选项里的值不改：宁可不显示，也不把调度悄悄换成第一项。
    if (!items.some(item => item.value === text)) return
    if (text === current) {
      paint()
      return
    }
    current = text
    paint()
    if (!silent) onChange(current)
  }

  function setOptions(next = []) {
    items = next.map(item => ({ value: String(item.value), label: String(item.label ?? item.value) }))
    const keep = items.some(item => item.value === current) ? current : items[0]?.value ?? ''
    current = keep
    build()
    paint()
  }

  function move(delta) {
    const index = cells.indexOf(document.activeElement)
    const next = cells[(index < 0 ? selectedIndex() : index + delta + cells.length) % cells.length]
    if (!next) return
    setValue(next.dataset.value)
    next.focus()
  }

  function onDocumentDown(event) {
    if (!opened) return
    if (menu.contains(event.target) || trigger.contains(event.target)) return
    close()
  }

  function onWindowResize() {
    if (opened) place()
  }

  function onWindowScroll(event) {
    if (!opened || Date.now() - openedAt < 120) return
    if (menu.contains(event.target)) return
    close()
  }

  trigger.addEventListener('click', () => (opened ? close({ focus: true }) : open()))
  trigger.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    open()
  })

  menu.addEventListener('click', event => {
    const cell = (event.target as any).closest('.pick-cell')
    if (!cell) return
    setValue(cell.dataset.value)
    close({ focus: true })
  })

  menu.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const cell = event.key === 'Home' ? cells[0] : cells[cells.length - 1]
      if (cell) {
        setValue(cell.dataset.value)
        cell.focus()
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close({ focus: true })
      return
    }
    if (event.key === 'Tab') close()
  })

  document.addEventListener('mousedown', onDocumentDown)
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('scroll', onWindowScroll, true)

  setOptions(options)
  if (value !== undefined && value !== null && value !== '') setValue(value, { silent: true })

  return {
    get value() {
      return current
    },
    set value(next) {
      setValue(next)
    },
    setOptions,
    setLabel(next) {
      label = next
      list.setAttribute('aria-label', label)
      paint()
    },
    open,
    close,
    focus(options) {
      trigger.focus(options)
    },
    destroy() {
      close()
      document.removeEventListener('mousedown', onDocumentDown)
      window.removeEventListener('resize', onWindowResize)
      window.removeEventListener('scroll', onWindowScroll, true)
      trigger.remove()
      menu.remove()
    },
  }
}