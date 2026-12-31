// ACP runner 子进程拉起与进程树终止。
// Windows 上 .cmd/.bat 绝不能把整串参数丢给无引号的 shell:true（Node 会直接把 args join 空格），
// 这里自己按 cmd.exe /s /c 规则逐参数加双引号，并用 windowsVerbatimArguments 原样传递命令行。

import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import path from 'node:path'

// Windows 上 .cmd/.bat 不能直接被执行；npm 安装的 CLI 往往只有 .cmd/.ps1 两个 shim：
// CreateProcess 找不到裸名字，必须按 PATHEXT 自己解析（.ps1 不能直接执行，跳过）。
export function resolveCommand(command, env) {
  if (process.platform !== 'win32') return command
  if (command.includes('/') || command.includes('\\')) return command
  const pathEnv = env.PATH || env.Path || ''
  const exts = ['.exe', '.cmd', '.bat', '.com']
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext)
      try {
        if (statSync(candidate).isFile()) return candidate
      } catch {
        // 这个目录里没有候选文件，继续下一个。
      }
    }
  }
  return command
}

// 单个参数放进双引号：反斜杠在引号或串尾前翻倍、内嵌双引号转义。
// 双引号包住后 cmd.exe 不再把 & | < > ( ) 当命令分隔符。
function quoteCmdArg(value) {
  const escaped = String(value)
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/g, '$1$1')
  return `"${escaped}"`
}

export function spawnRunner(command, args, { cwd, env }) {
  const mergedEnv = { ...process.env, ...env }
  const resolved = resolveCommand(command, mergedEnv)
  const options: any = {
    cwd,
    env: mergedEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    // POSIX 上让 runner 成为独立进程组，超时清理时才能连同孙进程一起杀掉（Windows 走 taskkill /T）。
    detached: process.platform !== 'win32',
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved)) {
    // cmd /s /c 要求整段命令再包一层双引号：""path" "arg1" ..."；路径与参数各自已加引号，空格与 & 均不拆命令。
    const inner = [`"${resolved.replace(/"/g, '""')}"`, ...args.map(quoteCmdArg)].join(' ')
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${inner}"`], {
      ...options,
      windowsVerbatimArguments: true,
    })
  }
  return spawn(resolved, args, options)
}

// 终止整棵进程树并等杀树工具本身执行完（之前 taskkill 异步 unref 立刻返回，调用方以为树已死）。
export async function killProcessTree(child) {
  if (!child) return
  if (process.platform === 'win32' && child.pid) {
    await new Promise<void>(resolve => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      let timer
      try {
        const tk = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
          stdio: 'ignore',
          windowsHide: true,
        })
        timer = setTimeout(() => {
          try { tk.kill() } catch { /* taskkill 已退出 */ }
          done()
        }, 5_000)
        tk.once('exit', done)
        tk.once('error', done)
      } catch {
        done()
      }
    })
  }
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL')
      return
    } catch {
      // runner 可能不是进程组组长或已退出，退回只杀直接子进程
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // 进程已经消失时 kill 会失败，忽略即可。
  }
}
