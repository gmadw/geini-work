import { lookup } from 'node:dns/promises'
import { randomBytes } from 'node:crypto'
import net from 'node:net'
import { SEARCH_PROVIDERS } from './config.ts'
import {
  SORT_MODES,
  resolveResultDate,
  resolveTimeWindow,
  windowEpochSeconds,
  withinWindow,
} from './web-dates.ts'

export const DEFAULT_TIMEOUT_MS = 15_000
export const DEFAULT_MAX_BYTES = 2_000_000
export const DEFAULT_MAX_CHARS = 20_000
const MAX_REDIRECTS = 3
const USER_AGENT = 'geini/1.0 (+web tools)'
// 国内搜索站点对非浏览器 UA 基本一律回验证页，抓取时得装成浏览器；WebFetch 仍然用 geini 自己的 UA。
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const BLOCKED_PAGE =
  /验证码|captcha|antip=|安全验证|wappass|_____tmd_____|punish\?x5secdata|请开启\s*JavaScript|please enable JavaScript/i

function stripTags(text) {
  return String(text ?? '').replace(/<[^>]+>/g, '')
}

export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const value = code[1].toLowerCase() === 'x'
        ? Number.parseInt(code.slice(2), 16)
        : Number.parseInt(code.slice(1), 10)
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : match
    }
    const named = {
      amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
      nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
      mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•',
      ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', laquo: '«', raquo: '»',
      copy: '©', reg: '®', trade: '™', times: '×', divide: '÷',
    }
    return named[code.toLowerCase()] ?? match
  })
}

function isPrivateIp(ip) {
  const value = String(ip).toLowerCase()
  if (value.includes(':')) {
    if (value === '::' || value === '::1') return true
    if (/^f[cd][0-9a-f]{2}:/.test(value)) return true
    if (/^fe[89ab][0-9a-f]:/.test(value)) return true
    if (value.startsWith('2001:db8:')) return true
    const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    return mapped ? isPrivateIp(mapped[1]) : false
  }
  const parts = value.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && (b === 168 || b === 0)) return true
  if (a === 169 && b === 254) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  return false
}

const privateTarget = host =>
  `禁止访问内网地址 ${host}；如需抓取本机服务，请设置 webAllowPrivateNetwork。`

