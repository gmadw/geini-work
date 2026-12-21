import {
  acceptSuggestion,
  closeSuggestions,
  completeSuggestion,
  moveSuggestion,
  refreshSuggestions,
} from './suggest.js'
import { sanitizeTuiText } from '../text/width.js'
import { tuiScrollbarLayout } from './frame.js'
import { tuiPopupHit, tuiTabHit } from './hit.js'
import { reduceTuiQuestionKey } from './question.js'
import { clearTuiSelection, extendTuiSelection, startTuiSelection } from './select.js'
import {
  PASTE_END,
  PASTE_START,
  bracketedPasteText,
  normalizePastedText,
  pastedDocumentText,
} from './paste.js'

export { tuiPopupHit, tuiTabHit } from './hit.js'

const SGR_MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/
const X10_MOUSE = /^\x1b\[M([\x20-\xff])([\x20-\xff])([\x20-\xff])$/
const MOUSE_WHEEL_UP = 64
const MOUSE_WHEEL_DOWN = 65
const MOUSE_DRAG = 32
const MOUSE_MODIFIERS = 0x1c

function setTuiScroll(state, layout, next) {
  const max = layout.geometry.maxScroll
  const value = Math.max(0, Math.min(max, Math.floor(next)))
  state.scroll = value
  state.bottom = value === max
}

function scrollTuiBy(state, delta) {
  const layout = tuiScrollbarLayout(state)
  setTuiScroll(state, layout, layout.start + delta)
}

function dragTuiScrollbar(state, layout, trackRow) {
  const { thumbSize, trackRows, maxScroll } = layout.geometry
  const span = trackRows - thumbSize
  const wanted = span > 0 ? ((trackRow - state.scrollDrag.grab) / span) * maxScroll : 0
  setTuiScroll(state, layout, Math.round(wanted))
}

function tuiTextCell(layout, column) {
  return Math.max(0, Math.min(layout.textWidth - 1, column - 1))
}

export function reduceTuiMouse(state, event) {
  const button = event.button & ~MOUSE_MODIFIERS
  const { column, row } = event
  const layout = tuiScrollbarLayout(state, event.now ?? 0)
  if (button === MOUSE_WHEEL_UP || button === MOUSE_WHEEL_DOWN) {
    const delta = button === MOUSE_WHEEL_UP ? -1 : 1
    // 弹窗盖在正文上：滚轮先交给弹窗移动选中项，行为和键盘上下键一致；
    // 弹窗之外仍是滚动正文（保持既有行为）。
    if (tuiPopupHit(layout, column, row) !== null) {
      if (state.picker) {
        const items = state.picker.items ?? []
        if (items.length) {
          state.picker.index = ((state.picker.index ?? 0) + delta + items.length) % items.length
        }
        return null
      }
      if (state.suggestOpen) {
        moveSuggestion(state, delta)
        return null
      }
    }
    setTuiScroll(state, layout, layout.start + (button === MOUSE_WHEEL_UP ? -3 : 3))
    return null
  }
  const bodyRow = row - 1 - layout.bodyTop
  const inBody = bodyRow >= 0 && bodyRow < layout.visibleRows
  const trackRowAt = source =>
    Math.max(0, Math.min(layout.geometry.trackRows - 1, source))

  if (state.selection.dragging) {
    if (button === MOUSE_DRAG && event.pressed) {
      const lastRow = layout.start + layout.visibleRows - 1
      const contentRow = Math.max(layout.start, Math.min(lastRow, layout.start + bodyRow))
      extendTuiSelection(state.selection, contentRow, tuiTextCell(layout, column))
      return null
    }
    if (!event.pressed) {
      state.selection.dragging = false
      return { type: 'copy-selection' }
    }
  }

  if (state.scrollDrag) {
    if (!event.pressed) {
      state.scrollDrag = null
      return null
    }
    if (button === MOUSE_DRAG) {
      dragTuiScrollbar(state, layout, trackRowAt(bodyRow))
      return null
    }
  }

  const tabIndex = tuiTabHit(layout, column, row)
  if (tabIndex !== null && button === 0 && event.pressed) {
    state.scrollDrag = null
    clearTuiSelection(state.selection)
    return { type: 'switch-tab', index: tabIndex }
  }

  const popupIndex = tuiPopupHit(layout, column, row)
  if (popupIndex !== null) {
    // 点中 picker 某一行就选中并确认，等价回车；点弹窗外面不改选中。
    if (state.picker && button === 0 && event.pressed) {
      const item = state.picker.items?.[popupIndex]
      if (item) {
        state.picker.index = popupIndex
        return { type: 'pick', value: item.value ?? null }
      }
    }
    return null
  }

  if (!inBody) return null

  if (layout.barEnabled && layout.geometry.visible && column >= layout.barStart) {
    clearTuiSelection(state.selection)
    const trackRow = trackRowAt(bodyRow)
    const { thumbStart, thumbSize, trackRows, maxScroll } = layout.geometry
    if (button === 0 && event.pressed) {
      state.scrollDrag = null
      if (trackRow >= thumbStart && trackRow < thumbStart + thumbSize) {
        state.scrollDrag = { grab: trackRow - thumbStart }
        return null
      }
      const span = trackRows - thumbSize
      const target = span > 0 ? Math.max(0, Math.min(span, trackRow - Math.floor(thumbSize / 2))) : 0
      setTuiScroll(state, layout, span > 0 ? Math.round((target / span) * maxScroll) : 0)
    }
    return null
  }

  if (button === 0 && event.pressed) {
    state.scrollDrag = null
    startTuiSelection(state.selection, layout.start + bodyRow, tuiTextCell(layout, column))
    return null
  }
  if (button === 0 && !event.pressed) clearTuiSelection(state.selection)
  return null
}

export function reduceTuiPickerKey(state, key) {
  const picker = state.picker
  const items = picker?.items ?? []
  if (!items.length) return { type: 'cancel-pick' }
  if (key === '\x1b[A') {
    picker.index = (picker.index - 1 + items.length) % items.length
    return null
  }
  if (key === '\x1b[B') {
    picker.index = (picker.index + 1) % items.length
    return null
  }
  if (key === '\r' || key === '\n') return { type: 'pick', value: items[picker.index]?.value ?? null }
  if (key === '\x1b' || key === '\x03' || key === '\x07') return { type: 'cancel-pick' }
  if (/^[1-9]$/.test(key)) {
    const index = Number(key) - 1
    if (index < items.length) return { type: 'pick', value: items[index].value }
  }
  return null
}

function insertTuiInput(state, raw) {
  const text = sanitizeTuiText(raw).replace(/[\r\n\t]/g, ' ')
  if (!text) return
  const chars = Array.from(state.input)
  chars.splice(state.cursor, 0, ...Array.from(text))
  let cursor = state.cursor + Array.from(text).length
  if (chars.length > 4096) {
    const dropped = chars.length - 4096
    chars.splice(0, dropped)
    cursor = Math.max(0, cursor - dropped)
  }
  state.input = chars.join('')
  state.cursor = Math.min(chars.length, cursor)
  if (state.readText) closeSuggestions(state)
  else refreshSuggestions(state)
}

export function reduceTuiKey(state, key, now = Date.now()) {
  const mouse = typeof key === 'string' ? key.match(SGR_MOUSE) : null
  if (mouse) {
    return reduceTuiMouse(state, {
      button: Number(mouse[1]),
      column: Number(mouse[2]),
      row: Number(mouse[3]),
      pressed: mouse[4] === 'M',
      now,
    })
  }
  const legacy = typeof key === 'string' ? key.match(X10_MOUSE) : null
  if (legacy) {
    const code = legacy[1].charCodeAt(0) - 32
    return reduceTuiMouse(state, {
      button: code === 3 ? 0 : code,
      column: legacy[2].charCodeAt(0) - 32,
      row: legacy[3].charCodeAt(0) - 32,
      pressed: code !== 3,
      now,
    })
  }
  const pasteRaw = typeof key === 'string' ? bracketedPasteText(key) : null
  // 直接传入的多行字符串（非括号粘贴的宿主或测试）同样走粘贴逻辑；单字符按键不受影响。
  const rawPaste = pasteRaw !== null || (typeof key === 'string' && key !== '\r' && key !== '\n' && /[\r\n]/.test(key) && key.length > 1)
  if (rawPaste) {
    const text = normalizePastedText(pasteRaw ?? key)
    // 密钥/选择器/确认态里不生成文档：压成单行按普通输入处理，选择器与提问面板维持原行为。
    if (state.picker || state.question) return null
    if (state.readText || state.permission) {
      insertTuiInput(state, text.replace(/\n/g, ' '))
      return null
    }
    const docText = pastedDocumentText(text)
    if (docText !== null) return { type: 'paste-document', text: docText }
    insertTuiInput(state, text)
    return null
  }
  // 分步输入（/model）：回车提交原值，Esc/Ctrl+G 取消。
  // 历史回溯必须挡掉，否则会把上一条命令带进密钥输入框。
  if (state.readText) {
    if (key === '\r' || key === '\n') return { type: 'submit-read', value: state.input }
    if (key === '\x1b' || key === '\x07') return { type: 'cancel-read' }
    if (key === '\x1b[A' || key === '\x1b[B') return null
  }
  if (state.picker) return reduceTuiPickerKey(state, key)
  // 提问面板占着输入区：面板上的按键一律归面板，普通的输入与提交逻辑不能再走。
  if (state.question) return reduceTuiQuestionKey(state, key)
  if (state.selection?.anchor) clearTuiSelection(state.selection)
  if (key === '\x07') return { type: 'toggle-select' }
  const submit = (value = state.input) => ({ type: 'submit', value })
  const chars = () => Array.from(state.input)
  if (key === '\x03') return { type: 'exit' }
  if (key === '\x04' && !state.input) return { type: 'exit' }
  if (key === '\r' || key === '\n') {
    const value = acceptSuggestion(state)
    return submit(value ?? undefined)
  }
  if (key === '\x7f' || key === '\b') {
    if (state.cursor > 0) {
      const list = chars()
      list.splice(state.cursor - 1, 1)
      state.input = list.join('')
      state.cursor--
      if (state.readText) closeSuggestions(state)
      else refreshSuggestions(state)
    } else if (state.pendingDocs?.length) {
      state.pendingDocs.pop()
      refreshSuggestions(state)
    }
    return null
  }
  if (key === '\x15') {
    const list = chars()
    state.input = list.slice(state.cursor).join('')
    state.cursor = 0
    if (state.readText) closeSuggestions(state)
    else refreshSuggestions(state)
    return null
  }
  if (key === '\x01') {
    state.cursor = 0
    return null
  }
  if (key === '\x05') {
    state.cursor = chars().length
    return null
  }
  if (key === '\x1b[D' || key === '\x1b[1;5D') {
    state.cursor = Math.max(0, state.cursor - 1)
    return null
  }
  if (key === '\x1b[C' || key === '\x1b[1;5C') {
    state.cursor = Math.min(chars().length, state.cursor + 1)
    return null
  }
  if (key === '\x1b[1;5A') {
    scrollTuiBy(state, -1)
    return null
  }
  if (key === '\x1b[1;5B') {
    scrollTuiBy(state, 1)
    return null
  }
  if (key === '\x1b[A') {
    if (moveSuggestion(state, -1)) return null
    if (state.historyIndex === state.history.length) state.draft = state.input
    state.historyIndex = Math.max(0, state.historyIndex - 1)
    state.input = state.history[state.historyIndex] ?? state.input
    state.cursor = chars().length
    refreshSuggestions(state)
    return null
  }
  if (key === '\x1b[B') {
    if (moveSuggestion(state, 1)) return null
    state.historyIndex = Math.min(state.history.length, state.historyIndex + 1)
    state.input = state.historyIndex === state.history.length ? state.draft : state.history[state.historyIndex]
    state.cursor = chars().length
    refreshSuggestions(state)
    return null
  }
  const page = Math.max(1, state.height - 3)
  if (key === '\x1b[5~') {
    state.bottom = false
    state.scroll = Math.max(0, state.scroll - page)
    return null
  }
  if (key === '\x1b[6~') {
    state.bottom = false
    state.scroll += page
    return null
  }
  if (key === '\x1b[H' || key === '\x1b[1~') {
    state.bottom = true
    state.scroll = 0
    return null
  }
  if (key === '\x1b[F' || key === '\x1b[4~') {
    state.bottom = false
    state.scroll = Number.MAX_SAFE_INTEGER
    return null
  }
  if (key === '\x1b') {
    closeSuggestions(state)
    return null
  }
  if (key === '\t') {
    completeSuggestion(state)
    return null
  }
  if (key.startsWith('\x1b')) return null
  insertTuiInput(state, key)
  return null
}

export function parseKeys(data) {
  const keys = []
  let i = 0
  while (i < data.length) {
    const rest = data.slice(i)
    // 括号粘贴整段只产出一个键：内部换行不能被拆成回车逐个提交。
    if (rest.startsWith(PASTE_START)) {
      const end = rest.indexOf(PASTE_END, PASTE_START.length)
      if (end < 0) break
      const stop = end + PASTE_END.length
      keys.push(rest.slice(0, stop))
      i += stop
      continue
    }
    const mouse = rest.match(/^\x1b\[<\d+;\d+;\d+[Mm]/)
    if (mouse) {
      keys.push(mouse[0])
      i += mouse[0].length
      continue
    }
    const legacy = rest.match(/^\x1b\[M[\x20-\xff]{0,3}/)
    if (legacy) {
      if (legacy[0].length < 6) break
      keys.push(legacy[0])
      i += 6
      continue
    }
    const match = rest.match(/^\x1b(?:\[[0-9;?]*[ -/]*[@-~]|O.)/)
    if (match) {
      keys.push(match[0])
      i += match[0].length
      continue
    }
    if (/^\x1b(?:\[<[0-9;]*|\[[0-9;?]*[ -/]*|O)?$/.test(rest)) break
    const char = String.fromCodePoint(data.codePointAt(i))
    i += char.length
    keys.push(char)
  }
  return { keys, pending: data.slice(i) }
}
