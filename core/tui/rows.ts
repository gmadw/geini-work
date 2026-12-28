import { sanitizeTuiText, wrapSanitizedLines } from '../text/width.ts'
import { highlight, languageFromLabel } from '../highlight/index.ts'
import { COLORS } from './palette.ts'
import { wrapSegments } from './segments.ts'
import { parseTuiTable, renderTuiTable } from './table.ts'
import { tuiDiagram } from './mermaid.ts'

const LINE_KINDS = [
  { at: 0x75, re: /^user: (.*)$/, role: 'user', text: 1 },
  { at: 0x3e, re: /^> (.*)$/, role: 'user', text: 1 },
  { at: 0x61, re: /^assistant: (.*)$/, role: 'assistant', text: 1 },
  { at: 0xb7, re: /^· (\w+)(?: (.*))?$/, role: 'tool', text: 2, tool: 1 },
  { at: 0x5b, re: /^\[tool\] (\S+) ?(.*)$/, role: 'tool', text: 2, tool: 1 },
  { at: 0x5b, re: /^\[result\] (ok|error)$/, role: 'result', text: 1 },
]

const CONTINUABLE = { assistant: true, user: true, tool: true, result: true }

export const GUTTER = 2
const PAD = '  '
// 代码块高亮是阅读增强：超过这个长度就退回普通文本，避免一次粘贴把 TUI 卡住。
const MAX_HIGHLIGHT_CHARS = 64 * 1024
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/
const TOKEN_COLORS = COLORS.code
const EMPTY_LAYOUT = [{ text: '', role: 'blank', color: COLORS.assistant, first: false }]

function fenceInfo(line) {
  const match = FENCE.exec(line)
  if (!match) return null
  // 信息串后面的 title= 之类不属于语言名，只取第一个词。
  return { marker: match[1][0], length: match[1].length, label: match[2].trim().split(/\s+/)[0] ?? '' }
}

function tokenColor(type) {
  return type === 'plain' ? null : TOKEN_COLORS[type] ?? null
}

// 整块高亮一次，再按换行拆回每行：块注释、三引号字符串这类跨行结构才不会断掉。
function codeSegments(text, language) {
  if (!language || text.length > MAX_HIGHLIGHT_CHARS) return null
  const lines = [[]]
  for (const token of highlight(text, language)) {
    const color = tokenColor(token.type)
    const parts = token.text.split('\n')
    for (let index = 0; index < parts.length; index++) {
      if (index > 0) lines.push([])
      if (parts[index]) lines[lines.length - 1].push({ text: parts[index], color })
    }
  }
  return lines
}

export function buildTuiEntries(transcript) {
  const entries = []
  let current = null
  let offset = 0
  for (const raw of sanitizeTuiText(transcript).split('\n')) {
    const code = raw.charCodeAt(0)
    let kind = null
    let match = null
    for (const candidate of LINE_KINDS) {
      if (candidate.at === code && (match = raw.match(candidate.re))) {
        kind = candidate
        break
      }
    }
    if (kind) {
      current = { role: kind.role, lines: (match[kind.text] ?? '').split('\n'), offset }
      if (kind.tool) current.tool = match[kind.tool]
      entries.push(current)
    } else if (!raw) {
      if (current && current.role === 'assistant') current.lines.push('')
      else {
        current = { role: 'blank', lines: [''], offset }
        entries.push(current)
      }
    } else if (current && CONTINUABLE[current.role]) {
      current.lines.push(raw)
    } else {
      current = { role: 'assistant', lines: [raw], offset }
      entries.push(current)
    }
    offset += raw.length + 1
  }
  return entries
}

function entryColor(entry) {
  if (entry.role === 'user') return COLORS.user
  if (entry.role === 'tool') return COLORS.tool
  if (entry.role === 'result') return entry.lines[0] === 'error' ? COLORS.error : COLORS.ok
  return COLORS.assistant
}

function entryGutter(entry) {
  if (entry.role === 'user') return '▌ '
  if (entry.role === 'tool') return '• '
  if (entry.role === 'assistant') return '● '
  return '  '
}