export async function assertSafeUrl(raw, { allowPrivate = false }: any = {}) {
  let url
  try {
    url = new URL(String(raw))
  } catch {
    throw new Error(`URL 无效：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`仅支持 http/https，收到 ${url.protocol}`)
  }
  if (allowPrivate) return url
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error(privateTarget(host))
    return url
  }
  if (host === 'localhost' || host.endsWith('.localhost')) throw new Error(privateTarget(host))
  let addresses
  try {
    addresses = await lookup(host, { all: true })
  } catch {
    throw new Error(`域名解析失败：${host}`)
  }
  if (addresses.some(entry => isPrivateIp(entry.address))) throw new Error(privateTarget(host))
  return url
}

class RedirectError extends Error {
  declare location: any

  constructor(location) {
    super('redirect')
    this.location = location
  }
}

export async function fetchLimited(url, {
  timeout = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES,
  method = 'GET',
  headers = {},
  body,
}: any = {}) {
  let response
  try {
    response = await fetch(url, {
      method,
      headers: { 'user-agent': USER_AGENT, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8', ...headers },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
    })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error(`请求超时（${timeout}ms）：${url}`)
    }
    throw new Error(`请求失败：${url} — ${error.message}`)
  }

  const location = response.headers.get('location')
  if (location && [301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    throw new RedirectError(new URL(location, url).toString())
  }
  if (!response.ok) {
    await response.body?.cancel()
    const host = new URL(url).hostname
    const hint = response.status === 404 && /(^|\.)github\.com$|(^|\.)raw\.githubusercontent\.com$/i.test(host)
      ? '（GitHub 404：分支名或文件路径可能不存在；仓库默认分支可能是 master 而非 main，可查 https://api.github.com/repos/<owner>/<repo> 的 default_branch）'
      : ''
    throw new Error(`HTTP ${response.status}：${url}${hint}`)
  }

  const reader = response.body?.getReader()
  if (!reader) throw new Error(`响应没有可读正文：${url}`)
  const chunks = []
  let bytes = 0
  let truncated = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const room = Math.max(0, maxBytes - bytes)
      if (value.byteLength > room) {
        if (room) chunks.push(value.subarray(0, room))
        bytes += room
        truncated = true
        await reader.cancel()
        break
      }
      chunks.push(value)
      bytes += value.byteLength
    }
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new Error(`读取响应超时（${timeout}ms）：${url}`)
    throw error
  }
  return {
    text: Buffer.concat(chunks).toString('utf8'),
    contentType: response.headers.get('content-type') ?? '',
    bytes,
    truncated,
  }
}

async function fetchText(rawUrl, options, allowPrivate) {
  let current = await assertSafeUrl(rawUrl, { allowPrivate })
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    try {
      return { ...(await fetchLimited(current, options)), url: current.toString() }
    } catch (error) {
      if (!(error instanceof RedirectError)) throw error
      if (hops === MAX_REDIRECTS) throw new Error(`重定向超过 ${MAX_REDIRECTS} 次：${rawUrl}`)
      current = await assertSafeUrl(error.location, { allowPrivate })
    }
  }
}

export function htmlToText(html, maxChars = DEFAULT_MAX_CHARS) {
  const title = decodeEntities(stripTags(String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')).trim()
  const links = []
  let body = String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  body = body.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (match, attrs, inner) => {
    const href = attrs.match(/href\s*=\s*["']([^"']+)["']/i)?.[1]
    const label = decodeEntities(stripTags(inner)).trim()
    if (href && label) links.push({ text: label, href: decodeEntities(href) })
    return label || ' '
  })
  const text = decodeEntities(
    body
      .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|blockquote|td)\s*>/gi, '\n')
      .replace(/<br\s*\/?\s*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .split('\n')
    .map(line => line.replace(/[^\S\n]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
  return {
    title,
    text: text.length > maxChars ? `${text.slice(0, maxChars)}\n\n[... text truncated ...]` : text,
    links: links.slice(0, 20),
  }
}

export function parseBingResults(html) {
  const out = []
  const seen = new Set()
  const blocks = String(html).match(/<li\b[^>]*class="[^"]*b_algo[^"]*"[^>]*>[\s\S]*?<\/li>/gi) ?? []
  for (const block of blocks) {
    const anchor = block.match(/<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i)
      ?? block.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i)
    const href = anchor?.[1].match(/href\s*=\s*["']([^"']+)["']/i)?.[1]
    if (!href) continue
    const url = decodeEntities(href)
    if (seen.has(url)) continue
    seen.add(url)
    const snippet = block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? ''
    out.push({
      title: decodeEntities(stripTags(anchor[2])).replace(/\s+/g, ' ').trim(),
      url,
      snippet: decodeEntities(stripTags(snippet)).replace(/\s+/g, ' ').trim(),
    })
  }
  return out
}

export function parseSoResults(html) {
  const out = []
  const seen = new Set()
  const source = String(html)
  const anchorRe = /<h3\b[^>]*class="[^"]*res-title[^"]*"[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  for (const match of source.matchAll(anchorRe)) {
    const attrs = match[1]
    const href = attrs.match(/data-mdurl\s*=\s*["']([^"']+)["']/i)?.[1]
      ?? attrs.match(/href\s*=\s*["']([^"']+)["']/i)?.[1]
    if (!href) continue
    const url = decodeEntities(href)
    if (seen.has(url)) continue
    seen.add(url)
    const tail = source.slice(match.index + match[0].length, match.index + match[0].length + 3000)
    const raw = tail.match(/class="res-list-summary"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ''
    out.push({
      title: decodeEntities(stripTags(match[2])).replace(/\s+/g, ' ').trim(),
      url,
      snippet: decodeEntities(stripTags(raw)).replace(/\s+/g, ' ').trim(),
    })
  }
  return out
}

function squash(html) {
  return decodeEntities(stripTags(html)).replace(/\s+/g, ' ').trim()
}

// 搜狗网页结果的标题都在 h3 里（新版 class="pt"，老版 class="vr-title"），
// 真实地址放在链接的 url 属性上，href 往往只是一条 /link?url= 跳转。
export function parseSogouResults(html) {
  const source = String(html)
  const out = []
  const seen = new Set()
  const blocks = source.match(/<h3\b[^>]*class="[^"]*\b(?:pt|vr-title)\b[^"]*"[\s\S]*?(?=<h3\b[^>]*class=|$)/gi) ?? []
  for (const block of blocks) {
    const anchor = block.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i)
    if (!anchor) continue
    const title = squash(anchor[2])
    if (!title) continue
    let url = anchor[1].match(/\burl\s*=\s*["'](https?:\/\/[^"']+)["']/i)?.[1]
      ?? anchor[1].match(/href\s*=\s*["'](https?:\/\/[^"']+)["']/i)?.[1]
      ?? ''
    if (!url) {
      const relative = anchor[1].match(/href\s*=\s*["'](\/[^"']+)["']/i)?.[1]
      if (!relative) continue
      url = `https://www.sogou.com${relative}`
    }
    if (seen.has(url)) continue
    seen.add(url)
    const rest = block.slice(anchor.index + anchor[0].length)
    const picked = rest.match(/class="[^"]*(?:text-layout|space-txt|str_info|fz-mid|text-lightgray|star-wiki)[^"]*"[^>]*>([\s\S]*?)<\/(?:div|p)>/i)?.[1]
    const snippet = picked ? squash(picked) : squash(rest).slice(0, 200)
    out.push({ title, url, snippet })
  }
  return out
}

