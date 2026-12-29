// AI生成
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { extractSymbols, familyOf, SUPPORTED_EXTENSIONS, toPosix } from '../core/symbols.ts'
import { displayToolPath, resolveWorkspaceReadPath } from './workspace-roots.ts'

const SKIP_DIRS = new Set(['node_modules', '.git', '.geini', '.backup', 'dist', 'build', '.next', 'coverage'])
const MAX_FILES = 500
const MAX_RESULTS = 200

async function sourceFiles(root) {
  const info = await stat(root)
  if (info.isFile()) return { files: familyOf(root) ? [root] : [], truncated: false }
  const files = []
  let truncated = false
  const walk = async directory => {
    if (files.length >= MAX_FILES) { truncated = true; return }
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (files.length >= MAX_FILES) { truncated = true; break }
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(file)
      } else if (entry.isFile() && SUPPORTED_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) {
        files.push(file)
      }
    }
  }
  await walk(root)
  return { files, truncated }
}

async function scanSymbols(root, cwd) {
  const rows = []
  const { files, truncated } = await sourceFiles(root)
  for (const file of files) {
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    const result = extractSymbols(text, familyOf(file))
    rows.push({ file: toPosix(displayToolPath(cwd, file)), ...result })
  }
  return { rows, truncated }
}

function formatSymbolLine(row, symbol) {
  return `${row.file}:${symbol.line}\t${symbol.kind}\t${symbol.name}\t${symbol.sig}`
}

// 有界 Levenshtein：仅用于无命中时的名称纠错建议，长度差超阈值直接跳过。
function editDistance(left, right, maxDistance) {
  if (Math.abs(left.length - right.length) > maxDistance) return maxDistance + 1
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i)
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i]
    let rowMin = i
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost)
      if (current[j] < rowMin) rowMin = current[j]
    }
    if (rowMin > maxDistance) return maxDistance + 1
    previous = current
  }
  return previous[right.length]
}

function assertEnabled(ctx) {
  if (ctx.config?.symbolTools === false) throw new Error('Symbol tools are disabled by symbolTools=false')
}

async function repoOutline(input, ctx) {
  assertEnabled(ctx)
  const root = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.path ?? '.')
  const { rows, truncated } = await scanSymbols(root, ctx.cwd)
  const output = []
  let symbols = 0
  for (const row of rows) {
    if (!row.symbols.length) continue
    output.push(`\n${row.file} (${row.lines} lines)`)
    for (const symbol of row.symbols) {
      if (symbols >= MAX_RESULTS) break
      output.push(`  ${symbol.line}\t${symbol.kind}\t${symbol.name}\t${symbol.sig}`)
      symbols += 1
    }
    if (symbols >= MAX_RESULTS) break
  }
  const notes = []
  if (truncated) notes.push(`[note: scanned only the first ${MAX_FILES} source files under ${root}; outline may be incomplete — narrow path]`)
  if (symbols >= MAX_RESULTS) notes.push(`[... truncated at ${MAX_RESULTS} symbols; narrow path or use FindSymbol ...]`)
  const suffix = notes.length ? `\n\n${notes.join('\n')}` : ''
  if (!output.length) return `No declarations found under ${root}${suffix}`
  return `# Repository outline${output.join('\n')}${suffix}`
}

async function findSymbol(input, ctx) {
  assertEnabled(ctx)
  const query = String(input.name ?? '').trim()
  if (!query) throw new Error('name must be a non-empty string')
  const root = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.path ?? '.')
  const exact = input.exact !== false
  const folded = query.toLowerCase()
  const { rows, truncated } = await scanSymbols(root, ctx.cwd)
  const notes = []
  if (truncated) {
    notes.push(`[note: scanned only the first ${MAX_FILES} source files; results may be incomplete — narrow path under ${root} to search beyond the cap]`)
  }
  const withNotes = lines => `${lines.join('\n')}${notes.length ? `\n\n${notes.join('\n')}` : ''}`

  const hits = []
  for (const row of rows) {
    for (const symbol of row.symbols) {
      const matched = exact ? symbol.name === query : symbol.name.toLowerCase().includes(folded)
      if (!matched) continue
      if (hits.length < MAX_RESULTS) hits.push(formatSymbolLine(row, symbol))
    }
  }
  if (hits.length) {
    if (hits.length >= MAX_RESULTS) notes.push(`[note: showing first ${MAX_RESULTS} matches; narrow name or path to see fewer]`)
    return withNotes(hits)
  }

  // 默认 exact=true 未命中时不直接报“没有”：先给大小写/子串兜底，再给编辑距离最近的候选位置。
  if (exact) {
    const relaxed = []
    for (const row of rows) {
      for (const symbol of row.symbols) {
        const lower = symbol.name.toLowerCase()
        if (!lower.includes(folded)) continue
        relaxed.push({ rank: lower === folded ? 0 : 1, line: formatSymbolLine(row, symbol) })
      }
    }
    if (relaxed.length) {
      relaxed.sort((left, right) => left.rank - right.rank)
      const shown = relaxed.slice(0, MAX_RESULTS).map(item => item.line)
      if (relaxed.length > MAX_RESULTS) notes.push(`[note: showing first ${MAX_RESULTS} fallback matches; narrow name or path]`)
      return withNotes([
        `No exact symbol matched ${JSON.stringify(query)} under ${root}; showing case-insensitive/substring matches (${relaxed.length}):`,
        ...shown,
      ])
    }
  }

  const maxDistance = query.length <= 3 ? 1 : query.length <= 7 ? 2 : 3
  const candidates = new Map()
  for (const row of rows) {
    for (const symbol of row.symbols) {
      const key = symbol.name.toLowerCase()
      if (key.length > 80) continue
      if (!candidates.has(key)) candidates.set(key, { name: symbol.name, row, symbol, best: Infinity })
      const entry = candidates.get(key)
      if (entry.best !== 0) entry.best = Math.min(entry.best, editDistance(folded, key, maxDistance))
    }
  }
  const suggestions = [...candidates.values()]
    .filter(entry => entry.best <= maxDistance)
    .sort((left, right) => left.best - right.best || left.name.localeCompare(right.name))
    .slice(0, 5)
    .map(entry => `  ${formatSymbolLine(entry.row, entry.symbol)}`)
  if (suggestions.length) {
    return withNotes([
      `No symbol matched ${JSON.stringify(query)} under ${root}. Closest matching symbols (edit distance):`,
      ...suggestions,
    ])
  }
  return `No symbol matched ${JSON.stringify(query)} under ${root}${notes.length ? `\n\n${notes.join('\n')}` : ''}`
}

export function createSymbolTools() {
  return [
    {
      name: 'RepoOutline', readOnly: true,
      description: 'Map declarations in a source file or directory before reading implementation details. Returns file, line, kind, name and signature.',
      input_schema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Source file or directory (default cwd)' } },
        required: [],
      },
      run: repoOutline,
    },
    {
      name: 'FindSymbol', readOnly: true,
      description: 'Find declarations by exact name (or substring with exact=false). Zero hits fall back to case-insensitive/substring matches or closest edit-distance suggestions; scans up to 500 source files and reports when the cap is hit.',
      input_schema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Symbol name to find' },
          path: { type: 'string', description: 'Source file or directory (default cwd)' },
          exact: { type: 'boolean', description: 'Exact match first (default true; falls back with a label when zero hits); false enables case-insensitive substring matching' },
        },
        required: ['name'],
      },
      run: findSymbol,
    },
  ]
}
