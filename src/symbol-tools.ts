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
  if (info.isFile()) return familyOf(root) ? [root] : []
  const files = []
  const walk = async directory => {
    if (files.length >= MAX_FILES) return
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (files.length >= MAX_FILES) break
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(file)
      } else if (entry.isFile() && SUPPORTED_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) {
        files.push(file)
      }
    }
  }
  await walk(root)
  return files
}

async function scanSymbols(root, cwd) {
  const rows = []
  for (const file of await sourceFiles(root)) {
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    const result = extractSymbols(text, familyOf(file))
    rows.push({ file: toPosix(displayToolPath(cwd, file)), ...result })
  }
  return rows
}

function assertEnabled(ctx) {
  if (ctx.config?.symbolTools === false) throw new Error('Symbol tools are disabled by symbolTools=false')
}

async function repoOutline(input, ctx) {
  assertEnabled(ctx)
  const root = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.path ?? '.')
  const rows = await scanSymbols(root, ctx.cwd)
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
  if (!output.length) return `No declarations found under ${root}`
  const suffix = symbols >= MAX_RESULTS ? `\n\n[... truncated at ${MAX_RESULTS} symbols; narrow path or use FindSymbol ...]` : ''
  return `# Repository outline${output.join('\n')}${suffix}`
}

async function findSymbol(input, ctx) {
  assertEnabled(ctx)
  const query = String(input.name ?? '').trim()
  if (!query) throw new Error('name must be a non-empty string')
  const root = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.path ?? '.')
  const exact = input.exact !== false
  const folded = query.toLowerCase()
  const hits = []
  for (const row of await scanSymbols(root, ctx.cwd)) {
    for (const symbol of row.symbols) {
      const matched = exact ? symbol.name === query : symbol.name.toLowerCase().includes(folded)
      if (!matched) continue
      hits.push(`${row.file}:${symbol.line}\t${symbol.kind}\t${symbol.name}\t${symbol.sig}`)
      if (hits.length >= MAX_RESULTS) break
    }
    if (hits.length >= MAX_RESULTS) break
  }
  if (!hits.length) return `No symbol matched ${JSON.stringify(query)} under ${root}`
  return hits.join('\n')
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
      description: 'Find declarations by exact name (or substring with exact=false). Returns file:line, kind and signature without spawning MCP.',
      input_schema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Symbol name to find' },
          path: { type: 'string', description: 'Source file or directory (default cwd)' },
          exact: { type: 'boolean', description: 'Exact match (default true); false enables case-insensitive substring matching' },
        },
        required: ['name'],
      },
      run: findSymbol,
    },
  ]
}