// 百度：结果容器带 c-container，真实地址在容器的 mu 属性（href 多为 /link?url= 跳转），
// 标题在 h3 里，摘要类名随版本变动，所以按几个已知片段挑第一个非空的。
export function parseBaiduResults(html) {
  const source = String(html)
  const openers = [...source.matchAll(/<div\b[^>]*class="[^"]*\bc-container\b[^"]*"[^>]*>/gi)]
  const out = []
  const seen = new Set()
  for (let index = 0; index < openers.length; index += 1) {
    const opener = openers[index][0]
    const block = source.slice(openers[index].index, openers[index + 1]?.index ?? source.length)
    const heading = block.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)
    if (!heading) continue
    const title = squash(heading[1])
    if (!title) continue
    // 百度自己的图片/视频/贴吧卡片也带 c-container，但它们不是网页结果；逐级退到能用的那个地址。
    const candidates = [
      opener.match(/\bmu="(https?:\/\/[^"]+)"/i)?.[1],
      heading[1].match(/href\s*=\s*["'](https?:\/\/[^"']+)["']/i)?.[1],
      block.match(/href\s*=\s*["'](https?:\/\/[^"']+)["']/i)?.[1],
    ]
      .filter(Boolean)
      .map(value => decodeEntities(value))
      .filter(value => !/nourl\.|baidu\.com\/link/i.test(value))
    const url = candidates.find(value => {
      try {
        return !/(^|\.)baidu\.com$/i.test(new URL(value).hostname)
      } catch {
        return false
      }
    })
    if (!url || seen.has(url)) continue
    seen.add(url)
    const picked = block.match(
      /class="[^"]*(?:c-abstract|content-right|summary-text|content_|abstract)[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|p)>/i,
    )?.[1]
    out.push({ title, url, snippet: picked ? squash(picked) : '' })
  }
  return out
}

// 神马（移动端 m.sm.cn）：每条自然结果是 div.sc_natural_result，data-sc 里带 JSON（含真实 u），
// 标题/摘要在 qk-title-text / qk-paragraph-text 里。
export function parseShenmaResults(html) {
  const source = String(html)
  const openers = [...source.matchAll(/<div\b[^>]*class="[^"]*\bsc_natural_result\b[^"]*"[^>]*>/gi)]
  const out = []
  const seen = new Set()
  for (let index = 0; index < openers.length; index += 1) {
    const block = source.slice(openers[index].index, openers[index + 1]?.index ?? source.length)
    const dataSc = openers[index][0].match(/data-sc="([^"]*)"/i)?.[1]
    let url = ''
    if (dataSc) {
      try {
        url = JSON.parse(decodeEntities(dataSc))?.u ?? ''
      } catch {
        // data-sc 不是合法 JSON（版本差异）：退回从链接里取。
      }
    }
    if (!url) {
      url = block.match(/<a\b[^>]*href\s*=\s*["'](https?:\/\/[^"']+)["']/i)?.[1] ?? ''
    }
    if (!url || seen.has(url) || /(^|\.)sm\.cn$/i.test(new URL(url).hostname)) continue
    const picked = block.match(/class="[^"]*qk-title-text[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
      ?? openers[index][0].match(/data-recotitle="([^"]*)"/i)?.[1]
    const title = picked ? squash(picked) : ''
    if (!title) continue
    seen.add(url)
    const summary = block.match(/class="[^"]*qk-paragraph-text[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
    out.push({ title, url, snippet: summary ? squash(summary) : '' })
  }
  return out
}

