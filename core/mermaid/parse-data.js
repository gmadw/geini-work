// 数据类图：饼图、象限图、雷达图、XY 图表、桑基图、韦恩图、数据包图。

import { cleanLabel } from './text.js'

function numbers(text) {
  return (String(text ?? '').match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
}

export function parsePie(lines) {
  const slices = []
  for (const raw of lines) {
    const line = raw.trim()
    if (/^pie\b/i.test(line) || /^showData\b/i.test(line)) continue
    const match = /^(?:"([^"]+)"|(.+?))\s*:\s*(-?\d+(?:\.\d+)?)\s*$/.exec(line)
    if (!match) continue
    slices.push({ label: cleanLabel(match[1] ?? match[2]), value: Number(match[3]) })
  }
  return slices.length ? { slices } : null
}

export function parseQuadrant(lines) {
  const model = {
    axes: { xLeft: '低', xRight: '高', yBottom: '低', yTop: '高' },
    quadrants: ['', '', '', ''],
    points: [],
  }
  for (const raw of lines) {
    const line = raw.trim()
    if (/^quadrantChart\b/i.test(line)) continue
    const xAxis = /^x-axis\s+(.+?)\s*-->\s*(.+)$/i.exec(line)
    if (xAxis) {
      model.axes.xLeft = cleanLabel(xAxis[1])
      model.axes.xRight = cleanLabel(xAxis[2])
      continue
    }
    const yAxis = /^y-axis\s+(.+?)\s*-->\s*(.+)$/i.exec(line)
    if (yAxis) {
      model.axes.yBottom = cleanLabel(yAxis[1])
      model.axes.yTop = cleanLabel(yAxis[2])
      continue
    }
    const quadrant = /^quadrant-([1-4])\s+(.+)$/i.exec(line)
    if (quadrant) {
      model.quadrants[Number(quadrant[1]) - 1] = cleanLabel(quadrant[2])
      continue
    }
    const point = /^(.+?)\s*:\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]$/.exec(line)
    if (point) {
      model.points.push({ label: cleanLabel(point[1]), x: Number(point[2]), y: Number(point[3]) })
    }
  }
  return model.points.length ? model : null
}

export function parseRadar(lines) {
  const axes = []
  const curves = []
  for (const raw of lines) {
    const line = raw.trim()
    if (/^radar(-beta)?\b/i.test(line)) continue
    const axis = /^axis\s+([^\s[{]+)\s*(?:\["([^"]*)"\])?/i.exec(line)
    if (axis && !/^axes/i.test(line)) {
      axes.push({ id: cleanLabel(axis[1]), label: cleanLabel(axis[2] ?? axis[1]) })
      continue
    }
    const curve = /^curve\s+([^\s[{]+)\s*(?:\["([^"]*)"\])?\s*[{(]([^)}]*)[)}]/i.exec(line)
    if (curve) {
      curves.push({ label: cleanLabel(curve[2] ?? curve[1]), values: numbers(curve[3]) })
    }
  }
  return axes.length && curves.length ? { axes, curves } : null
}

export function parseXyChart(lines) {
  const model = { xLabels: [], xTitle: '', yTitle: '', min: null, max: null, series: [] }
  for (const raw of lines) {
    const line = raw.trim()
    if (/^xychart(-beta)?\b/i.test(line)) continue
    const xAxis = /^x-axis\s*(?:"([^"]+)"\s*)?\[([^\]]*)\]/i.exec(line)
    if (xAxis) {
      model.xTitle = cleanLabel(xAxis[1] ?? '')
      model.xLabels = xAxis[2].split(',').map(item => cleanLabel(item))
      continue
    }
    const yAxis = /^y-axis\s*(?:"([^"]+)"\s*)?(.+)$/i.exec(line)
    if (yAxis) {
      model.yTitle = cleanLabel(yAxis[1] ?? '')
      const [min, max] = numbers(yAxis[2])
      if (Number.isFinite(min)) model.min = min
      if (Number.isFinite(max)) model.max = max
      continue
    }
    const series = /^(bar|line)\s*(?:"([^"]+)"\s*)?\[([^\]]*)\]/i.exec(line)
    if (series) {
      model.series.push({
        kind: series[1].toLowerCase(),
        label: cleanLabel(series[2] ?? series[1]),
        values: numbers(series[3]),
      })
    }
  }
  return model.series.length ? model : null
}

export function parseSankey(lines) {
  const links = []
  for (const raw of lines) {
    const line = raw.trim()
    if (/^sankey(-beta)?\b/i.test(line)) continue
    const cells = []
    let cell = ''
    let quote = false
    for (const char of line) {
      if (char === '"') {
        quote = !quote
        continue
      }
      if (char === ',' && !quote) {
        cells.push(cell.trim())
        cell = ''
        continue
      }
      cell += char
    }
    if (cell.trim()) cells.push(cell.trim())
    if (cells.length < 3) continue
    const value = Number(cells[2])
    if (!Number.isFinite(value)) continue
    links.push({ from: cells[0], to: cells[1], value })
  }
  return links.length ? { links } : null
}

export function parseVenn(lines) {
  const sets = []
  const overlaps = []
  for (const raw of lines) {
    const line = raw.trim()
    if (/^venn(-beta)?\b/i.test(line)) continue
    const set = /^set\s+(\S+?)(?:\s*\["([^"]+)"\])?\s*:\s*(-?\d+(?:\.\d+)?)/i.exec(line)
    if (set) {
      sets.push({ id: set[1], label: cleanLabel(set[2] ?? set[1]), value: Number(set[3]) })
      continue
    }
    const overlap = /^overlap\s+([^:]+):\s*(-?\d+(?:\.\d+)?)/i.exec(line)
    if (overlap) {
      overlaps.push({
        ids: overlap[1].split(/[&,+]/).map(part => part.trim()).filter(Boolean),
        value: Number(overlap[2]),
      })
    }
  }
  return sets.length ? { sets, overlaps } : null
}

export function parsePacket(lines) {
  const fields = []
  let previous = 0
  for (const raw of lines) {
    const line = raw.trim()
    if (/^packet(-beta)?\b/i.test(line)) continue
    const match = /^(\+?\d+)(?:\s*-\s*(\d+))?\s*:\s*(.*)$/.exec(line)
    if (!match) continue
    const start = match[1].startsWith('+') ? previous : Number(match[1])
    const end = match[2] ? Number(match[2]) : start + 7
    fields.push({ start, end, label: cleanLabel(match[3]) || `${start}-${end}` })
    previous = end + 1
  }
  return fields.length ? { fields } : null
}