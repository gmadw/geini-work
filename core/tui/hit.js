// 鼠标命中测试：坐标一律是终端坐标（1-based，从左上角算）。
// 布局数据来自 tuiScrollbarLayout，因此命中区域和实际画出来的帧永远同源；
// 纯函数、无 IO，可直接在测试里验证，不需要真的开终端。

// picker / 建议列表弹窗：只命中正文文本列，滚轮列和右侧留白不抢事件。
// 返回候选列表里的绝对下标（含 popupStart 偏移），没有命中返回 null。
export function tuiPopupHit(layout, column, row) {
  const popup = layout?.popup ?? []
  if (!popup.length) return null
  if (column < 1 || column > layout.textWidth) return null
  const top = layout.bodyTop + layout.visibleRows + 1
  const offset = row - top
  if (offset < 0 || offset >= popup.length) return null
  return layout.popupStart + offset
}

// 标签栏只占标签栏那一行；单个标签或终端太矮时 layout.tabRows 为 0，
// 这时永远不命中，避免把正文点击误判成切标签。
export function tuiTabHit(layout, column, row) {
  if (!layout?.tabRows || row !== layout.tabRow) return null
  const at = column - 1
  for (const span of layout.tabSpans ?? []) {
    if (at >= span.start && at < span.end) return span.index
  }
  return null
}
