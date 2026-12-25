// 分层布局：按最长路径定层级，层内按出现顺序排列，边走正交折线。
// 竖向（TB）与横向（LR）共用一套代码，只把「层轴」和「交叉轴」换一下。

import { graphNodes } from './graph.ts'

// 先 DFS 找出回边（成环的边），只在剩余的有向无环边上做最长路径分层，
// 否则 A→B→A 这类循环会把层级推到节点数上限，整张图散架。
function longestRanks(nodes, edges) {
  const outgoing = new Map<any, any[]>(nodes.map(node => [node.id, []]))
  for (const edge of edges) {
    if (outgoing.has(edge.from) && outgoing.has(edge.to)) outgoing.get(edge.from).push(edge)
  }
  const state = new Map<any, any>()
  const back = new Set()
  const visit = id => {
    state.set(id, 1)
    for (const edge of outgoing.get(id) ?? []) {
      if (state.get(edge.to) === 1) {
        back.add(edge)
        continue
      }
      if (!state.has(edge.to)) visit(edge.to)
    }
    state.set(id, 2)
  }
  for (const node of nodes) if (!state.has(node.id)) visit(node.id)

  const rank = new Map<any, number>(nodes.map(node => [node.id, 0]))
  for (let pass = 0; pass <= nodes.length; pass++) {
    let changed = false
    for (const edge of edges) {
      if (back.has(edge) || !rank.has(edge.from) || !rank.has(edge.to)) continue
      const want = rank.get(edge.from) + 1
      if (rank.get(edge.to) < want) {
        rank.set(edge.to, want)
        changed = true
      }
    }
    if (!changed) break
  }
  return rank
}

function longestSegment(points) {
  let best = null
  let bestLength = -1
  for (let index = 1; index < points.length; index++) {
    const [x1, y1] = points[index - 1]
    const [x2, y2] = points[index]
    const length = Math.abs(x2 - x1) + Math.abs(y2 - y1)
    if (length > bestLength) {
      bestLength = length
      best = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 }
    }
  }
  return best
}

