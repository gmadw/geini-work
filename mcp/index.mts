// 符号级索引：让模型在**不整文件读入**的前提下选对文件。
// 零依赖、只读、增量：按 mtime + size 缓存到项目 state 目录，第二次调用只重扫改动过的文件。
// 语言规则与提取逻辑在 _lib/symbols.mjs，这里只管扫描、缓存与工具面。

import { readdir, readFile, writeFile, rename, lstat, mkdir } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { startServer, defineTool, text } from './_lib/server.mts'
import { APP_VERSION } from '../src/version.ts'
import { SUPPORTED_EXTENSIONS, extractSymbols, familyOf, toPosix } from './_lib/symbols.mts'
import {
  requireString,
  optionalString,
  optionalInt,
  optionalBool,
  optionalStringArray,
  resolveInside,
} from './_lib/args.mts'

// 缓存目录自己算，不 import ../src/config.ts：单文件可执行程序与独立拷贝的 mcp/ 里没有 src/，
// 那时服务器应当照常可用。目录规则与 src/config.ts 的 projectStateDir 保持一致。
const CONFIG_DIR = process.env.GEINI_CONFIG_FILE
  ? path.dirname(process.env.GEINI_CONFIG_FILE)
  : process.env.GEINI_HOME
    ? path.resolve(process.env.GEINI_HOME)
    : path.join(homedir(), '.geini')

function stateDir(root) {
  const resolved = path.resolve(root)
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  const name =
    path
      .basename(resolved)
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '') || 'project'
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 8)
  return path.join(CONFIG_DIR, 'projects', `${name}-${hash}`)
}

// 提取规则新增 JS/TS method 符号后升版本，避免命中旧缓存导致方法查不到。
const CACHE_VERSION = 2
const CACHE_FILE = 'symbol-index.json'
const DEFAULT_IGNORE = [
  'node_modules', '.git', '.worktrees', 'dist', 'build', 'out', 'coverage',
  '.next', '.cache', '.venv', '__pycache__', 'vendor', '.tmp',
]
const MAX_FILES = 6000
const MAX_FILE_BYTES = 512 * 1024

// 索引外的文件（被忽略的目录、超过 512KB、隐藏目录）直接读一次，不让模型因为"不在索引里"卡住。
async function readDirect(root, file) {
  const family = familyOf(file)
  if (!family) return null
  const body = await readFile(path.join(root, file), 'utf8').catch(() => null)
  if (body === null) return null
  const parsed = extractSymbols(body, family)
  return { lines: parsed.lines, symbols: parsed.symbols, direct: true }
}

async function walk(root, ignore) {
  const files = []
  const visit = async (dir, depth) => {
    if (files.length >= MAX_FILES) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      // 权限或竞态读不到目录：当作空目录，不让整次索引失败。
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return
      if (ignore.has(entry.name) || entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await visit(full, depth + 1)
        continue
      }
      if (!entry.isFile() || !familyOf(entry.name)) continue
      try {
        const info = await lstat(full)
        if (info.size > MAX_FILE_BYTES) continue
        files.push({ path: toPosix(path.relative(root, full)), size: info.size, mtimeMs: info.mtimeMs })
      } catch {
        // 文件在扫描途中消失：跳过即可，下次调用会重新发现。
      }
    }
  }
  await visit(root, 0)
  return files
}

// 同一进程内并发调用共用一次扫描；缓存写盘用临时文件 + rename，避免半截文件。
let pending = null

