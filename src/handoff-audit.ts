// AI生成
import { readFile } from 'node:fs/promises'
import { auditHandoff } from '../core/assistant/handoff-audit.ts'

export async function assertHandoffIntegrity(handoff) {
  let patchText = ''
  if (handoff.patchPath) {
    try {
      patchText = await readFile(handoff.patchPath, 'utf8')
    } catch (error) {
      throw new Error(`handoff 核验失败：无法读取补丁 ${handoff.patchPath}：${error.message}`)
    }
  }
  const result = auditHandoff(handoff, patchText)
  if (!result.ok) throw new Error(`handoff 核验失败：${result.errors.join('；')}`)
  return handoff
}
