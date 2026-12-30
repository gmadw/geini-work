// MCP Streamable HTTP 的 OAuth 2.1 / PKCE 客户端流程（仅用 node: 内置模块）。
// 401 → WWW-Authenticate → Protected Resource Metadata → 授权服务器元数据 →（DCR 或预配置 client_id）→
// S256 PKCE + state（+ iss 校验）→ 127.0.0.1 回环回调 → 换 token → 并发单飞刷新。
// 令牌存储与 SSRF 安全 fetch 在 src/mcp-oauth-store.ts；令牌不写进 mcp.json、会话或账本。

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath } from './config.ts'
import {
  authorizationServerMetadataUrls,
  normalizeTokenResponse,
  parseWwwAuthenticate,
  protectedResourceMetadataUrls,
  validateAuthorizationServerMetadata,
  validateProtectedResourceMetadata,
} from '../core/mcp-oauth.ts'
import {
  DEFAULT_OAUTH_AUTH_TIMEOUT_MS,
  McpOAuthError,
  OAUTH_REFRESH_SKEW_MS,
  assertSafeOAuthUrl,
  createPkcePair,
  mcpOAuthTokenFilePath,
  oauthErrorText,
  readMcpOAuthToken,
  readOAuthJsonBody,
  safeOAuthFetch,
  startOAuthCallbackServer,
  stripTrailingSlash,
  writeMcpOAuthToken,
} from './mcp-oauth-store.ts'

