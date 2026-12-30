// 记忆失效的写侧血缘：冲突裁决作废不删行，给原条目补行尾元数据（invalidAt / supersededBy）。
// 旧条目从此不再参与注入/冲突检测，但能在 memory history 里看到“过去什么为真”。

import {
  invalidateMemoryEntry,
  invalidatedEntries,
  memoryEntriesAt,
  parseMemoryText,
  renderMemoryEntryLine,
} from '../core/memory.ts'
import { memoryFileFor, readMemoryText, withMemoryLock, writeMemoryFile } from './memory-io.ts'

// 行序与其它行原样保留，只替换目标行。expiredAt 只在显式传入时写（双时间轴），旧调用保持单时间兼容。
export async function invalidateMemory(cwd, index, {
  scope = 'project',
  supersededBy = '',
  invalidAt = '',
  expiredAt = '',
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
      expiredAt,
      supersededBy,
    })
    lines.splice(target.lineIndex, 1, renderMemoryEntryLine(updated))
    await writeMemoryFile(file, lines.join('\n'), { tx })
    return updated
  }, { tx })
}

// 过去为真：默认返回已作废条目 + “取代了旧条”的新条目（双向可查）；
// 指定 at 时按双时间轴（business=validFrom..invalidAt，system=recordedAt..expiredAt）返回当时为真的条目。
export async function memoryHistory(cwd, { scope = 'project', at = '', axis = 'business' }: any = {}) {
  const raw = (await readMemoryText(memoryFileFor(cwd, scope))) ?? ''
  const entries = parseMemoryText(raw).entries
  if (at) return memoryEntriesAt(entries, { at, axis })
  const invalid = invalidatedEntries(entries)
  const seen = new Set(invalid.map(entry => entry.lineIndex))
  const superseders = entries.filter(entry => !seen.has(entry.lineIndex) && Array.isArray(entry.supersedes) && entry.supersedes.length > 0)
  return [...invalid, ...superseders]
}