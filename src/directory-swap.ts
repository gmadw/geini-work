// 技能 / 插件目录原子覆盖（三段改名 + 跨进程互斥 + 崩溃孤儿恢复）：
// 1. 调用方先把新内容完整拷到目标同目录下的 .incoming-<name>-<pid>-<rand>（同卷 rename 才原子）。
// 2. 在目标级跨进程锁内复查覆盖许可，再把旧目录 dest rename 成隐藏 .prev-<name>-<pid>-<rand>（绝不先 rm(dest)）。
// 3. 把 .incoming 原子改名到 dest；第二步失败立即把 .prev 改名回 dest 恢复旧目录，备份不丢。
// 锁文件放系统临时目录按目标路径哈希命名：不在用户的 skills/ 或 plugins/ 目录留下 .lock 文件或空目录。

import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { canonicalLockPath, withFileLock } from './file-lock.ts'
import { renameWithRetry } from './atomic-write.ts'
import { assertPrivateDir, privateTempDir } from './private-fs.ts'

async function pathExists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function removeEntrySafe(target) {
  const info = await lstat(target).catch(() => null)
  if (!info) return
  if (info.isSymbolicLink()) await unlink(target)
  else await rm(target, { recursive: true, force: true })
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function targetLockPath(dest) {
  const digest = createHash('sha256').update(canonicalLockPath(path.resolve(dest))).digest('hex').slice(0, 32)
  return privateTempDir('dir-swap-locks', `${digest}.lock`)
}

// 解析本模块与历史插件 swap 留下的旁路目录名，提取目标名与属主 pid（旧 incoming 不带目标名时 targetName 为 null）。
export function parseSwapArtifact(entryName, destName) {
  const prevMatch = entryName.match(/^\.prev-(.+)-(\d+)-[0-9a-f]{8,}$/)
  if (prevMatch) return prevMatch[1] === destName ? { kind: 'prev', pid: Number(prevMatch[2]) } : null
  const incomingMatch = entryName.match(/^\.incoming-(.+)-(\d+)-[0-9a-f]{8,}$/)
  if (incomingMatch) return incomingMatch[1] === destName ? { kind: 'incoming', pid: Number(incomingMatch[2]) } : null
  const legacyIncoming = entryName.match(/^\.incoming-(\d+)-[0-9a-z]+$/)
  if (legacyIncoming) return { kind: 'incoming', pid: Number(legacyIncoming[1]), legacy: true }
  const legacyPluginPrev = entryName.match(/^(.+)\.old-(\d+)-[0-9a-z]+$/)
  if (legacyPluginPrev && legacyPluginPrev[1] === destName) {
    return { kind: 'prev', pid: Number(legacyPluginPrev[2]), legacy: true }
  }
  return null
}

// 必须在已持有目标目录锁的临界区内调用：此时不存在本模块其它活动进程正在切换同一目标。
async function recoverTargetOrphans(dest, { renameImpl = rename }: any = {}) {
  const destRoot = path.dirname(dest)
  const destName = path.basename(dest)
  const entries = await readdir(destRoot).catch(() => [])
  const recovered = []
  const cleaned = []
  const backups = []
  for (const name of entries) {
    const parsed = parseSwapArtifact(name, destName)
    if (!parsed) continue
    const full = path.join(destRoot, name)
    if (parsed.kind === 'prev') {
      backups.push(full)
    } else if (parsed.kind === 'incoming' && !pidAlive(parsed.pid)) {
      await removeEntrySafe(full).catch(() => {})
      cleaned.push(full)
    }
  }

  for (const backup of backups) {
    if (!(await pathExists(dest))) {
      // 上次进程死在 dest → .prev 之后、incoming → dest 之前（或回滚前崩溃）：恢复旧目录。
      await renameWithRetry(backup, dest, { retries: 5, renameImpl }).catch(() => {})
      if (await pathExists(dest)) recovered.push(dest)
    } else {
      // dest 已存在新版本：旧 .prev 只是成功后来不及清理的备份。
      await removeEntrySafe(backup).catch(() => {})
      cleaned.push(backup)
    }
  }
  return { recovered, cleaned }
}

// 显式启动/巡检恢复入口：扫描 destRoot 下所有本模块孤儿目录，按目标逐个拿锁恢复或清理。
export async function recoverDirectorySwaps(destRoot, { lockOptions, renameImpl = rename }: any = {}) {
  const names = await readdir(destRoot).catch(() => [])
  const targets = new Set<string>()
  for (const name of names) {
    const match = name.match(/^\.prev-(.+)-\d+-[0-9a-f]{8,}$/) ?? name.match(/^(.+)\.old-\d+-[0-9a-z]+$/)
    if (match) targets.add(match[1])
  }
  const summary = { recovered: [], cleaned: [] }
  for (const targetName of targets) {
    const dest = path.join(destRoot, targetName)
    await assertPrivateDir(privateTempDir('dir-swap-locks'))
    const result = await withFileLock(
      targetLockPath(dest),
      () => recoverTargetOrphans(dest, { renameImpl }),
      lockOptions,
    )
    summary.recovered.push(...result.recovered)
    summary.cleaned.push(...result.cleaned)
  }
  return summary
}

// 新目录已在同卷拷好（incoming）后调用：锁内复查 existed/overwrite，三段改名并在失败时回滚。
export async function commitDirectorySwap({
  incoming,
  dest,
  overwrite = true,
  overwriteError,
  renameImpl = rename,
}: any = {}, { lockOptions }: any = {}) {
  const target = path.resolve(String(dest))
  const staged = path.resolve(String(incoming))
  if (staged === target) throw new Error('暂存目录不能与目标目录相同')

  try {
    await assertPrivateDir(privateTempDir('dir-swap-locks'))
    return await withFileLock(targetLockPath(target), async () => {
      await recoverTargetOrphans(target, { renameImpl })
      const existed = await pathExists(target)
      if (existed && !overwrite) {
        throw overwriteError instanceof Error ? overwriteError : new Error(`目标已存在：${target}`)
      }

      const tag = randomBytes(6).toString('hex')
      const prev = path.join(path.dirname(target), `.prev-${path.basename(target)}-${process.pid}-${tag}`)
      if (existed) {
        // 先把旧目录改名让位（不删）：若这一步失败，旧目录原位未动。
        await renameWithRetry(target, prev, { retries: 5, renameImpl })
      }

      try {
        await renameWithRetry(staged, target, { retries: 4, renameImpl })
      } catch (error) {
        let rollbackOk = !existed
        if (existed) {
          try {
            await renameWithRetry(prev, target, { retries: 6, renameImpl })
            rollbackOk = true
          } catch (rollbackError) {
            rollbackOk = false
            const failure = new Error(
              `写入新目录失败（${error.message}），且自动回滚也失败（${rollbackError.message}）；` +
                `旧目录完整保留在备份目录 ${prev}，请手动改名恢复。`,
            )
            failure.cause = error
            throw failure
          }
        }
        if (rollbackOk) {
          throw new Error(
            `写入新目录失败，已回滚恢复原目录 ${target}（旧目录完好）：${error.message}`,
            { cause: error },
          )
        }
        throw error
      }

      // 新目录已就位，清理旧备份；删不掉也不影响已提交的新目录（下次进入锁时会按孤儿规则清理）。
      if (existed) await removeEntrySafe(prev).catch(() => {})
      return { dest: target, replaced: existed }
    }, lockOptions)
  } finally {
    // incoming 已被 rename 走时是 ENOENT 静默成功；失败回滚后残留的空壳在这里清掉。
    await removeEntrySafe(staged).catch(() => {})
  }
}

// 完整安装辅助：先拷到同卷唯一 .incoming，再交 commitDirectorySwap。拷贝失败时目标目录完全未被触碰。
export async function installDirectoryAtomic({
  sourceDir,
  dest,
  overwrite = true,
  overwriteError,
  copyImpl,
  renameImpl = rename,
  lockOptions,
}: any = {}) {
  const target = path.resolve(String(dest))
  await mkdir(path.dirname(target), { recursive: true })
  const tag = randomBytes(6).toString('hex')
  const incoming = path.join(path.dirname(target), `.incoming-${path.basename(target)}-${process.pid}-${tag}`)
  try {
    await copyImpl({ source: sourceDir, dest: incoming })
  } catch (error) {
    await removeEntrySafe(incoming).catch(() => {})
    throw error
  }
  return commitDirectorySwap({ incoming, dest: target, overwrite, overwriteError, renameImpl }, { lockOptions })
}