export function parseJsonResults(payload) {

  const list = payload?.web?.results ?? payload?.results ?? []
  return list
    .filter(item => item && typeof item.url === 'string')
    .map(item => {
      const result: any = {
        title: decodeEntities(stripTags(item.title)).replace(/\s+/g, ' ').trim(),
        url: item.url,
        snippet: decodeEntities(stripTags(item.description ?? item.content ?? '')).replace(/\s+/g, ' ').trim(),
      }
      const published = [item.publishedDate, item.pubdate, item.published_at, item.date].find(value => typeof value === 'string' && value.trim())
      if (published) result.publishedAt = published.trim()
      return result
    })
}

// 360 资讯（news.so.com/ns）：每条是 li.res-list，data-url 是真实地址，
// 发布时刻在 .time 里（“41分钟前” / “2026-12-17”），视频卡片（data-from="video"）不算新闻。
export function parseSoNewsResults(html) {
  const source = String(html)
  const out = []
  const seen = new Set()
  const openers = [...source.matchAll(/<li\b[^>]*class="[^"]*\bres-list\b[^"]*"[^>]*>/gi)]
  for (let index = 0; index < openers.length; index += 1) {
    const opener = openers[index][0]
    const block = source.slice(openers[index].index, openers[index + 1]?.index ?? source.length)
    const from = opener.match(/\bdata-from="([^"]*)"/i)?.[1]
    if (from && from !== 'news') continue
    const anchor = block.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i)
    if (!anchor) continue
    const pickedTitle = anchor[0].match(/\btitle="([^"]*)"/i)?.[1]
      ?? block.match(/<div\b[^>]*class="[^"]*\bg-txt-inner\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
      ?? anchor[1]
    const title = squash(pickedTitle)
    if (!title) continue
    const rawUrl = opener.match(/\bdata-url="([^"]*)"/i)?.[1] ?? anchor[0].match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] ?? ''
    const url = decodeEntities(rawUrl)
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    const snippet = block.match(/<p\b[^>]*class="[^"]*\bsummary\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? ''
    const dateText = block.match(/<span\b[^>]*class="[^"]*\btime\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ''
    const sourceName = block.match(/<cite\b[^>]*class="[^"]*\bsitename\b[^"]*"[^>]*>([\s\S]*?)<\/cite>/i)?.[1] ?? ''
    out.push({
      title,
      url,
      snippet: squash(snippet),
      dateText: squash(dateText),
      source: squash(sourceName),
    })
  }
  return out
}

const SEARCH_ENDPOINTS = {
  bing: 'https://cn.bing.com/search',
  so360: 'https://www.so.com/s',
  sogou: 'https://www.sogou.com/web',
  baidu: 'https://www.baidu.com/s',
  shenma: 'https://m.sm.cn/s',
}

// 每个引擎的关键词参数名不一样：搜狗是 query，百度是 wd，其余是 q。
const SEARCH_QUERY_PARAM = { sogou: 'query', baidu: 'wd', shenma: 'q' }

function endpointFor(provider, baseUrl) {
  if (baseUrl) {
    if (provider !== 'searxng' || new URL(baseUrl).pathname.endsWith('/search')) return baseUrl
    return `${baseUrl.replace(/\/+$/, '')}/search`
  }
  if (provider === 'searxng') throw new Error('searxng 需要配置 searchBaseUrl（自建实例地址）')
  return SEARCH_ENDPOINTS[provider] ?? SEARCH_ENDPOINTS.bing
}

// 只有 360 与 SearXNG 有可用的新闻频道；自定义 searchBaseUrl 时 360 新闻走 <baseUrl>/news。
const NEWS_ENDPOINTS = { so360: 'https://news.so.com/ns' }

function newsEndpointFor(provider, baseUrl) {
  if (provider === 'searxng') return endpointFor(provider, baseUrl)
  if (provider === 'so360') {
    if (!baseUrl) return NEWS_ENDPOINTS.so360
    return `${baseUrl.replace(/\/+$/, '')}/news`
  }
  return endpointFor(provider, baseUrl)
}

