// 候选队列文件的底层读写：独立成模块供 memory-write 与 memory-candidates 共用，避免两者互相依赖成环。

import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { projectStateDir } from './config.ts'
import { emptyCandidates, parseCandidates, serializeCandidates } from '../core/insights/candidates.ts'
import { withMemoryLock } from './memory-io.ts'
import { writeAtomicFile } from './atomic-write.ts'

const FILE = 'memory-candidates.json'

export function candidatesFile(cwd) {
  return path.join(projectStateDir(cwd), FILE)
}

export async function loadCandidates(cwd) {
  try {
    return parseCandidates(await readFile(candidatesFile(cwd), 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyCandidates()
    throw error
  }
}

export async function saveCandidates(cwd, state, { tx }: any = {}) {
  const file = candidatesFile(cwd)
  return withMemoryLock(file, async () => {
    await writeAtomicFile(file, serializeCandidates(state))
    return state
  }, { tx })
}
