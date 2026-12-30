// MCP OAuth 2.1 / PKCE 的纯逻辑（平台无关，不碰网络与文件系统）：
// WWW-Authenticate 解析、Protected Resource Metadata / 授权服务器元数据地址推导、
// 端点 URL 的 SSRF 校验（https 强制、阻断私网/链路本地/云元数据地址）与令牌响应校验。
// 需要 crypto/网络/磁盘的流程编排在宿主层 src/mcp-oauth.ts。

export const MCP_OAUTH_REDIRECT_PATH = '/callback'

function text(value) {
  return String(value ?? '').trim()
}

// 解析 WWW-Authenticate: Bearer error="invalid_token", resource_metadata="https://…", scope="a b"
export function parseWwwAuthenticate(header) {
  const raw = text(header)
  const out: any = { scheme: '', error: '', errorDescription: '', scope: '', resourceMetadata: '' }
  if (!raw) return out
  const space = raw.search(/\s/)
  out.scheme = (space === -1 ? raw : raw.slice(0, space)).toLowerCase()
  const rest = space === -1 ? '' : raw.slice(space + 1)
  const paramRe = /([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g
  let match
  while ((match = paramRe.exec(rest)) !== null) {
    const key = match[1].toLowerCase()
    const value = (match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3]).trim()
    if (key === 'error') out.error = value
    else if (key === 'error_description') out.errorDescription = value
    else if (key === 'scope') out.scope = value
    else if (key === 'resource_metadata') out.resourceMetadata = value
    else if (key === 'realm') out.realm = value
  }
  return out
}

// RFC 9728：资源位于路径 /a/b 时优先请求 origin/.well-known/oauth-protected-resource/a/b，再回退根元数据。
export function protectedResourceMetadataUrls(resourceUrl) {
  const url = new URL(String(resourceUrl))
  const origin = url.origin
  const pathname = url.pathname.replace(/\/+$/, '')
  const urls = []
  if (pathname && pathname !== '/') urls.push(`${origin}/.well-known/oauth-protected-resource${pathname}`)
  urls.push(`${origin}/.well-known/oauth-protected-resource`)
  return [...new Set(urls)]
}

// RFC 8414 授权服务器元数据地址：issuer 带路径时把 well-known 插在 origin 与路径之间；再回退 OIDC 发现。
export function authorizationServerMetadataUrls(issuer) {
  const url = new URL(String(issuer))
  const pathname = url.pathname.replace(/\/+$/, '')
  const urls = []
  if (pathname && pathname !== '/') {
    urls.push(`${url.origin}/.well-known/oauth-authorization-server${pathname}`)
    urls.push(`${url.origin}${pathname}/.well-known/openid-configuration`)
  } else {
    urls.push(`${url.origin}/.well-known/oauth-authorization-server`)
  }
  urls.push(`${url.origin}/.well-known/openid-configuration`)
  return [...new Set(urls)]
}

function ipv4Parts(host) {
  const parts = String(host).split('.')
  if (parts.length !== 4) return null
  const nums = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const n = Number(part)
    if (n > 255) return null
    nums.push(n)
  }
  return nums
}

// 主机分类：loopback（允许 http 开发回环）/ private（私网、链路本地、云元数据等一律阻断）/ public / invalid
export function classifyHost(hostname) {
  let host = text(hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) return 'invalid'
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback'
  const v4 = ipv4Parts(host)
  if (v4) {
    const [a, b] = v4
    if (a === 127) return 'loopback'
    if (a === 0 || a === 10) return 'private'
    if (a === 169 && b === 254) return 'private' // 链路本地 + 云元数据 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return 'private'
    if (a === 192 && b === 168) return 'private'
    if (a === 100 && b >= 64 && b <= 127) return 'private' // CGNAT
    if (a === 192 && b === 0 && (v4[2] === 0 || v4[2] === 2)) return 'private'
    if (a === 198 && (b === 18 || b === 19)) return 'private' // 基准测试网段
    if (a >= 224) return 'private' // 组播与保留段
    return 'public'
  }
  if (host.includes(':')) {
    const compact = host.replace(/0+:0+/g, ':')
    if (compact === '::1' || host === '0:0:0:0:0:0:0:1') return 'loopback'
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(compact)
    if (mapped) return classifyHost(mapped[1])
    if (compact === '::' || compact === '::0') return 'private'
    if (/^fe[89ab][0-9a-f]:/i.test(compact) || compact.startsWith('fe80:')) return 'private' // 链路本地
    if (/^f[cd][0-9a-f]{2}:/i.test(compact) || /^f[cd][0-9a-f]{1,2}:/i.test(compact)) return 'private' // ULA 唯一本地
    if (compact.startsWith('ff')) return 'private' // 组播
    if (!/^[0-9a-f:.]+$/i.test(compact)) return 'invalid'
    return 'public'
  }
  // 纯数字/单标签主机名不可靠（可能被本地解析器改写），按可解析域名处理；仅拒绝明显非法字符。
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)) return 'invalid'
  return 'public'
}

