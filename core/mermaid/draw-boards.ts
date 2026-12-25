// 看板与 Git 图：前者是列/卡片，后者是泳道/提交点。

import { seriesColor } from './palette.ts'

export function drawKanban(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const columns = model.columns ?? []
  if (!columns.length) return null

  if (canvas.kind === 'ascii') {
    const minWidth = 14
    const horizontal = columns.length * (minWidth + 1) <= limit
    const columnWidth = horizontal
      ? Math.max(minWidth, Math.floor((limit - columns.length - 1) / columns.length))
      : Math.max(12, Math.min(40, limit - 2))
    let baseY = 0
    let baseX = 0
    const wrapped = columns.map(column => column.cards.flatMap(card => canvas.wrap(card, columnWidth - 4)))
    const height = Math.max(3, ...wrapped.map(lines => lines.length + 2))
    columns.forEach((column, columnIndex) => {
      const lines = wrapped[columnIndex]
      canvas.rect(baseX, baseY, columnWidth, height)
      canvas.text(baseX + m.padX, baseY, ` ${column.label} `, { maxWidth: columnWidth - 2, color: canvas.palette?.ink2 })
      lines.forEach((line, index) => {
        canvas.text(baseX + m.padX, baseY + 1 + index, `· ${line}`, { maxWidth: columnWidth - 2 })
      })
      if (horizontal) {
        baseX += columnWidth + 1
      } else {
        baseY += height + 1
      }
    })
    return
  }

  const columnWidth = 170
  const gap = 16
  let maxHeight = 0
  const heights = columns.map(column => {
    const cards = column.cards.length
    const height = 34 + cards * 34
    maxHeight = Math.max(maxHeight, height)
    return height
  })
  columns.forEach((column, index) => {
    const x = m.padX + index * (columnWidth + gap)
    canvas.rect(x, m.padY, columnWidth, Math.max(80, maxHeight), {
      fill: canvas.palette.paper,
      stroke: canvas.palette.line,
      radius: 10,
    })
    canvas.text(x + 12, m.padY + 18, column.label, { bold: true, color: canvas.palette.ink, maxWidth: columnWidth - 24 })
    column.cards.forEach((card, cardIndex) => {
      const y = m.padY + 34 + cardIndex * 34
      canvas.rect(x + 8, y, columnWidth - 16, 26, { fill: canvas.palette.accentSoft, stroke: 'none', radius: 6 })
      canvas.text(x + 16, y + 13, card, { maxWidth: columnWidth - 32, color: canvas.palette.ink2 })
    })
    canvas.text(x + 12, m.padY + heights[index] + 16, `${column.cards.length} 张`, { color: canvas.palette.ink2 })
  })
}

export function drawGitGraph(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const ops = model.ops ?? []
  if (!ops.length) return null
  const lanes = [...model.branches]
  const laneOf = new Map(lanes.map((name, index) => [name, index]))
  let current = lanes[0] ?? 'main'
  const rows = []
  for (const op of ops) {
    if (op.kind === 'branch') {
      if (!laneOf.has(op.branch)) {
        laneOf.set(op.branch, lanes.length)
        lanes.push(op.branch)
      }
      rows.push({ kind: 'branch', lane: laneOf.get(current), toLane: laneOf.get(op.branch), label: op.branch })
      continue
    }
    if (op.kind === 'checkout') {
      current = op.branch
      rows.push({ kind: 'checkout', lane: laneOf.get(current), label: op.branch })
      continue
    }
    if (op.kind === 'merge') {
      rows.push({ kind: 'merge', lane: laneOf.get(current), fromLane: laneOf.get(op.branch), label: op.branch })
      continue
    }
    rows.push({ kind: 'commit', lane: laneOf.get(current), id: op.id, tag: op.tag, type: op.type })
  }

  if (canvas.kind === 'ascii') {
    const laneWidth = 3
    const labelWidth = Math.max(4, limit - lanes.length * laneWidth - 4)
    const xOf = lane => lane * laneWidth
    lanes.forEach((_, lane) => {
      canvas.line(xOf(lane), 0, xOf(lane), rows.length - 1)
    })
    // 连接线先画，提交点与文字后画，否则拐角会把 ● 盖掉。
    rows.forEach((row, index) => {
      if (row.kind !== 'branch' && row.kind !== 'merge') return
      const from = xOf(row.kind === 'merge' ? row.fromLane : row.lane)
      const to = xOf(row.kind === 'merge' ? row.lane : row.toLane)
      canvas.line(from, index, to, index, {})
    })
    rows.forEach((row, index) => {
      if (row.kind === 'commit') {
        canvas.text(xOf(row.lane), index, '●', { align: 'center' })
        const tag = [row.id, row.tag ? `[${row.tag}]` : '', row.type ? `*${row.type}` : ''].filter(Boolean).join(' ')
        if (tag) canvas.text(xOf(row.lane) + 2, index, tag, { maxWidth: labelWidth, color: canvas.palette?.ink2 })
      } else if (row.kind === 'branch' || row.kind === 'merge') {
        const to = xOf(row.kind === 'merge' ? row.lane : row.toLane)
        canvas.text(to + 3, index, row.label, { color: canvas.palette?.ink2, maxWidth: labelWidth })
      } else {
        canvas.text(xOf(row.lane) + 2, index, `↳ ${row.label}`, { color: canvas.palette?.ink2, maxWidth: labelWidth })
      }
    })
    return
  }

  const laneGap = Math.max(60, Math.min(100, (limit || 720) / Math.max(2, lanes.length)))
  const rowGap = 34
  lanes.forEach((_, lane) => {
    canvas.line(m.padX + lane * laneGap, m.padY, m.padX + lane * laneGap, m.padY + rows.length * rowGap, {
      dash: true,
      color: canvas.palette.line,
    })
  })
  rows.forEach((row, index) => {
    const y = m.padY + index * rowGap + rowGap / 2
    const x = m.padX + row.lane * laneGap
    if (row.kind === 'commit') {
      canvas.circle(x, y, 6, {
        fill: row.type === 'HIGHLIGHT' ? canvas.palette.warn : canvas.palette.accent,
        stroke: canvas.palette.paper,
      })
      const label = [row.id, row.tag ? `[${row.tag}]` : ''].filter(Boolean).join(' ')
      if (label) canvas.text(x + 12, y, label, { color: canvas.palette.ink2 })
      return
    }
    if (row.kind === 'branch' || row.kind === 'merge') {
      const from = row.kind === 'merge' ? row.fromLane : row.lane
      const to = row.kind === 'merge' ? row.lane : row.toLane
      canvas.line(m.padX + from * laneGap, y - rowGap, m.padX + to * laneGap, y, {
        color: seriesColor(canvas.palette, to),
        thick: true,
      })
      canvas.text(m.padX + to * laneGap + 10, y - 8, row.label, { color: canvas.palette.ink2 })
      return
    }
    canvas.text(x + 10, y, `↳ ${row.label}`, { color: canvas.palette.ink2 })
  })
}