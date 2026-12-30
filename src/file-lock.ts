// 跨进程文件互斥锁（零运行时依赖，只用 node: 内置模块）：
// - O_EXCL 独占创建锁文件，写入 { pid, hostname, token }，持锁期间心跳刷新 mtime。
// - 同机持有者进程已死（ESRCH）立即破锁，不空等 staleMs；跨机或坏锁文件只在 mtime 超过 staleMs 后才破锁。
// - 破锁先把旧锁原子改名到唯一墓碑路径，再核对墓碑 token；若误挪了他人新锁，用 link(EEXIST) 恢复且不覆盖新锁。
// - 释放只删内容与自身 token 完全一致的锁文件；过期标记/墓碑清理不干扰他人。
// 注意：跨多个文件的互斥请用 withFileLocks（按规范化路径排序后一次性按序获取），不要自己嵌套不同文件锁。

import { link, mkdir, open, readFile, rename, rm, stat, unlink, utimes } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import path from 'node:path'

export const DEFAULT_LOCK_STALE_MS = 20_000
export const DEFAULT_LOCK_TIMEOUT_MS = 30_000

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Windows 下另一进程正在删除锁文件时，open('wx') 可能报 EPERM/EBUSY 而不是 EEXIST，同样代表锁正忙。
export function isLockBusyError(error) {
  const code = error?.code
  return code === 'EEXIST' || (process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY'))
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM 表示进程存在但无权发信号；只有 ESRCH 才能确认进程已退出。
    return error?.code === 'EPERM'
  }
}

