
import { normalizeEol } from './eol.ts'

const MAX_CANDIDATES = 3
const MAX_SNIPPET_LINES = 10

function normalized(value) {
  return String(value).replace(/\s+/g, ' ').trim()
}

function similarity(left, right) {
  const a = normalized(left)
  const b = normalized(right)
  if (!a || !b) return 0
  if (a === b) return 1
  const grams = new Map()
  for (let index = 0; index < a.length - 1; index += 1) {
    const gram = a.slice(index, index + 2)
    grams.set(gram, (grams.get(gram) ?? 0) + 1)
  }
  let overlap = 0
  for (let index = 0; index < b.length - 1; index += 1) {
    const gram = b.slice(index, index + 2)
    const count = grams.get(gram) ?? 0
    if (count > 0) {
      overlap += 1
      grams.set(gram, count - 1)
    }
  }
  return (2 * overlap) / Math.max(1, a.length + b.length - 2)
}

function differenceReason(expected, actual) {
  if (expected === actual) return '内容相同；请检查不可见字符或行尾'
  if (expected.trim() === actual.trim()) return '缩进不同'
  if (normalized(expected) === normalized(actual)) return '空白字符或换行不同'
  if (expected.replace(/\r\n/g, '\n') === actual.replace(/\r\n/g, '\n')) return '行尾不同'
  const expectedLines = expected.split('\n')
  const actualLines = actual.split('\n')
  for (let index = 0; index < Math.max(expectedLines.length, actualLines.length); index += 1) {
    if (expectedLines[index] !== actualLines[index]) {
      return `首个差异在片段第 ${index + 1} 行：期望 ${JSON.stringify(expectedLines[index] ?? '')}，实际是 ${JSON.stringify(actualLines[index] ?? '')}`
    }
  }
  return '文本不同'
}

export function closestEditCandidates(content, oldString, { limit = MAX_CANDIDATES } = {}) {
  const lines = normalizeEol(content).split('\n')
  const expectedLines = normalizeEol(oldString).split('\n')
  const widths = [...new Set([expectedLines.length - 1, expectedLines.length, expectedLines.length + 1]
    .filter(width => width > 0 && width <= lines.length && width <= expectedLines.length + 2))]
  const scored = []
  for (const width of widths) {
    for (let start = 0; start + width <= lines.length; start += 1) {
      const actual = lines.slice(start, start + width).join('\n')
      const score = similarity(oldString, actual)
      if (score >= 0.25) scored.push({ start, width, actual, score })
    }
  }
  scored.sort((left, right) => right.score - left.score || left.start - right.start || left.width - right.width)
  const picked = []
  for (const item of scored) {
    if (picked.some(other => startOverlap(item, other))) continue
    picked.push(item)
    if (picked.length >= limit) break
  }
  return picked.map(item => ({
    line: item.start + 1,
    endLine: item.start + item.width,
    score: Math.round(item.score * 100),
    reason: differenceReason(oldString, item.actual),
    snippet: lines.slice(item.start, Math.min(item.start + item.width, item.start + MAX_SNIPPET_LINES))
      .map((text, index) => `${item.start + index + 1}\t${text}`).join('\n'),
  }))
}

function startOverlap(left, right) {
  return left.start < right.start + right.width && right.start < left.start + left.width
}

export function editMismatchMessage(file, content, oldString) {
  const candidates = closestEditCandidates(content, oldString)
  if (candidates.length === 0) return `old_string not found in ${file}; no similar region found. Read the file and copy an exact snippet.`
  const details = candidates.map((candidate, index) =>
    `\n[closest ${index + 1}: lines ${candidate.line}-${candidate.endLine}, similarity ${candidate.score}%; ${candidate.reason}]\n${candidate.snippet}`)
  return `old_string not found in ${file}. Copy old_string from the actual text below; do not retry the same value.${details.join('\n')}`
}

export function unreadEditMessage(file, content, oldString) {
  const candidate = closestEditCandidates(content, oldString, { limit: 1 })[0]
  const lines = normalizeEol(content).split('\n')
  const start = candidate ? Math.max(0, candidate.line - 3) : 0
  const snippet = lines.slice(start, start + MAX_SNIPPET_LINES)
    .map((text, index) => `${start + index + 1}\t${text}`).join('\n')
  return `Edit blocked: ${file} has not been Read in this session. Confirm the actual target below, then call Read before editing.\n${snippet}`
}
