// 任务级无人值守授权原地更新：只改 permissionMode 与 unattendedApproval，保留 prompt/schedule/cwd/nextRun/enabled。
import { MODES } from '../core/permissions.ts'
import { loadCron, saveCron } from './cron.ts'
import { withCronFileLock } from './cron-lock.ts'

export async function setJobGrant(id, { approval, mode = null }: { approval: string[], mode?: string | null }) {
  const textId = String(id ?? '').trim()
  if (!textId) throw new Error('授权需要任务 id')
  if (mode !== null && mode !== undefined && !MODES.includes(mode)) {
    throw new Error(`任务权限模式无效："${mode}"（可用：${MODES.join(', ')}）`)
  }
  return withCronFileLock(async () => {
    const data = await loadCron()
    const job = data.jobs.find(item => item.id === textId)
    if (!job) throw new Error(`没有 id 为 "${textId}" 的定时任务`)
    const next = { ...job } as any
    if (Array.isArray(approval) && approval.length) next.unattendedApproval = [...approval]
    else delete next.unattendedApproval
    if (mode) next.permissionMode = mode
    data.jobs = data.jobs.map(item => (item.id === textId ? next : item))
    await saveCron(data)
    return next
  })
}
