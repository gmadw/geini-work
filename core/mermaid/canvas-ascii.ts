// 终端画布：稀疏单元格网格，存的是「连线方向位」而不是字符，输出时再决定拐角/交叉用哪个框线符。
// 这样任意顺序画线都能得到 ┌ ┬ ┼ 这类正确收口，文字与箭头则直接占格。

import { cellClip, cellWidth, wrapText } from './text.ts'
import { charWidth } from '../text/width.ts'

const UP = 1
const DOWN = 2
const LEFT = 4
const RIGHT = 8

const GLYPH = {
  [LEFT | RIGHT]: '─',
  [UP | DOWN]: '│',
  [RIGHT | DOWN]: '┌',
  [LEFT | DOWN]: '┐',
  [RIGHT | UP]: '└',
  [LEFT | UP]: '┘',
  [LEFT | RIGHT | DOWN]: '┬',
  [LEFT | RIGHT | UP]: '┴',
  [UP | DOWN | RIGHT]: '├',
  [UP | DOWN | LEFT]: '┤',
  [UP | DOWN | LEFT | RIGHT]: '┼',
  [RIGHT]: '─',
  [LEFT]: '─',
  [DOWN]: '│',
  [UP]: '│',
}

function blank() {
  return { bits: 0, ch: null, cont: false }
}

