// 雷达图与 XY 图表：终端画行列条带，浏览器画多边形/柱线组合。

import { seriesColor } from './palette.ts'

export function drawRadar(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const axes = model.axes ?? []
  const curves = model.curves ?? []
  if (!axes.length || !curves.length) return null
  const max = Math.max(1, ...curves.flatMap(curve => curve.values.slice(0, axes.length).map(value => Math.abs(Number(value) || 0))))

  if (canvas.kind === 'ascii') {
    const labelWidth = Math.max(4, ...axes.map(axis => canvas.textWidth(axis.label)))
    const labelLimit = Math.max(6, Math.min(labelWidth, Math.floor(limit / 3)))
    const barLimit = Math.max(4, Math.min(10, Math.floor((limit - labelLimit - 16) / Math.max(1, curves.length))))
    let y = 0
    canvas.text(0, y, '轴', { color: canvas.palette?.ink2 })
    let x = labelLimit + 2
    curves.forEach((curve, index) => {
      canvas.text(x, y, curve.label, { maxWidth: barLimit + 6, color: canvas.palette?.ink2 })
      x += barLimit + 6
    })
    y += 1
    axes.forEach((axis, axisIndex) => {
      canvas.text(labelLimit, y, axis.label, { align: 'right', maxWidth: labelLimit, color: canvas.palette?.ink2 })
      let cursor = labelLimit + 2
      curves.forEach(curve => {
        const value = Number(curve.values[axisIndex]) || 0
        const filled = Math.max(1, Math.round((Math.abs(value) / max) * barLimit))
        canvas.text(cursor, y, '█'.repeat(filled))
        canvas.text(cursor + filled + 1, y, String(value), { color: canvas.palette?.ink2 })
        cursor += barLimit + 6
      })
      y += 1
    })
    return
  }

  const radius = 108
  const cx = radius + m.padX * 2
  const cy = radius + m.padY * 2 + 6
  const rings = 4
  for (let ring = 1; ring <= rings; ring++) {
    const points = axes.map((_, index) => {
      const angle = -Math.PI / 2 + (index / axes.length) * Math.PI * 2
      const r = (radius * ring) / rings
      return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]
    })
    canvas.polygon(points, { stroke: canvas.palette.line, fill: 'none' })
  }
  axes.forEach((axis, index) => {
    const angle = -Math.PI / 2 + (index / axes.length) * Math.PI * 2
    canvas.line(cx, cy, cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, { color: canvas.palette.line })
    canvas.text(cx + Math.cos(angle) * (radius + 12), cy + Math.sin(angle) * (radius + 12), axis.label, {
      align: Math.cos(angle) > 0.3 ? 'left' : Math.cos(angle) < -0.3 ? 'right' : 'center',
      maxWidth: 120,
      color: canvas.palette.ink2,
    })
  })
  curves.forEach((curve, index) => {
    const points = axes.map((_, axisIndex) => {
      const angle = -Math.PI / 2 + (axisIndex / axes.length) * Math.PI * 2
      const value = Math.max(0, Number(curve.values[axisIndex]) || 0)
      const r = (value / max) * radius
      return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]
    })
    canvas.polygon(points, { stroke: seriesColor(canvas.palette, index), fill: seriesColor(canvas.palette, index), opacity: 0.16 })
    points.forEach(point => canvas.circle(point[0], point[1], 3.5, {
      fill: seriesColor(canvas.palette, index),
      stroke: seriesColor(canvas.palette, index),
    }))
  })
  let y = m.padY
  const legendX = cx + radius + 40
  curves.forEach((curve, index) => {
    canvas.rect(legendX, y + 3, 10, 10, { fill: seriesColor(canvas.palette, index), stroke: 'none', radius: 2 })
    canvas.text(legendX + 18, y + 8, curve.label, { color: canvas.palette.ink2 })
    y += m.lineH + 2
  })
}

function scaleOf(model) {
  const values = (model.series ?? []).flatMap(series => series.values)
  const min = model.min ?? Math.min(0, ...values)
  const max = model.max ?? Math.max(1, ...values)
  return { min, max: max === min ? min + 1 : max }
}

