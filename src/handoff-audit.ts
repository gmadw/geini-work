// AI生成
import { readFile } from 'node:fs/promises'
import { auditHandoff } from '../core/assistant/handoff-audit.ts'

export async function assertHandoffIntegrity(handoff) {
  let patchText = ''
  if (handoff.patchPath) {
    try {
      patchText = await readFile(handoff.patchPath, 'utf8')
    } catch (error) {
      // manifest 自身记录 patchBytes=0 时没有产物补丁；磁盘上不存在 patch.diff 属于正常“无补丁”而非读取损坏。
      if (error?.code === 'ENOENT' && !Number(handoff.patchBytes)) patchText = ''
      else throw new Error(`handoff 核验失败：无法读取补丁 ${handoff.patchPath}：${error.message}`)
    }
  }
  const result = auditHandoff(handoff, patchText)
  if (!result.ok) throw new Error(`handoff 核验失败：${result.errors.join('；')}`)
  return handoff
}
