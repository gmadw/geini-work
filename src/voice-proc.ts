// 本机录音/播放共用的子进程与 PATH 工具，平台相关但不依赖网络或语音配置。

import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'

export function findOnPath(name, { platform = process.platform, env = process.env, checkExecutable = null }: any = {}) {
  const pathEnv = env.PATH ?? env.Path ?? ''
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  const executable = checkExecutable ?? (file => {
    if (platform === 'win32') return true
    // 不能用本机 accessSync(X_OK)：在 Windows 上探测 linux 规则时它始终放行；按 POSIX 权限位判断可跨平台一致。
    try {
      return (statSync(file).mode & 0o111) !== 0
    } catch {
      return false
    }
  })
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const full = path.join(dir, name + ext)
      try {
        if (statSync(full).isFile() && executable(full)) return full
      } catch {
        // 继续找
      }
    }
  }
  return null
}

export function lastOutputLine(text) {
  const lines = String(text ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]
    if (line.startsWith('{')) {
      try {
        const json = JSON.parse(line)
        const detail = json?.error ?? json?.message ?? json?.msg ?? json?.Error
        if (typeof detail === 'string' && detail.trim()) return detail.trim()
        continue
      } catch {
        // 不是 JSON：按普通输出处理
      }
    }
    return line
  }
  return ''
}

// 跑一个短命令并收集输出；termux-microphone-record 的启动 / -q 都是这类调用。
export function spawnCapture(cmd, args, { spawnImpl = spawn, timeoutMs = 0 }: any = {}) {
  return new Promise(resolve => {
    let child
    try {
      child = spawnImpl(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      resolve({ error, output: '' })
      return
    }
    let output = ''
    const collect = chunk => {
      if (output.length < 4000) output += String(chunk)
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    let settled = false
    let timer = null
    const finish = value => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          // 进程可能已经退出
        }
        finish({ timedOut: true, output })
      }, timeoutMs)
    }
    child.once('error', error => finish({ error, output }))
    child.once('close', (code, signal) => finish({ code, signal, output }))
  })
}

// MediaRecorder 停止后还要写 MP4 索引（moov）；等到文件大小连续 120ms 不变再读。
export async function waitForStableSize(file, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let lastSize = -1
  let stableSince = Date.now()
  for (;;) {
    let size = 0
    try {
      size = (await stat(file)).size
    } catch {
      size = 0
    }
    if (size > 0 && size === lastSize) {
      if (Date.now() - stableSince >= 120) return size
    } else {
      lastSize = size
      stableSince = Date.now()
    }
    if (Date.now() >= deadline) return size
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}
