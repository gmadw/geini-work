import { collector } from './core.ts'

const FENCE = /^\s*(```|~~~)/
const HEADING = /^\s*#{1,6}\s/
const QUOTE = /^\s*>/
const BULLET = /^(\s*)([-*+]|\d+[.)])(\s+)/
const INLINE_CODE = /`[^`\n]+`/y
const BOLD = /\*\*[^*\n]+\*\*/y
const LINK = /\[[^\[\]\n]*\]\([^)\n]+\)/y

function stickyAt(pattern, text, index) {
  pattern.lastIndex = index
  return pattern.exec(text)
}

export function scanMarkdown(text) {
  const { out, emit, flush } = collector()

  function inline(line) {
    let cursor = 0
    let plainStart = 0
    const take = () => {
      if (cursor > plainStart) emit('plain', line.slice(plainStart, cursor))
    }
    while (cursor < line.length) {
      let match
      if (line[cursor] === '`' && (match = stickyAt(INLINE_CODE, line, cursor))) {
        take()
        emit('string', match[0])
        cursor += match[0].length
        plainStart = cursor
        continue
      }
      if (line.startsWith('**', cursor) && (match = stickyAt(BOLD, line, cursor))) {
        take()
        emit('literal', match[0])
        cursor += match[0].length
        plainStart = cursor
        continue
      }
      if (line[cursor] === '[' && (match = stickyAt(LINK, line, cursor))) {
        take()
        emit('meta', match[0])
        cursor += match[0].length
        plainStart = cursor
        continue
      }
      if (cursor === 0 && (match = BULLET.exec(line))) {
        take()
        emit('keyword', match[1] + match[2])
        emit('plain', match[3])
        cursor += match[0].length
        plainStart = cursor
        continue
      }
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
