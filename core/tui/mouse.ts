// AI生成
// TUI 鼠标事件 reducer：滚轮滚动、弹窗滚轮、拖选、滚动条拖拽与标签点击；和键盘逻辑分开维护。
import { tuiScrollbarLayout } from './frame.ts'
import { tuiPopupHit, tuiTabHit } from './hit.ts'
import { moveSuggestion } from './suggest.ts'
import { clearTuiSelection, extendTuiSelection, startTuiSelection } from './select.ts'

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

export function scrollTuiBy(state, delta) {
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
    startTuiSelection(state.selection, layout.start + bodyRow, tuiTextCell(layout, column), layout.start)
    return null
  }
  if (button === 0 && !event.pressed) clearTuiSelection(state.selection)
  return null
}