export function drawXyChart(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const series = model.series ?? []
  const count = Math.max(model.xLabels.length, ...series.map(item => item.values.length), 1)
  const { min, max } = scaleOf(model)
  const categories = Array.from({ length: count }, (_, index) => model.xLabels[index] ?? String(index + 1))

  if (canvas.kind === 'ascii') {
    const rows = 9
    const axisWidth = Math.max(3, String(Math.round(max)).length)
    const chartWidth = Math.max(8, Math.min(52, limit - axisWidth - 3))
    const grid = Array.from({ length: rows }, () => new Array(chartWidth).fill(' '))
    const bars = series.filter(item => item.kind === 'bar')
    const lines = series.filter(item => item.kind === 'line')
    const rowOf = value => rows - 1 - Math.round(((value - min) / (max - min)) * (rows - 1))
    const colOf = index => Math.min(chartWidth - 1, Math.floor(((index + 0.5) / count) * chartWidth))
    const spanOf = index => {
      const from = Math.floor((index / count) * chartWidth)
      const to = Math.max(from, Math.floor(((index + 1) / count) * chartWidth) - 1)
      // 分类之间留一列空隙，柱子才不会糊成一整块。
      const pad = to - from > 2 ? 1 : 0
      return [Math.min(from + pad, chartWidth - 1), Math.min(to - pad, chartWidth - 1)]
    }
    if (bars.length) {
      const values = Array.from({ length: count }, (_, index) => Math.max(...bars.map(item => Number(item.values[index]) || min)))
      values.forEach((value, index) => {
        const top = rowOf(value)
        const [from, to] = spanOf(index)
        for (let row = Math.max(0, top); row < rows; row++) {
          for (let column = from; column <= to; column++) grid[row][column] = '█'
        }
      })
    }
    lines.forEach(item => {
      item.values.forEach((value, index) => {
        const row = rowOf(Number(value) || min)
        grid[row][colOf(index)] = '●'
      })
    })
    for (let row = 0; row < rows; row++) {
      const value = max - ((max - min) * row) / (rows - 1)
      const label = row === 0 || row === rows - 1 || row === Math.floor(rows / 2) ? String(Math.round(value)) : ''
      canvas.text(axisWidth, row, label, { align: 'right', maxWidth: axisWidth, color: canvas.palette?.ink2 })
      canvas.text(axisWidth + 1, row, `${grid[row].join('')}`)
    }
    canvas.line(axisWidth + 1, rows, axisWidth + 1 + chartWidth - 1, rows)
    const step = Math.max(1, Math.ceil(count / Math.max(1, Math.floor(chartWidth / 6))))
    categories.forEach((label, index) => {
      if (index % step !== 0) return
      canvas.text(axisWidth + 1 + colOf(index), rows + 1, label, { align: 'center', maxWidth: 8, color: canvas.palette?.ink2 })
    })
    return
  }

  const width = 440
  const height = 240
  const left = m.padX * 3
  const top = m.padY * 2
  canvas.line(left, top, left, top + height, { color: canvas.palette.lineStrong })
  canvas.line(left, top + height, left + width, top + height, { color: canvas.palette.lineStrong })
  for (let tick = 0; tick <= 4; tick++) {
    const y = top + (height / 4) * tick
    canvas.line(left, y, left + width, y, { dash: true, color: canvas.palette.line })
    const value = max - ((max - min) * tick) / 4
    canvas.text(left - 8, y, String(Math.round(value * 10) / 10), { align: 'right', color: canvas.palette.ink2 })
  }
  const colOf = index => left + ((index + 0.5) / count) * width
  const barWidth = Math.max(4, Math.min(34, width / count / Math.max(1, series.length)))
  series.filter(item => item.kind === 'bar').forEach((item, seriesIndex) => {
    item.values.forEach((value, index) => {
      const y = top + height - ((Number(value) - min) / (max - min)) * height
      const x = colOf(index) - barWidth / 2 + seriesIndex * 2
      canvas.rect(x, y, barWidth - 2, top + height - y, {
        fill: seriesColor(canvas.palette, seriesIndex),
        stroke: 'none',
        radius: 2,
      })
    })
  })
  series.filter(item => item.kind === 'line').forEach((item, seriesIndex) => {
    const points = item.values.map((value, index) => [
      colOf(index),
      top + height - ((Number(value) - min) / (max - min)) * height,
    ])
    canvas.polyline(points, { color: seriesColor(canvas.palette, seriesIndex + 1), thick: true })
    points.forEach(point => canvas.circle(point[0], point[1], 3, {
      fill: seriesColor(canvas.palette, seriesIndex + 1),
      stroke: seriesColor(canvas.palette, seriesIndex + 1),
    }))
  })
  categories.forEach((label, index) => {
    canvas.text(colOf(index), top + height + 14, label, { align: 'center', maxWidth: 70, color: canvas.palette.ink2 })
  })
  if (model.yTitle) canvas.text(left - 8, top - 10, model.yTitle, { align: 'right', color: canvas.palette.ink2 })
  if (model.xTitle) canvas.text(left + width / 2, top + height + 32, model.xTitle, { align: 'center', color: canvas.palette.ink2 })
}