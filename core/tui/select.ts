// AI生成
export function createTuiSelection() {
  return { anchor: null, focus: null, dragging: false, dragged: false, viewportStart: null }
}

export function clearTuiSelection(selection) {
  if (!selection) return false
  const had = Boolean(selection.anchor || selection.focus)
  selection.anchor = null
  selection.focus = null
  selection.dragging = false
  selection.dragged = false
  selection.viewportStart = null
  return had
}

export function hasTuiSelection(selection) {
  return Boolean(selection?.anchor && selection?.focus)
}

export function startTuiSelection(selection, row, column, viewportStart = null) {
  selection.anchor = { row, column }
  selection.focus = { row, column }
  selection.dragging = true
  selection.dragged = false
  selection.viewportStart = viewportStart
}

export function extendTuiSelection(selection, row, column) {
  if (!selection?.dragging) return
  if (row !== selection.anchor.row || column !== selection.anchor.column) selection.dragged = true
  selection.focus = { row, column }
}

export function tuiSelectionBounds(selection) {
  if (!hasTuiSelection(selection)) return null
  const { anchor, focus } = selection
  const forward = anchor.row < focus.row || (anchor.row === focus.row && anchor.column <= focus.column)
  return forward ? { start: anchor, end: focus } : { start: focus, end: anchor }
}

export function tuiSelectionSpan(bounds, row) {
  if (!bounds || row < bounds.start.row || row > bounds.end.row) return null
  return {
    from: row === bounds.start.row ? bounds.start.column : 0,
    to: row === bounds.end.row ? bounds.end.column : Number.MAX_SAFE_INTEGER,
  }
}

export function tuiSelectionText(bounds, lines, slice, gutter = 0) {
  if (!bounds) return ''
  const picked = []
  for (let row = bounds.start.row; row <= bounds.end.row; row++) {
    const span = tuiSelectionSpan(bounds, row)
    const from = span.from === 0 && gutter > 0 ? gutter : span.from
    picked.push(slice(lines[row] ?? '', from, Math.max(from, span.to + 1)).trimEnd())
  }
  const joined = picked.join('\n')
  return joined.trim() ? joined.trimEnd() : ''
}

export function isTuiSelectionClick(selection, bounds) {
  if (!bounds || selection?.dragged) return false
  return bounds.start.row === bounds.end.row && bounds.start.column === bounds.end.column
}