export function createAsciiCanvas() {
  const cells = new Map()
  let maxX = 0
  let maxY = 0

  const cellAt = (x, y) => {
    let row = cells.get(y)
    if (!row) {
      row = new Map()
      cells.set(y, row)
    }
    let cell = row.get(x)
    if (!cell) {
      cell = blank()
      row.set(x, cell)
    }
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    return cell
  }

  const putChar = (x, y, char) => {
    const cx = Math.round(x)
    const cy = Math.round(y)
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx < 0 || cy < 0) return
    const cell = cellAt(cx, cy)
    cell.bits = 0
    cell.ch = char
    cell.cont = false
    if (char === '') cell.cont = true
    if (char && charWidth(char) === 2) {
      const next = cellAt(cx + 1, cy)
      next.bits = 0
      next.ch = ''
      next.cont = true
    }
  }

  const putBits = (x, y, bits) => {
    const cx = Math.round(x)
    const cy = Math.round(y)
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx < 0 || cy < 0) return
    const cell = cellAt(cx, cy)
    // 虚线分组框允许被实线穿过：把虚线段换成连线方向，交叉处自然收口。
    if (cell.ch !== null && cell.ch !== '┄' && cell.ch !== '┆') return
    cell.ch = null
    cell.bits |= bits
  }

  const text = (x, y, value, opts: any = {}) => {
    let content = String(value ?? '')
    const width = opts.maxWidth ? Math.max(0, opts.maxWidth) : Infinity
    if (opts.clip !== false && cellWidth(content) > width) content = `${cellClip(content, Math.max(0, width - 1))}…`
    const total = cellWidth(content)
    let start = Math.round(x)
    if (opts.align === 'center') start = Math.round(x - total / 2)
    else if (opts.align === 'right') start = Math.round(x - total)
    let cursor = start
    for (const char of content) {
      const size = charWidth(char)
      if (size === 0) continue
      putChar(cursor, y, char)
      cursor += size
    }
    return total
  }

  const rect = (x, y, width, height, opts: any = {}) => {
    const w = Math.max(2, Math.round(width))
    const h = Math.max(2, Math.round(height))
    const left = Math.round(x)
    const top = Math.round(y)
    const right = left + w - 1
    const bottom = top + h - 1
    if (opts.fill) {
      for (let row = top + 1; row < bottom; row++) {
        for (let col = left + 1; col < right; col++) putChar(col, row, opts.fill)
      }
    }
    if (opts.dash) {
      for (let col = left; col <= right; col++) {
        if (col === left || col === right) continue
        putChar(col, top, '┄')
        if (bottom !== top) putChar(col, bottom, '┄')
      }
      for (let row = top + 1; row < bottom; row++) {
        putChar(left, row, '┆')
        putChar(right, row, '┆')
      }
      const corners = opts.corners ?? ['┌', '┐', '└', '┘']
      putChar(left, top, corners[0])
      putChar(right, top, corners[1])
      putChar(left, bottom, corners[2])
      putChar(right, bottom, corners[3])
      return
    }
    if (opts.corners) {
      // 圆角/菱形这类装饰性拐角用字面字符，内部边线仍然可以连进来。
      putChar(left, top, opts.corners[0])
      putChar(right, top, opts.corners[1])
      putChar(left, bottom, opts.corners[2])
      putChar(right, bottom, opts.corners[3])
    } else {
      putBits(left, top, RIGHT | DOWN)
      putBits(right, top, LEFT | DOWN)
      putBits(left, bottom, RIGHT | UP)
      putBits(right, bottom, LEFT | UP)
    }
    for (let col = left + 1; col < right; col++) {
      putBits(col, top, LEFT | RIGHT)
      putBits(col, bottom, LEFT | RIGHT)
    }
    for (let row = top + 1; row < bottom; row++) {
      putBits(left, row, UP | DOWN)
      putBits(right, row, UP | DOWN)
    }
  }

  const fill = (x, y, width, height, char) => {
    for (let row = 0; row < Math.round(height); row++) {
      for (let col = 0; col < Math.round(width); col++) putChar(x + col, y + row, char)
    }
  }

  const arrowAt = (x, y, dx, dy) => {
    if (Math.abs(dx) >= Math.abs(dy)) putChar(x, y, dx >= 0 ? '▶' : '◀')
    else putChar(x, y, dy >= 0 ? '▼' : '▲')
  }

  const line = (x1, y1, x2, y2, opts: any = {}) => {
    const left = Math.round(x1)
    const top = Math.round(y1)
    const right = Math.round(x2)
    const bottom = Math.round(y2)
    if (opts.dash) {
      const steps = Math.max(Math.abs(right - left), Math.abs(bottom - top))
      for (let step = 0; step <= steps; step += 2) {
        putChar(left + ((right - left) * step) / steps, top + ((bottom - top) * step) / steps, '·')
      }
      if (opts.arrow === 'end' || opts.arrow === 'both') arrowAt(right, bottom, right - left, bottom - top)
      return
    }
    const inset = Math.max(0, opts.arrowInset ?? 0)
    if (bottom === top) {
      const dir = right >= left ? 1 : -1
      const stop = right - dir * inset
      const from = Math.min(left, stop)
      const to = Math.max(left, stop)
      for (let x = from; x <= to; x++) {
        const bits = (x === from ? RIGHT : LEFT) | (x === to ? LEFT : RIGHT)
        putBits(x, top, bits)
      }
    } else if (right === left) {
      const from = Math.min(top, bottom)
      const to = Math.max(top, bottom)
      for (let y = from; y <= to; y++) {
        const bits = (y === from ? DOWN : UP) | (y === to ? UP : DOWN)
        putBits(left, y, bits)
      }
    } else {
      const steps = Math.max(Math.abs(right - left), Math.abs(bottom - top))
      for (let step = 0; step <= steps; step++) {
        const x = Math.round(left + ((right - left) * step) / steps)
        const y = Math.round(top + ((bottom - top) * step) / steps)
        const char = bottom > top ? (right > left ? '╲' : '╱') : right > left ? '╱' : '╲'
        putChar(x, y, char)
      }
    }
    const horizontal = Math.abs(right - left) >= Math.abs(bottom - top)
    const hx = horizontal ? right - Math.sign(right - left) * inset : right
    // 起始箭头同样要留 inset，否则会落在节点边框格上被随后画出的边框覆盖。
    const sx = horizontal ? left + Math.sign(right - left) * inset : left
    const sy = horizontal ? top : top + Math.sign(bottom - top) * inset
    if (opts.arrow === 'end' || opts.arrow === 'both') arrowAt(hx, bottom, right - left, bottom - top)
    if (opts.arrow === 'both' || opts.arrow === 'start') arrowAt(sx, sy, left - right, top - bottom)
  }

  const polyline = (points, opts: any = {}) => {
    const segments = []
    for (let index = 1; index < points.length; index++) {
      const start = points[index - 1]
      const end = points[index]
      if (Math.round(start[0]) === Math.round(end[0]) && Math.round(start[1]) === Math.round(end[1])) continue
      segments.push(index)
    }
    // 双向箭头只能在整条折线起点与终点各画一次，不能交给中间折点或最后一段的起点。
    for (const index of segments) {
      const start = points[index - 1]
      const end = points[index]
      const isLast = index === segments[segments.length - 1]
      const isFirst = index === segments[0]
      const arrow = isLast
        ? (opts.arrow === 'both' ? 'end' : opts.arrow)
        : (isFirst && opts.arrow === 'both' ? 'start' : undefined)
      line(start[0], start[1], end[0], end[1], { ...opts, arrow })
    }
  }

  const circle = (cx, cy, radius) => {
    const steps = Math.max(24, Math.round(radius * 6))
    for (let step = 0; step < steps; step++) {
      const angle = (step / steps) * Math.PI * 2
      putChar(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius * 0.55, '·')
    }
  }

  return {
    kind: 'ascii',
    metrics: { lineH: 1, padX: 2, padY: 1, gapX: 4, gapY: 1, laneH: 1, sideGap: 2, fontSize: 12.5 },
    textWidth: cellWidth,
    wrap: (value, maxWidth) => wrapText(value, maxWidth, cellWidth),
    clip: (value, maxWidth) => cellClip(value, maxWidth),
    text,
    rect,
    fill,
    line,
    polyline,
    circle,
    shift(dy) {
      if (!dy) return
      const moved = new Map()
      for (const [y, row] of cells) moved.set(y + dy, row)
      cells.clear()
      for (const [y, row] of moved) cells.set(y, row)
      maxY += dy
    },
    done() {
      if (cells.size === 0) return ['']
      const rows = []
      for (let y = 0; y <= maxY; y++) {
        const row = cells.get(y)
        if (!row) {
          rows.push('')
          continue
        }
        let out = ''
        for (let x = 0; x <= maxX; x++) {
          const cell = row.get(x)
          if (!cell) {
            out += ' '
            continue
          }
          if (cell.cont) continue
          if (cell.ch !== null) out += cell.ch
          else if (cell.bits) out += GLYPH[cell.bits] ?? '·'
          else out += ' '
        }
        rows.push(out.replace(/\s+$/, ''))
      }
      while (rows.length > 1 && rows[rows.length - 1] === '') rows.pop()
      while (rows.length > 1 && rows[0] === '') rows.shift()
      return rows
    },
  }
}