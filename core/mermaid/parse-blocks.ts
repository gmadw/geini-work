// 用例图、C4、架构图：都是「参与者/组件 + 关系」，语法不同但可以归约到同一张图。

import { addEdge, addNode, createGraph } from './graph.ts'
import { cleanLabel } from './text.ts'

function splitArgs(text) {
  const args = []
  let current = ''
  let quote = ''
  let depth = 0
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = ''
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ',' && depth === 0) {
      args.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) args.push(current.trim())
  return args
}

const C4_SHAPES = {
  person: 'round',
  person_ext: 'round',
  system: 'rect',
  system_ext: 'rect',
  system_db: 'rect',
  container: 'rect',
  container_db: 'rect',
  component: 'rect',
  node: 'rect',
}

export function parseC4(lines) {
  const graph: any = createGraph()
  graph.direction = 'TB'
  const groupStack = []
  for (const raw of lines) {
    const line = raw.trim()
    if (/^C4(Context|Container|Component|Dynamic|Deployment)\b/i.test(line)) continue
    if (line.startsWith('}')) {
      groupStack.pop()
      continue
    }
    const boundary = /^(System_Boundary|Container_Boundary|Boundary|Enterprise_Boundary)\s*\((.*)\)\s*\{?/i.exec(line)
    if (boundary) {
      const args = splitArgs(boundary[2])
      const group = { id: args[0] ?? 'boundary', label: cleanLabel(args[1] ?? args[0] ?? 'Boundary'), nodes: [] }
      graph.groups.push(group)
      groupStack.push(group)
      continue
    }
    const relation = /^(Rel|BiRel|Rel_Back|Rel_Neighbor)\s*\((.*)\)/i.exec(line)
    if (relation) {
      const args = splitArgs(relation[2])
      if (args.length >= 2) {
        addEdge(graph, args[0], args[1], {
          label: cleanLabel(args[2] ?? ''),
          arrow: relation[1].toLowerCase().includes('bir') ? 'both' : 'end',
          style: relation[1].toLowerCase().includes('back') ? 'dotted' : 'solid',
        })
      }
      continue
    }
    const node = /^([A-Za-z_]\w*)\s*\((.*)\)/i.exec(line)
    if (!node) continue
    const kind = node[1].toLowerCase()
    const args = splitArgs(node[2])
    if (!args.length) continue
    const id = args[0]
    const label = cleanLabel(args[1] ?? id)
    const created = addNode(graph, id, {
      label,
      shape: C4_SHAPES[kind] ?? 'rect',
      members: args[2] ? [cleanLabel(args[2])] : [],
    })
    const group = groupStack[groupStack.length - 1]
    if (created && group && !group.nodes.includes(id)) group.nodes.push(id)
  }
  return graph
}

export function parseUseCase(lines) {
  const graph: any = createGraph()
  graph.direction = 'TB'
  let group = null
  for (const raw of lines) {
    const line = raw.trim()
    if (/^(usecase-beta|usecase)\b/i.test(line)) continue
    if (line === '}') {
      group = null
      continue
    }
    const box = /^(system|rectangle)\s+("?[^"{]+"?)\s*\{?$/i.exec(line)
    if (box) {
      graph.groups.push({
        id: cleanLabel(box[2]),
        label: cleanLabel(box[2]) || '系统',
        nodes: [],
      })
      group = graph.groups[graph.groups.length - 1]
      continue
    }
    const actor = /^actor\s+(?:"([^"]+)"\s+as\s+)?(\S+)$/i.exec(line)
    if (actor) {
      const id = actor[2] ?? actor[1]
      const created = addNode(graph, id, { label: cleanLabel(actor[1] ?? id), shape: 'round' })
      if (group && created && !group.nodes.includes(id)) group.nodes.push(id)
      continue
    }
    const uc = /^usecase\s+(?:"([^"]+)"|\(([^)]+)\))\s*(?:as\s+(\S+))?$/i.exec(line)
    if (uc) {
      const label = cleanLabel(uc[1] ?? uc[2])
      const id = uc[3] ?? label
      const created = addNode(graph, id, { label, shape: 'round' })
      if (group && created && !group.nodes.includes(id)) group.nodes.push(id)
      continue
    }
    const relation = /^(\S+)\s*(-{2,3}>|\.{2}>|--)\s*(\S+)\s*(?::\s*(.*))?$/.exec(line)
    if (relation) {
      addEdge(graph, relation[1], relation[3], {
        label: (relation[4] ?? '').trim(),
        style: relation[2].startsWith('.') ? 'dotted' : 'solid',
        arrow: relation[2].startsWith('--') && relation[2] === '--' ? 'none' : 'end',
      })
    }
  }
  return graph
}

export function parseArchitecture(lines) {
  const graph: any = createGraph()
  graph.direction = 'TB'
  const groupStack = []
  for (const raw of lines) {
    const line = raw.trim()
    if (/^architecture(-beta)?\b/i.test(line)) continue
    if (line === '}') {
      groupStack.pop()
      continue
    }
    const group = /^group\s+([^\s(\[]+)\s*(?:\(([^)]*)\))?\s*(?:\[([^\]]*)\])?\s*\{?$/i.exec(line)
    if (group) {
      const item = { id: group[1], label: cleanLabel(group[3] ?? group[1]), nodes: [] }
      graph.groups.push(item)
      groupStack.push(item)
      continue
    }
    const node = /^(service|junction|database|server|disk)\s+([^\s(\[]+)\s*(?:\(([^)]*)\))?\s*(?:\[([^\]]*)\])?/i.exec(line)
    if (node) {
      const id = node[2]
      const created = addNode(graph, id, { label: cleanLabel(node[4] ?? id), shape: node[1].toLowerCase() === 'junction' ? 'point' : 'rect' })
      const parent = groupStack[groupStack.length - 1]
      if (created && parent && !parent.nodes.includes(id)) parent.nodes.push(id)
      continue
    }
    const edge = /^([^\s:]+)(?::[RLTB])?\s*(-{2,3}>|<{2,3}-)\s*(?:[RLTB]:)?([^\s:]+)/.exec(line)
    if (edge) {
      addEdge(graph, edge[1], edge[3], {
        style: 'solid',
        arrow: edge[2].startsWith('<') ? 'both' : 'end',
      })
    }
  }
  return graph
}