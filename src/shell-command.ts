
// Windows 的 Bash 工具实际走 cmd.exe。只兼容含义明确的只读 POSIX 用法，
// 复杂命令保持原样，避免把 shell 改写变成另一个不可预测的执行层。

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { nodeCommand } from './node-runtime.ts'

const TAIL_HELPER_TS = fileURLToPath(new URL('./tail-stdin.ts', import.meta.url))
// 源码直跑用 .ts；编译后的 npm 安装包同目录是剥离类型后的 .js。
const TAIL_HELPER = existsSync(TAIL_HELPER_TS) ? TAIL_HELPER_TS : fileURLToPath(new URL('./tail-stdin.js', import.meta.url))
// Bun 单文件产物里 TAIL_HELPER 指向虚拟路径（磁盘不存在）：退回内联脚本交给真实 node -e 执行。
const INLINE_TAIL = "let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c).on('end',()=>{const t=s.replace(/\\r?\\n$/,'');const l=t?t.split(/\\r?\\n/):[];const c=Math.max(1,Number(process.argv[1])||10);process.stdout.write(l.slice(-c).join('\\n')+(l.length?'\\n':''))})"

function tailCommand(count) {
  const node = nodeCommand()
  if (existsSync(TAIL_HELPER)) return `| "${node}" "${TAIL_HELPER}" ${count}`
  return `| "${node}" -e "${INLINE_TAIL}" ${count}`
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
