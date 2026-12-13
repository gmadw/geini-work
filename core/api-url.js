export function apiUrl(baseUrl, endpoint) {
  const base = String(baseUrl ?? '').trim()
  const suffix = String(endpoint ?? '').trim().replace(/^\/+/, '')
  if (!base) throw new Error('API 基础 URL 不能为空')

  let url
  try {
    url = new URL(base)
  } catch {
    throw new Error('API 基础 URL 必须是合法的 HTTP/HTTPS URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('API 基础 URL 必须是合法的 HTTP/HTTPS URL')
  }

  const basePath = url.pathname.replace(/\/+$/, '')
  // base 里已经带版本段（/v1、/v2、/api/paas/v4、/v1beta/openai）就说明版本写在地址里了，
  // 再补一层会拼出 /v2/v1/chat/completions 这种错位路径；只有没带版本段的地址才补 /v1。
  const versioned = /\/(?:v\d+[a-z]*)(?:\/|$)/i.test(basePath)
  const path = versioned && /^v1(?:\/|$)/i.test(suffix)
    ? basePath + suffix.slice(2)
    : `${basePath}/${suffix}`
  url.pathname = path.replace(/\/{2,}/g, '/') || '/'
  return url.toString()
}