// 必应中文搜索的时间筛选菜单值（24 小时内 / 一周内 / 一个月内）；服务端不一定真的过滤，本地日期过滤仍是兜底。
const BING_TIME_FILTERS = { day: 'ez1', week: 'ez2', month: 'ez3' }
const SEARXNG_TIME_RANGES = new Set(['day', 'month', 'year'])

function dateTag(item, window) {
  if (!item.dateInfo) return window ? '[日期未知] ' : ''
  const shown = item.dateInfo.precision === 'month' ? item.dateInfo.date.slice(0, 7) : item.dateInfo.date
  return `[${shown}] `
}

function sortByDateDesc(items) {
  return [...items].sort((left, right) => {
    const a = left.dateInfo?.date ?? ''
    const b = right.dateInfo?.date ?? ''
    if (a === b) return 0
    if (!a) return 1
    if (!b) return -1
    return a < b ? 1 : -1
  })
}

function prepareResults(results, { window, sort, now, limit }) {
  const annotated = results.map(item => ({ ...item, dateInfo: resolveResultDate(item, now) }))
  if (!window) {
    const ordered = sort === 'date' ? sortByDateDesc(annotated) : annotated
    return { items: ordered.slice(0, limit), stale: [] }
  }
  const stale = []
  const dated = []
  const unknown = []
  for (const item of annotated) {
    const state = withinWindow(item.dateInfo, window)
    if (state === false) stale.push(item)
    else if (state === true) dated.push(item)
    else unknown.push(item)
  }
  // 窗口内且日期可确认的排前面，日期未知的排后面并打标签：别让无法验证日期的旧闻混在已验证的近期结果里。
  const ordered = sort === 'date' ? [...sortByDateDesc(dated), ...unknown] : [...dated, ...unknown]
  return { items: ordered.slice(0, limit), stale }
}

function formatResults(query, provider, prepared, { window = null, news = false, newsFallback = false }: any = {}) {
  const tags = []
  if (news) tags.push('news')
  if (window) tags.push(window.tag)
  const head = `Search: ${query} (${provider}${tags.length ? `, ${tags.join(', ')}` : ''})`
  const notes = []
  if (newsFallback) notes.push(`[news vertical unavailable for ${provider}; used web search]`)
  const items = prepared?.items ?? []
  const stale = prepared?.stale ?? []
  if (!items.length) {
    if (window && stale.length) {
      const newest = sortByDateDesc(stale).find(item => item.dateInfo?.date)
      notes.push(
        `No results within ${window.tag}; ${stale.length} older result(s) were filtered out` +
          (newest ? ` (newest: ${newest.dateInfo.date} ${newest.title || '(untitled)'})` : '') +
          '. Try a wider time_range, another provider, or news: true.',
      )
      return `${head}\n\n${notes.join('\n')}`
    }
    const prefix = notes.length ? `${notes.join('\n')}\n\n` : ''
    return `${head}\n\n${prefix}No results found.`
  }
  const blocks = items.map((item, index) => {
    const lines = [
      `${index + 1}. ${dateTag(item, window)}${item.title || '(untitled)'}${item.source ? ` (${item.source})` : ''}`,
      `   ${item.url}`,
    ]
    if (item.snippet) lines.push(`   ${item.snippet}`)
    return lines.join('\n')
  })
  if (window) {
    const unknown = items.filter(item => withinWindow(item.dateInfo, window) === null).length
    if (unknown) {
      notes.push(`[${unknown} result(s) have no parseable date and are listed after dated results; they may be older than the window]`)
    }
    if (stale.length) {
      const samples = stale.slice(0, 3).map(item => `${item.title || '(untitled)'}${item.dateInfo?.date ? ` (${item.dateInfo.date})` : ''}`)
      notes.push(`[filtered ${stale.length} result(s) older than ${window.tag}: ${samples.join('; ')}${stale.length > 3 ? '; …' : ''}]`)
    }
  }
  return [head, blocks.join('\n\n'), notes.join('\n')].filter(Boolean).join('\n\n')
}

const SEARCH_PARSERS = {
  bing: parseBingResults,
  so360: parseSoResults,
  sogou: parseSogouResults,
  baidu: parseBaiduResults,
  shenma: parseShenmaResults,
}