export function createMcpOAuthManager({
  serverName,
  resourceUrl,
  config = {},
  storeDir = null,
  fetchImpl = null,
  onAuthUrl = null,
  now = () => Date.now(),
}: any = {}) {
  const conf = config && typeof config === 'object' ? config : {}
  const file = mcpOAuthTokenFilePath(serverName, resourceUrl, storeDir)
  const clientCacheFile = path.join(storeDir ?? geiniPath('auth', 'mcp-oauth'), 'clients.json')
  const doFetch = fetchImpl ?? fetch
  let record: any = null
  let loaded = false
  let refreshInFlight: Promise<any> | null = null
  let authorizeInFlight: Promise<any> | null = null

  async function loadRecord() {
    if (!loaded) {
      record = await readMcpOAuthToken(file)
      loaded = true
    }
    return record
  }

  async function saveRecord(next) {
    record = next
    loaded = true
    await writeMcpOAuthToken(file, next)
    return next
  }

  function headerOf(token) {
    return token?.accessToken ? `Bearer ${token.accessToken}` : null
  }

  async function fetchJson(url, init = {}) {
    const response = await safeOAuthFetch(url, init, { fetchImpl: doFetch })
    const body = await readOAuthJsonBody(response)
    return { status: response.status, ...body }
  }

  async function getClientCredentials({ issuer, registrationEndpoint, redirectUri }) {
    if (conf.clientId) return { clientId: String(conf.clientId), clientSecret: conf.clientSecret ? String(conf.clientSecret) : '' }
    let cache: any = {}
    try {
      cache = JSON.parse(await readFile(clientCacheFile, 'utf8'))
    } catch {
      cache = {}
    }
    const key = `${serverName}\n${issuer}`
    if (cache[key]?.clientId) return cache[key]
    if (!registrationEndpoint) {
      throw new McpOAuthError(`[mcp-oauth] ${serverName}：授权服务器没有 registration_endpoint，请在配置里显式提供 oauth.clientId`)
    }
    const registered = await fetchJson(registrationEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'geini',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    })
    if (registered.status < 200 || registered.status >= 300 || !registered.json?.client_id) {
      throw new McpOAuthError(`[mcp-oauth] ${serverName}：动态客户端注册失败（HTTP ${registered.status}）：${oauthErrorText(registered, registered.text.slice(0, 160))}`)
    }
    const entry = {
      clientId: String(registered.json.client_id),
      clientSecret: registered.json.client_secret ? String(registered.json.client_secret) : '',
      redirectUri,
    }
    cache[key] = entry
    await mkdir(path.dirname(clientCacheFile), { recursive: true, mode: 0o700 })
    const temp = `${clientCacheFile}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temp, `${JSON.stringify(cache, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, clientCacheFile)
    return entry
  }

  async function discover(challengeHeader) {
    const challenge = parseWwwAuthenticate(challengeHeader)
    const candidates = []
    if (challenge.resourceMetadata) candidates.push(challenge.resourceMetadata)
    for (const item of protectedResourceMetadataUrls(resourceUrl)) if (!candidates.includes(item)) candidates.push(item)
    let prm = null
    let lastError = ''
    for (const candidate of candidates) {
      try {
        const body = await fetchJson(candidate, { headers: { accept: 'application/json' } })
        if (body.status < 200 || body.status >= 300) {
          lastError = `${candidate} → HTTP ${body.status}`
          continue
        }
        const checked = validateProtectedResourceMetadata(body.json)
        if (!checked.ok) {
          lastError = `${candidate}：${checked.error}`
          continue
        }
        prm = checked.metadata
        break
      } catch (error) {
        lastError = `${candidate}：${error.message}`
      }
    }
    if (!prm) throw new McpOAuthError(`[mcp-oauth] ${serverName}：无法获取 Protected Resource Metadata（${lastError || '无可用地址'}）`, { code: 'discovery_failed' })
    if (prm.resource) {
      let resourceOrigin = ''
      let metadataOrigin = ''
      try {
        resourceOrigin = new URL(resourceUrl).origin
        metadataOrigin = new URL(prm.resource).origin
      } catch {
        metadataOrigin = ''
      }
      if (!metadataOrigin || metadataOrigin !== resourceOrigin) {
        throw new McpOAuthError(`[mcp-oauth] ${serverName}：Protected Resource Metadata 的 resource（${prm.resource}）与当前 MCP 服务器不是同一来源`, { code: 'resource_mismatch' })
      }
    }
    const serverUrl = await assertSafeOAuthUrl(prm.authorizationServers[0])
    let asMeta = null
    let asError = ''
    for (const candidate of authorizationServerMetadataUrls(serverUrl.href)) {
      try {
        const body = await fetchJson(candidate, { headers: { accept: 'application/json' } })
        if (body.status < 200 || body.status >= 300) {
          asError = `${candidate} → HTTP ${body.status}`
          continue
        }
        const checked = validateAuthorizationServerMetadata(body.json)
        if (!checked.ok) {
          asError = `${candidate}：${checked.error}`
          continue
        }
        asMeta = checked.metadata
        break
      } catch (error) {
        asError = `${candidate}：${error.message}`
      }
    }
    if (!asMeta) throw new McpOAuthError(`[mcp-oauth] ${serverName}：无法获取授权服务器元数据（${asError || '无可用地址'}）`, { code: 'discovery_failed' })
    if (asMeta.issuer && stripTrailingSlash(asMeta.issuer) !== stripTrailingSlash(serverUrl.href)) {
      throw new McpOAuthError(`[mcp-oauth] ${serverName}：授权服务器元数据 issuer（${asMeta.issuer}）与发现地址（${serverUrl.href}）不一致`, { code: 'issuer_mismatch' })
    }
    if (!asMeta.codeChallengeMethods.includes('S256')) {
      throw new McpOAuthError(`[mcp-oauth] ${serverName}：授权服务器不支持 S256 PKCE（支持：${asMeta.codeChallengeMethods.join(', ') || '无'}）`, { code: 'pkce_unsupported' })
    }
    const authorizationEndpoint = await assertSafeOAuthUrl(asMeta.authorizationEndpoint)
    const tokenEndpoint = await assertSafeOAuthUrl(asMeta.tokenEndpoint)
    const registrationEndpoint = asMeta.registrationEndpoint ? await assertSafeOAuthUrl(asMeta.registrationEndpoint) : ''
    return { challenge, prm, asMeta, authorizationEndpoint, tokenEndpoint, registrationEndpoint: registrationEndpoint ? registrationEndpoint.href : '' }
  }

  async function exchangeToken({ tokenEndpoint, params }) {
    const body = new URLSearchParams(params)
    return fetchJson(tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
    })
  }

  async function refreshNow() {
    if (refreshInFlight) return refreshInFlight
    refreshInFlight = (async () => {
      const current = await loadRecord()
      if (!current?.refreshToken) return null
      if (!current.tokenEndpoint) {
        throw new McpOAuthError(`[mcp-oauth] ${serverName}：令牌记录缺少 tokenEndpoint，需要重新授权`, { code: 'needs_reauth', needsReauth: true })
      }
      const params: any = {
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
        client_id: current.clientId ?? '',
      }
      if (current.clientSecret) params.client_secret = current.clientSecret
      let result
      try {
        result = await exchangeToken({ tokenEndpoint: current.tokenEndpoint, params })
      } catch (error) {
        throw new McpOAuthError(`[mcp-oauth] ${serverName}：刷新令牌失败：${error.message}`, { code: 'refresh_failed' })
      }
      if (result.status < 200 || result.status >= 300) {
        const errCode = String(result.json?.error ?? '')
        const needsReauth = result.status === 400 || result.status === 401 || errCode === 'invalid_grant' || errCode === 'insufficient_scope'
        throw new McpOAuthError(
          `[mcp-oauth] ${serverName}：刷新令牌被拒（HTTP ${result.status} ${oauthErrorText(result, '')}）：请重新授权该 MCP 服务器`,
          { code: errCode || 'refresh_failed', needsReauth },
        )
      }
      const normalized = normalizeTokenResponse(result.json, { now: now(), previous: current })
      if (!normalized.ok) throw new McpOAuthError(`[mcp-oauth] ${serverName}：刷新响应无效：${normalized.error}`, { code: 'refresh_failed' })
      const next = {
        ...current,
        accessToken: normalized.token.accessToken,
        refreshToken: normalized.token.refreshToken || current.refreshToken,
        expiresAt: normalized.token.expiresAt,
        scope: normalized.token.scope || current.scope || '',
        updatedAt: new Date(now()).toISOString(),
      }
      return saveRecord(next)
    })()
    try {
      return await refreshInFlight
    } finally {
      refreshInFlight = null
    }
  }

  async function authorize({ challengeHeader = '', signal = null }: any = {}) {
    if (authorizeInFlight) return authorizeInFlight
    authorizeInFlight = (async () => {
      const info = await discover(challengeHeader)
      const callback = await startOAuthCallbackServer({
        redirectPort: conf.redirectPort ?? 0,
        timeoutMs: Number(conf.authTimeoutMs) > 0 ? Number(conf.authTimeoutMs) : DEFAULT_OAUTH_AUTH_TIMEOUT_MS,
        signal,
      })
      let credentials
      try {
        credentials = await getClientCredentials({
          issuer: stripTrailingSlash(info.asMeta.issuer || info.authorizationEndpoint.origin),
          registrationEndpoint: info.registrationEndpoint,
          redirectUri: callback.redirectUri,
        })
      } catch (error) {
        await callback.close()
        throw error
      }
      const pkce = createPkcePair()
      const nonce = randomBytes(16).toString('base64url')
      const authorizeUrl = new URL(info.authorizationEndpoint.href)
      authorizeUrl.searchParams.set('response_type', 'code')
      authorizeUrl.searchParams.set('client_id', credentials.clientId)
      authorizeUrl.searchParams.set('redirect_uri', callback.redirectUri)
      authorizeUrl.searchParams.set('code_challenge', pkce.challenge)
      authorizeUrl.searchParams.set('code_challenge_method', 'S256')
      authorizeUrl.searchParams.set('state', callback.state)
      authorizeUrl.searchParams.set('nonce', nonce)
      const scope = conf.scopes ?? info.challenge.scope ?? (info.prm.scopesSupported.length ? info.prm.scopesSupported.join(' ') : '')
      if (scope) authorizeUrl.searchParams.set('scope', String(scope))
      const resource = info.prm.resource || resourceUrl
      if (resource) authorizeUrl.searchParams.set('resource', resource)
      try {
        if (typeof onAuthUrl === 'function') await onAuthUrl({ url: authorizeUrl.href, serverName })
        else process.stderr.write(`[mcp-oauth] 请在浏览器打开以下链接完成「${serverName}」授权：\n${authorizeUrl.href}\n`)
      } catch {
        // 展示链接失败不阻断授权等待（调用方仍可能从日志拿到 URL）。
      }
      const waited: any = await callback.wait()
      if (!waited.code) throw new McpOAuthError(`[mcp-oauth] ${serverName}：${waited.error || '授权未完成'}`, { code: waited.code || 'authorize_failed' })
      if (waited.iss && info.asMeta.issuer && stripTrailingSlash(waited.iss) !== stripTrailingSlash(info.asMeta.issuer)) {
        throw new McpOAuthError(`[mcp-oauth] ${serverName}：授权回调 iss（${waited.iss}）与授权服务器元数据不一致`, { code: 'issuer_mismatch' })
      }
      const params: any = {
        grant_type: 'authorization_code',
        code: waited.code,
        redirect_uri: callback.redirectUri,
        client_id: credentials.clientId,
        code_verifier: pkce.verifier,
      }
      if (credentials.clientSecret) params.client_secret = credentials.clientSecret
      if (resource) params.resource = resource
      let result
      try {
        result = await exchangeToken({ tokenEndpoint: info.tokenEndpoint.href, params })
      } catch (error) {
        throw new McpOAuthError(`[mcp-oauth] ${serverName}：换取令牌失败：${error.message}`, { code: 'token_failed' })
      }
      if (result.status < 200 || result.status >= 300) {
        throw new McpOAuthError(`[mcp-oauth] ${serverName}：换取令牌被拒（HTTP ${result.status} ${oauthErrorText(result, '')}）`, { code: 'token_failed' })
      }
      const normalized = normalizeTokenResponse(result.json, { now: now() })
      if (!normalized.ok) throw new McpOAuthError(`[mcp-oauth] ${serverName}：令牌响应无效：${normalized.error}`, { code: 'token_failed' })
      return saveRecord({
        server: serverName,
        resourceUrl,
        issuer: info.asMeta.issuer || info.authorizationEndpoint.origin,
        tokenEndpoint: info.tokenEndpoint.href,
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret || '',
        accessToken: normalized.token.accessToken,
        refreshToken: normalized.token.refreshToken || '',
        expiresAt: normalized.token.expiresAt,
        scope: normalized.token.scope || String(scope || ''),
        updatedAt: new Date(now()).toISOString(),
      })
    })()
    try {
      return await authorizeInFlight
    } finally {
      authorizeInFlight = null
    }
  }

  // 取可用的 Authorization 头：有效未过期直接用；快到期且有 refresh_token 时单飞刷新。
  async function authHeader({ signal = null }: any = {}) {
    void signal
    const current = await loadRecord()
    if (!current?.accessToken) return null
    const expiresAt = Number(current.expiresAt) || 0
    if (expiresAt === 0 || now() < expiresAt - OAUTH_REFRESH_SKEW_MS) return headerOf(current)
    if (current.refreshToken) {
      try {
        const refreshed = await refreshNow()
        return headerOf(refreshed)
      } catch (error) {
        if (error?.needsReauth) return null
        throw error
      }
    }
    return headerOf(current)
  }

  // 收到 401 后的恢复：先单飞刷新；刷新失败或没有 refresh_token 时重新走授权流程。
  async function recover({ challenge = '', signal = null }: any = {}) {
    const current = await loadRecord()
    if (current?.refreshToken) {
      try {
        const refreshed = await refreshNow()
        if (refreshed?.accessToken) return headerOf(refreshed)
      } catch (error) {
        if (!error?.needsReauth) throw error
      }
    }
    const authorized = await authorize({ challengeHeader: challenge, signal })
    return headerOf(authorized)
  }

  return {
    file,
    authHeader,
    refreshNow,
    authorize,
    recover,
    loadRecord: () => loadRecord(),
  }
}
