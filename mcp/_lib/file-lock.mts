// 记忆图谱文件锁：O_EXCL 创建、JSON 持有者信息、同机死主检测、mtime 过期破锁与心跳续期。
// 零依赖，只用 node: 内置模块。

import { mkdir, open, readFile, stat, unlink, utimes } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import path from 'node:path'

const LOCK_STALE_MS = 30_000
const LOCK_TIMEOUT_MS = 60_000
const LOCK_RETRY_MS = 10

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Windows 删除文件期间再次打开可能先报 EPERM，和 EEXIST 一样表示锁正被占用。
const isLockBusy = error => error?.code === 'EEXIST' || (process.platform === 'win32' && error?.code === 'EPERM')

function isLockOwnerDead(contents) {
  let owner
  try {
    owner = JSON.parse(contents)
  } catch {
    return false
  }
  if (typeof owner?.pid !== 'number' || owner.hostname !== hostname()) return false
  try {
    process.kill(owner.pid, 0)
    return false
  } catch (error) {
    // EPERM 表示进程存在但不属于当前用户；只有 ESRCH 说明持有锁的进程已退出。
    return error?.code === 'ESRCH'
  }
}

async function isLockStale(lockPath, staleMs) {
  const handle = await open(lockPath, 'r')
  try {
    const [contents, info] = await Promise.all([handle.readFile('utf8'), handle.stat()])
    return isLockOwnerDead(contents) || Date.now() - info.mtimeMs > staleMs
  } finally {
    await handle.close()
  }
}

// 破锁本身再加一层独占文件，避免两个等待者同时判定同一把过期锁并互相删掉对方刚拿到的新锁。
async function breakStaleLock(lockPath, staleMs) {
  const breakerPath = `${lockPath}.break`
  let breaker
  try {
    breaker = await open(breakerPath, 'wx')
  } catch (error) {
    if (!isLockBusy(error)) throw error
    const info = await stat(breakerPath).catch(() => null)
    if (info && Date.now() - info.mtimeMs > staleMs) {
      await unlink(breakerPath).catch(() => {
        // 滞留的破锁标记清理失败时等下一轮再试，不能掩盖真正的过期锁判断。
      })
    }
    return false
  }
  try {
    await breaker.close()
    if (!(await isLockStale(lockPath, staleMs))) return false
    await unlink(lockPath)
    return true
  } finally {
    await unlink(breakerPath).catch(() => {
      // 破锁标记只是短暂的互斥哨兵，清理失败不能掩盖锁操作结果。
    })
  }
}

export async function withFileLock(lockPath, operation, { staleMs = LOCK_STALE_MS, timeoutMs = LOCK_TIMEOUT_MS, retryMs = LOCK_RETRY_MS } = {}) {
  try {
    await mkdir(path.dirname(lockPath), { recursive: true })
  } catch (error) {
    throw new Error(`创建记忆图谱锁目录失败：${path.dirname(lockPath)}（${error.message}）`, { cause: error })
  }
  const token = JSON.stringify({ pid: process.pid, hostname: hostname(), token: randomBytes(16).toString('hex') })
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let handle
    try {
      handle = await open(lockPath, 'wx')
    } catch (error) {
      if (!isLockBusy(error)) {
        throw new Error(`创建记忆图谱锁失败：${lockPath}（${error.message}）`, { cause: error })
      }
    }
    if (handle) {
      try {
        await handle.writeFile(token)
        await handle.close()
      } catch (error) {
        await handle.close().catch(() => {
          // 关闭刚创建但写入失败的锁句柄失败时忽略，随后会尝试删除该锁文件。
        })
        await unlink(lockPath).catch(() => {
          // 清理半成品锁失败时只能等它过期，不覆盖原始写锁错误。
        })
        throw new Error(`写入记忆图谱锁失败：${lockPath}（${error.message}）`, { cause: error })
      }
      break
    }
    try {
      if (await isLockStale(lockPath, staleMs) && await breakStaleLock(lockPath, staleMs)) continue
    } catch (error) {
      // 持锁者刚好释放导致文件消失，或 Windows 正在删除锁文件，都立刻重试。
      if (error?.code === 'ENOENT' || isLockBusy(error)) continue
      throw new Error(`检查记忆图谱锁失败：${lockPath}（${error.message}）`, { cause: error })
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待记忆图谱锁超时：${lockPath}。若没有其他 geini 正在写入，可删除该锁文件后重试。`)
    }
    await sleep(retryMs + Math.random() * retryMs)
  }
  // 持锁期间持续刷新 mtime，大图谱或慢磁盘写入超过 staleMs 也不会被当成遗留锁破掉。
  const heartbeat = setInterval(() => {
    const now = new Date()
    utimes(lockPath, now, now).catch(() => {
      // 心跳只是续期，个别一次失败由后续心跳或 staleMs 兜底，不终止持锁操作。
    })
  }, staleMs / 2)
  heartbeat.unref?.()
  try {
    return await operation()
  } finally {
    clearInterval(heartbeat)
    // 只删除自己的锁：若持锁太久被误判破锁后别人已拿到新锁，token 不匹配就不能动。
    const current = await readFile(lockPath, 'utf8').catch(() => null)
    if (current === token) {
      await unlink(lockPath).catch(() => {
        // 锁已被其他等待者清理时无需报错，操作结果已经确定。
      })
    }
  }
}