function parseOwner(raw) {
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

async function inspectLock(lockPath, staleMs) {
  let handle
  try {
    handle = await open(lockPath, 'r')
  } catch (error) {
    if (error?.code === 'ENOENT') return { missing: true, stale: false, raw: '', owner: null }
    throw error
  }
  try {
    const [raw, info] = await Promise.all([handle.readFile('utf8'), handle.stat()])
    const age = Date.now() - info.mtimeMs
    const owner = parseOwner(raw)
    const pid = Number(owner?.pid)
    if (owner && Number.isInteger(pid) && pid > 0 && owner.hostname === hostname()) {
      // 同机有效持有者：进程死了立刻可回收（崩溃残留不需要等 staleMs），进程活着绝不过期破锁。
      return { missing: false, stale: !pidAlive(pid), raw, owner }
    }
    // 跨机持有者无法 kill 检测，或锁文件尚未写完/损坏：只在 mtime 超过 staleMs 后破锁，防误伤刚创建的锁。
    return { missing: false, stale: age > staleMs, raw, owner }
  } finally {
    await handle.close()
  }
}

async function breakStaleLock(lockPath, staleMs, expectedRaw) {
  const tombstone = `${lockPath}.stale-${process.pid}-${randomBytes(8).toString('hex')}`
  try {
    await rename(lockPath, tombstone)
  } catch (error) {
    // 持有者已释放或其他破锁者已挪走：回到外层重新竞争创建即可。
    if (error?.code === 'ENOENT' || isLockBusyError(error)) return false
    throw error
  }
  try {
    const movedRaw = await readFile(tombstone, 'utf8').catch(() => '')
    const moved = await inspectLock(tombstone, staleMs).catch(() => null)
    const sameLock = movedRaw === expectedRaw
    if (sameLock && (moved?.stale ?? true)) {
      await rm(tombstone, { force: true }).catch(() => {})
      return true
    }
    // 挪错了刚换上的新锁或刚续过心跳的锁：用 link 恢复，目标已存在时 link 报 EEXIST 而不覆盖他人新锁。
    await link(tombstone, lockPath).catch(() => {})
    await rm(tombstone, { force: true }).catch(() => {})
    return false
  } catch {
    // 墓碑已不存在说明并发清理已完成，回到外层重试。
    await rm(tombstone, { force: true }).catch(() => {})
    return false
  }
}

export async function withFileLock(lockPath, operation, { staleMs = DEFAULT_LOCK_STALE_MS, timeoutMs = DEFAULT_LOCK_TIMEOUT_MS, retryMs = 15 } = {}) {
  const target = path.resolve(String(lockPath))
  const safeStaleMs = Number.isFinite(Number(staleMs)) && Number(staleMs) >= 500 ? Number(staleMs) : DEFAULT_LOCK_STALE_MS
  const safeTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_LOCK_TIMEOUT_MS
  await mkdir(path.dirname(target), { recursive: true })

  const tokenValue = randomBytes(16).toString('hex')
  const payload = JSON.stringify({ pid: process.pid, hostname: hostname(), token: tokenValue, startedAt: Date.now() })
  const deadline = Date.now() + safeTimeoutMs

  for (;;) {
    let handle = null
    try {
      handle = await open(target, 'wx')
    } catch (error) {
      if (!isLockBusyError(error)) {
        throw new Error(`创建跨进程锁文件失败：${target}（${error.message}）。请确认目录可写。`, { cause: error })
      }
    }
    if (handle) {
      try {
        await handle.writeFile(payload, 'utf8')
        await handle.close()
        handle = null
      } catch (error) {
        await handle.close().catch(() => {})
        await unlink(target).catch(() => {})
        throw new Error(`写入跨进程锁文件失败：${target}（${error.message}）`, { cause: error })
      }
      break
    }

    try {
      const inspected = await inspectLock(target, safeStaleMs)
      if (!inspected.missing && inspected.stale) {
        if (await breakStaleLock(target, safeStaleMs, inspected.raw)) continue
      }
    } catch (error) {
      if (error?.code !== 'ENOENT' && !isLockBusyError(error)) throw error
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `等待跨进程锁超时（${Math.round(safeTimeoutMs / 1000)}s）：${target}。` +
          '若确认没有其他 geini 进程正在写入，可删除该 .lock 文件后重试。',
      )
    }
    await sleep(Math.max(2, retryMs) + Math.random() * Math.max(2, retryMs))
  }

  // 心跳间隔不超过 staleMs/3 且至少 250ms，保证长临界区（大压缩、慢磁盘）也不会被误判过期。
  const heartbeatMs = Math.max(250, Math.min(Math.floor(safeStaleMs / 3), 5_000))
  let lastBeat = Date.now()
  const heartbeat = setInterval(() => {
    const now = Date.now()
    if (now - lastBeat < heartbeatMs) return
    lastBeat = now
    utimes(target, new Date(now), new Date(now)).catch(() => {
      // 锁文件被外部删除时心跳失败忽略，释放阶段按完整内容核对不会误删他人锁。
    })
  }, Math.min(heartbeatMs, 2_000))
  heartbeat.unref?.()

  try {
    return await operation()
  } finally {
    clearInterval(heartbeat)
    try {
      const current = await readFile(target, 'utf8')
      if (current === payload) {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            await unlink(target)
            break
          } catch (error) {
            if (error?.code === 'ENOENT') break
            if (!isLockBusyError(error) || attempt === 4) break
            await sleep(15 * (attempt + 1))
          }
        }
      }
    } catch {
      // 锁文件已不存在时无需释放。
    }
  }
}

// 规范化锁文件路径：多锁排序与去重的唯一口径，Windows 不区分大小写。
export function canonicalLockPath(lockPath) {
  const resolved = path.resolve(String(lockPath))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function lockFileFor(dataFile) {
  return `${path.resolve(String(dataFile))}.lock`
}

// 多把跨进程锁按规范化路径字典序获取、逆序释放：全局总序保证任意组合调用都不会形成 AB-BA 死锁。
export function withFileLocks(lockPaths, operation, options = {}) {
  const unique = new Map()
  for (const item of lockPaths ?? []) {
    const full = path.resolve(String(item))
    unique.set(canonicalLockPath(full), full)
  }
  const ordered = [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, full]) => full)
  const runAt = index => (index >= ordered.length
    ? operation(ordered)
    : withFileLock(ordered[index], () => runAt(index + 1), options))
  return runAt(0)
}
