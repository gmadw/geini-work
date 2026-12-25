// 时间菜单：模型面板的空闲时段与定时任务的运行时间共用这一张，按钮与表体都只有一份实现，
// 两处风格因此天然一致。表体是固定定位的浮层——它挂在会滚动的表单里，绝对定位会被裁掉。
// 时分两列都能滚到任意分钟：终端里建在 09:07 的任务要原样回显，不能被 15 分钟刻度改掉。
import { icon } from './view.ts'
import { placeMenu } from './menu-place.ts'

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/
const pad = value => String(value).padStart(2, '0')
const HOURS = Array.from({ length: 24 }, (_, hour) => pad(hour))
const MINUTES = Array.from({ length: 60 }, (_, minute) => pad(minute))

let uid = 0

export function normalizeClock(value, fallback = '00:00') {
  const text = String(value ?? '').trim()
  return CLOCK.test(text) ? text : fallback
}

// 在 HH:MM 上加减分钟，跨过零点就从 00:00 续上；给「再加一段」算默认起止用。
export function shiftClock(value, minutes) {
  const text = normalizeClock(value)
  const total = (Number(text.slice(0, 2)) * 60 + Number(text.slice(3)) + minutes) % (24 * 60)
  const wrapped = total < 0 ? total + 24 * 60 : total
  return `${pad(Math.floor(wrapped / 60))}:${pad(wrapped % 60)}`
}

export function createTimeField({ root, value = '00:00', label = '时间', onChange = () => {} }: any) {
  let current = normalizeClock(value)
  let opened = false
  let openedAt = 0

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'time-trigger'
  trigger.setAttribute('aria-haspopup', 'dialog')
  trigger.setAttribute('aria-expanded', 'false')

  const menuId = `time-menu-${++uid}`
  trigger.setAttribute('aria-controls', menuId)

  const display = document.createElement('span')
  display.className = 'time-trigger-val'
  trigger.append(display, icon('chevron', 'ico time-trigger-caret'))

  const menu = document.createElement('div')
  menu.id = menuId
  menu.className = 'time-menu hidden'
  menu.setAttribute('role', 'dialog')
  menu.setAttribute('aria-label', `${label}：选择时间`)

  const cols = document.createElement('div')
  cols.className = 'time-cols'

  function buildColumn(title, unit, values) {
    const column = document.createElement('div')
    column.className = 'time-col'
    const head = document.createElement('p')
    head.className = 'time-col-head'
    head.textContent = title
    const list = document.createElement('div')
    list.className = 'time-list'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', unit)
    const cells = values.map(text => {
      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'time-cell'
      cell.dataset.value = text
      cell.setAttribute('role', 'option')
      cell.setAttribute('aria-selected', 'false')
      cell.tabIndex = -1
      cell.textContent = text
      return cell
    })
    list.append(...cells)
    column.append(head, list)
    return { column, list, cells }
  }

  const hours = buildColumn('时', '小时', HOURS)
  const minutes = buildColumn('分', '分钟', MINUTES)
  cols.append(hours.column, minutes.column)
  menu.append(cols)
  root.append(trigger, menu)

  const parts = () => [current.slice(0, 2), current.slice(3)]

  function paint() {
    const [hour, minute] = parts()
    display.textContent = current
    trigger.setAttribute('aria-label', `${label}：${current}`)
    for (const [cells, picked] of [[hours.cells, hour], [minutes.cells, minute]]) {
      for (const cell of cells) {
        const selected = cell.dataset.value === picked
        cell.classList.toggle('is-selected', selected)
        cell.setAttribute('aria-selected', String(selected))
      }
    }
  }

  function setValue(next) {
    const text = normalizeClock(next, current)
    if (text === current) {
      paint()
      return
    }
    current = text
    paint()
    onChange(current)
  }

  // 只改时或只改分：另一段保持不动，换小时不会把已选的分钟抹掉。
  function setPart(unit, text) {
    const [hour, minute] = parts()
    setValue(`${unit === 'hour' ? text : hour}:${unit === 'minute' ? text : minute}`)
  }

  const selectedCell = column => column.cells.find(cell => cell.classList.contains('is-selected')) ?? column.cells[0]

  function reveal(column) {
    const cell = selectedCell(column)
    if (!cell) return
    const listRect = column.list.getBoundingClientRect()
    const cellRect = cell.getBoundingClientRect()
    // 让选中项落在列表中间：打开时不用先滚一段才看见现在几点。
    column.list.scrollTop += cellRect.top - listRect.top - column.list.clientHeight / 2 + cellRect.height / 2
  }

  function place() {
    // 两列一起缩，表头与内边距留在外面：28 的行高 + 1 的间距 = 29。
    placeMenu({ menu, trigger, lists: [hours.list, minutes.list] })
  }

  function close({ focus = false }: any = {}) {
    if (!opened) return
    opened = false
    menu.classList.add('hidden')
    trigger.setAttribute('aria-expanded', 'false')
    if (focus) trigger.focus()
  }

  function open() {
    if (opened) return
    opened = true
    // 刚展开的这一帧里，浏览器的自动滚动（把按钮/焦点格带进视野）也会发 scroll：
    // 那不是用户在滚表单，不能把它当成「滚一下就收起」。
    openedAt = Date.now()
    paint()
    menu.classList.remove('hidden')
    trigger.setAttribute('aria-expanded', 'true')
    place()
    reveal(hours)
    reveal(minutes)
    selectedCell(hours).focus()
  }

  function focusColumn(column) {
    reveal(column)
    selectedCell(column).focus()
  }

  function move(column, delta) {
    const cells = column.cells
    const index = cells.indexOf(document.activeElement)
    const next = cells[(index < 0 ? 0 : index + delta + cells.length) % cells.length]
    next.focus()
    setPart(column === hours ? 'hour' : 'minute', next.dataset.value)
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
    const cell = (event.target as any).closest('.time-cell')
    if (!cell) return
    const isHour = hours.cells.includes(cell)
    setPart(isHour ? 'hour' : 'minute', cell.dataset.value)
    // 选完小时接着选分钟：一次点选改不完一个时间，别让人再点开一次。
    if (isHour) focusColumn(minutes)
    else close({ focus: true })
  })

  menu.addEventListener('keydown', event => {
    const cell = (event.target as any).closest('.time-cell')
    const isHour = cell ? hours.cells.includes(cell) : false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(isHour ? hours : minutes, event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      focusColumn(isHour ? minutes : hours)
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

  // 点别处、滚表单、改窗口尺寸都收起：它是一次性选择，不跟着走。
  document.addEventListener('mousedown', onDocumentDown)
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('scroll', onWindowScroll, true)

  paint()

  return {
    get value() {
      return current
    },
    set value(next) {
      setValue(next)
    },
    setLabel(next) {
      label = next
      menu.setAttribute('aria-label', `${label}：选择时间`)
      paint()
    },
    open,
    close,
    setValue,
    focus(options) {
      trigger.focus(options)
    },
    // 段落被删掉时整块拆走：document / window 上的监听不能留在已脱离的节点上。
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