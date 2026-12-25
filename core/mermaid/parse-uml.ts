// UML 家族：类图、状态图、ER 图、需求图。它们都能归约成「节点 + 带标签的边」。

import { addEdge, addNode, createGraph } from './graph.ts'
import { cleanLabel } from './text.ts'

const CLASS_RELATIONS = ['<|--', '<|..', '--|>', '..|>', '*--', '--*', 'o--', '--o', '-->', '<--', '..>', '<..', '--', '..']

function relationStyle(token) {
  if (token.includes('..')) return 'dotted'
  return 'solid'
}

function arrowOf(token) {
  if (token === '<|--' || token === '<|..' || token === '<--' || token === '<..') return 'start'
  if (token === '--' || token === '..') return 'none'
  return 'end'
}

function classRelation(line, graph: any) {
  const body = line.replace(/:\s*[^:]*$/, '').trim()
  const tokens = body.split(/\s+/)
  const index = tokens.findIndex(token => CLASS_RELATIONS.includes(token))
  if (index <= 0 || index >= tokens.length - 1) return false
  const from = tokens[0].replace(/["']/g, '')
  const to = tokens[tokens.length - 1].replace(/["']/g, '')
  const startMark = /^".*"$/.test(tokens[index - 1] ?? '') ? tokens[index - 1].replace(/"/g, '') : ''
  const endMark = /^".*"$/.test(tokens[index + 1] ?? '') ? tokens[index + 1].replace(/"/g, '') : ''
  const label = /:\s*(.+)$/.exec(line)?.[1]?.trim() ?? ''
  addNode(graph, from)
  addNode(graph, to)
  const arrow = arrowOf(tokens[index])
  // `A <|-- B` 表示 B 继承 A：箭头画在 A 上，布局也按 B→A 走。
  const reversed = arrow === 'start'
  addEdge(graph, reversed ? to : from, reversed ? from : to, {
    label,
    style: relationStyle(tokens[index]),
    arrow: reversed ? 'end' : arrow,
    startMark: reversed ? endMark : startMark,
    endMark: reversed ? startMark : endMark,
  })
  return true
}

export function parseClassDiagram(lines) {
  const graph: any = createGraph()
  graph.direction = 'TB'
  let current = null
  for (const raw of lines) {
    const line = raw.trim()
    if (/^classDiagram\b/i.test(line)) continue
    const direction = /^direction\s+(TB|LR)$/i.exec(line)
    if (direction) {
      graph.direction = direction[1].toUpperCase()
      continue
    }
    const open = /^class\s+("?[^"{]+"?)\s*(\{)?$/.exec(line)
    if (open) {
      const name = cleanLabel(open[1])
      current = addNode(graph, name, { label: name, shape: 'rect' })
      current.members = []
      if (!open[2]) current = null
      continue
    }
    if (current) {
      if (line === '}') {
        current = null
        continue
      }
      current.members.push(line.replace(/^[+\-#~]\s*/, ''))
      continue
    }
    if (classRelation(line, graph)) continue
    const annotation = /^<<(.+)>>\s*(\S+)$/.exec(line)
    if (annotation) addNode(graph, annotation[2], { label: annotation[2], members: [annotation[1]] })
  }
  return graph
}

const CARDINALITY = {
  '||': '1',
  '|o': '0..1',
  'o|': '0..1',
  '}|': '1..*',
  '|{': '1..*',
  '}o': '0..*',
  'o{': '0..*',
}

export function parseErDiagram(lines) {
  const graph: any = createGraph()
  graph.direction = 'TB'
  let current = null
  for (const raw of lines) {
    const line = raw.trim()
    if (/^erDiagram\b/i.test(line)) continue
    if (current) {
      if (line === '}') {
        current = null
        continue
      }
      current.members.push(line)
      continue
    }
    const entity = /^(\w+)\s*\{\s*$/.exec(line)
    if (entity) {
      current = addNode(graph, entity[1], { shape: 'rect' })
      current.members = []
      continue
    }
    const relation = /^(\w+)\s+([|}{o]{2})--([|}{o]{2})\s+(\w+)\s*(?::\s*(.*))?$/.exec(line)
    if (relation) {
      const [, from, left, right, to, label] = relation
      addEdge(graph, from, to, {
        label: (label ?? '').trim(),
        style: 'solid',
        arrow: 'end',
        startMark: CARDINALITY[left] ?? left,
        endMark: CARDINALITY[right] ?? right,
      })
      continue
    }
    const bare = /^(\w+)\s+([|}{o]{2})--([|}{o]{2})\s+(\w+)/.exec(line)
    if (bare) addEdge(graph, bare[1], bare[4], { style: 'solid' })
  }
  return graph
}

export function parseStateDiagram(lines) {
  const graph: any = createGraph()
  graph.direction = 'TB'
  const points = new Map()
  const stateNode = (raw, description = '') => {
    const name = cleanLabel(raw)
    if (name === '[*]') {
      const id = description === 'end' ? '*end*' : '*start*'
      if (!points.has(id)) {
        const point = addNode(graph, id, { label: '', shape: 'point' })
        if (point) point.end = description === 'end'
      }
      points.set(id, true)
      return id
    }
    const existing = graph.nodes.get(name)
    if (existing && description) existing.label = description
    else addNode(graph, name, description ? { label: description } : undefined)
    return name
  }

  let current = null
  for (const raw of lines) {
    const line = raw.trim()
    if (/^stateDiagram(-v2)?\b/i.test(line)) continue
    const direction = /^direction\s+(TB|LR)$/i.exec(line)
    if (direction) {
      graph.direction = direction[1].toUpperCase()
      continue
    }
    const state = /^state\s+(?:"([^"]+)"\s+as\s+)?(\w+)\s*(.*)$/.exec(line)
    if (state) {
      const id = state[2]
      if (state[1]) addNode(graph, id, { label: state[1] })
      else addNode(graph, id)
      if (state[3].trim() === '{') {
        current = { id, label: state[1] ?? '' }
      }
      continue
    }
    if (current) {
      if (line === '}') {
        current = null
        continue
      }
      const inner = line.replace(/^state\s+/, '')
      const transition = /^(\S+)\s*-->\s*(\S+)\s*(?::\s*(.*))?$/.exec(inner)
      if (transition) {
        const from = transition[1] === '[*]' ? stateNode('[*]') : stateNode(transition[1], current.label ? transition[1] : '')
        const to = transition[2] === '[*]' ? stateNode('[*]', 'end') : stateNode(transition[2])
        addEdge(graph, from, to, { label: (transition[3] ?? '').trim(), style: 'solid' })
      }
      continue
    }
    const transition = /^(\S+)\s*-->\s*(\S+)\s*(?::\s*(.*))?$/.exec(line)
    if (transition) {
      const from = transition[1] === '[*]' ? stateNode('[*]') : stateNode(transition[1])
      const to = transition[2] === '[*]' ? stateNode('[*]', 'end') : stateNode(transition[2])
      addEdge(graph, from, to, { label: (transition[3] ?? '').trim(), style: 'solid' })
    }
  }
  return graph
}

export function parseRequirementDiagram(lines) {
  const graph: any = createGraph()
  let current = null
  for (const raw of lines) {
    const line = raw.trim()
    if (/^requirementDiagram\b/i.test(line)) continue
    if (current) {
      if (line === '}') {
        current = null
        continue
      }
      const field = /^(\w+)\s*:\s*(.+)$/.exec(line)
      if (field) current.members.push(`${field[1]}: ${cleanLabel(field[2])}`)
      continue
    }
    const block = /^(requirement|element|functionalRequirement|performanceRequirement|interfaceRequirement|physicalRequirement|designConstraint)\s+(\w+)\s*\{/.exec(line)
    if (block) {
      const label = block[2]
      current = addNode(graph, label, { label, members: [], shape: 'rect' })
      continue
    }
    const relation = /^(\w+)\s+-\s*([\w]+)\s*->\s*(\w+)/.exec(line)
    if (relation) {
      addEdge(graph, relation[1], relation[3], { label: relation[2], style: 'solid' })
    }
  }
  return graph
}