// 运行看板任务的扩展元数据归一：外部 ACP runner 证据（会话/进程/worktree）与诚实用量。
// 独立于 core/assistant/runs.ts，让该文件保持在文件规模守卫以内。

function text(value, limit = 0) {
  const result = String(value ?? '').trim()
  return limit > 0 && result.length > limit ? result.slice(0, limit) : result
}

export function normalizeAcpMeta(raw: any) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const runner = text(raw.runner, 80)
  if (!runner) return null
  return {
    runner,
    sessionId: text(raw.sessionId, 200),
    pid: Math.max(0, Math.floor(Number(raw.pid) || 0)),
    worktreePath: text(raw.worktreePath, 500),
    stopReason: text(raw.stopReason, 60),
    resumed: raw.resumed === true,
  }
}

export function normalizeUsage(raw: any) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: any = {}
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cachedReadTokens']) {
    const value = Number(raw[key])
    if (Number.isFinite(value) && value >= 0) out[key] = Math.floor(value)
  }
  return Object.keys(out).length ? out : null
}
