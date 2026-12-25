// 通用节点-边图绘制：流程图、类图、状态图、ER、用例、需求、C4、架构图都走这里。
// 先量节点尺寸，再交给 layout.js 定位，最后按同一套坐标画出分组、节点、边与标签。

import { layoutGraph } from './layout.ts'
import { cleanLabel } from './text.ts'

const CORNERS = {
  rect: ['┌', '┐', '└', '┘'],
  round: ['╭', '╮', '╰', '╯'],
  stadium: ['╭', '╮', '╰', '╯'],
  circle: ['╭', '╮', '╰', '╯'],
  diamond: ['◤', '◥', '◣', '◢'],
  subroutine: ['┌', '┐', '└', '┘'],
  hex: ['⬡', '⬡', '⬡', '⬡'],
}

function nodeLines(canvas, node, maxWidth) {
  if (node.shape === 'point') return { lines: [], members: [] }
  const label = cleanLabel(node.label) || node.id
  const lines = canvas.wrap(label, maxWidth)
  const members = (node.members ?? []).map(member => canvas.clip(String(member), maxWidth))
  return { lines, members }
}

export function drawGraph(canvas, graph, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? (canvas.kind === 'ascii' ? 80 : 720)
  const labelLimit = Math.max(6, Math.min(canvas.kind === 'ascii' ? 26 : 240, limit - m.padX * 2 - 2))
  const sizes = new Map()
  const measured = new Map()

  for (const node of graph.nodes.values()) {
    if (node.shape === 'point') {
      const size = canvas.kind === 'ascii' ? { w: 3, h: 1 } : { w: 18, h: 18 }
      sizes.set(node.id, size)
      measured.set(node.id, { lines: [], members: [] })
      continue
    }
    const { lines, members } = nodeLines(canvas, node, labelLimit)
    const all = [...lines, ...members]
    const textWidth = Math.max(1, ...all.map(line => canvas.textWidth(line)))
    const width = Math.max(canvas.kind === 'ascii' ? 7 : 60, textWidth + m.padX * 2)
    const rows = members.length ? lines.length + members.length + 1 : lines.length
    const height = rows * m.lineH + m.padY * 2
    sizes.set(node.id, { w: width, h: height })
    measured.set(node.id, { lines, members })
  }

  const direction = opts.direction ?? graph.direction ?? 'TB'
  const layout = layoutGraph(graph, sizes, { direction, metrics: m })
  if (!layout) return null

  for (const group of layout.groups) {
    canvas.rect(group.x, group.y, group.w, group.h, {
      dash: true,
      corners: ['┌', '┐', '└', '┘'],
      stroke: canvas.palette?.lineStrong,
    })
    canvas.text(group.x + m.padX, group.y - Math.max(1, m.lineH / 2), group.label, { color: canvas.palette?.ink2 })
  }

  for (const node of layout.nodes) {
    const { lines, members } = measured.get(node.id)
    // 起点/终点的圆点最后画：先让箭头落位，圆点盖住箭头尖，视觉上才是「连到点上」。
    if (node.shape === 'point') continue
    const shape = node.shape === 'circle' && node.label ? 'round' : node.shape
    if (canvas.kind === 'svg' && shape === 'diamond') {
      const cx = node.x + node.w / 2
      const cy = node.y + node.h / 2
      canvas.polygon([[cx, node.y], [node.x + node.w, cy], [cx, node.y + node.h], [node.x, cy]], {
        fill: canvas.palette.paper,
        stroke: canvas.palette.lineStrong,
      })
    } else if (canvas.kind === 'svg' && shape === 'circle') {
      canvas.circle(node.x + node.w / 2, node.y + node.h / 2, Math.min(node.w, node.h) / 2, {
        fill: canvas.palette.paper,
        stroke: canvas.palette.lineStrong,
      })
    } else {
      const corners = CORNERS[shape] ?? CORNERS.rect
      canvas.rect(node.x, node.y, node.w, node.h, {
        corners,
        radius: shape === 'round' || shape === 'stadium' ? Math.min(node.h / 2, 14) : 6,
        fill: canvas.palette?.paper,
      })
    }

    const rows = []
    lines.forEach((line, index) => rows.push({ text: line, y: node.y + m.padY + (m.lineH - 1) / 2 + index * m.lineH }))
    if (members.length) {
      const base = node.y + m.padY + lines.length * m.lineH
      canvas.line(node.x, base, node.x + node.w - 1, base, { color: canvas.palette?.line })
      members.forEach((member, index) => {
        rows.push({ text: member, y: base + 1 + (m.lineH - 1) / 2 + index * m.lineH })
      })
    }
    for (const row of rows) {
      canvas.text(node.x + node.w / 2, row.y, row.text, {
        align: 'center',
        maxWidth: node.w - m.padX,
        color: canvas.palette?.ink2,
      })
    }
  }

  const inset = canvas.kind === 'ascii' && direction === 'LR' ? 1 : 0
  for (const edge of layout.edges) {
    canvas.polyline(edge.points, {
      dash: edge.style === 'dotted',
      thick: edge.style === 'thick',
      arrow: edge.arrow === 'none' ? undefined : edge.arrow,
      arrowInset: inset,
      color: canvas.palette?.lineStrong,
    })
    if (edge.label) {
      canvas.text(edge.labelPos.x, edge.labelPos.y + (canvas.kind === 'ascii' ? 0 : -10), edge.label, {
        align: 'center',
        maxWidth: canvas.kind === 'ascii' ? 20 : 160,
        color: canvas.palette?.ink2,
      })
    }
  }
  for (const node of layout.nodes) {
    if (node.shape !== 'point') continue
    if (canvas.kind === 'ascii') {
      canvas.text(node.x + node.w / 2, node.y, node.end ? '◎' : '◉', { align: 'center' })
    } else {
      canvas.circle(node.x + node.w / 2, node.y + node.h / 2, node.w / 2, {
        fill: node.end ? 'none' : canvas.palette.ink2,
        stroke: canvas.palette.ink2,
        ry: node.h / 2,
      })
    }
  }
  return layout
}