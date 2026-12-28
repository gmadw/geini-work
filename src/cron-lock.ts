// cron 任务执行锁与 cron.json 写锁：
// - 执行锁按 job.id 互斥：带 token 释放（只删自己拿的那把锁）、周期心跳刷新 mtime，
//   破锁前同时检查 mtime 过期与持有者 pid 存活，防止长任务/休眠后被并发重入。
// - 写锁只包住 cron.json 毫秒级的读-改-写临界区，绝不在执行任务期间持有。

import { readFile, writeFile, mkdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { geiniPath } from './config.ts'
export function cronLockFile(id) {
  const key = createHash('sha256').update(String(id)).digest('hex').slice(0, 24)
  return geiniPath(`cron-${key}.lock`)
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM 表示进程存在但无权发信号，仍算存活；ESRCH 才是进程已退出。
    return error?.code === 'EPERM'
  }
}

async function breakStaleLock(file, staleMs) {
  const info = await stat(file).catch(() => null)
  if (!info) return true // 持锁者已自行释放，调用方直接重试创建。
  if (Date.now() - info.mtimeMs <= staleMs) return false
  const raw = await readFile(file, 'utf8').catch(() => '')
  try {
    const pid = Number(JSON.parse(raw)?.pid)
    // mtime 可能因为笔记本休眠/暂停调度变旧，只要持有者进程还在跑就绝不破锁。
    if (processAlive(pid)) return false
  } catch {
    // 读不出 pid 的坏锁按过期锁处理。
  }

  // 先原子改名再删：避免 A、B 同时破过期锁时把第三方刚 wx 新建的新锁删掉。
  const tombstone = `${file}.stale.${process.pid}.${randomUUID()}`
  try {
    await rename(file, tombstone)
  } catch {
    return true // 锁已被其他进程改名或删除，回到外层重试。
  }
  const moved = await stat(tombstone).catch(() => null)
  if (moved && Date.now() - moved.mtimeMs <= staleMs) {
    // 改名前一瞬间心跳刚刷新过：尽量放回原位，不抢别人的锁。
    const content = await readFile(tombstone, 'utf8').catch(() => '')
    if (content) await writeFile(file, content, { flag: 'wx' }).catch(() => {})
  } else {
    await rm(tombstone, { force: true }).catch(() => {})
    return true
  }
  await rm(tombstone, { force: true }).catch(() => {})
  return false
}

async function acquireFileLock(file, { staleMs, heartbeatMs = 0 }) {
  await mkdir(path.dirname(file), { recursive: true })
  const token = randomUUID()
  const payload = JSON.stringify({ pid: process.pid, token, startedAt: Date.now() })
  try {
    await writeFile(file, payload, { flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    if (!(await breakStaleLock(file, staleMs))) return null
    try {
      await writeFile(file, payload, { flag: 'wx' })
    } catch (retryError) {
      if (retryError?.code !== 'EEXIST') throw retryError
      return null
    }
  }

  const timer = heartbeatMs > 0
    ? setInterval(() => {
        utimes(file, new Date(), new Date()).catch(() => {
          // 锁文件被外部清理时忽略心跳失败；释放阶段按 token 核对，不会误删。
        })
      }, heartbeatMs)
    : null
  timer?.unref?.()

  return async () => {
    if (timer) clearInterval(timer)
    try {
      const held = JSON.parse(await readFile(file, 'utf8'))
      // 只有锁文件里仍是自己的 token 才能删：被破锁或他人接管后的新锁必须保留。
      if (held?.token !== token) return
      await rm(file, { force: true })
    } catch {
      // 锁已不存在或读取失败时无需释放，也不把清理错误抛给任务结果。
    }
  }
}

export async function acquireJobLock(job) {
  const rawBudget = Number(job?.turnTimeBudgetMs)
  const baseBudget = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 10 * 60_000
  const staleMs = Math.max(60_000, baseBudget + 5 * 60_000)
  // 心跳间隔取 min(30s, staleMs/3) 且不低于 5s，保证一个 staleMs 窗口内至少刷新三次。
  const heartbeatMs = Math.max(5_000, Math.min(30_000, Math.floor(staleMs / 3)))
  return acquireFileLock(cronLockFile(job.id), { staleMs, heartbeatMs })
}

// 短临界区跨进程写锁（毫秒级读-改-写），lockFile 为锁文件完整路径。
export async function withFileLock(lockFile, fn, { staleMs = 30_000, timeoutMs = 5_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const release = await acquireFileLock(lockFile, { staleMs })
    if (release) {
      try {
        return await fn()
      } finally {
        await release()
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(`配置写入锁超过 ${Math.round(timeoutMs / 1000)} 秒未释放：${lockFile}（请稍后重试）`)
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

// cron.json 读-改-写串行化：持锁时间仅限一次 loadCron + saveCron（毫秒级）。
export async function withCronFileLock(fn) {
  return withFileLock(geiniPath('cron-json.lock'), fn)
}


// 只读探测任务执行锁是否仍有效（心跳未过期且持有者 pid 存活）：不破锁、不改 mtime。
export async function isCronJobRunning(job, lockFile = '') {
  const file = lockFile || cronLockFile(job?.id ?? '')
  const rawBudget = Number(job?.turnTimeBudgetMs)
  const baseBudget = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 10 * 60_000
  const staleMs = Math.max(60_000, baseBudget + 5 * 60_000)
  const info = await stat(file).catch(() => null)
  if (!info || Date.now() - info.mtimeMs > staleMs) return false
  try {
    const held = JSON.parse(await readFile(file, 'utf8'))
    return processAlive(Number(held?.pid))
  } catch {
    return false
  }
}