// OAuth discovery / registration / token 端点校验：只允许 https；仅回环主机允许 http 开发例外；
// 私网、链路本地、云元数据地址一律拒绝。返回 { ok, url, error }。
export function validateOAuthEndpointUrl(raw, { base = '' } = {}) {
  let url
  try {
    url = new URL(String(raw), base || undefined)
  } catch {
    return { ok: false, url: null, error: `不是合法 URL：${String(raw).slice(0, 120)}` }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, url: null, error: `只允许 https（仅 127.0.0.1 回环允许 http）：${url.protocol}` }
  }
  if (url.username || url.password) {
    return { ok: false, url: null, error: 'OAuth 端点 URL 不能内嵌用户名或密码' }
  }
  const kind = classifyHost(url.hostname)
  if (kind === 'invalid') return { ok: false, url: null, error: `OAuth 端点主机名无效：${url.hostname}` }
  if (kind === 'private') return { ok: false, url: null, error: `SSRF guard 拒绝私网/链路本地/云元数据地址：${url.hostname}` }
  if (url.protocol === 'http:' && kind !== 'loopback') {
    return { ok: false, url: null, error: `OAuth 端点必须使用 https（仅回环主机允许 http）：${url.origin}` }
  }
  return { ok: true, url, error: '' }
}

export function validateProtectedResourceMetadata(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, error: 'Protected Resource Metadata 必须是对象' }
  const servers = Array.isArray(json.authorization_servers) ? json.authorization_servers.map(text).filter(Boolean) : []
  if (!servers.length) return { ok: false, error: 'Protected Resource Metadata 缺少 authorization_servers' }
  return {
    ok: true,
    metadata: {
      resource: text(json.resource),
      authorizationServers: servers,
      scopesSupported: Array.isArray(json.scopes_supported) ? json.scopes_supported.map(text).filter(Boolean) : [],
      bearerMethodsSupported: Array.isArray(json.bearer_methods_supported) ? json.bearer_methods_supported.map(text).filter(Boolean) : [],
    },
  }
}

export function validateAuthorizationServerMetadata(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, error: '授权服务器元数据必须是对象' }
  const issuer = text(json.issuer)
  const authorizationEndpoint = text(json.authorization_endpoint)
  const tokenEndpoint = text(json.token_endpoint)
  if (!authorizationEndpoint) return { ok: false, error: '授权服务器元数据缺少 authorization_endpoint' }
  if (!tokenEndpoint) return { ok: false, error: '授权服务器元数据缺少 token_endpoint' }
  return {
    ok: true,
    metadata: {
      issuer,
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint: text(json.registration_endpoint),
      revocationEndpoint: text(json.revocation_endpoint),
      scopesSupported: Array.isArray(json.scopes_supported) ? json.scopes_supported.map(text).filter(Boolean) : [],
      codeChallengeMethods: Array.isArray(json.code_challenge_methods_supported)
        ? json.code_challenge_methods_supported.map(text)
        : ['S256'],
      tokenEndpointAuthMethods: Array.isArray(json.token_endpoint_auth_methods_supported)
        ? json.token_endpoint_auth_methods_supported.map(text)
        : ['none'],
    },
  }
}

// 令牌响应校验：token_type 允许缺省或 bearer；带 expires_in 时换算 expiresAt。
export function normalizeTokenResponse(json, { now = Date.now(), previous = null }: any = {}) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, error: '令牌端点返回的不是 JSON 对象' }
  const accessToken = text(json.access_token)
  if (!accessToken) return { ok: false, error: '令牌响应缺少 access_token' }
  const tokenType = text(json.token_type || 'bearer').toLowerCase()
  if (tokenType !== 'bearer') return { ok: false, error: `不支持的 token_type：${tokenType}` }
  const expiresIn = Number(json.expires_in)
  const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? now + Math.floor(expiresIn * 1000) : 0
  const refreshToken = text(json.refresh_token) || text(previous?.refreshToken)
  return {
    ok: true,
    token: {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresAt,
      scope: text(json.scope) || text(previous?.scope),
      // 刷新响应可能不返回 refresh_token：沿用旧值（轮转时以新值为准）。
      rotated: Boolean(text(json.refresh_token)),
    },
  }
}
