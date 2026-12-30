// MCP 本地服务器的描述提取：读脚本头部注释 / Python docstring 作为用途说明（只读文件头，不 spawn 进程）。

import { open } from 'node:fs/promises'
import path from 'node:path'

// 项目内置服务器的第一行注释就是它的用途说明；只读文件头，不 spawn 进程。
const NOISY_COMMENT = /^(?:!|coding[:=]|SPDX-|Copyright|This file is part of|See LICENSE|eslint-|@ts-|[\w@./-]+\.(?:mjs|cjs|js|ts|py)$)/i
const LOCAL_SCRIPT = /\.(?:mjs|cjs|js|ts|py)$/i

async function readFileHead(file, bytes = 4096) {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

export function firstCommentLine(text, marker = '//') {
  const pattern = marker === '#' ? /^\s*#\s*(.+?)\s*$/ : /^\s*\/\/\s*(.+?)\s*$/
  for (const line of String(text ?? '').split(/\r?\n/).slice(0, 12)) {
    const match = line.match(pattern)
    if (!match) continue
    const value = match[1].replace(/^[-=*#\s]+/, '').trim()
    if (value && !NOISY_COMMENT.test(value)) return value
  }
  return ''
}

// Python 服务器通常用模块 docstring 说明用途；首行注释多是 shebang/编码/许可证。
export function firstDocstringLine(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  for (let index = 0; index < lines.length && index < 60; index += 1) {
    const line = lines[index].trim()
    if (!line) continue
    if (line.startsWith('#!') || line.startsWith('#')) continue
    const match = line.match(/^(?:"""|''')/)
    if (!match) return ''
    const rest = line.slice(3).replace(/(?:"""|''')$/, '').trim()
    if (rest) return rest
    for (let next = index + 1; next < lines.length; next += 1) {
      const value = lines[next].trim()
      if (!value) continue
      if (/^(?:"""|''')/.test(value)) return ''
      return value
    }
    return ''
  }
  return ''
}

export async function localServerDescription(config, { cwd = process.cwd() }: any = {}) {
  if (typeof config?.description === 'string' && config.description.trim()) return config.description.trim()
  const args = Array.isArray(config?.args) ? config.args : []
  for (const arg of args) {
    if (typeof arg !== 'string' || !LOCAL_SCRIPT.test(arg)) continue
    const file = path.isAbsolute(arg) ? arg : path.resolve(cwd, arg)
    try {
      const text = await readFileHead(file)
      const line = arg.toLowerCase().endsWith('.py')
        ? firstDocstringLine(text) || firstCommentLine(text, '#')
        : firstCommentLine(text)
      if (line) return line
    } catch {
      // 本地脚本不存在或读不到：跳过，不影响服务器本身。
    }
  }
  return ''
}

// 用户级 mcp.json 常用 `node <script>` / `python <script>` 指向本地文件；
// 给这些条目补上脚本头部说明，避免覆盖内置服务器后描述又变空。
export async function enrichMcpServers(servers, { cwd }: any = {}) {
  const next: any = {}
  for (const [name, config] of Object.entries((servers ?? {}) as Record<string, any>)) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      next[name] = config
      continue
    }
    if (typeof config.description === 'string' && config.description.trim()) {
      next[name] = config
      continue
    }
    const description = await localServerDescription(config, { cwd })
    next[name] = description ? { ...config, description } : config
  }
  return next
}