export function layoutGraph(graph, sizes, opts: any = {}) {
  const nodes = graphNodes(graph)
  if (!nodes.length) return null
  const vertical = opts.direction !== 'LR'
  const m = opts.metrics
  const offset = m.lineH === 1 ? 0.5 : 0
  const crossOf = (node, alongCross) => (alongCross ? node.x + node.w / 2 - offset : node.y + node.h / 2 - offset)
  const laneH = m.laneH ?? (vertical ? 1 : 10)
  const sizeOf = id => sizes.get(id) ?? { w: 8, h: 3 }
  const rank = longestRanks(nodes, graph.edges)
  const maxRank = Math.max(...rank.values())
  const rows = Array.from({ length: maxRank + 1 }, () => [])
  for (const node of nodes) rows[rank.get(node.id)].push(node)

  const lanesBetween = level => graph.edges.filter(edge => (
    rank.get(edge.from) === level && rank.get(edge.to) === level + 1
  )).length
  const laneStep = laneH * 2
  const gapAfter = level => m.gapY + Math.min(6, lanesBetween(level)) * laneStep

  const mainSize = rows.map(row => Math.max(1, ...row.map(node => {
    const size = sizeOf(node.id)
    return vertical ? size.h : size.w
  })))
  const crossSize = rows.map(row => row.reduce((sum, node, index) => {
    const size = sizeOf(node.id)
    return sum + (vertical ? size.w : size.h) + (index ? m.gapX : 0)
  }, 0))
  const mainTotal = mainSize.reduce((sum, value) => sum + value, 0)
    + rows.slice(0, -1).reduce((sum, _, level) => sum + gapAfter(level), 0)
  const crossTotal = Math.max(...crossSize, 1)

  const placed = new Map()
  const margin = m.padX
  let cursor = margin
  rows.forEach((row, level) => {
    let cross = margin + (crossTotal - crossSize[level]) / 2
    for (const node of row) {
      const size = sizeOf(node.id)
      const x = vertical ? cross : cursor + (mainSize[level] - size.w) / 2
      const y = vertical ? cursor + (mainSize[level] - size.h) / 2 : cross
      const box = { id: node.id, node, x, y, w: size.w, h: size.h, rank: level }
      placed.set(node.id, box)
      cross += (vertical ? size.w : size.h) + m.gapX
    }
    cursor += mainSize[level] + (level < rows.length - 1 ? gapAfter(level) : 0)
  })

  // 跨层边与回边走外侧走廊，避免穿过中间的节点。
  const jumpEdges = graph.edges.filter(edge => {
    const from = rank.get(edge.from)
    const to = rank.get(edge.to)
    return from !== undefined && to !== undefined && (to <= from || to > from + 1)
  })
  const sideCount = jumpEdges.length
  const sideBase = crossTotal + (vertical ? m.gapX + 2 : m.gapY + 2)

  const laneUse = new Map()
  const sideUse = new Map()
  const edges = []
  for (const edge of graph.edges) {
    const from = placed.get(edge.from)
    const to = placed.get(edge.to)
    if (!from || !to) continue
    const ra = rank.get(edge.from)
    const rb = rank.get(edge.to)
    let points
    if (rb === ra + 1) {
      const key = `${ra}`
      const lane = laneUse.get(key) ?? 0
      laneUse.set(key, lane + 1)
      if (vertical) {
        const sx = crossOf(from, true)
        const ex = crossOf(to, true)
        const sy = from.y + from.h
        const ey = to.y
        const laneY = Math.min(sy + 1 + laneH + lane * laneStep, ey - 1)
        points = [[sx, sy], [sx, laneY], [ex, laneY], [ex, ey]]
      } else {
        const sy = crossOf(from, false)
        const ey = crossOf(to, false)
        const sx = from.x + from.w
        const ex = to.x
        const laneX = Math.min(sx + 1 + laneH + lane * laneStep, ex - 1)
        points = [[sx, sy], [laneX, sy], [laneX, ey], [ex, ey]]
      }
    } else if (rb === ra) {
      if (vertical) {
        const sx = crossOf(from, true)
        const ex = crossOf(to, true)
        const y = Math.max(from.y + from.h, to.y + to.h) + 2
        points = [[sx, from.y + from.h], [sx, y], [ex, y], [ex, to.y + to.h]]
      } else {
        const sy = crossOf(from, false)
        const ey = crossOf(to, false)
        const x = Math.max(from.x + from.w, to.x + to.w) + 2
        points = [[from.x + from.w, sy], [x, sy], [x, ey], [to.x + to.w, ey]]
      }
    } else {
      const index = sideUse.get('side') ?? 0
      sideUse.set('side', index + 1)
      if (vertical) {
        const laneX = sideBase + index * (m.sideGap ?? 2)
        const sx = crossOf(from, true)
        const sy = from.y + from.h
        const ey = to.y + to.h / 2 - offset
        points = [[sx, sy], [sx, sy + 1], [laneX, sy + 1], [laneX, ey], [to.x + to.w, ey]]
      } else {
        const laneY = sideBase + index * (m.sideGap ?? 2)
        const sy = crossOf(from, false)
        const sx = from.x + from.w
        const ex = to.x + to.w / 2
        points = [[sx, sy], [sx + 1, sy], [sx + 1, laneY], [ex, laneY], [ex, to.y + to.h]]
      }
    }
    const anchor = longestSegment(points)
    edges.push({ ...edge, points, labelPos: anchor })
  }

  const groups = []
  for (const group of graph.groups ?? []) {
    const members = group.nodes.map(id => placed.get(id)).filter(Boolean)
    if (!members.length) continue
    const left = Math.min(...members.map(box => box.x))
    const top = Math.min(...members.map(box => box.y))
    const right = Math.max(...members.map(box => box.x + box.w))
    const bottom = Math.max(...members.map(box => box.y + box.h))
    const pad = m.padX
    groups.push({ label: group.label, x: left - pad, y: top - pad, w: right - left + pad * 2, h: bottom - top + pad * 2 })
  }

  const maxX = Math.max(crossTotal + margin * 2, sideBase + Math.max(0, sideCount - 1) * (m.sideGap ?? 2))
  const mainLength = mainTotal + margin
  return {
    nodes: nodes.map(node => ({ ...node, ...placed.get(node.id) })),
    edges,
    groups,
    width: vertical ? maxX : mainLength,
    height: vertical ? mainLength : maxX,
  }
}

// 有些图（类图、ER）一条边两端都带标记：这里按端点顺序返回标记文字。
export function endpointMarks(edge) {
  return [edge.startMark, edge.endMark]
}