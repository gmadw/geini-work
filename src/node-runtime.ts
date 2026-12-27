// Bun --compile 单文件运行时里 process.execPath 指向 geini 可执行文件本身，不是 node。
// 外部 Node 脚本（tail 辅助进程、项目 .mts MCP）若拿 process.execPath 当 node 启动，会把子进程拉成 geini CLI。

import { spawnSync } from 'node:child_process'

let cachedNode = null

export function resolveNodeCommand(options: any = {}) {
  const {
    isBun = Boolean(process.versions.bun),
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
    locate = null,
  } = options
  if (!isBun) return execPath
  const explicit = String(env.GEINI_NODE ?? '').trim()
  if (explicit) return explicit
  const lines = locate
    ? locate()
    : (() => {
        const r = spawnSync(platform === 'win32' ? 'where.exe' : 'which', ['node'], { encoding: 'utf8', windowsHide: true })
        return r.status === 0 ? (r.stdout ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean) : []
      })()
  const candidates = lines.filter(p => !/\.(cmd|bat)$/i.test(p))
  return candidates[0] ?? 'node'
}

export function nodeCommand() {
  cachedNode ??= resolveNodeCommand()
  return cachedNode
}
