// 项目结构与体量：tree / stats / largest / recent。
// 目的：让模型在动手前先看清目录形状与热点文件，而不是靠猜。只读，且不跟随符号链接。

import { readdir, stat, lstat } from 'node:fs/promises'
import path from 'node:path'
import { startServer, defineTool, text } from './_lib/server.mts'
import { APP_VERSION } from '../src/version.ts'
import {
  requireString,
  optionalInt,
  optionalBool,
  optionalStringArray,
  resolveInside,
  formatBytes,
} from './_lib/args.mts'

const DEFAULT_IGNORE = [
  'node_modules', '.git', '.worktrees', 'dist', 'build', 'out', 'coverage',
  '.next', '.cache', '.venv', '__pycache__', '.impeccable', '.screenshots',
]
const MAX_ENTRIES = 5000

function ignoreSet(extra) {
  return new Set([...DEFAULT_IGNORE, ...extra])
}

async function walk(root, { ignore, maxDepth, limit }) {
  const files = []
  let truncated = false

  const visit = async (dir, depth) => {
    if (truncated) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      // 权限或竞态导致的读不到目录：当作空目录跳过，不让整次扫描失败。
      return
    }
    for (const entry of entries) {
      if (files.length >= limit) {
        truncated = true
        return
      }
      if (ignore.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (maxDepth > 0 && depth >= maxDepth) continue
        await visit(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      let info
      try {
        info = await lstat(full)
      } catch {
        continue
      }
      files.push({ path: path.relative(root, full), size: info.size, mtime: info.mtimeMs })
    }
  }

  await visit(root, 0)
  return { files, truncated }
}

const tools = [
  defineTool({
    name: 'tree',
    description: '目录树（带文件大小）。默认忽略 node_modules/.git/dist 等噪音目录；depth 限制层数，避免大仓库刷屏。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '起始目录，默认工作区根' },
        depth: { type: 'integer', description: '最大层数，默认 3，0 表示不限' },
        ignore: { type: 'array', items: { type: 'string' }, description: '额外忽略的目录名' },
        files: { type: 'boolean', description: '是否列出文件（默认 true；false 只看目录骨架）' },
      },
    },
    run: async args => {
      const root = process.cwd()
      const start = args?.path ? resolveInside(root, args.path) : root
      const depth = optionalInt(args, 'depth', 3, { min: 0, max: 20 })
      const showFiles = optionalBool(args, 'files', true)
      const ignore = ignoreSet(optionalStringArray(args, 'ignore'))
      const lines = []
      let dirs = 0

      const visit = async (dir, prefix, level) => {
        let entries
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch {
          return
        }
        const visible = entries
          .filter(entry => !ignore.has(entry.name) && !entry.isSymbolicLink())
          .filter(entry => entry.isDirectory() || (showFiles && entry.isFile()))
          .sort((a, b) => {
            const rank = entry => (entry.isDirectory() ? 0 : 1)
            return rank(a) - rank(b) || a.name.localeCompare(b.name)
          })
        for (let index = 0; index < visible.length; index++) {
          const entry = visible[index]
          const last = index === visible.length - 1
          const branch = `${prefix}${last ? '└── ' : '├── '}`
          if (entry.isDirectory()) {
            dirs++
            lines.push(`${branch}${entry.name}/`)
            if (depth > 0 && level + 1 >= depth) continue
            await visit(path.join(dir, entry.name), `${prefix}${last ? '    ' : '│   '}`, level + 1)
          } else {
            const info = await stat(path.join(dir, entry.name)).catch(() => null)
            lines.push(`${branch}${entry.name}${info ? `  (${formatBytes(info.size)})` : ''}`)
          }
        }
      }

      await visit(start, '', 0)
      const rel = path.relative(root, start) || '.'
      return text([`${rel}/  (${dirs} dirs)`, ...lines].join('\n') || '(empty)')
    },
  }),

  defineTool({
    name: 'stats',
    description: '按扩展名汇总文件数与字节数，并给出总计。用于判断项目体量与主要语言构成。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '起始目录，默认工作区根' },
        ignore: { type: 'array', items: { type: 'string' }, description: '额外忽略的目录名' },
        top: { type: 'integer', description: '只列前 N 个扩展名，默认 20' },
      },
    },
    run: async args => {
      const root = process.cwd()
      const start = args?.path ? resolveInside(root, args.path) : root
      const top = optionalInt(args, 'top', 20, { min: 1, max: 200 })
      const ignore = ignoreSet(optionalStringArray(args, 'ignore'))
      const { files, truncated } = await walk(start, { ignore, maxDepth: 0, limit: MAX_ENTRIES })
      const byExt = new Map()
      let total = 0
      for (const file of files) {
        const ext = path.extname(file.path).toLowerCase() || '(no ext)'
        const row = byExt.get(ext) ?? { ext, count: 0, bytes: 0 }
        row.count++
        row.bytes += file.size
        total += file.size
        byExt.set(ext, row)
      }
      const rows = [...byExt.values()].sort((a, b) => b.bytes - a.bytes || b.count - a.count)
      const out = [
        `files: ${files.length}${truncated ? ` (truncated at ${MAX_ENTRIES})` : ''}`,
        `total: ${formatBytes(total)}`,
        '',
        ...rows.slice(0, top).map(row => `${row.ext.padEnd(14)} ${String(row.count).padStart(6)}  ${formatBytes(row.bytes)}`),
        rows.length > top ? `… ${rows.length - top} more extensions` : '',
      ].filter(Boolean)
      return text(out.join('\n'))
    },
  }),

  defineTool({
    name: 'largest',
    description: '体积最大的 N 个文件。用于找臃肿产物、误提交的大文件或该拆分的模块。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '起始目录，默认工作区根' },
        limit: { type: 'integer', description: '条数，默认 20，最大 200' },
        ignore: { type: 'array', items: { type: 'string' }, description: '额外忽略的目录名' },
      },
    },
    run: async args => {
      const root = process.cwd()
      const start = args?.path ? resolveInside(root, args.path) : root
      const limit = optionalInt(args, 'limit', 20, { min: 1, max: 200 })
      const ignore = ignoreSet(optionalStringArray(args, 'ignore'))
      const { files } = await walk(start, { ignore, maxDepth: 0, limit: MAX_ENTRIES })
      const rows = [...files].sort((a, b) => b.size - a.size).slice(0, limit)
      if (rows.length === 0) return text('(no files)')
      const width = Math.max(...rows.map(row => formatBytes(row.size).length))
      return text(rows.map(row => `${formatBytes(row.size).padStart(width)}  ${row.path}`).join('\n'))
    },
  }),

  defineTool({
    name: 'recent',
    description: '最近修改的 N 个文件（按 mtime 倒序）。用于「我刚才改了什么」和接手陌生工作区。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '起始目录，默认工作区根' },
        limit: { type: 'integer', description: '条数，默认 20，最大 200' },
        ignore: { type: 'array', items: { type: 'string' }, description: '额外忽略的目录名' },
      },
    },
    run: async args => {
      const root = process.cwd()
      const start = args?.path ? resolveInside(root, args.path) : root
      const limit = optionalInt(args, 'limit', 20, { min: 1, max: 200 })
      const ignore = ignoreSet(optionalStringArray(args, 'ignore'))
      const { files } = await walk(start, { ignore, maxDepth: 0, limit: MAX_ENTRIES })
      const rows = [...files].sort((a, b) => b.mtime - a.mtime).slice(0, limit)
      if (rows.length === 0) return text('(no files)')
      return text(
        rows
          .map(row => `${new Date(row.mtime).toISOString().replace('T', ' ').slice(0, 19)}  ${row.path}`)
          .join('\n'),
      )
    },
  }),

  defineTool({
    name: 'exists',
    description: '批量确认路径是否存在、是文件还是目录。用于在写代码前校验假设。',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: '要检查的路径列表' },
      },
      required: ['paths'],
    },
    run: async args => {
      const root = process.cwd()
      const list = args?.paths
      if (!Array.isArray(list) || list.length === 0) throw new Error('参数 "paths" 必须是非空字符串数组')
      if (list.length > 200) throw new Error('一次最多检查 200 个路径')
      const rows = await Promise.all(
        list.map(async item => {
          const target = resolveInside(root, requireString({ item }, 'item'))
          try {
            const info = await lstat(target)
            const kind = info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'other'
            return `${kind.padEnd(5)} ${item}${info.isFile() ? `  (${formatBytes(info.size)})` : ''}`
          } catch {
            return `miss  ${item}`
          }
        }),
      )
      return text(rows.join('\n'))
    },
  }),
]

startServer({ name: 'geini-fs-map', version: APP_VERSION || '0.0.0', tools })
