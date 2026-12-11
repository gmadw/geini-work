// 计划类图：甘特图、时间线、用户旅程、看板、Git 图。

import { cleanLabel } from './text.js'

const DAY = 86_400_000

function dayOf(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? '').trim())
  if (!match) return null
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY
}

function duration(text) {
  const match = /^(\d+(?:\.\d+)?)\s*(d|w|h|m)$/i.exec(String(text ?? '').trim())
  if (!match) return null
  const value = Number(match[1])
  const unit = match[2].toLowerCase()
  if (unit === 'w') return value * 7
  if (unit === 'h') return Math.max(1, value / 8)
  if (unit === 'm') return Math.max(1, value / (60 * 8))
  return value
}

export function parseGantt(lines) {
  const tasks = []
  const byId = new Map()
  let section = '默认'
  let previous = null
  for (const raw of lines) {
    const line = raw.trim()
    if (/^gantt\b/i.test(line)) continue
    if (/^(dateFormat|axisFormat|tickInterval|todayMarker|excludes|includes|weekday)\b/i.test(line)) continue
    const header = /^section\s+(.+)$/i.exec(line)
    if (header) {
      section = cleanLabel(header[1])
      continue
    }
    const colon = line.indexOf(':')
    if (colon === -1) continue
    const label = cleanLabel(line.slice(0, colon))
    const fields = line.slice(colon + 1).split(',').map(field => field.trim()).filter(Boolean)
    let id = ''
    let start = null
    let span = null
    let done = false
    let active = false
    let crit = false
    let milestone = false
    const rest = []
    for (const field of fields) {
      const lower = field.toLowerCase()
      if (lower === 'done') done = true
      else if (lower === 'active') active = true
      else if (lower === 'crit') crit = true
      else if (lower === 'milestone') milestone = true
      else if (dayOf(field) !== null) {
        if (start === null) start = dayOf(field)
        else span = span ?? dayOf(field)
      } else if (duration(field) !== null) span = duration(field)
      else if (lower.startsWith('after ')) start = { after: field.slice(6).trim() }
      else rest.push(field)
    }
    for (const field of rest) {
      if (!id && byId.has(field) === false) id = field
      else if (start === null && dayOf(field) !== null) start = dayOf(field)
      else if (span === null && duration(field) !== null) span = duration(field)
    }
    if (start === null || typeof start === 'object') {
      const anchor = start?.after ? byId.get(start.after) : previous
      start = anchor ? anchor.end : 0
    }
    const length = milestone ? 0 : (span ?? 1)
    const task = { id: id || label, label, section, start, end: start + length, done, active, crit, milestone }
    tasks.push(task)
    byId.set(task.id, task)
    previous = task
  }
  if (!tasks.length) return null
  const min = Math.min(...tasks.map(task => task.start))
  const max = Math.max(...tasks.map(task => task.end), min + 1)
  return { tasks, min, max }
}

export function parseTimeline(lines) {
  const sections = []
  let section = { name: '', periods: [] }
  sections.push(section)
  for (const raw of lines) {
    const line = raw.trim()
    if (/^timeline\b/i.test(line)) continue
    const header = /^section\s+(.+)$/i.exec(line)
    if (header) {
      section = { name: cleanLabel(header[1]), periods: [] }
      sections.push(section)
      continue
    }
    const parts = line.split(':').map(part => cleanLabel(part))
    if (parts.length < 2) continue
    section.periods.push({ label: parts[0], events: parts.slice(1).filter(Boolean) })
  }
  const filled = sections.filter(item => item.periods.length)
  return filled.length ? { sections: filled } : null
}

export function parseJourney(lines) {
  const sections = []
  let section = { name: '', tasks: [] }
  sections.push(section)
  for (const raw of lines) {
    const line = raw.trim()
    if (/^journey\b/i.test(line)) continue
    const header = /^section\s+(.+)$/i.exec(line)
    if (header) {
      section = { name: cleanLabel(header[1]), tasks: [] }
      sections.push(section)
      continue
    }
    const parts = line.split(':').map(part => part.trim())
    if (parts.length < 2) continue
    const score = Number(parts[1])
    if (!Number.isFinite(score)) continue
    section.tasks.push({
      label: cleanLabel(parts[0]),
      score: Math.max(1, Math.min(5, score)),
      actors: (parts[2] ?? '').split(',').map(name => cleanLabel(name)).filter(Boolean),
    })
  }
  const filled = sections.filter(item => item.tasks.length)
  return filled.length ? { sections: filled } : null
}

export function parseKanban(lines) {
  const columns = []
  let column = null
  let columnIndent = null
  for (const raw of lines) {
    const line = raw.trim()
    if (/^kanban\b/i.test(line)) continue
    const def = /^(\w+)\s*\[(.*)\]$/.exec(line)
    if (def) {
      const indent = raw.length - raw.trimStart().length
      // mermaid 的看板里列和卡片都缩进，靠缩进深浅区分：最浅的一层是列。
      if (columnIndent === null || indent <= columnIndent) {
        columnIndent = indent
        column = { id: def[1], label: cleanLabel(def[2]), cards: [] }
        columns.push(column)
      } else {
        column.cards.push(cleanLabel(def[2]))
      }
      continue
    }
    if (column && line.startsWith('[')) continue
    if (column && !/^\w+\s*\[/.test(line)) column.cards.push(cleanLabel(line))
  }
  return columns.length ? { columns } : null
}

export function parseGitGraph(lines) {
  const model = { branches: [], ops: [], current: 'main' }
  const ensure = name => {
    if (!model.branches.includes(name)) model.branches.push(name)
  }
  ensure('main')
  for (const raw of lines) {
    const line = raw.trim()
    if (/^gitGraph\b/i.test(line)) continue
    const branch = /^branch\s+(\S+)/i.exec(line)
    if (branch) {
      ensure(branch[1])
      model.ops.push({ kind: 'branch', branch: branch[1] })
      continue
    }
    const checkout = /^checkout\s+(\S+)/i.exec(line)
    if (checkout) {
      ensure(checkout[1])
      model.current = checkout[1]
      model.ops.push({ kind: 'checkout', branch: checkout[1] })
      continue
    }
    const merge = /^merge\s+(\S+)(?:\s+id:\s*"([^"]*)")?/i.exec(line)
    if (merge) {
      ensure(merge[1])
      model.ops.push({ kind: 'merge', branch: merge[1], id: merge[2] ?? '' })
      continue
    }
    const cherry = /^cherry-pick\b/i.exec(line)
    if (cherry) {
      model.ops.push({ kind: 'cherry', branch: model.current })
      continue
    }
    const commit = /^commit(?:\s+(.*))?$/i.exec(line)
    if (commit) {
      const attrs = commit[1] ?? ''
      model.ops.push({
        kind: 'commit',
        branch: model.current,
        id: /id:\s*"([^"]*)"/i.exec(attrs)?.[1] ?? '',
        tag: /tag:\s*"([^"]*)"/i.exec(attrs)?.[1] ?? '',
        type: /type:\s*(\w+)/i.exec(attrs)?.[1]?.toUpperCase() ?? '',
      })
    }
  }
  return model.ops.length ? model : null
}