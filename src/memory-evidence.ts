
// 期望计数的落盘：<projectStateDir>/memory-evidence.json。
// 只在写入侧累加，读取侧（Memory list / review）用它显示"这条已经被确认过几次"。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { projectStateDir } from './config.ts'
import { bumpEvidence, emptyEvidence, parseEvidence, serializeEvidence } from '../core/insights/memory-evidence.ts'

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
  const file = evidenceFile(cwd)
  const temp = path.join(path.dirname(file), `.evidence-${process.pid}-${randomUUID()}.tmp`)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(temp, serializeEvidence(state), 'utf8')
  await rename(temp, file)
}

export async function recordEvidence(cwd, text, { kind = 'support', now = Date.now() }: any = {}) {
  const current = await loadEvidence(cwd)
  const { state, entry } = bumpEvidence(current, text, { now, kind })
  if (entry) await saveEvidence(cwd, state)
  return entry
}
