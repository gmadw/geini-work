// 文件原子写与 JSONL 半行修复：会话、子代理记录、产物落盘共用。
// 原子写用同目录临时文件 + rename，避免进程崩溃或中途断电把原文件截成半截。
// 半行修复处理 JSONL 追加崩溃留下的无换行残缺尾行，防止下一次 append 把新 JSON 拼在半行后面。

import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

export async function writeFileAtomic(file, content) {
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true })
  const temp = path.join(dir, `.atomic-${process.pid}-${randomUUID()}.tmp`)
  try {
    await writeFile(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {
      // 清理临时文件失败不能掩盖真正导致写入失败的原始错误。
    })
    throw error
  }
}

// 检查文件末尾是否有换行终止符。调用方需保证同一文件写入串行（如 Session.writeQueue）。
// - 末尾已是 \n 或文件不存在：不动。
// - 尾行是完整 JSON 但缺换行（崩溃发生在写完 JSON 后、写 \n 前或同次写未刷全）：补 \n 保留这条完整事件。
// - 尾行是残缺 JSON：truncate 到最后一个 \n 处，返回丢弃字节数供审计记录。
export async function repairPartialLineTail(file) {
  let handle
  try {
    handle = await open(file, 'r+')
  } catch (error) {
    if (error.code === 'ENOENT') return { action: 'none', droppedBytes: 0 }
    throw error
  }
  try {
    const { size } = await handle.stat()
    if (size === 0) return { action: 'none', droppedBytes: 0 }
    const lastByte = Buffer.alloc(1)
    await handle.read(lastByte, 0, 1, size - 1)
    if (lastByte[0] === 0x0a) return { action: 'none', droppedBytes: 0 }

    const chunkSize = 64 * 1024
    let end = size
    let fragmentStart = 0
    while (end > 0) {
      const start = Math.max(0, end - chunkSize)
      const length = end - start
      const chunk = Buffer.alloc(length)
      await handle.read(chunk, 0, length, start)
      const newlineAt = chunk.lastIndexOf(0x0a)
      if (newlineAt !== -1) {
        fragmentStart = start + newlineAt + 1
        break
      }
      end = start
    }

    const fragmentLength = size - fragmentStart
    const fragment = Buffer.alloc(fragmentLength)
    if (fragmentLength > 0) await handle.read(fragment, 0, fragmentLength, fragmentStart)
    const tailText = fragment.toString('utf8').trim()
    if (tailText) {
      try {
        JSON.parse(tailText)
        await handle.write(Buffer.from('\n'), 0, 1, size)
        return { action: 'completed_newline', droppedBytes: 0 }
      } catch {
        // JSON 未写完整，下面按残缺尾行截断到最后一个换行。
      }
    }
    await handle.truncate(fragmentStart)
    return { action: 'truncated', droppedBytes: fragmentLength }
  } finally {
    await handle.close()
  }
}