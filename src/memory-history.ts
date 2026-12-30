// 记忆失效的写侧血缘：冲突裁决作废不删行，给原条目补行尾元数据（invalidAt / supersededBy）。
// 旧条目从此不再参与注入/冲突检测，但能在 memory history 里看到“过去什么为真”。

import {
  invalidateMemoryEntry,
  invalidatedEntries,
  parseMemoryText,
  renderMemoryEntryLine,
} from '../core/memory.ts'
import { memoryFileFor, readMemoryText, withMemoryLock, writeMemoryFile } from './memory-io.ts'

// 行序与其它行原样保留，只替换目标行。
export async function invalidateMemory(cwd, index, {
  scope = 'project',
  supersededBy = '',
  invalidAt = '',
  now = Date.now(),
  tx,
}: any = {}) {
  const file = memoryFileFor(cwd, scope)
  return withMemoryLock(file, async () => {
    const raw = (await readMemoryText(file)) ?? ''
    const { lines, entries } = parseMemoryText(raw)
    const position = Number(index)
    if (!Number.isInteger(position) || position < 1 || position > entries.length) {
      throw new Error(`memory index must be between 1 and ${entries.length}`)
    }
    const target = entries[position - 1]
    const updated = invalidateMemoryEntry(target, {
      invalidAt: invalidAt || new Date(now).toISOString(),
      supersededBy,
    })
    lines.splice(target.lineIndex, 1, renderMemoryEntryLine(updated))
    await writeMemoryFile(file, lines.join('\n'), { tx })
    return updated
  }, { tx })
}

// 过去为真：读原始记忆文件里的失效条目，不再过滤。
export async function memoryHistory(cwd, { scope = 'project' }: any = {}) {
  const raw = (await readMemoryText(memoryFileFor(cwd, scope))) ?? ''
  return invalidatedEntries(parseMemoryText(raw).entries)
}