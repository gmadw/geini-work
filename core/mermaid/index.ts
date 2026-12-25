// mermaid 渲染入口：识别图类型 → 解析成模型 → 用同一份绘制逻辑输出终端字符或 SVG。

import { detectType, prepare, stripTitle } from './source.ts'
import { parseFlowchart } from './parse-flow.ts'
import { parseClassDiagram, parseErDiagram, parseRequirementDiagram, parseStateDiagram } from './parse-uml.ts'
import { parseArchitecture, parseC4, parseUseCase } from './parse-blocks.ts'
import { parseSequence } from './parse-seq.ts'
import { parsePacket, parsePie, parseQuadrant, parseRadar, parseSankey, parseVenn, parseXyChart } from './parse-data.ts'
import { parseGantt, parseGitGraph, parseJourney, parseKanban, parseTimeline } from './parse-plan.ts'
import { parseMindmap } from './mindmap.ts'
import { drawGraph } from './draw-graph.ts'
import { drawSequence } from './draw-seq.ts'
import { drawPie, drawQuadrant } from './draw-charts.ts'
import { drawRadar, drawXyChart } from './draw-plots.ts'
import { drawSankey, drawVenn, drawPacket } from './draw-flows.ts'
import { drawGantt, drawJourney, drawTimeline } from './draw-plan.ts'
import { drawGitGraph, drawKanban } from './draw-boards.ts'
import { drawMindmap } from './mindmap.ts'
import { createAsciiCanvas } from './canvas-ascii.ts'
import { createSvgCanvas } from './canvas-svg.ts'
import { LIGHT } from './palette.ts'
import { TYPE_LABELS } from './text.ts'

const graphDraw = (canvas, model, opts: any) => drawGraph(canvas, model, opts)

const PARSERS = {
  flowchart: parseFlowchart,
  sequence: parseSequence,
  state: parseStateDiagram,
  class: parseClassDiagram,
  er: parseErDiagram,
  requirement: parseRequirementDiagram,
  usecase: parseUseCase,
  c4: parseC4,
  architecture: parseArchitecture,
  gantt: parseGantt,
  timeline: parseTimeline,
  journey: parseJourney,
  kanban: parseKanban,
  gitgraph: parseGitGraph,
  pie: parsePie,
  quadrant: parseQuadrant,
  radar: parseRadar,
  xy: parseXyChart,
  sankey: parseSankey,
  venn: parseVenn,
  packet: parsePacket,
  mindmap: (lines) => parseMindmap(lines.join('\n')),
}

const DRAWERS = {
  flowchart: graphDraw,
  sequence: drawSequence,
  state: graphDraw,
  class: graphDraw,
  er: graphDraw,
  requirement: graphDraw,
  usecase: graphDraw,
  c4: graphDraw,
  architecture: graphDraw,
  gantt: drawGantt,
  timeline: drawTimeline,
  journey: drawJourney,
  kanban: drawKanban,
  gitgraph: drawGitGraph,
  pie: drawPie,
  quadrant: drawQuadrant,
  radar: drawRadar,
  xy: drawXyChart,
  sankey: drawSankey,
  venn: drawVenn,
  packet: drawPacket,
  mindmap: drawMindmap,
}

export const MERMAID_TYPES = Object.keys(PARSERS)

export function isMermaidSource(info, source) {
  const label = String(info ?? '').trim().toLowerCase().split(/\s+/)[0]
  if (label !== 'mermaid' && label !== 'mindmap') return false
  return detectType(prepare(source), label) !== null
}

export function parseMermaid(source, info) {
  const lines = prepare(source)
  const type = detectType(lines, info)
  if (!type || !PARSERS[type]) return null
  const { title, lines: body } = stripTitle(lines)
  const model = PARSERS[type](body, type)
  if (!model) return null
  if (title) model.title = title
  return { type, title: model.title ?? title ?? '', model }
}

function render(source, info, opts: any, makeCanvas) {
  const parsed = parseMermaid(source, info)
  if (!parsed) return null
  const draw = DRAWERS[parsed.type]
  if (!draw) return null
  const canvas = makeCanvas()
  const width = opts.width ?? (canvas.kind === 'ascii' ? 80 : 720)
  const output = draw(canvas, parsed.model, { ...opts, maxWidth: width })
  if (output === null) return null
  if (parsed.title) {
    canvas.shift(canvas.kind === 'ascii' ? 2 : 24)
    canvas.text(canvas.kind === 'ascii' ? 0 : 10, canvas.kind === 'ascii' ? 0 : 10, parsed.title, {
      maxWidth: width,
      color: canvas.palette?.ink,
      bold: canvas.kind === 'svg',
    })
  }
  return { type: parsed.type, label: TYPE_LABELS[parsed.type] ?? parsed.type, canvas }
}

export function mermaidAscii(source, info, opts: any = {}) {
  const result = render(source, info, opts, createAsciiCanvas)
  if (!result) return null
  return { type: result.type, label: result.label, rows: result.canvas.done() }
}

export function mermaidSvg(source, info, opts: any = {}) {
  const result = render(source, info, opts, () => createSvgCanvas(opts.palette ?? LIGHT))
  if (!result) return null
  return { type: result.type, label: result.label, svg: result.canvas.done() }
}

export { TYPE_LABELS }