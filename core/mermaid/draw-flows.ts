// 桑基图、韦恩图、数据包图：结构都比较固定，终端给出可读的等价表格/条带。

import { seriesColor } from './palette.ts'
import { displayWidth } from '../text/width.ts'

export function drawSankey(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const links = (model.links ?? []).filter(link => link.value > 0)
  if (!links.length) return null
  const targets = new Set(links.map(link => link.to))
  const sources = [...new Set(links.map(link => link.from))].filter(id => !targets.has(id))
  const roots = sources.length ? sources : [links[0].from]

  if (canvas.kind === 'ascii') {
    const maxLink = Math.max(...links.map(link => link.value), 1)
    const barLimit = Math.max(6, Math.min(18, Math.floor(limit / 3)))
    const labelLimit = Math.max(8, limit - barLimit - 10)
    links.slice(0, 24).forEach((link, y) => {
      const head = `${link.from} ─▶ ${link.to}`
      canvas.text(0, y, head, { maxWidth: labelLimit, color: canvas.palette?.ink2 })
      const x = Math.min(labelLimit, canvas.textWidth(head)) + 2
      const bar = Math.max(1, Math.round((link.value / maxLink) * barLimit))
      canvas.text(x, y, '█'.repeat(bar))
      canvas.text(x + bar + 1, y, String(link.value), { color: canvas.palette?.ink2 })
    })
    if (links.length > 24) canvas.text(0, 24, `… 其余 ${links.length - 24} 条流量`, { color: canvas.palette?.ink2 })
    return
  }

  const layerOf = new Map()
  roots.forEach(id => layerOf.set(id, 0))
  for (let pass = 0; pass < 12; pass++) {
    let changed = false
    for (const link of links) {
      const depth = layerOf.get(link.from)
      if (depth === undefined) continue
      if ((layerOf.get(link.to) ?? 0) < depth + 1) {
        layerOf.set(link.to, depth + 1)
        changed = true
      }
    }
    if (!changed) break
  }
  const layers = []
  for (const [id, depth] of layerOf) {
    layers[depth] = layers[depth] ?? []
    if (!layers[depth].includes(id)) layers[depth].push(id)
  }
  const nodeTotal = id => links.filter(link => link.from === id || link.to === id).reduce((sum, link) => sum + link.value, 0)
  const scale = 260 / Math.max(...[...layerOf.keys()].map(nodeTotal), 1)
  const nodeBox = new Map()
  layers.forEach((ids, depth) => {
    let y = m.padY * 2
    for (const id of ids) {
      const height = Math.max(16, nodeTotal(id) * scale)
      nodeBox.set(id, { x: m.padX * 2 + depth * 220, y, w: 110, h: height })
      y += height + 16
    }
  })
  for (const link of links) {
    const from = nodeBox.get(link.from)
    const to = nodeBox.get(link.to)
    if (!from || !to) continue
    const x1 = from.x + from.w
    const y1 = from.y + from.h / 2
    const x2 = to.x
    const y2 = to.y + to.h / 2
    canvas.polyline([[x1, y1], [(x1 + x2) / 2, y1], [(x1 + x2) / 2, y2], [x2, y2]], {
      color: canvas.palette.lineStrong,
      thick: Math.max(1, Math.min(10, link.value * 0.6)),
    })
  }
  for (const [id, box] of nodeBox) {
    canvas.rect(box.x, box.y, box.w, box.h, { fill: canvas.palette.accentSoft, stroke: canvas.palette.accent })
    canvas.text(box.x + box.w / 2, box.y + box.h / 2, id, { align: 'center', maxWidth: box.w - 12, color: canvas.palette.ink })
  }
}