async function loadIndex(root, { rebuild = false } = {}) {
  if (pending) return pending
  pending = (async () => {
    const cacheFile = path.join(stateDir(root), CACHE_FILE)
    let cached = { version: CACHE_VERSION, files: {} }
    if (!rebuild) {
      try {
        const parsed = JSON.parse(await readFile(cacheFile, 'utf8'))
        if (parsed?.version === CACHE_VERSION && parsed.files) cached = parsed
      } catch {
        // 缓存缺失或损坏：当作全量重建，不影响本次结果。
      }
    }

    const files = await walk(root, new Set(DEFAULT_IGNORE))
    const next = {}
    const stats = { files: 0, rescanned: 0, reused: 0, symbols: 0 }
    for (const file of files) {
      const hit = cached.files[file.path]
      const entry =
        hit && hit.mtimeMs === file.mtimeMs && hit.size === file.size
          ? hit
          : await (async () => {
              const family = familyOf(file.path)
              const body = await readFile(path.join(root, file.path), 'utf8').catch(() => null)
              if (body === null) return null
              const parsed = extractSymbols(body, family)
              return { mtimeMs: file.mtimeMs, size: file.size, lines: parsed.lines, symbols: parsed.symbols }
            })()
      if (!entry) continue
      if (entry === hit) stats.reused += 1
      else stats.rescanned += 1
      stats.files += 1
      stats.symbols += entry.symbols.length
      next[file.path] = entry
    }

    try {
      await mkdir(path.dirname(cacheFile), { recursive: true })
      const temp = `${cacheFile}.${process.pid}-${randomUUID()}.tmp`
      await writeFile(temp, JSON.stringify({ version: CACHE_VERSION, root, files: next }))
      await rename(temp, cacheFile)
    } catch {
      // 缓存写不进去只影响下次速度，本次索引结果照常返回。
    }
    return { files: next, stats }
  })().finally(() => {
    pending = null
  })
  return pending
}

function allSymbols(index) {
  const rows = []
  for (const [file, entry] of Object.entries(index.files) as [string, any][]) {
    for (const symbol of entry.symbols) rows.push({ file, ...symbol })
  }
  return rows
}

function renderRow(row) {
  return `${row.file}:${row.line}  ${row.kind.padEnd(9)} ${row.name}${row.exported ? '' : '  (local)'}`
}

function header(index, extra = '') {
  const { stats } = index
  return `index: ${stats.files} files, ${stats.symbols} symbols (rescanned ${stats.rescanned}, cached ${stats.reused})${extra}`
}

