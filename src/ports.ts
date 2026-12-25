// 本地端口工具：查监听、找空闲端口、按端口找进程、结束进程。
// 只依赖 node:net 与系统自带命令（netstat / lsof / ss、taskkill / kill），符合零依赖约束。

import net from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export function checkPort({ host = '127.0.0.1', port, timeoutMs = 3000 }: any = {}) {
  return new Promise(resolve => {
    const started = Date.now()
    const socket = net.connect({ host, port })
    const done = (open, detail) => {
      socket.destroy()
      resolve({ open, elapsedMs: Date.now() - started, detail })
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true, ''))
    socket.once('timeout', () => done(false, `${timeoutMs}ms 无响应`))
    socket.once('error', error => done(false, (error as any).code ?? error.message))
  })
}

export function findFreePort({ host = '127.0.0.1' }: any = {}) {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, host, () => {
      const port = (server.address() as any).port
      server.close(() => resolve(port))
    })
  })
}

function parseAddress(value) {
  const match = /^(.*):(\d+)$/.exec(String(value ?? '').trim())
  if (!match) return null
  const address = match[1].replace(/^\[|\]$/g, '')
  const port = Number(match[2])
  return Number.isInteger(port) && port > 0 ? { address, port } : null
}

function parseWindowsNetstat(text) {
  const rows = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    // Proto  Local Address  Foreign Address  State  PID
    if (parts.length < 5 || !/^TCP$/i.test(parts[0])) continue
    if (!/^LISTENING$/i.test(parts[3])) continue
    const local = parseAddress(parts[1])
    const pid = Number(parts[4])
    if (!local || !Number.isInteger(pid)) continue
    rows.push({ protocol: 'tcp', address: local.address, port: local.port, pid })
  }
  return rows
}

function parseLsof(text) {
  const rows = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = /^(\S+)\s+(\d+)\s+.*\bTCP\s+(.*?):(\d+)\s+\(LISTEN\)/i.exec(line)
    if (!match) continue
    rows.push({
      protocol: 'tcp',
      process: match[1],
      pid: Number(match[2]),
      address: match[3],
      port: Number(match[4]),
    })
  }
  return rows
}

function parseSs(text) {
  const rows = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!/^LISTEN/i.test(line.trim())) continue
    const parts = line.trim().split(/\s+/)
    const local = parseAddress(parts[3])
    if (!local) continue
    const pid = Number(/\bpid=(\d+)/.exec(line)?.[1])
    const process = /\("([^"]+)"/.exec(line)?.[1]
    rows.push({ protocol: 'tcp', address: local.address, port: local.port, pid: Number.isInteger(pid) ? pid : null, process })
  }
  return rows
}

export async function listListeningPorts() {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true })
      return parseWindowsNetstat(stdout)
    } catch {
      return []
    }
  }
  try {
    const { stdout } = await execFileAsync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'])
    const rows = parseLsof(stdout)
    if (rows.length > 0) return rows
  } catch {
    // 没装 lsof 时退回 ss；两者都没有就返回空表，不把工具变成硬依赖。
  }
  try {
    const { stdout } = await execFileAsync('ss', ['-ltnp'])
    return parseSs(stdout)
  } catch {
    return []
  }
}

export async function findPidByPort(port) {
  const rows = await listListeningPorts()
  return rows.find(row => row.port === Number(port) && Number.isInteger(row.pid)) ?? null
}

export async function killPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`PID 无效：${pid}`)
  if (pid === process.pid) throw new Error('拒绝结束 geini 自己的进程')
  if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true })
  } else {
    await execFileAsync('kill', ['-9', String(pid)])
  }
  return `已结束进程 ${pid}`
}
