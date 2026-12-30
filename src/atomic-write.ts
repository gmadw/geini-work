// 原子写小工具：先写同目录唯一临时文件再 rename 覆盖目标。
// Windows 上目标文件被并发读取/句柄短暂占用时 rename 会抛 EPERM/EBUSY/EACCES，做有界指数退避重试；
// 重试耗尽或写入失败时清理临时文件，避免残留半写的 .tmp 污染目录。

import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function renameWithRetry(from, to, { retries = 6, baseDelayMs = 20, renameImpl = rename }: any = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await renameImpl(from, to)
      return
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= retries) throw error
      await sleep(baseDelayMs * (2 ** attempt))
    }
  }
}

export async function writeAtomicFile(target, content, { retries = 6, baseDelayMs = 20, encoding = 'utf8', renameImpl = rename }: any = {}) {
  const dir = path.dirname(target)
  await mkdir(dir, { recursive: true })
  const temp = path.join(dir, `.atomic-${process.pid}-${randomUUID()}.tmp`)
  try {
    await writeFile(temp, content, { encoding, flag: 'wx' })
    await renameWithRetry(temp, target, { retries, baseDelayMs, renameImpl })
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {
      // 清理临时文件失败不能掩盖真正的写入/改名错误。
    })
    throw error
  }
}
