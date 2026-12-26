// 记忆文件的底层 IO：路径解析、原子写与按文件路径分片的写锁。
// 从 memory.ts 抽出，避免热层/冷层/失效血缘三个模块各写一套锁和原子写。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { geiniPath, projectStateDir } from './config.ts'
import { normalizeScope } from '../core/memory.ts'

const MEMORY_NAME = 'memory.md'
const COLD_NAME = 'memory.cold.md'
const memoryQueues = new Map()

export const projectMemoryFile = cwd => path.join(projectStateDir(cwd), MEMORY_NAME)
export const globalMemoryFile = () => geiniPath(MEMORY_NAME)

// 冷层与热层同目录：压缩时被挤出去的条目挪到这里，默认不进提示，但仍然检索得到。
export const projectColdMemoryFile = cwd => path.join(projectStateDir(cwd), COLD_NAME)
export const globalColdMemoryFile = () => geiniPath(COLD_NAME)

export function memoryFileFor(cwd, scope) {
  return normalizeScope(scope) === 'global' ? globalMemoryFile() : projectMemoryFile(cwd)
}

export async function readMemoryText(file) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw new Error(
      `读取记忆文件失败：${file}。请确认文件存在且当前用户有读权限，或修复/删除损坏的文件后重试。`,
      { cause: error },
    )
  }
}

export async function writeMemoryFile(file, content) {
  const dir = path.dirname(file)
  const temp = path.join(dir, `.memory-${process.pid}-${randomUUID()}.tmp`)
  await mkdir(dir, { recursive: true })
  await writeFile(temp, content, { encoding: 'utf8', flag: 'wx' })
  await rename(temp, file)
}

// 锁按文件路径分片：项目与全局互不阻塞。
export function withMemoryLock(file, operation) {
  const previous = memoryQueues.get(file) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(operation)
  const queued = current.catch(() => {})
  memoryQueues.set(file, queued)
  return current.finally(() => {
    if (memoryQueues.get(file) === queued) memoryQueues.delete(file)
  })
}