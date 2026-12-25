// 时序图：参与者、消息、注释、loop/alt/opt 等分块。

import { cleanLabel } from './text.ts'

const MESSAGE = /^(\S+?)\s*(<<-->>|<<->>|-->>|->>|-->|->|--x|-x|--\)|-\))\s*(\S+?)\s*:\s*(.*)$/
const BLOCK = /^(loop|alt|opt|par|critical|break|rect|else)\b\s*(.*)$/i

function arrowSpec(token) {
  return {
    style: token.startsWith('--') || token.startsWith('<<') ? 'dotted' : 'solid',
    head: token.endsWith('>>') ? 'filled' : token.endsWith('x') ? 'cross' : token.endsWith(')') ? 'open' : 'open',
  }
}

export function parseSequence(lines) {
  const participants = []
  const byId = new Map()
  const items = []
  let autoNumber = 0
  let counter = 0
  const ensure = (id, label?) => {
    const key = String(id ?? '').trim()
    if (!key) return null
    if (!byId.has(key)) {
      const person = { id: key, label: cleanLabel(label ?? key) || key, actor: false }
      byId.set(key, person)
      participants.push(person)
    }
    return byId.get(key)
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (/^sequenceDiagram\b/i.test(line)) continue
    if (/^autonumber\b/i.test(line)) {
      autoNumber = 1
      continue
    }
    if (/^(activate|deactivate|destroy)\b/i.test(line)) continue
    const participant = /^(participant|actor)\s+(\S+)(?:\s+as\s+(.+))?$/i.exec(line)
    if (participant) {
      const person = ensure(participant[2], participant[3])
      if (person) person.actor = participant[1].toLowerCase() === 'actor'
      continue
    }
    const note = /^Note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i.exec(line)
    if (note) {
      const ids = note[2].split(',').map(part => part.trim()).filter(Boolean)
      ids.forEach(id => ensure(id))
      items.push({ kind: 'note', side: note[1].toLowerCase(), ids, text: cleanLabel(note[3]) })
      continue
    }
    const block = BLOCK.exec(line)
    if (block) {
      const type = block[1].toLowerCase()
      if (type === 'else') {
        items.push({ kind: 'divider', label: cleanLabel(block[2]) || 'else' })
        continue
      }
      items.push({ kind: 'blockStart', type, label: cleanLabel(block[2]) })
      continue
    }
    if (/^end$/i.test(line)) {
      items.push({ kind: 'blockEnd' })
      continue
    }
    const message = MESSAGE.exec(line)
    if (message) {
      const from = ensure(message[1])
      const to = ensure(message[3])
      if (!from || !to) continue
      const spec = arrowSpec(message[2])
      counter += 1
      items.push({
        kind: 'message',
        from: from.id,
        to: to.id,
        text: cleanLabel(message[4]),
        style: spec.style,
        head: spec.head,
        number: autoNumber ? autoNumber++ : 0,
        order: counter,
      })
    }
  }
  return { participants, items }
}