function layoutRows(transcript, width) {
  const bodyWidth = Math.max(1, width - GUTTER)
  const entries = buildTuiEntries(transcript)
  let stable = entries.length > 1 ? entries.length - 1 : 0
  while (stable > 0 && transcript.indexOf('\n', entries[stable].offset) === -1) stable--
  const out = []
  for (let i = 0; i < stable; i++) pushEntryRows(out, entries[i], bodyWidth)
  const stableCount = out.length
  const split = stable ? entries[stable].offset : 0
  for (let i = stable; i < entries.length; i++) pushEntryRows(out, entries[i], bodyWidth)
  return { rows: out.length ? out : EMPTY_LAYOUT, split, stableCount }
}

const WRAP_CACHE_MAX = 4096
const wrapCache = new Map()

function wrapCached(line, width) {
  let bucket = wrapCache.get(width)
  if (!bucket) {
    bucket = new Map()
    wrapCache.set(width, bucket)
  }
  const hit = bucket.get(line)
  if (hit) return hit
  const wrapped = wrapSanitizedLines(line, width)
  if (bucket.size >= WRAP_CACHE_MAX) bucket.clear()
  bucket.set(line, wrapped)
  return wrapped
}

function startsTableLine(line) {
  if (!line) return false
  if (line.charCodeAt(0) === 0x7c) return true
  if (line.charCodeAt(0) !== 0x20) return false
  return line.trimStart().charCodeAt(0) === 0x7c
}

function pushFence(out, entry, text, bodyWidth, first) {
  const wrapped = wrapCached(text, bodyWidth)
  for (let piece = 0; piece < wrapped.length; piece++) {
    const head = piece === 0 && first ? entryGutter(entry) : PAD
    out.push({ text: head + wrapped[piece], role: entry.role, color: COLORS.dim, first: piece === 0 && first })
  }
}

function pushCodeLine(out, entry, segments, bodyWidth) {
  const color = entryColor(entry)
  for (const piece of wrapSegments(segments, bodyWidth)) {
    const rowSegments = [{ text: PAD, color }]
    for (const segment of piece) rowSegments.push(segment)
    out.push({
      text: rowSegments.map(segment => segment.text).join(''),
      role: entry.role,
      color,
      first: false,
      segments: rowSegments,
    })
  }
}

function pushCodeBlock(out, entry, block, bodyWidth) {
  const color = entryColor(entry)
  const segments = codeSegments(block.lines.join('\n'), block.language)
  for (let index = 0; index < block.lines.length; index++) {
    if (segments) {
      pushCodeLine(out, entry, segments[index] ?? [], bodyWidth)
      continue
    }
    for (const piece of wrapCached(block.lines[index], bodyWidth)) {
      out.push({ text: PAD + piece, role: entry.role, color, first: false })
    }
  }
}

function pushDiagramRows(out, entry, block, bodyWidth, first, closeLine) {
  const result = tuiDiagram(block.lines.join('\n'), block.info || block.language || 'mermaid', bodyWidth)
  if (!result) {
    // 认不出或画不下时退回围栏代码块，用户至少能看到原文。
    pushFence(out, entry, block.open, bodyWidth, first)
    pushCodeBlock(out, entry, block, bodyWidth)
    if (closeLine) pushFence(out, entry, closeLine, bodyWidth, false)
    return
  }
  result.rows.forEach((row, index) => {
    const head = index === 0 && first ? entryGutter(entry) : PAD
    out.push({
      text: head + row,
      role: entry.role,
      color: COLORS.diagram,
      first: index === 0 && first,
      volatile: true,
    })
  })
}