export function drawVenn(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const sets = model.sets ?? []
  const overlaps = model.overlaps ?? []
  if (!sets.length) return null
  const limit = opts.maxWidth ?? 80
  const onlyOf = set => {
    const joined = overlaps.filter(item => item.ids.includes(set.id)).reduce((sum, item) => sum + item.value, 0)
    return Math.max(0, set.value - joined)
  }

  if (canvas.kind === 'ascii') {
    const labelWidth = Math.max(6, ...sets.map(set => canvas.textWidth(set.label)))
    let y = 0
    sets.forEach(set => {
      canvas.text(labelWidth, y, set.label, { align: 'right', maxWidth: labelWidth, color: canvas.palette?.ink2 })
      canvas.text(labelWidth + 2, y, `集合 ${set.value}`)
      y += 1
    })
    if (overlaps.length) y += 1
    overlaps.forEach(item => {
      canvas.text(labelWidth, y, item.ids.join(' ∩ '), { align: 'right', maxWidth: labelWidth, color: canvas.palette?.ink2 })
      canvas.text(labelWidth + 2, y, String(item.value))
      y += 1
    })
    y += 1
    canvas.text(0, y, sets.map(set => `${set.label} 独有 ${onlyOf(set)}`).join('   '), {
      maxWidth: limit,
      color: canvas.palette?.ink2,
    })
    return
  }

  const centers = sets.length >= 3
    ? [[100, 100], [190, 100], [145, 175]]
    : [[110, 120], [200, 120]]
  const radius = sets.length >= 3 ? 76 : 80
  sets.forEach((set, index) => {
    canvas.circle(centers[index][0], centers[index][1], radius, {
      stroke: seriesColor(canvas.palette, index),
      fill: seriesColor(canvas.palette, index),
      opacity: 0.14,
    })
  })
  sets.forEach((set, index) => {
    const [x, y] = centers[index]
    canvas.text(x - radius * 0.35, y - radius * 0.5, `${set.label} ${onlyOf(set)}`, {
      align: 'center',
      maxWidth: 110,
      color: canvas.palette.ink,
    })
  })
  const center = sets.length >= 3
    ? [centers[0][0] + 45, centers[0][1] + 22]
    : [(centers[0][0] + centers[1][0]) / 2, centers[0][1]]
  overlaps.slice(0, 2).forEach((item, index) => {
    canvas.text(center[0], center[1] + index * 20, `${item.ids.join('∩')} ${item.value}`, {
      align: 'center',
      maxWidth: 120,
      color: canvas.palette.ink,
    })
  })
}

export function drawPacket(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const fields = model.fields ?? []
  if (!fields.length) return null
  const totalBits = Math.max(...fields.map(field => field.end + 1), 8)
  const width = canvas.kind === 'ascii' ? Math.max(24, Math.min(limit - 1, totalBits * 3)) : Math.min(620, limit)

  if (canvas.kind === 'ascii') {
    const available = Math.max(24, width)
    const widths = fields.map(field => Math.max(Math.min(12, displayWidth(field.label) + 3), Math.round(((field.end - field.start + 1) / totalBits) * available)))
    let total = widths.reduce((sum, value) => sum + value, 0)
    while (total > available) {
      const largest = widths.indexOf(Math.max(...widths))
      if (widths[largest] <= 5) break
      widths[largest] -= 1
      total -= 1
    }
    while (total < available) {
      widths[widths.length - 1] += 1
      total += 1
    }
    const columns = []
    let cursor = 0
    fields.forEach((field, index) => {
      columns.push({ field, start: cursor, width: widths[index] })
      cursor += widths[index]
    })
    const ruler = new Array(cursor).fill(' ')
    columns.forEach(column => {
      const text = String(column.field.start)
      for (let index = 0; index < text.length && column.start + index < cursor; index++) ruler[column.start + index] = text[index]
    })
    canvas.text(0, 0, ruler.join('').replace(/\s+$/, ''))
    const top = `${columns.map((column, index) => `${index === 0 ? '┌' : '┬'}${'─'.repeat(column.width - 1)}`).join('')}┐`
    const bottom = `${columns.map((column, index) => `${index === 0 ? '└' : '┴'}${'─'.repeat(column.width - 1)}`).join('')}┘`
    const label = `${columns.map(column => {
      const room = Math.max(1, column.width - 3)
      const text = canvas.clip(column.field.label, room)
      return `│ ${text}${' '.repeat(Math.max(0, room - displayWidth(text)))} `
    }).join('')}│`
    canvas.text(0, 1, top)
    canvas.text(0, 2, label)
    canvas.text(0, 3, bottom)
    return
  }

  let cursor = m.padX
  const boxes = fields.map(field => {
    const bits = field.end - field.start + 1
    const boxWidth = Math.max(34, (bits / totalBits) * width)
    const box = { field, x: cursor, w: boxWidth }
    cursor += boxWidth
    return box
  })
  boxes.forEach(box => {
    canvas.rect(box.x, 20, box.w, 48, { fill: canvas.palette.paper, stroke: canvas.palette.lineStrong, radius: 3 })
    canvas.text(box.x + 4, 30, String(box.field.start), { size: 10, color: canvas.palette.ink2, maxWidth: box.w - 8 })
    canvas.text(box.x + box.w / 2, 52, box.field.label, {
      align: 'center',
      maxWidth: box.w - 8,
      color: canvas.palette.ink,
    })
  })
  canvas.line(m.padX, 68, cursor, 68, { color: canvas.palette.line })
}