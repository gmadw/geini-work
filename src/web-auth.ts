// Web token 的取值位置：优先 Authorization 头；只有只读 GET/HEAD（EventSource 的 SSE 订阅）
// 才接受 ?token=，写请求把 token 放 URL 会进浏览历史与访问日志，也更容易被跨站链接利用。

export function bearerToken(req, url) {
  const header = String(req?.headers?.authorization ?? '')
  if (header.startsWith('Bearer ')) return header.slice(7).trim()
  const method = String(req?.method ?? 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return url.searchParams.get('token') ?? ''
  return ''
}