const tools = [
  defineTool({
    name: 'symbols',
    description:
      '按名称 / 种类 / 路径列符号（声明级：函数、类、接口、类型、常量、Markdown 标题）。用于在不整文件读入的前提下定位代码。name 支持子串或正则。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '名称子串或正则（不填则列全部）' },
        kind: { type: 'string', description: 'function | class | interface | type | enum | const | heading 等' },
        path: { type: 'string', description: '只看在某个目录或文件前缀下' },
        limit: { type: 'integer', description: '条数上限，默认 120，最大 1000' },
        rebuild: { type: 'boolean', description: '强制全量重建缓存（默认按 mtime+size 增量）' },
      },
    },
    run: async args => {
      const root = process.cwd()
      const index = await loadIndex(root, { rebuild: optionalBool(args, 'rebuild', false) })
      const limit = optionalInt(args, 'limit', 120, { min: 1, max: 1000 })
      const kind = optionalString(args, 'kind').trim()
      const prefix = optionalString(args, 'path').trim().replace(/\\/g, '/').replace(/^\.\//, '')
      const needle = optionalString(args, 'name').trim()
      let pattern = null
      if (needle) {
        try {
          pattern = new RegExp(needle, 'i')
        } catch {
          pattern = null
        }
      }
      const rows = allSymbols(index)
        .filter(row => !kind || row.kind === kind)
        .filter(row => !prefix || row.file === prefix || row.file.startsWith(`${prefix}/`))
        .filter(row => !needle || (pattern ? pattern.test(row.name) : row.name.toLowerCase().includes(needle.toLowerCase())))
        .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
      if (rows.length === 0) return text(`${header(index)}\n(no matching symbols)`)
      const shown = rows.slice(0, limit)
      return text(
        [
          header(index, ` · matched ${rows.length}`),
          '',
          ...shown.map(renderRow),
          rows.length > shown.length ? `… ${rows.length - shown.length} more` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      )
    },
  }),

  defineTool({
    name: 'outline',
    description: '单个文件的符号大纲（按行号排序，带文件总行数）。读文件前先看它，避免为了找一段代码把整份文件拉进上下文。',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '相对工作区的文件路径' },
        rebuild: { type: 'boolean', description: '强制全量重建缓存' },
      },
      required: ['file'],
    },
    run: async args => {
      const root = process.cwd()
      const target = toPosix(path.relative(root, resolveInside(root, args?.file)))
      if (!familyOf(target)) {
        throw new Error(
          `不支持的文件类型 "${path.extname(target) || '(无扩展名)'}"。已支持：${SUPPORTED_EXTENSIONS.join(' ')}`,
        )
      }
      const index = await loadIndex(root, { rebuild: optionalBool(args, 'rebuild', false) })
      const entry = index.files[target] ?? (await readDirect(root, target))
      if (!entry) return text(`${target}: 读不到这个文件（不存在或无权限）`)
      const lines = [
        `${target}  (${entry.lines} lines, ${entry.symbols.length} symbols${entry.direct ? '，未索引，直接读取' : ''})`,
        '',
        ...entry.symbols.map(row => `${String(row.line).padStart(5)}  ${row.kind.padEnd(9)} ${row.name}${row.exported ? '' : '  (local)'}`),
      ]
      return text(lines.join('\n'))
    },
  }),

  defineTool({
    name: 'find-definition',
    description: '按名字找定义位置，返回 文件:行号 + 签名行。优先精确匹配，其次忽略大小写的子串匹配。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '符号名' },
        limit: { type: 'integer', description: '条数上限，默认 20，最大 200' },
        rebuild: { type: 'boolean', description: '强制全量重建缓存' },
      },
      required: ['name'],
    },
    run: async args => {
      const root = process.cwd()
      const name = requireString(args, 'name', { max: 200 })
      const limit = optionalInt(args, 'limit', 20, { min: 1, max: 200 })
      const index = await loadIndex(root, { rebuild: optionalBool(args, 'rebuild', false) })
      const lower = name.toLowerCase()
      const rows = allSymbols(index)
        .map(row => ({ row, rank: row.name === name ? 0 : row.name.toLowerCase() === lower ? 1 : 2 }))
        .filter(item => item.rank < 2 || item.row.name.toLowerCase().includes(lower))
        .sort((a, b) => a.rank - b.rank || a.row.file.localeCompare(b.row.file) || a.row.line - b.row.line)
      if (rows.length === 0) return text(`${header(index)}\n(no definition of "${name}")`)
      const shown = rows.slice(0, limit)
      return text(
        [
          header(index, ` · ${rows.length} candidate(s)`),
          '',
          ...shown.map(({ row }) => `${renderRow(row)}\n        ${row.sig}`),
          rows.length > shown.length ? `… ${rows.length - shown.length} more` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      )
    },
  }),

  defineTool({
    name: 'repo-map',
    description:
      '仓库地图：每个文件的符号数与导出名，一屏看清项目骨架。接手陌生仓库、或要在多个候选文件里选一个读的时候先用它。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '只看某个目录前缀' },
        limit: { type: 'integer', description: '文件数上限，默认 80，最大 500' },
        perFile: { type: 'integer', description: '每个文件最多列几个导出名，默认 8' },
        ignore: { type: 'array', items: { type: 'string' }, description: '额外忽略的目录名' },
        rebuild: { type: 'boolean', description: '强制全量重建缓存' },
      },
    },
    run: async args => {
      const root = process.cwd()
      const index = await loadIndex(root, { rebuild: optionalBool(args, 'rebuild', false) })
      const limit = optionalInt(args, 'limit', 80, { min: 1, max: 500 })
      const perFile = optionalInt(args, 'perFile', 8, { min: 1, max: 50 })
      const prefix = optionalString(args, 'path').trim().replace(/\\/g, '/').replace(/^\.\//, '')
      const extra = new Set(optionalStringArray(args, 'ignore'))
      const rows = (Object.entries(index.files) as [string, any][])
        .filter(([file]) => !prefix || file.startsWith(`${prefix}/`) || file === prefix)
        .filter(([file]) => !extra.has(file.split('/')[0]))
        .sort((a, b) => a[0].localeCompare(b[0]))
      if (rows.length === 0) return text(`${header(index)}\n(no indexed files)`)
      const shown = rows.slice(0, limit)
      const lines = shown.map(([file, entry]) => {
        const exported = entry.symbols.filter(symbol => symbol.exported).map(symbol => symbol.name)
        const names = exported.slice(0, perFile).join(', ')
        const more = exported.length > perFile ? `, … +${exported.length - perFile}` : ''
        return `${file}  (${entry.lines}L, ${entry.symbols.length} sym)  ${names}${more}`
      })
      return text(
        [
          header(index, ` · ${rows.length} file(s)`),
          '',
          ...lines,
          rows.length > shown.length ? `… ${rows.length - shown.length} more files` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      )
    },
  }),
]

startServer({ name: 'geini-index', version: APP_VERSION || '0.0.0', tools })
