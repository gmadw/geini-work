import { displayWidth, wrapSanitizedLines } from '../text/width.ts'

const DELIMITER_CELL = /^:?-+:?$/
const MAX_WORD_WIDTH = 30

// 判断 text[pos]（须为 |）前面连续反斜杠数是否为奇数。
function pipeEscaped(text, pos) {
  let count = 0
  for (let i = pos - 1; i >= 0 && text[i] === '\\'; i--) count++
  return count % 2 === 1
}

function splitRow(line) {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  const lastPipe = text.length - 1
  if (lastPipe >= 0 && text[lastPipe] === '|' && !pipeEscaped(text, lastPipe)) text = text.slice(0, -1)
  const cells = []
  let cell = ''
  let tickRunActive = 0
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      let run = 0
      while (text[index + run] === '\\') run++
      if (text[index + run] === '|') {
        if (run % 2 === 1) {
          cell += '\\'.repeat(run - 1) + '|'
        } else {
          cell += '\\'.repeat(run)
          cells.push(cell.trim())
          cell = ''
        }
        index += run + 1
        continue
      }
      cell += '\\'.repeat(run)
      index += run
      continue
    }
    if (char === '`') {
      let run = 0
      while (text[index + run] === '`') run++
      if (tickRunActive === 0) tickRunActive = run
      else if (tickRunActive === run) tickRunActive = 0
      cell += '`'.repeat(run)
      index += run
      continue
    }
    if (char === '|' && tickRunActive === 0) {
      cells.push(cell.trim())
      cell = ''
      index++
      continue
    }
    cell += char
    index++
  }
  cells.push(cell.trim())
  return cells
}
function fitCells(cells, columns) {
  const out = cells.slice(0, columns)
  while (out.length < columns) out.push('')
  return out
}

export function parseTuiTable(lines, start) {
  const headerLine = lines[start] ?? ''
  const delimiterLine = lines[start + 1] ?? ''
  if (!headerLine.includes('|') || !delimiterLine.includes('|')) return null
  const header = splitRow(headerLine)
  const delimiter = splitRow(delimiterLine)
  if (!header.length || header.length !== delimiter.length) return null
  if (!delimiter.every(cell => DELIMITER_CELL.test(cell))) return null
  const align = delimiter.map(cell => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    return right ? 'right' : 'left'
  })
  const rows = []
  let end = start + 2
  while (end < lines.length) {
    const line = lines[end]
    if (!line.includes('|')) break
    const cells = splitRow(line)
    rows.push(fitCells(cells, header.length))
    end++
  }
  return { header, align, rows, end }
}

function fitWidths(natural, minimum, budget) {
  const total = natural.reduce((sum, width) => sum + width, 0)
  if (total <= budget) return natural.slice()
  const floor = minimum.reduce((sum, width) => sum + width, 0)
  if (floor >= budget) {
    const widths = new Array(natural.length).fill(1)
    let rest = budget - widths.length
    for (let index = 0; rest > 0; index = (index + 1) % widths.length) {
      widths[index]++
      rest--
    }
    return widths
  }
  const slack = budget - floor
  const potential = natural.reduce((sum, width, index) => sum + (width - minimum[index]), 0)
  const widths = natural.map((width, index) => {
    const room = width - minimum[index]
    const extra = potential > 0 ? Math.floor((room / potential) * slack) : 0
    return minimum[index] + extra
  })
  let rest = budget - widths.reduce((sum, width) => sum + width, 0)
  let index = 0
  while (rest > 0 && widths.some((width, column) => width < natural[column])) {
    if (widths[index] < natural[index]) {
      widths[index]++
      rest--
    }
    index = (index + 1) % widths.length
  }
  return widths
}

function padCell(text, width, align) {
  const gap = Math.max(0, width - displayWidth(text))
  if (align === 'right') return ' '.repeat(gap) + text
  if (align === 'center') {
    const left = Math.floor(gap / 2)
    return ' '.repeat(left) + text + ' '.repeat(gap - left)
  }
  return text + ' '.repeat(gap)
}

export function renderTuiTable(table, maxWidth) {
  const columns = table.header.length
  if (!columns) return null
  const overhead = 3 * columns + 1
  const budget = maxWidth - overhead
  if (budget < columns) return null

  const natural = new Array(columns).fill(1)
  const minimum = new Array(columns).fill(1)
  const measure = cells => {
    cells.forEach((text, index) => {
      natural[index] = Math.max(natural[index], displayWidth(text))
      for (const word of text.split(/\s+/)) {
        const width = Math.min(MAX_WORD_WIDTH, displayWidth(word))
        minimum[index] = Math.max(minimum[index], Math.min(width, natural[index]))
      }
    })
  }
  measure(table.header)
  table.rows.forEach(measure)
  const widths = fitWidths(natural, minimum, budget)

  const rule = widths.map(width => '─'.repeat(width))
  const lines = [`┌─${rule.join('─┬─')}─┐`]
  const emit = cells => {
    const wrapped = cells.map((text, index) => wrapSanitizedLines(text, widths[index]))
    const height = Math.max(...wrapped.map(cellLines => cellLines.length))
    for (let row = 0; row < height; row++) {
      const parts = wrapped.map((cellLines, index) => padCell(cellLines[row] ?? '', widths[index], table.align[index]))
      lines.push(`│ ${parts.join(' │ ')} │`)
    }
  }
  emit(table.header)
  const separator = `├─${rule.join('─┼─')}─┤`
  lines.push(separator)
  table.rows.forEach((row, index) => {
    emit(row)
    if (index < table.rows.length - 1) lines.push(separator)
  })
  lines.push(`└─${rule.join('─┴─')}─┘`)
  return lines
}