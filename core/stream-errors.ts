// 流式请求的传输层错误判定：上游断连、代理关闭连接、socket 超时等都可能以不同形状出现。
// 这里只认明确可重试的传输错误；业务错误（LlmError / HTTP 状态错误 / abort / 预算终止）必须原样抛出。

const TRANSIENT_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EAI_AGAIN',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_DESTROYED',
  'UND_ERR_ABORTED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_STREAM_PREMATURE_CLOSE',
])

const TRANSIENT_MESSAGE =
  /(?:\bterminated\b|fetch failed|socket hang up|other side closed|premature close|unexpected end of (?:file|stream)|connection (?:reset|closed)|network error|body timeout|headers timeout|stream ended before|stream_interrupted|\bECONNRESET\b|\bECONNREFUSED\b|\bEPIPE\b|\bETIMEDOUT\b|\bUND_ERR_)/i

export function isTransientStreamError(error, { signal = null }: any = {}) {
  if (!error || signal?.aborted) return false
  const seen = new Set()
  for (let current = error; current && !seen.has(current); current = current.cause) {
    seen.add(current)
    // 业务错误、取消与预算终止都不是传输故障，不能靠重试掩盖。
    if (current.name === 'AbortError' || current.name === 'LlmError' || current.name === 'TurnTimeBudgetError') return false
    if (typeof current.status === 'number' && current.status > 0) return false
    if (TRANSIENT_CODES.has(String(current.code ?? '').toUpperCase())) return true
    if (TRANSIENT_MESSAGE.test(String(current.message ?? ''))) return true
  }
  return false
}