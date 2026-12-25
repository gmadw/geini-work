// 流程图（flowchart / graph）：节点形状、链式边、边标签、subgraph 分组、方向。

import { addEdge, addNode, createGraph } from './graph.ts'
import { cleanLabel, stripDecorations } from './text.ts'
import { splitList } from './source.ts'

const SHAPES: any[] = [
  [/^\[\[(.*)\]\]$/, 'subroutine'],
  [/^\[\((.*)\)\]$/, 'stadium'],
  [/^\(\((.*)\)\)$/, 'circle'],
  [/^\{\{(.*)\}\}$/, 'hex'],
  [/^\[(.*)\]$/, 'rect'],
  [/^\((.*)\)$/, 'round'],
  [/^\{(.*)\}$/, 'diamond'],
  [/^>(.*)\]$/, 'rect'],
  [/^\[(.*)\]\s*$/, 'rect'],
]

const ARROWS = {
  '-->': { style: 'solid', arrow: 'end' },
  '---': { style: 'solid', arrow: 'none' },
  '-.->': { style: 'dotted', arrow: 'end' },
  '-.-': { style: 'dotted', arrow: 'none' },
  '==>': { style: 'thick', arrow: 'end' },
  '===': { style: 'thick', arrow: 'none' },
  '--x': { style: 'solid', arrow: 'end' },
  '--o': { style: 'solid', arrow: 'end' },
  '<-->': { style: 'solid', arrow: 'both' },
  'o--o': { style: 'solid', arrow: 'none' },
  'x--x': { style: 'solid', arrow: 'none' },
  '~~~': { style: 'invisible', arrow: 'none' },
}

const ARROW_RE = /(<-->|-->|---|-\.+->|-\.+-|==>|===|--[ox]|[ox]--[ox]|~~~)/

function parseNodeToken(raw) {
  let text = stripDecorations(String(raw ?? '').trim())
  const decorated = /^([^\s[({>]+)\s*(.*)$/.exec(text)
  if (!decorated) return null
  const id = decorated[1].replace(/["']/g, '')
  const rest = decorated[2].trim()
  if (!rest) return { id, label: null, shape: null }
  for (const [pattern, shape] of SHAPES) {
    const match = pattern.exec(rest)
    if (match) return { id, label: cleanLabel(match[1]) || id, shape }
  }
  return { id, label: null, shape: null }
}

function splitChain(line) {
  // `A -- 是 --> B` 先统一成 `A -->|是| B`，后面的扫描器只认一种写法。
  const normalized = line
    .replace(/--\s+([^|>-][^|>]*?)\s+-->/g, '-->|$1|')
    .replace(/-\.\s+(.*?)\s+\.->/g, '-.->|$1|')
    .replace(/==\s+(.*?)\s+==>/g, '==>|$1|')
  const parts = []
  let rest = normalized
  while (true) {
    const match = ARROW_RE.exec(rest)
    if (!match) break
    const head = rest.slice(0, match.index).trim()
    let tail = rest.slice(match.index + match[0].length)
    let label = ''
    const tagged = /^\s*\|([^|]*)\|/.exec(tail)
    if (tagged) {
      label = tagged[1].trim()
      tail = tail.slice(tagged[0].length)
    }
    parts.push({ head, arrow: match[1], label })
    rest = tail
  }
  parts.push({ head: rest.trim(), arrow: null, label: '' })
  return parts
}

export function parseFlowchart(lines) {
  const graph: any = createGraph()
  graph.direction = 'TB'
  let group = null
  const groupStack = []

  for (const raw of lines) {
    for (const statement of raw.split(';')) {
      const line = statement.trim()
      if (!line) continue
      if (/^(flowchart|graph)\b/i.test(line)) {
        const dir = /\b(TB|TD|BT|LR|RL)\b/i.exec(line)
        if (dir) graph.direction = dir[1].toUpperCase() === 'TD' ? 'TB' : dir[1].toUpperCase()
        continue
      }
      const direction = /^direction\s+(TB|TD|BT|LR|RL)$/i.exec(line)
      if (direction) {
        graph.direction = direction[1].toUpperCase()
        continue
      }
      const sub = /^subgraph\s+(.*)$/i.exec(line)
      if (sub) {
        let label = sub[1].trim()
        let id = label
        const named = /^([^\s[]+)\s*\[(.*)\]$/.exec(label)
        if (named) {
          id = named[1]
          label = cleanLabel(named[2])
        } else {
          label = cleanLabel(label)
        }
        group = { id, label: label || id, nodes: [] }
        graph.groups.push(group)
        groupStack.push(group)
        continue
      }
      if (/^end$/i.test(line)) {
        groupStack.pop()
        group = groupStack[groupStack.length - 1] ?? null
        continue
      }

      const parts = splitChain(line)
      const nodes = []
      for (const part of parts) {
        if (!part.head) continue
        const list = splitList(part.head).map(token => parseNodeToken(token)).filter(Boolean)
        nodes.push({ nodes: list, arrow: part.arrow, label: part.label })
      }
      for (const item of nodes) {
        for (const node of item.nodes) {
          const created = addNode(graph, node.id, { label: node.label, shape: node.shape })
          if (created && group && !group.nodes.includes(created.id)) group.nodes.push(created.id)
        }
      }
      for (let index = 1; index < nodes.length; index++) {
        const from = nodes[index - 1]
        const to = nodes[index]
        // 箭头记在「离开的那一端」上：`A -->|是| B` 的箭头与标签都存在 A 这一段。
        const spec = ARROWS[from.arrow] ?? ARROWS['-->']
        for (const source of from.nodes) {
          for (const target of to.nodes) {
            addEdge(graph, source.id, target.id, { label: from.label, ...spec })
          }
        }
      }
    }
  }
  return graph
}