// SQLite 数据文件：查询 / 表结构 / 写入 / 找库文件。
// 走 Node 自带的 node:sqlite（Node ≥ 22.5），因此不需要任何 npm 依赖，也不需要用户装 sqlite3 命令行。
// 只读工具用只读句柄打开：SELECT 写数据库会先被 SQLite 自己挡住，比事后靠提示词约束可靠。

import { mkdir, readdir, lstat } from 'node:fs/promises'
import path from 'node:path'
import { displayWidth } from '../core/text/width.ts'

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 1000
const MAX_CELL = 120
const MAX_SCHEMA_TABLES = 60
const DEFAULT_FIND_MAX = 200
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.geini', '.venv', '__pycache__', 'dist', 'build',
  'out', 'coverage', '.next', '.cache', 'vendor', '.tmp', '.worktrees',
])
const DB_EXTENSIONS = ['.db', '.sqlite', '.sqlite3', '.db3']

// 懒加载：node:sqlite 会打一条 ExperimentalWarning，不能在每次启动时都往 stderr 写。
async function loadSqlite() {
  try {
    return await import('node:sqlite')
  } catch {
    throw new Error(
      `当前 Node ${process.version} 没有 node:sqlite。数据库工具需要 Node ≥ 22.5；升级 Node，或改用 Bash 里的 sqlite3 命令行。`,
    )
  }
}

function resolveDbPath(cwd, raw) {
  const value = String(raw ?? '').trim()
  if (!value) throw new Error('缺少 dbPath（数据库文件路径）')
  return path.isAbsolute(value) ? value : path.resolve(cwd ?? process.cwd(), value)
}

function normalizeParams(raw) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error('params 必须是数组，例如 [1, "abc"]')
  return raw
}

async function openDb(file, options = {}) {
  const { DatabaseSync } = await loadSqlite()
  try {
    return new DatabaseSync(file, options)
  } catch (error) {
    throw new Error(`打开数据库失败：${file} — ${error.message}`)
  }
}

