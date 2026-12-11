import { collector } from './core.js'

const FENCE = /^\s*(```|~~~)/
const HEADING = /^\s*#{1,6}\s/
const QUOTE = /^\s*>/
const BULLET = /^(\s*)([-*+]|\d+[.)])(\s+)/

export function scanMarkdown(text) {
  const { out, emit, flush } = collector()

  function inline(line) {
    let cursor = 0
    let buffer = ''
    const take = () => {
      if (buffer) {
        emit('plain', buffer)
        buffer = ''
      }
    }
    while (cursor < line.length) {
      const rest = line.slice(cursor)
      let match
      if (line[cursor] === '`' && (match = /^`[^`\n]+`/.exec(rest))) {
        take()
        emit('string', match[0])
        cursor += match[0].length
        continue
      }
      if (rest.startsWith('**') && (match = /^\*\*[^*\n]+\*\*/.exec(rest))) {
        take()
        emit('literal', match[0])
        cursor += match[0].length
        continue
      }
      if (rest.startsWith('[') && (match = /^\[[^\]\n]*\]\([^)\n]+\)/.exec(rest))) {
        take()
        emit('meta', match[0])
        cursor += match[0].length
        continue
      }
      if (cursor === 0 && (match = BULLET.exec(rest))) {
        take()
        emit('keyword', match[1] + match[2])
        emit('plain', match[3])
        cursor += match[0].length
        continue
      }
      buffer += line[cursor]
      cursor += 1
    }
    take()
  }

  let index = 0
  while (index < text.length) {
    const eol = text.indexOf('\n', index)
    const stop = eol === -1 ? text.length : eol + 1
    const line = text.slice(index, eol === -1 ? text.length : eol)
    const fence = FENCE.exec(line)

    if (fence) {
      const marker = fence[1]
      let end = stop
      while (end < text.length) {
        const nextEol = text.indexOf('\n', end)
        const nextStop = nextEol === -1 ? text.length : nextEol + 1
        const nextLine = text.slice(end, nextEol === -1 ? text.length : nextEol)
        end = nextStop
        if (nextLine.trim().startsWith(marker)) break
      }
      emit('string', text.slice(index, end))
      index = end
      continue
    }

    if (HEADING.test(line)) emit('keyword', line)
    else if (QUOTE.test(line)) emit('comment', line)
    else inline(line)

    if (eol !== -1) emit('plain', '\n')
    index = stop
  }

  flush()
  return out
}
