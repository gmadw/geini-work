import { spawn } from 'node:child_process'

export function createBoundedOutput(limit = 30_000) {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 30_000
  let text = ''
  let total = 0
  let truncated = false

  return {
    add(chunk) {
      const value = String(chunk)
      total += value.length
      const remaining = max - text.length
      if (remaining > 0) text += value.slice(0, remaining)
      if (total > max) truncated = true
    },
    get text() {
      return text
    },
    get total() {
      return total
    },
    get truncated() {
      return truncated
    },
  }
}

// 按字节缓存子进程输出：Windows 控制台既可能吐 UTF-8，也可能吐 GBK，
// 只有拿到完整字节后才能可靠判断该用哪种编码解码。
export function createBoundedBytes(limit = 120_000) {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 120_000
  const chunks = []
  let size = 0
  let truncated = false

  return {
    add(chunk) {
      if (!chunk) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      if (size >= max) {
        truncated = true
        return
      }
      const room = max - size
      if (buffer.length > room) {
        chunks.push(buffer.subarray(0, room))
        size = max
        truncated = true
        return
      }
      chunks.push(buffer)
      size += buffer.length
    },
    get buffer() {
      return Buffer.concat(chunks, size)
    },
    get truncated() {
      return truncated
    },
  }
}

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true })
const UTF8 = new TextDecoder('utf-8')
let legacyWindowsDecoder = null
let legacyWindowsTried = false

function windowsLegacyDecoder() {
  if (legacyWindowsTried) return legacyWindowsDecoder
  legacyWindowsTried = true
  try {
    legacyWindowsDecoder = new TextDecoder('gb18030')
  } catch {
    // 精简 ICU 构建没有 gb18030：退回 UTF-8，至少不让输出读取失败
    legacyWindowsDecoder = null
  }
  return legacyWindowsDecoder
}

function decodeLine(line, platform) {
  if (!line.length) return ''
  try {
    return UTF8_FATAL.decode(line)
  } catch {
    if (platform === 'win32') {
      const gb = windowsLegacyDecoder()
      if (gb) return gb.decode(line)
    }
    return UTF8.decode(line)
  }
}

// 逐行判断编码：cmd / javac 的中文报错往往是 GBK，而现代 CLI 的输出是 UTF-8。
// 整段按一种编码解码会把混合输出里另一半弄乱，按行回退更稳。
export function decodeProcessOutput(buffer, { platform = process.platform }: any = {}) {
  if (!buffer || buffer.length === 0) return ''
  if (buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer)
    if (buffer[0] === 0xfe && buffer[1] === 0xff) {
      try {
        return new TextDecoder('utf-16be').decode(buffer)
      } catch {
        // 少数 ICU 构建缺 utf-16be，继续按行处理
      }
    }
  }

  const lines = []
  let start = 0
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] !== 0x0a) continue
    lines.push(buffer.subarray(start, index + 1))
    start = index + 1
  }
  if (start < buffer.length) lines.push(buffer.subarray(start))
  return lines.map(line => decodeLine(line, platform)).join('')
}

// 只合并极短时间窗口内的并发重复调用；像钩子超时后 1s 再次调用的强制升级不能被永久吞掉。
const lastTerminatedAt = new WeakMap()
const TERMINATE_DEDUPE_MS = 250

function killWindowsProcessTree(rootPid, child) {
  let fallback = false
  const killChild = () => {
    if (fallback) return
    fallback = true
    try {
      child.kill('SIGKILL')
    } catch {
    }
  }

  // 主进程先退出时 Windows 不会重设子进程的 PPID：用快照做一次 BFS，把仍存活的各级孙进程按 PID 清掉。
  const sweepOrphans = () => {
    let snapshot
    try {
      snapshot = spawn('wmic', ['process', 'get', 'ProcessId,ParentProcessId', '/format:csv'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    } catch {
      return
    }
    let out = ''
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      const childrenOf = new Map()
      for (const row of out.split(/\r?\n/)) {
        const parts = row.trim().split(',')
        if (parts.length < 3 || parts[0] === 'Node') continue
        const ppid = Number(parts[parts.length - 2])
        const pid = Number(parts[parts.length - 1])
        if (!Number.isInteger(ppid) || !Number.isInteger(pid) || pid <= 0) continue
        const list = childrenOf.get(ppid)
        if (list) list.push(pid)
        else childrenOf.set(ppid, [pid])
      }
      const root = Number(rootPid)
      const seen = new Set([root])
      const queue = [root]
      const pids = []
      while (queue.length) {
        const current = queue.shift()
        for (const next of childrenOf.get(current) ?? []) {
          if (seen.has(next)) continue
          seen.add(next)
          pids.push(next)
          queue.push(next)
        }
      }
      if (pids.length === 0) return
      const killArgs = ['/F']
      for (const pid of pids) killArgs.push('/PID', String(pid))
      try {
        const cleaner = spawn('taskkill', killArgs, { windowsHide: true, stdio: 'ignore' })
        cleaner.once('error', () => {})
      } catch {
      }
    }
    const timer = setTimeout(() => {
      try {
        snapshot.kill()
      } catch {
      }
      finish()
    }, 4000)
    timer.unref?.()
    snapshot.stdout.on('data', chunk => {
      if (out.length < 16 * 1024 * 1024) out += chunk.toString('utf8')
    })
    snapshot.once('error', finish)
    snapshot.once('close', finish)
  }

  try {
    const killer = spawn('taskkill', ['/PID', String(rootPid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
    killer.once('error', killChild)
    killer.once('close', code => {
      if (code !== 0) killChild()
      sweepOrphans()
    })
  } catch {
    killChild()
    sweepOrphans()
  }
}

export function terminateProcessTree(child) {
  if (!child?.pid) return
  const now = Date.now()
  const last = lastTerminatedAt.get(child)
  if (last !== undefined && now - last < TERMINATE_DEDUPE_MS) return
  lastTerminatedAt.set(child, now)

  if (process.platform === 'win32') {
    killWindowsProcessTree(child.pid, child)
    return
  }

  const signalGroup = signal => {
    try {
      process.kill(-child.pid, signal)
      return true
    } catch {
      return false
    }
  }

  if (!signalGroup('SIGTERM')) {
    try {
      child.kill('SIGTERM')
    } catch {
    }
  }

  const force = () => {
    if (!signalGroup('SIGKILL')) {
      try {
        child.kill('SIGKILL')
      } catch {
      }
    }
  }
  const timer = setTimeout(force, 1000)
  timer.unref?.()
}