export async function searchWeb({
  query,
  provider = 'bing',
  baseUrl,
  limit = 5,
  timeRange = 'any',
  after,
  before,
  news = false,
  sort = 'relevance',
  now = new Date(),
  allowPrivate = false,
  timeout = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES,
}: any = {}) {
  const q = String(query ?? '').trim()
  if (!q) throw new Error('query 不能为空')
  if (!SEARCH_PROVIDERS.includes(provider)) {
    throw new Error(`searchProvider 必须是以下值之一：${SEARCH_PROVIDERS.join(', ')}`)
  }
  if (!SORT_MODES.includes(sort)) {
    throw new Error(`sort 必须是以下值之一：${SORT_MODES.join(', ')}`)
  }
  const window = resolveTimeWindow({ timeRange, after, before, now })
  const newsVertical = news === true && (provider === 'so360' || provider === 'searxng')

  const url = new URL(newsVertical ? newsEndpointFor(provider, baseUrl) : endpointFor(provider, baseUrl))
  const headers: any = {}
  if (provider !== 'searxng') {
    headers['user-agent'] = BROWSER_UA
    headers['accept-language'] = 'zh-CN,zh;q=0.9,en;q=0.8'
    headers.accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  }
  url.searchParams.set(SEARCH_QUERY_PARAM[provider] ?? 'q', q)
  if (provider === 'searxng') {
    url.searchParams.set('format', 'json')
    if (newsVertical) url.searchParams.set('categories', 'news')
    // SearXNG 官方 time_range 只认 day / month / year；week 不发服务端参数，交给本地日期过滤。
    if (window && SEARXNG_TIME_RANGES.has(window.range)) url.searchParams.set('time_range', window.range)
  } else if (provider === 'bing') {
    url.searchParams.set('count', String(Math.max(1, Math.floor(limit))))
    const bingCode = window && BING_TIME_FILTERS[window.range]
    if (bingCode) url.searchParams.set('filters', `ex1:"${bingCode}"`)
  } else if (provider === 'baidu') {
    url.searchParams.set('ie', 'utf-8')
    // 百度对没有 BAIDUID 的裸请求回一个 JS 跳转页；随机值只用来过反爬，不携带任何用户身份。
    headers.cookie = `BAIDUID=${randomBytes(16).toString('hex').toUpperCase()}:FG=1`
    if (window) {
      const span = windowEpochSeconds(window)
      url.searchParams.set('gpc', `stf=${span.from},${span.to}|stftype=1`)
    }
  }

  const response = await fetchText(url, { timeout, maxBytes, headers }, allowPrivate)
  let results
  if (provider === 'searxng') {
    try {
      results = parseJsonResults(JSON.parse(response.text))
    } catch {
      throw new Error('搜索响应不是合法 JSON；该 SearXNG 实例可能未开启 format=json')
    }
  } else if (newsVertical && provider === 'so360') {
    results = parseSoNewsResults(response.text)
  } else {
    results = (SEARCH_PARSERS[provider] ?? parseBingResults)(response.text)
  }
  if (results.length === 0 && BLOCKED_PAGE.test(response.text)) {
    throw new Error(
      `${provider} 返回的是验证码/跳转页（触发反爬），拿不到结果。换一个 provider（bing / so360 / shenma 通常可用），或稍后再试。`,
    )
  }
  const prepared = prepareResults(results, { window, sort, now, limit: Math.max(1, Math.floor(limit)) })
  return formatResults(q, provider, prepared, {
    window,
    news: newsVertical,
    newsFallback: news === true && !newsVertical,
  })
}

export async function fetchWeb({
  url,
  maxChars = DEFAULT_MAX_CHARS,
  allowPrivate = false,
  timeout = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES,
}: any = {}) {
  const response = await fetchText(url, { timeout, maxBytes }, allowPrivate)
  const page = htmlToText(response.text, Math.max(1, Math.floor(maxChars)))
  const lines = [`URL: ${response.url}`]
  if (page.title) lines.push(`Title: ${page.title}`)
  lines.push('', page.text || '(empty page)')
  if (response.truncated) lines.push('', '[response truncated]')
  if (page.links.length) {
    lines.push('', 'Links:')
    for (const link of page.links) lines.push(`- ${link.text}: ${link.href}`)
  }
  return lines.join('\n')
}
