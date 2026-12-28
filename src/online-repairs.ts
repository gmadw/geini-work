// AI生成
import { repairHintFor } from '../core/insights/repairs.ts'
import { loadRepairs } from './insights.ts'

export async function onlineRepairFeedback(cwd, { tool, error }) {
  try {
    const repairs = await loadRepairs(cwd)
    return repairHintFor(repairs, { tool, error })
  } catch {
    // 经验缓存是旁路：损坏或不可读都不能让原工具失败变成第二次失败。
    return ''
  }
}
