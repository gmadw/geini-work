// SVG 画布：与终端画布同名的绘图原语，坐标单位是像素。
// 布局代码只依赖这些原语，所以同一份图在终端和浏览器里走同一套几何计算。

import { escapeXml, textPx } from './text.ts'
import { LIGHT } from './palette.ts'

let nextMarkerSeq = 0

const svgAttrs = attrs => Object.entries(attrs)
  .filter(([, value]) => value !== undefined && value !== null && value !== '')
  .map(([name, value]) => `${name}="${escapeXml(value)}"`)
  .join(' ')

export function createSvgCanvas(palette = LIGHT) {
  const ops = []
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const MARKER = 'mm-arrow'

  const grow = (x, y) => {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }

  const text = (x, y, value, opts: any = {}) => {
    const anchor = opts.align === 'center' ? 'middle' : opts.align === 'right' ? 'end' : 'start'
    const size = opts.size ?? 12.5
    const lines = opts.lines ?? [String(value ?? '')]
    const color = opts.color ?? palette.ink2
    const weight = opts.bold ? ' font-weight="600"' : ''
    const family = opts.mono ? palette.mono : palette.font
    const spans = lines.map((line, index) => (
      `<tspan x="${x}" dy="${index === 0 ? 0 : size + 4}">${escapeXml(line)}</tspan>`
    )).join('')
    ops.push(`<text ${svgAttrs({ x, y, 'font-size': size, 'text-anchor': anchor, 'dominant-baseline': 'central', fill: color, 'font-family': family })}${weight}>${spans}</text>`)
    const width = Math.max(...lines.map(line => textPx(line, size)), 1)
    const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x
    grow(left, y - size / 2)
    grow(left + width, y + (lines.length - 1) * (size + 4) + size / 2)
    return width
  }

  const rect = (x, y, width, height, opts: any = {}) => {
    const fill = opts.fill === 'none' ? 'none' : opts.fill ?? palette.paper
    const stroke = opts.stroke === 'none' ? 'none' : opts.stroke ?? palette.lineStrong
    const dash = opts.dash ? ' stroke-dasharray="4 3"' : ''
    ops.push(`<rect ${svgAttrs({ x, y, width, height, rx: opts.radius ?? 6, fill, stroke, 'stroke-width': opts.thick ? 2 : 1.2 })}${dash}/>`)
    grow(x, y)
    grow(x + width, y + height)
  }

  const fill = (x, y, width, height, color) => {
    rect(x, y, width, height, { fill: color, stroke: 'none', radius: 0 })
  }

  const line = (x1, y1, x2, y2, opts: any = {}) => {
    const dash = opts.dash ? ' stroke-dasharray="4 3"' : ''
    const markerEnd = opts.arrow === 'end' || opts.arrow === 'both' ? ` marker-end="url(#${MARKER})"` : ''
    const markerStart = opts.arrow === 'both' ? ` marker-start="url(#${MARKER})"` : ''
    ops.push(`<path ${svgAttrs({ d: `M${x1} ${y1}L${x2} ${y2}`, fill: 'none', stroke: opts.color ?? palette.lineStrong, 'stroke-width': opts.thick ? 2 : 1.2 })}${dash}${markerEnd}${markerStart}/>`)
    grow(x1, y1)
    grow(x2, y2)
  }

  const polyline = (points, opts: any = {}) => {
    points = points.filter((point, index) => index === 0 || Math.abs(point[0] - points[index - 1][0]) > 0.01 || Math.abs(point[1] - points[index - 1][1]) > 0.01)
    if (points.length < 2) return
    const d = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point[0]} ${point[1]}`).join('')
    const markerEnd = opts.arrow === 'end' || opts.arrow === 'both' ? ` marker-end="url(#${MARKER})"` : ''
    const markerStart = opts.arrow === 'both' ? ` marker-start="url(#${MARKER})"` : ''
    ops.push(`<path ${svgAttrs({ d, fill: 'none', stroke: opts.color ?? palette.lineStrong, 'stroke-width': opts.thick ? 2 : 1.2 })}${opts.dash ? ' stroke-dasharray="4 3"' : ''}${markerEnd}${markerStart}/>`)
    for (const [x, y] of points) grow(x, y)
  }

  const polygon = (points, opts: any = {}) => {
    if (points.length < 3) return
    const d = `M${points[0][0]} ${points[0][1]}L${points.slice(1).map(point => `${point[0]} ${point[1]}`).join('L')}Z`
    ops.push(`<path ${svgAttrs({ d, fill: opts.fill ?? 'none', stroke: opts.stroke ?? palette.lineStrong, 'stroke-width': 1.2, 'fill-opacity': opts.opacity })}/>`)
    for (const [x, y] of points) grow(x, y)
  }

  const circle = (cx, cy, rx, opts: any = {}) => {
    ops.push(`<ellipse ${svgAttrs({ cx, cy, rx, ry: opts.ry ?? rx, fill: opts.fill ?? 'none', stroke: opts.stroke ?? palette.lineStrong, 'stroke-width': 1.2, 'fill-opacity': opts.opacity })}/>`)
    grow(cx - rx, cy - (opts.ry ?? rx))
    grow(cx + rx, cy + (opts.ry ?? rx))
  }

  const wedge = (cx, cy, radius, start, end, opts: any = {}) => {
    // SVG 弧线起止点重合时退化为不可见零长弧：满圆直接用圆元素绘制。
    if (end - start >= Math.PI * 2 - 1e-6) {
      circle(cx, cy, radius, { fill: opts.fill ?? palette.accent, stroke: palette.paper })
      return
    }
    const x1 = cx + Math.cos(start) * radius
    const y1 = cy + Math.sin(start) * radius
    const x2 = cx + Math.cos(end) * radius
    const y2 = cy + Math.sin(end) * radius
    const large = end - start > Math.PI ? 1 : 0
    const d = `M${cx} ${cy}L${x1} ${y1}A${radius} ${radius} 0 ${large} 1 ${x2} ${y2}Z`
    ops.push(`<path ${svgAttrs({ d, fill: opts.fill ?? palette.accent, stroke: palette.paper, 'stroke-width': 1.5 })}/>`)
    grow(cx - radius, cy - radius)
    grow(cx + radius, cy + radius)
  }

  return {
    kind: 'svg',
    palette,
    metrics: { lineH: 18, padX: 12, padY: 8, gapX: 26, gapY: 18, laneH: 10, sideGap: 10, fontSize: 12.5 },
    textWidth: value => textPx(value),
    wrap: (value, maxWidth) => {
      // 这里只按像素折行，复用 ASCII 的贪心实现即可。
      const words = String(value ?? '').trim().split(/\s+/)
      const lines = []
      let line = ''
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word
        if (textPx(candidate) <= maxWidth) {
          line = candidate
          continue
        }
        if (line) lines.push(line)
        if (textPx(word) <= maxWidth) {
          line = word
          continue
        }
        let chunk = ''
        for (const char of word) {
          if (chunk && textPx(chunk + char) > maxWidth) {
            lines.push(chunk)
            chunk = ''
          }
          chunk += char
        }
        line = chunk
      }
      if (line) lines.push(line)
      return lines.length ? lines : ['']
    },
    clip: (value, maxWidth) => {
      let out = ''
      for (const char of String(value ?? '')) {
        if (out && textPx(out + char) > maxWidth) return `${out}…`
        out += char
      }
      return out
    },
    text,
    rect,
    fill,
    line,
    polyline,
    polygon,
    circle,
    wedge,
    shift(dy) {
      if (!dy) return
      ops.unshift(`<g transform="translate(0 ${dy})">`)
      ops.push('</g>')
      minY += dy
      maxY += dy
    },
    done() {
      if (ops.length === 0) return ''
      const pad = 10
      const width = Math.ceil((Number.isFinite(maxX) ? maxX : 0) + pad)
      const height = Math.ceil((Number.isFinite(maxY) ? maxY : 0) + pad)
      const markerId = `${MARKER}-${nextMarkerSeq++}`
      const defs = `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="${escapeXml(palette.lineStrong)}"/></marker></defs>`
      const body = ops.join('').replace(new RegExp(`url\\(#${MARKER}\\)`, 'g'), `url(#${markerId})`)
      return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="${escapeXml(palette.font)}" font-size="12.5">${defs}${body}</svg>`
    },
  }
}