// 内置 cron 任务（不跑模型）的类型清单与建任务时的参数校验。

export const BUILTIN_JOB_KINDS = ['memory-consolidate', 'memory-mirror', 'skill-propose', 'profile-refresh']

export function validateBuiltinJob({ kind, prompt, sessionId, out }) {
  if (kind !== null && !BUILTIN_JOB_KINDS.includes(kind)) {
    throw new Error(`未知的任务类型 "${kind}"（可用：${BUILTIN_JOB_KINDS.join(', ')}）`)
  }
  if (kind && prompt) throw new Error('内置任务不跑模型：kind 与 prompt 互斥')
  if (!kind && !prompt) throw new Error('任务需要 prompt（跑模型）或 kind（内置任务）')
  if (kind && sessionId) throw new Error('内置任务没有会话：kind 与 sessionId 互斥')
  const mirrorOut = String(out ?? '').trim()
  if (mirrorOut && kind !== 'memory-mirror') throw new Error('--out 只用于 --kind memory-mirror 内置任务')
  if (mirrorOut.length > 1024) throw new Error('记忆镜像输出路径不要超过 1024 个字符')
  return mirrorOut || null
}