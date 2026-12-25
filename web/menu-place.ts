// 浮层定位只写一份：时间菜单与下拉菜单都贴着按钮展开，下面放不下就翻到上面，
// 列表高度按还能放下的空间取整到整行，半行残在边缘既难看清也难点。

export function placeMenu({
  menu,
  trigger,
  lists = [],
  rowHeight = 29,
  chrome = 34,
  minRows = 4,
  maxRows = 7,
  gap = 6,
  margin = 12,
}) {
  const rect = trigger.getBoundingClientRect()
  const width = Math.max(176, Math.min(rect.width, window.innerWidth - margin * 2))
  menu.style.width = `${width}px`
  menu.style.left = `${Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin)}px`

  const below = window.innerHeight - rect.bottom - gap - margin
  const above = rect.top - gap - margin
  const down = below >= rowHeight * maxRows + chrome || below >= above
  const room = down ? below : above
  const rows = Math.max(minRows, Math.min(maxRows, Math.floor((room - chrome + 1) / rowHeight)))
  const listMax = rows * rowHeight - 1
  for (const list of lists) list.style.maxHeight = `${listMax}px`

  menu.style.top = down
    ? `${rect.bottom + gap}px`
    : `${Math.max(margin, rect.top - gap - menu.offsetHeight)}px`
}