function pushEntryRows(out, entry, bodyWidth) {
  const color = entryColor(entry)
  const prefix = entryGutter(entry)
  const lines = entry.lines.length ? entry.lines : ['']
  const tool = entry.role === 'tool' && entry.tool ? entry.tool : ''
  let code = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]

    // assistant 的围栏代码块：围栏与代码行都用独立行产出，块内不再做表格识别。
    if (entry.role === 'assistant') {
      const fence = fenceInfo(line)
      if (code) {
        if (fence && fence.marker === code.marker && !fence.label && fence.length >= code.length) {
          const block = code
          code = null
          if (block.diagram) {
            pushDiagramRows(out, entry, block, bodyWidth, index === 0, line)
          } else {
            pushCodeBlock(out, entry, block, bodyWidth)
            pushFence(out, entry, line, bodyWidth, false)
          }
          continue
        }
        code.lines.push(line)
        continue
      }
      if (fence) {
        const info = fence.label.toLowerCase()
        code = {
          marker: fence.marker,
          length: fence.length,
          info: fence.label,
          diagram: info === 'mermaid' || info === 'mindmap',
          open: line,
          language: languageFromLabel(fence.label),
          lines: [],
        }
        if (!code.diagram) pushFence(out, entry, line, bodyWidth, index === 0)
        continue
      }
    }

    const table = entry.role === 'assistant' && startsTableLine(line) ? parseTuiTable(lines, index) : null
    const box = table ? renderTuiTable(table, bodyWidth) : null
    if (box) {
      for (const row of box) out.push({ text: PAD + row, role: entry.role, color, first: false, table: true })
      index = table.end - 1
      continue
    }
    const source = index === 0 && tool ? (lines[0] ? `${tool}  ${lines[0].trimStart()}` : tool) : line
    const wrapped = wrapCached(source, bodyWidth)
    // 表格表头先于分隔行到达时还没法识别成盒表；运行中把这些候选行保持为 live，
    // 避免原始表头提前进入稳定滚动区、随后盒表顶框又被 printedStable 游标跳过。
    const candidate = entry.role === 'assistant' && startsTableLine(line)
    for (let piece = 0; piece < wrapped.length; piece++) {
      const head = index === 0 && piece === 0 ? prefix : PAD
      out.push({ text: head + wrapped[piece], role: entry.role, color, first: head !== PAD, tableCandidate: candidate || undefined })
    }
  }
  if (code) {
    if (code.diagram) pushDiagramRows(out, entry, code, bodyWidth, false, null)
    else pushCodeBlock(out, entry, code, bodyWidth)
  }
}

export function layoutTuiEntries(transcript, width) {
  return layoutRows(transcript, width).rows
}

const layoutCache = new WeakMap()

export function screenRows(state, width) {
  const raw = state.transcript
  const cached = layoutCache.get(state)
  if (cached && cached.width === width && cached.raw === raw) return cached.rows
  const text = sanitizeTuiText(raw)
  if (cached && cached.width === width && cached.text === text) return cached.rows
  if (cached && cached.width === width && text.length >= cached.text.length && text.startsWith(cached.text)) {
    const from = cached.split
    const tail = layoutRows(text.slice(from), width)
    const stable = from === 0 ? [] : cached.rows.slice(0, cached.stableCount)
    const rows = stable.length ? stable.concat(tail.rows) : tail.rows
    layoutCache.set(state, {
      raw,
      text,
      width,
      rows,
      split: from + tail.split,
      stableCount: stable.length + tail.stableCount,
    })
    return rows
  }
  const laid = layoutRows(text, width)
  layoutCache.set(state, { raw, text, width, rows: laid.rows, split: laid.split, stableCount: laid.stableCount })
  return laid.rows
}

export function stableRowCount(state) {
  return layoutCache.get(state)?.stableCount ?? 0
}

export function documentRows(state, width) {
  const rows = screenRows(state, width)
  const text = state.transcript
  let completeEnd = 0
  let pendingCount = 0
  if (text) {
    const cut = text.lastIndexOf('\n') + 1
    const pending = text.slice(cut)
    if (pending) {
      pendingCount = wrapCached(pending, Math.max(1, width - GUTTER)).length
      completeEnd = Math.max(0, rows.length - pendingCount)
    } else {
      completeEnd = Math.max(0, rows.length - 1)
    }
    if (state.busy) {
      while (completeEnd > 0 && (rows[completeEnd - 1]?.table || rows[completeEnd - 1]?.tableCandidate || rows[completeEnd - 1]?.volatile)) completeEnd--
    }
  }
  return { rows, completeEnd, pendingCount }
}
