// 历史账本 usage 读侧修正（纯函数、平台无关）：
// 旧启发式会把“input 已含 cacheRead 但 cacheRead 非 128 倍数”的本地端点记录误判为 inputExcludesCache=true，
// 并把双计后的 inputTotal 写进 JSONL。append-only 账本不改写磁盘原文，导出/聚合时按端点上下文修正视图值。

function isLoopbackBaseUrl(baseUrl) {
  try {
    const host = new URL(String(baseUrl ?? '')).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '::1' || host.startsWith('127.')
  } catch {
    return false
  }
}

export function reconcileUsageForReport(usage: any, { baseUrl = null, inputIncludesCache = 'auto' }: any = {}) {
  if (!usage || typeof usage !== 'object' || usage.known === false) return usage
  // 只修正旧记录里标成 inputExcludesCache=true 的条目；用户显式强制过的口径（inputExcludesCacheForced）不动。
  if (usage.inputExcludesCache !== true || usage.inputExcludesCacheForced) return usage
  const input = Number(usage.input) || 0
  const cacheRead = Number(usage.cacheRead) || 0
  const cacheWrite = Number(usage.cacheWrite) || 0
  const forced = inputIncludesCache === true || inputIncludesCache === false || inputIncludesCache === 'true' || inputIncludesCache === 'false'
  let includesCache = false
  if (forced) {
    includesCache = inputIncludesCache === true || inputIncludesCache === 'true'
  } else if (isLoopbackBaseUrl(baseUrl) && cacheWrite === 0 && input >= cacheRead) {
    includesCache = true
  } else {
    return usage
  }
  if (!includesCache) return usage
  return { ...usage, inputTotal: Math.max(input, cacheRead), inputExcludesCache: false }
}
