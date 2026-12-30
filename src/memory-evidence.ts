
// 期望计数的落盘：<projectStateDir>/memory-evidence.json。
// 只在写入侧累加，读取侧（Memory list / review）用它显示"这条已经被确认过几次"。

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { projectStateDir } from './config.ts'
import { bumpEvidence, emptyEvidence, parseEvidence, serializeEvidence } from '../core/insights/memory-evidence.ts'
import { withMemoryLock } from './memory-io.ts'
import { writeAtomicFile } from './atomic-write.ts'

const FILE = 'memory-evidence.json'

export function evidenceFile(cwd) {
  return path.join(projectStateDir(cwd), FILE)
}

export async function loadEvidence(cwd) {
  try {
    return parseEvidence(await readFile(evidenceFile(cwd), 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyEvidence()
    // 计数是旁路：读不出来就当没有，不能因此让记忆操作失败。
    return emptyEvidence()
  }
}

async function saveEvidence(cwd, state) {
  await writeAtomicFile(evidenceFile(cwd), serializeEvidence(state))
}

// 计数累加必须在跨进程锁内重读最新状态再写回：锁外读旧快照再累加会让并发确认的 support 数静默丢失。
export async function recordEvidence(cwd, text, { kind = 'support', now = Date.now(), tx, ref = '' }: any = {}) {
  return withMemoryLock(evidenceFile(cwd), async () => {
    const current = await loadEvidence(cwd)
    const { state, entry } = bumpEvidence(current, text, { now, kind, ref })
    if (entry) await saveEvidence(cwd, state)
    return entry
  }, { tx })
}
