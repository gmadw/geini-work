// 思维导图：解析 mermaid 缩进语法，排成横向树。纯函数可直接在 Node 里断言。

const SVG_NS = 'http://www.w3.org/2000/svg'
const FONT = 12.5
const PAD_X = 12
const BOX_H = 28
const GAP_Y = 10
const GAP_X = 44
const MARGIN = 14
const MIN_WIDTH = 56
const MAX_LABEL = 60

const WIDE = /[\u1100-\u115f\u2e80-\u4a4f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/

function textWidth(text) {
  let width = 0
  for (const char of String(text)) width += WIDE.test(char) ? FONT : FONT * 0.56
  return width
}

const SHAPES: any[] = [
  [/^\[\[(.*)\]\]$/, 'root'],
  [/^\(\((.*)\)\)$/, 'root'],
  [/^\{\{(.*)\}\}$/, 'node'],
  [/^\[(.*)\]$/, 'node'],
  [/^\((.*)\)$/, 'node'],
  [/^\{(.*)\}$/, 'node'],
]

function shapeOf(text) {
  for (const [shape, kind] of SHAPES) {
    const match = shape.exec(text)
    if (match) return { label: match[1].trim(), shape: kind }
  }
  return null
}

function nodeLabel(raw) {
  const text = String(raw ?? '')
    .replace(/::icon\([^)]*\)/g, '')
    .replace(/:::\s*\S+/g, '')
    .trim()
  const direct = shapeOf(text)
  if (direct) return direct
  const prefixed = /^root\s*(?=[[({])/i.exec(text)
  if (prefixed) {
    const inner = shapeOf(text.slice(prefixed[0].length))
    if (inner) return inner
  }
  return { label: text, shape: 'node' }
}

const clip = text => (text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text)

export function isMindmapSource(info, source) {
  const label = String(info ?? '').trim().toLowerCase()
  if (label === 'mindmap') return true
  if (label !== 'mermaid') return false
  return /^\s*mindmap\b/i.test(String(source ?? ''))
}

export function parseMindmap(source) {
  const entries = []
  for (const line of String(source ?? '').replace(/\r\n/g, '\n').replace(/\t/g, '  ').split('\n')) {
    if (!line.trim()) continue
    if (/^\s*mindmap\b/i.test(line)) continue
    entries.push({ indent: line.length - line.trimStart().length, raw: line.trim() })
  }
  if (entries.length === 0) return null

  const root = { label: '', shape: 'node', children: [] }
  const stack = [{ indent: -1, node: root }]
  for (const entry of entries) {
    const { label, shape } = nodeLabel(entry.raw)
    const node = { label: clip(label), shape, children: [] }
    while (stack.length > 1 && stack[stack.length - 1].indent >= entry.indent) stack.pop()
    stack[stack.length - 1].node.children.push(node)
    stack.push({ indent: entry.indent, node })
  }

  if (root.children.length === 1) {
    const only = root.children[0]
    only.shape = 'root'
    return only
  }
  root.label = '思维导图'
  root.shape = 'root'
  return root
}

export function layoutMindmap(tree) {
  if (!tree) return null
  const nodes = []
  const links = []

  const measure = node => {
    node.width = Math.max(MIN_WIDTH, Math.round(textWidth(node.label)) + PAD_X * 2)
    node.height = BOX_H
    if (node.children.length === 0) {
      node.inner = 0
      node.span = node.height
      return node.span
    }
    let inner = 0
    for (const child of node.children) inner += measure(child)
    inner += GAP_Y * (node.children.length - 1)
    node.inner = inner
    node.span = Math.max(inner, node.height)
    return node.span
  }

  const place = (node, depth, x, top) => {
    node.depth = depth
    node.x = x
    node.y = top + (node.span - node.height) / 2
    nodes.push(node)
    if (node.children.length === 0) return
    let childTop = top + (node.span - node.inner) / 2
    const childX = x + node.width + GAP_X
    for (const child of node.children) {
      place(child, depth + 1, childX, childTop)
      links.push({ from: node, to: child })
      childTop += child.span + GAP_Y
    }
  }

  measure(tree)
  place(tree, 0, MARGIN, MARGIN)

  let right = 0
  let bottom = 0
  for (const node of nodes) {
    right = Math.max(right, node.x + node.width)
    bottom = Math.max(bottom, node.y + node.height)
  }
  return { nodes, links, width: Math.ceil(right + MARGIN), height: Math.ceil(bottom + MARGIN) }
}

const escapeXml = text => String(text)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')

// 导出用的独立 SVG：样式写进属性，脱离页面 CSS 也能打开。
export function mindmapSvg(layout, palette: any = {}) {
  if (!layout) return ''
  const colors = {
    line: palette.line ?? '#cbd2d2',
    box: palette.box ?? '#ffffff',
    boxLine: palette.boxLine ?? '#cbd2d2',
    root: palette.root ?? '#e4f2ec',
    rootLine: palette.rootLine ?? '#0f7a5f',
    text: palette.text ?? '#3a4644',
    rootText: palette.rootText ?? '#131a19',
    font: palette.font ?? 'ui-sans-serif, system-ui, sans-serif',
  }
  const parts = [`<svg xmlns="${SVG_NS}" viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" font-family="${escapeXml(colors.font)}" font-size="${FONT}">`]
  for (const link of layout.links) {
    const x1 = link.from.x + link.from.width
    const y1 = link.from.y + link.from.height / 2
    const x2 = link.to.x
    const y2 = link.to.y + link.to.height / 2
    const bend = (x2 - x1) / 2
    parts.push(`<path d="M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}" fill="none" stroke="${escapeXml(colors.line)}" stroke-width="1.2"/>`)
  }
  for (const node of layout.nodes) {
    const isRoot = node.shape === 'root'
    parts.push(`<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${isRoot ? node.height / 2 : 8}" fill="${escapeXml(isRoot ? colors.root : colors.box)}" stroke="${escapeXml(isRoot ? colors.rootLine : colors.boxLine)}"/>`)
    parts.push(`<text x="${node.x + node.width / 2}" y="${node.y + node.height / 2}" text-anchor="middle" dominant-baseline="central" fill="${escapeXml(isRoot ? colors.rootText : colors.text)}"${isRoot ? ' font-weight="600"' : ''}>${escapeXml(node.label)}</text>`)
  }
  parts.push('</svg>')
  return `<?xml version="1.0" encoding="UTF-8"?>\n${parts.join('')}`
}

export function mindmapFileName(label) {
  const name = String(label ?? '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return `${name || 'mindmap'}.svg`
}

function treeLayout(tree, m) {
  if (!tree) return null
  const nodes = []
  const links = []
  const measure = node => {
    node.w = Math.max(canvasMin(m), canvasText(node.label, m) + m.padX * 2)
    node.h = m.lineH + m.padY * 2
    if (!node.children.length) {
      node.span = node.h
      return node.span
    }
    let inner = 0
    for (const child of node.children) inner += measure(child)
    inner += m.gapY * (node.children.length - 1)
    node.inner = inner
    node.span = Math.max(inner, node.h)
    return node.span
  }
  const canvasMin = metrics => (metrics.lineH === 1 ? 7 : 64)
  const canvasText = (text, metrics) => metrics.textWidth(text)
  const place = (node, depth, x, top) => {
    node.depth = depth
    node.x = x
    node.y = top + (node.span - node.h) / 2
    nodes.push(node)
    if (!node.children.length) return
    let childTop = top + (node.span - node.inner) / 2
    for (const child of node.children) {
      place(child, depth + 1, x + node.w + m.gapX * 2, childTop)
      links.push({ from: node, to: child })
      childTop += child.span + m.gapY
    }
  }
  measure(tree)
  place(tree, 0, m.padX, m.padX)
  const right = Math.max(...nodes.map(node => node.x + node.w))
  const bottom = Math.max(...nodes.map(node => node.y + node.h))
  return { nodes, links, width: right + m.padX, height: bottom + m.padX }
}

export function drawMindmap(canvas, tree, opts = {}) {
  const m = canvas.metrics
  const measured = { ...m, textWidth: canvas.textWidth }
  const layout = treeLayout(tree, measured)
  if (!layout) return null
  const offset = canvas.kind === 'ascii' ? 0.5 : 0
  const gap = canvas.kind === 'ascii' ? 1 : 0
  for (const link of layout.links) {
    const x1 = link.from.x + link.from.w - 1 + gap
    const y1 = link.from.y + link.from.h / 2 - offset
    const x2 = link.to.x - gap
    const y2 = link.to.y + link.to.h / 2 - offset
    const mid = (x1 + x2) / 2
    canvas.polyline([[x1, y1], [mid, y1], [mid, y2], [x2, y2]], { color: canvas.palette?.line })
  }
  for (const node of layout.nodes) {
    const isRoot = node.shape === 'root'
    canvas.rect(node.x, node.y, node.w, node.h, {
      corners: isRoot ? ['╭', '╮', '╰', '╯'] : undefined,
      radius: isRoot ? node.h / 2 : 8,
      fill: canvas.kind === 'svg' ? (isRoot ? canvas.palette.accentSoft : canvas.palette.paper) : undefined,
      stroke: canvas.kind === 'svg' ? (isRoot ? canvas.palette.accent : canvas.palette.lineStrong) : undefined,
    })
    canvas.text(node.x + node.w / 2, node.y + m.padY + (m.lineH - 1) / 2, node.label, {
      align: 'center',
      maxWidth: node.w - m.padX,
      color: canvas.kind === 'svg' ? (isRoot ? canvas.palette.ink : canvas.palette.ink2) : undefined,
      bold: isRoot && canvas.kind === 'svg',
    })
  }
  return layout
}