// Web 信任边界的纯判定：Host 白名单挡 DNS rebinding，Origin 同源挡跨站写，
// 认证失败节流挡暴力猜 token。这里不碰 node:*，Web 宿主只负责把请求头喂进来。

const WINDOW_MS = 60_000
const MAX_FAILURES = 10
const LOCK_MS = 60_000
const MAX_KEYS = 2048

function hostnameOf(raw) {
  let host = String(raw ?? '').trim().toLowerCase()
  if (!host) return ''
  if (host.startsWith('[')) {
    // [::1]:8687 → ::1
    const end = host.indexOf(']')
    if (end === -1) return ''
    return host.slice(1, end)
  }
  // 只有一个冒号才是 host:port；IPv6 字面量有多个冒号，不剥。
  if (host.split(':').length === 2) host = host.slice(0, host.lastIndexOf(':'))
  return host.replace(/\.$/, '')
}

function isIPv4(host) {
  const parts = String(host).split('.')
  if (parts.length !== 4) return false
  return parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function isIPv6(host) {
  return host.includes(':') && /^[0-9a-f:]+$/i.test(host)
}

function isIpLiteral(host) {
  return isIPv4(host) || isIPv6(host)
}

export function isLoopbackName(hostname) {
  const host = String(hostname ?? '').toLowerCase()
  return host === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.'))
}

// Host 头必须是本机回环名、绑定地址本身，或（绑定通配地址时）任意 IP 字面量。
// 拒绝任意域名：浏览器带来的 Host 若来自攻击者域名，就是 DNS rebinding 正在指向本机服务。
export function hostAllowed(hostHeader, { boundHost = '127.0.0.1' } = {}) {
  const host = hostnameOf(hostHeader)
  if (!host) return false
  if (isLoopbackName(host)) return true
  const bound = hostnameOf(boundHost) || '127.0.0.1'
  if (bound === '0.0.0.0' || bound === '::' || bound === '*') return isIpLiteral(host)
  if (isLoopbackName(bound)) return false
  return host === bound
}

// 比较 Origin 与 Host：协议缺省端口（http:80 / https:443）不算差异。
function sameOrigin(origin, hostHeader) {
  let parsed
  try {
    parsed = new URL(String(origin))
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const host = hostnameOf(hostHeader)
  const hostPort = String(hostHeader ?? '').trim().toLowerCase().match(/:(\d+)$/)?.[1] ?? ''
  const defaultPort = parsed.protocol === 'https:' ? '443' : '80'
  const originPort = parsed.port || defaultPort
  const headerPort = hostPort || defaultPort
  return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '') === host && originPort === headerPort
}

export function originAllowed(origin, hostHeader) {
  const value = String(origin ?? '').trim()
  // 非浏览器客户端（curl / Node fetch）不发 Origin：同机请求照常放行。
  if (!value) return true
  if (value === 'null') return false
  return sameOrigin(value, hostHeader)
}

export function checkRequestBoundary({ method = 'GET', host = '', origin = '', boundHost = '127.0.0.1' } = {}) {
  if (!String(host ?? '').trim()) {
    return { ok: false, status: 400, error: 'missing Host header' }
  }
  if (!hostAllowed(host, { boundHost })) {
    return {
      ok: false,
      status: 403,
      error: `host not allowed: ${hostnameOf(host)}（只接受本机回环或绑定主机的 Host，防 DNS rebinding）`,
    }
  }
  if (!originAllowed(origin, host)) {
    return { ok: false, status: 403, error: `cross-origin ${method} rejected: Origin ${origin} 与 Host ${host} 不同源` }
  }
  return { ok: true, status: 200, error: '' }
}

// 常量时间字符串比较：token 校验不因为提前返回而泄漏前缀。
export function constantTimeEqual(left, right) {
  const a = String(left ?? '')
  const b = String(right ?? '')
  if (a.length !== b.length) return false
  let diff = 0
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return diff === 0
}

// 认证失败节流：同一客户端在窗口内失败到上限就锁一段时间，成功一次即清零。
export function createAuthThrottle({ windowMs = WINDOW_MS, maxFailures = MAX_FAILURES, lockMs = LOCK_MS } = {}) {
  const table = new Map()

  const prune = now => {
    for (const [key, entry] of table) {
      if (entry.lockUntil <= now && now - entry.firstAt > windowMs) table.delete(key)
    }
    // 极端情况下（大量伪造来源）别让表无限长大：丢最早的一半，宁可早解锁也不吃光内存。
    while (table.size > MAX_KEYS) table.delete(table.keys().next().value)
  }

  return {
    check(key, now = Date.now()) {
      prune(now)
      const entry = table.get(key)
      if (entry && entry.lockUntil > now) {
        return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((entry.lockUntil - now) / 1000)) }
      }
      return { blocked: false, retryAfterSec: 0 }
    },
    fail(key, now = Date.now()) {
      prune(now)
      let entry = table.get(key)
      if (!entry || now - entry.firstAt > windowMs) {
        entry = { firstAt: now, failures: 0, lockUntil: 0 }
        table.set(key, entry)
      }
      entry.failures += 1
      if (entry.failures >= maxFailures) {
        entry.lockUntil = now + lockMs
        entry.failures = 0
        entry.firstAt = now
      }
      const blocked = entry.lockUntil > now
      return { blocked, retryAfterSec: blocked ? Math.ceil((entry.lockUntil - now) / 1000) : 0 }
    },
    succeed(key) {
      table.delete(key)
    },
  }
}