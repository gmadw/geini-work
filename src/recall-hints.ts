// 压缩摘要末尾的 Recall 指引：legacy 只提示关键词检索，新版引导“搜索拿句柄、按句柄取全文”两步走。
export const RECALL_HINT = '被压缩驱逐的原文仍留在会话记录里：需要细节时用 Recall 工具按关键词回取（scope="evicted"）。'

export const RECALL_HANDLE_HINT =
  '被压缩驱逐的原文仍留在会话记录里：需要细节时用 Recall 工具按关键词搜索（scope="evicted"，命中项带稳定 handle），再把 handle 传给 Recall 的 handle 参数精确取回全文，不要反复换关键词猜片段。'

export function recallHintFor(config) {
  return config?.recallPrompt === 'legacy' ? RECALL_HINT : RECALL_HANDLE_HINT
}

export function isRecallHintLine(line) {
  const trimmed = String(line ?? '').trim()
  return trimmed === RECALL_HINT || trimmed === RECALL_HANDLE_HINT
}
