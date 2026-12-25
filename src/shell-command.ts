
// Windows 的 Bash 工具实际走 cmd.exe。只兼容含义明确的只读 POSIX 用法，
// 复杂命令保持原样，避免把 shell 改写变成另一个不可预测的执行层。

import { fileURLToPath } from 'node:url'

const TAIL_HELPER = fileURLToPath(new URL('./tail-stdin.ts', import.meta.url))

function tailCommand(count) {
  return `| "${process.execPath}" "${TAIL_HELPER}" ${count}`
}

function normalizeLs(command) {
  const match = /^\s*ls(?:\s+(-[al]+))?(?:\s+([\s\S]+?))?\s*$/i.exec(command)
  if (!match) return null
  const showAll = match[1]?.toLowerCase().includes('a') === true
  const target = match[2]?.trim()
  return `dir${showAll ? ' /a' : ''}${target ? ` ${target}` : ''}`
}

export function normalizeShellCommand(command, platform = process.platform) {
  const source = String(command ?? '')
  if (platform !== 'win32' || !source.trim()) return source

  let body = source
  let suffix = ''
  const tail = /\|\s*tail(?:\s+(?:-n\s*(\d+)|-n(\d+)|-(\d+)))?\s*$/i.exec(source)
  if (tail) {
    const count = Number(tail[1] ?? tail[2] ?? tail[3] ?? 10)
    body = source.slice(0, tail.index).trimEnd()
    suffix = ` ${tailCommand(count)}`
  }

  const ls = normalizeLs(body)
  if (ls !== null) return `${ls}${suffix}`
  return suffix ? `${body}${suffix}` : source
}
