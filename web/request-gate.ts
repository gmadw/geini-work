// 代际票据：每次发起新异步请求（如 /api/resume）递增一代，旧代响应在 await 后按票据判废。
// 纯逻辑、零 DOM，与 workspace-dialog.ts 的 dirToken 同一思路，供通用会话/列表切换复用。
export function createRequestEpoch() {
  let current = 0
  return {
    next() {
      current += 1
      return current
    },
    isCurrent(ticket: number) {
      return ticket === current
    },
    invalidate() {
      current += 1
    },
  }
}