function cell(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return `<blob ${value.byteLength}B>`
  const text = String(value).replace(/\r?\n/g, ' ⏎ ')
  return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}…` : text
}

function pad(text, width) {
  const fill = width - displayWidth(text)
  return fill > 0 ? text + ' '.repeat(fill) : text
}

function formatRows(columns, rows) {
  const header = columns.map(name => String(name ?? ''))
  const body = rows.map(row => columns.map(name => cell(row[name])))
  const widths = header.map((name, index) =>
    Math.min(MAX_CELL * 2, Math.max(displayWidth(name), ...body.map(line => displayWidth(line[index]))))
  )
  const line = values => values.map((value, index) => pad(value, widths[index])).join('  ').trimEnd()
  return [line(header), widths.map(width => '─'.repeat(width)).join('  '), ...body.map(line)].join('\n')
}

async function runQuery(input, ctx) {
  const file = resolveDbPath(ctx?.cwd, input.dbPath)
  const sql = String(input.sql ?? '').trim()
  if (!sql) throw new Error('缺少 sql')
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(input.limit) || DEFAULT_LIMIT))
  const params = normalizeParams(input.params)
  const db = await openDb(file, { readOnly: true })
  try {
    const stmt = db.prepare(sql)
    const columns = (stmt.columns?.() ?? []).map((column, index) => column?.name ?? `col${index + 1}`)
    const rows = []
    let more = false
    for (const row of stmt.iterate(...params)) {
      if (rows.length >= limit) {
        more = true
        break
      }
      rows.push(row)
    }
    if (!columns.length) return `db: ${file}\n${sql} 不返回结果集；要执行 DDL/写入请用 DbExecute。`
    if (rows.length === 0) return `db: ${file}\n(0 rows)\n\n${formatRows(columns, [])}`
    const tail = more ? `\n… 已截断到 ${limit} 行（用 limit 参数放大）` : ''
    return `db: ${file}\n${rows.length} row(s)\n\n${formatRows(columns, rows)}${tail}`
  } catch (error) {
    const message = /readonly|read-only/i.test(error.message)
      ? `${error.message}；DbQuery 是只读的，写入请用 DbExecute。`
      : error.message
    throw new Error(`查询失败：${message}`)
  } finally {
    db.close()
  }
}

async function runExecute(input, ctx) {
  const file = resolveDbPath(ctx?.cwd, input.dbPath)
  const sql = String(input.sql ?? '').trim()
  if (!sql) throw new Error('缺少 sql')
  const params = normalizeParams(input.params)
  await mkdir(path.dirname(file), { recursive: true })
  const db = await openDb(file)
  try {
    // 多语句没有参数绑定，只能走 exec；单语句优先用 prepare，才能拿到影响行数。
    const multi = params.length === 0 && /;\s*\S/.test(sql)
    if (multi) {
      db.exec(sql)
      return `已执行（多语句，不返回行数）：${file}`
    }
    const stmt = db.prepare(sql)
    const info = stmt.run(...params)
    if (stmt.columns?.().length) {
      const rows = stmt.all(...params)
      const columns = stmt.columns().map((column, index) => column?.name ?? `col${index + 1}`)
      return `db: ${file}\n${rows.length} row(s)\n\n${formatRows(columns, rows)}`
    }
    const changes = Number(info.changes ?? 0)
    const id = info.lastInsertRowid === undefined ? '' : `，lastInsertRowid=${info.lastInsertRowid}`
    return changes > 0
      ? `已执行：影响 ${changes} 行${id}（${file}）`
      : `已执行（DDL 或无匹配行）：${file}`
  } catch (error) {
    throw new Error(`执行失败：${error.message}`)
  } finally {
    db.close()
  }
}

async function runSchema(input, ctx) {
  const file = resolveDbPath(ctx?.cwd, input.dbPath)
  const filter = String(input.table ?? '').trim()
  const db = await openDb(file, { readOnly: true })
  try {
    let objects = db
      .prepare("SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','view') ORDER BY type, name")
      .all()
    if (filter) objects = objects.filter(item => String(item.name).includes(filter))
    if (objects.length === 0) {
      return `db: ${file}\n${filter ? `没有名字包含 "${filter}" 的表/视图` : '数据库里没有任何表或视图'}`
    }
    const shown = objects.slice(0, MAX_SCHEMA_TABLES)
    const parts = [`db: ${file}`, `${objects.length} object(s)`]
    for (const item of shown) {
      const quote = String(item.name).replace(/"/g, '""')
      let count = ''
      try {
        count = ` · ${db.prepare(`SELECT COUNT(*) AS n FROM "${quote}"`).get().n} rows`
      } catch {
        // 视图或虚拟表可能不允许计数：省略行数，不影响结构展示。
      }
      parts.push('', `[${String(item.type).toUpperCase()}] ${item.name}${count}`)
      const columns = db.prepare(`PRAGMA table_info("${quote}")`).all()
      for (const column of columns) {
        const flags = [
          column.notnull ? 'NOT NULL' : '',
          column.pk ? 'PK' : '',
          column.dflt_value === null ? '' : `DEFAULT ${column.dflt_value}`,
        ].filter(Boolean).join(' ')
        parts.push(`  ${pad(String(column.name), 24)} ${pad(String(column.type || '-'), 12)} ${flags}`.trimEnd())
      }
    }
    if (objects.length > shown.length) parts.push('', `… 还有 ${objects.length - shown.length} 个对象，用 table 参数过滤`)
    return parts.join('\n')
  } catch (error) {
    throw new Error(`读取表结构失败：${error.message}`)
  } finally {
    db.close()
  }
}

async function walkForDb(dir, depth, out, max, visited) {
  if (out.length >= max || depth < 0) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    // 权限不足或目录消失：跳过这一层，找库文件是尽力而为。
    return
  }
  for (const entry of entries) {
    if (out.length >= max) return
    if (entry.isSymbolicLink()) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
      await walkForDb(full, depth - 1, out, max, visited)
      continue
    }
    // Windows 下同一文件可能有多条路径（大小写 / 短名）：用 realpath 之外的键去重。
    const key = process.platform === 'win32' ? full.toLowerCase() : full
    if (visited.has(key)) continue
    if (!DB_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) continue
    visited.add(key)
    try {
      const info = await lstat(full)
      out.push({ file: full, size: info.size, mtime: info.mtime })
    } catch {
      // 扫描途中被删掉：忽略。
    }
  }
}

async function runFind(input, ctx) {
  const cwd = ctx?.cwd ?? process.cwd()
  const root = path.isAbsolute(String(input.dir ?? '')) ? String(input.dir) : path.resolve(cwd, String(input.dir ?? '.'))
  const depth = Math.min(8, Math.max(0, Number.isFinite(Number(input.depth)) ? Number(input.depth) : 4))
  const max = Math.min(1000, Math.max(1, Number(input.max) || DEFAULT_FIND_MAX))
  const found = []
  await walkForDb(root, depth, found, max, new Set())
  if (found.length === 0) return `${root}\n没有找到 ${DB_EXTENSIONS.join(' / ')} 文件（深度 ${depth}）`
  found.sort((a, b) => b.size - a.size)
  const lines = found.map(item => `${(item.size / 1024).toFixed(1).padStart(9)} KB  ${item.file}`)
  return `root: ${root}\n${found.length} 个数据库文件（按体积降序）\n\n${lines.join('\n')}`
}

export const DB_TOOLS = [
  {
    name: 'DbQuery',
    readOnly: true,
    description:
      'SQLite 只读查询：给库文件路径和 SQL，返回对齐的表格。params 用 ? 占位传数组。大结果用 limit 截断（默认 100 行）。',
    input_schema: {
      type: 'object',
      properties: {
        dbPath: { type: 'string', description: '数据库文件路径（相对当前工作区或绝对路径）' },
        sql: { type: 'string', description: '单条 SELECT / PRAGMA 语句' },
        params: { type: 'array', description: '按 ? 顺序绑定的参数数组' },
        limit: { type: 'number', description: `最多返回多少行，默认 ${DEFAULT_LIMIT}，最大 ${MAX_LIMIT}` },
      },
      required: ['dbPath', 'sql'],
    },
    run: runQuery,
  },
  {
    name: 'DbSchema',
    readOnly: true,
    description:
      'SQLite 表结构：列出所有表和视图、每个表的行数、列名/类型/约束（含 PK 与默认值）。写 SQL 前先看它。',
    input_schema: {
      type: 'object',
      properties: {
        dbPath: { type: 'string', description: '数据库文件路径' },
        table: { type: 'string', description: '只显示名字包含该子串的表' },
      },
      required: ['dbPath'],
    },
    run: runSchema,
  },
  {
    name: 'DbExecute',
    readOnly: false,
    description:
      'SQLite 写入：INSERT / UPDATE / DELETE / CREATE / DROP，返回影响行数。会触发权限确认；查数据请用 DbQuery。',
    input_schema: {
      type: 'object',
      properties: {
        dbPath: { type: 'string', description: '数据库文件路径；文件或目录不存在会自动创建' },
        sql: { type: 'string', description: '单条写语句，或多条无参数语句（用分号分隔）' },
        params: { type: 'array', description: '按 ? 顺序绑定的参数数组' },
      },
      required: ['dbPath', 'sql'],
    },
    run: runExecute,
  },
  {
    name: 'DbFind',
    readOnly: true,
    description:
      '找 SQLite 数据库文件：在工作区下递归扫描 .db/.sqlite/.sqlite3/.db3，按体积降序列出路径。接手陌生项目时先用它定位库在哪。',
    input_schema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '起始目录，默认当前工作区' },
        depth: { type: 'number', description: '递归深度，默认 4，最大 8' },
        max: { type: 'number', description: '最多返回多少个，默认 200' },
      },
      required: [],
    },
    run: runFind,
  },
]
