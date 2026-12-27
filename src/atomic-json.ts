// 同文件串行操作队列 + 随机唯一临时文件原子替换。
// 原先用 ${pid}.${Date.now()}.tmp 在同一毫秒的并发 saveConfig 之间同名，rename 会 ENOENT 并丢更新。

import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

const queues = new Map()

export function queueFileOperation(key, fn) {
  const previous = queues.get(key) ?? Promise.resolve()
  // 前一次失败不阻塞后续排队任务；key 的队尾只保留 settled 状态，避免 unhandled rejection。
  const run = previous.then(fn, fn)
  const settled = run.then(() => undefined, () => undefined)
  queues.set(key, settled)
  settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return run
}

export async function atomicWriteText(file, text) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(temp, text, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {
      // 临时文件可能已被 rename 移走或根本未创建；清理失败不覆盖原始 IO 错误。
    })
    throw error
  }
}

export function atomicWriteJson(file, value) {
  return atomicWriteText(file, JSON.stringify(value, null, 2) + '\n')
}
