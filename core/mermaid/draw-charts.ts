// 饼图与象限图：终端用条形/网格，浏览器用扇形/散点；数据模型与配色一致。

import { seriesColor } from './palette.ts'

function percent(value, total) {
  return total ? (value / total) * 100 : 0
}

export function drawPie(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const slices = (model.slices ?? []).filter(item => Number.isFinite(item.value))
  if (!slices.length) return null
  const total = slices.reduce((sum, item) => sum + Math.max(0, item.value), 0) || 1
  const limit = opts.maxWidth ?? 80

  if (canvas.kind === 'ascii') {
    const labelWidth = Math.max(1, ...slices.map(item => canvas.textWidth(item.label)))
    const labelLimit = Math.max(6, Math.min(labelWidth, Math.floor(limit / 2)))
    const barLimit = Math.max(6, Math.min(26, limit - labelLimit - 12))
    let y = 0
    slices.forEach((slice, index) => {
      const share = percent(slice.value, total)
      const filled = Math.max(1, Math.round((share / 100) * barLimit))
      canvas.text(labelLimit, y, slice.label, { align: 'right', maxWidth: labelLimit, color: canvas.palette?.ink2 })
      canvas.text(labelLimit + 2, y, '█'.repeat(filled))
      canvas.text(labelLimit + 3 + filled, y, `${share.toFixed(1)}%`, { color: canvas.palette?.ink2 })
      y += 1
      if (index === slices.length - 1) canvas.text(0, y, `Σ ${total}`, { color: canvas.palette?.ink2 })
    })
    return
  }

  const radius = 92
  const cx = radius + m.padX
  const cy = radius + m.padY
  let angle = -Math.PI / 2
  slices.forEach((slice, index) => {
    const sweep = (Math.max(0, slice.value) / total) * Math.PI * 2
    canvas.wedge(cx, cy, radius, angle, angle + sweep, { fill: seriesColor(canvas.palette, index) })
    angle += sweep
  })
  let y = m.padY
  const legendX = cx + radius + m.padX * 2
  slices.forEach((slice, index) => {
    canvas.rect(legendX, y + 1, 10, 10, { fill: seriesColor(canvas.palette, index), stroke: 'none', radius: 2 })
    canvas.text(legendX + 18, y + 6, `${slice.label} ${percent(slice.value, total).toFixed(1)}%`, { color: canvas.palette.ink2 })
    y += m.lineH + 2
  })
}

function quadrantOf(point) {
  const right = point.x >= 0.5
  const top = point.y >= 0.5
  if (top && right) return 0
  if (top) return 1
  if (!right && !top) return 2
  return 3
}

export function drawQuadrant(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const points = model.points ?? []
  if (!points.length) return null

  if (canvas.kind === 'ascii') {
    const cellWidth = Math.max(12, Math.floor((limit - 3) / 2))
    const buckets = [[], [], [], []]
    points.forEach(point => buckets[quadrantOf(point)].push(point))
    const cellHeight = Math.max(3, ...buckets.map(list => list.length + 1))
    const corners = ['┌', '┐', '└', '┘']
    const labels = model.quadrants
    for (let cell = 0; cell < 4; cell++) {
      const column = cell === 0 || cell === 3 ? 1 : 0
      const row = cell < 2 ? 0 : 1
      const x = column * (cellWidth + 1)
      const y = row * (cellHeight + 1)
      canvas.rect(x, y, cellWidth, cellHeight, { corners })
      const title = labels[cell] || `Q${cell + 1}`
      canvas.text(x + m.padX, y, ` ${title} `, { maxWidth: cellWidth - 2, color: canvas.palette?.ink2 })
      buckets[cell].forEach((point, index) => {
        canvas.text(x + m.padX, y + 1 + index, `• ${point.label}`, { maxWidth: cellWidth - m.padX })
      })
    }
    const bottom = 2 * (cellHeight + 1)
    canvas.text(cellWidth / 2, bottom, model.axes.xLeft, { align: 'center', maxWidth: cellWidth, color: canvas.palette?.ink2 })
    canvas.text(cellWidth + 1 + cellWidth / 2, bottom, model.axes.xRight, { align: 'center', maxWidth: cellWidth, color: canvas.palette?.ink2 })
    canvas.text(0, bottom + 1, `纵轴：${model.axes.yBottom} → ${model.axes.yTop}`, { maxWidth: limit, color: canvas.palette?.ink2 })
    return
  }

  const width = 380
  const height = 280
  const left = m.padX * 3
  const top = m.padY * 2
  canvas.rect(left, top, width, height, { fill: canvas.palette.paper, stroke: canvas.palette.lineStrong, radius: 8 })
  canvas.line(left + width / 2, top, left + width / 2, top + height, { dash: true, color: canvas.palette.line })
  canvas.line(left, top + height / 2, left + width, top + height / 2, { dash: true, color: canvas.palette.line })
  const labelAt = (x, y, text, anchor) => canvas.text(x, y, text, { align: anchor, maxWidth: 150, color: canvas.palette.ink2 })
  labelAt(left + 6, top + 12, model.quadrants[1], 'left')
  labelAt(left + width - 6, top + 12, model.quadrants[0], 'right')
  labelAt(left + 6, top + height - 12, model.quadrants[2], 'left')
  labelAt(left + width - 6, top + height - 12, model.quadrants[3], 'right')
  labelAt(left + width / 2, top + height + 16, `${model.axes.xLeft} → ${model.axes.xRight}`, 'center')
  canvas.text(left - 8, top + 10, model.axes.yTop, { align: 'right', color: canvas.palette.ink2 })
  canvas.text(left - 8, top + height - 10, model.axes.yBottom, { align: 'right', color: canvas.palette.ink2 })
  points.forEach((point, index) => {
    const x = left + Math.max(0, Math.min(1, point.x)) * width
    const y = top + (1 - Math.max(0, Math.min(1, point.y))) * height
    canvas.circle(x, y, 4, { fill: seriesColor(canvas.palette, index), stroke: seriesColor(canvas.palette, index) })
    canvas.text(x + 7, y - 7, point.label, { maxWidth: 130, color: canvas.palette.ink })
  })
}