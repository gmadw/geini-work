import { apiUrl } from './api-url.ts'

const CONTEXT_KEYS = new Set([
  'contextlength',
  'contextwindow',
  'contextwindowsize',
  'maxcontextlength',
  'maxcontexttokens',
  'maxinputtokens',
  'inputtokenlimit',
  'inputcontextlength',
])

const THINKING_KEYS = new Set([
  'supportsthinking',
  'supportreasoning',
  'reasoning',
  'thinking',
  'capabilities',
])

function headersFor(config) {
  if (config.provider === 'anthropic') {
    return {
      'x-api-key': config.apiKey ?? '',
      'anthropic-version': '2023-06-01',
    }
  }
  return { authorization: `Bearer ${config.apiKey ?? ''}` }
}

// 模型列表接口各家的鉴权并不统一：Anthropic 协议习惯 x-api-key，OpenAI 兼容端点要 Bearer。
// 例如 MiniMax 根地址只认 Authorization，而 /anthropic 下可能认 x-api-key；探测时两种都试。
function headerVariants(config) {
  const key = String(config.apiKey ?? '').trim()
  const base = { accept: 'application/json' }
  const anthropic = { ...base, 'x-api-key': key, 'anthropic-version': '2023-06-01' }
  const bearer = { ...base, authorization: `Bearer ${key}` }
  if (config.provider === 'anthropic') {
    return key ? [anthropic, bearer] : [anthropic]
  }
  return key ? [bearer, anthropic] : [bearer]
}

// 模型列表通常挂在 OpenAI 兼容的 /v1/models 上，不总是跟着聊天 base 的路径走：
// 1) Anthropic 地址带 /anthropic、/apps/anthropic 后缀时，回退到去掉后缀的根地址（如 DeepSeek）；
// 2) 聊天 base 带版本段（/v2、/v1、/api/paas/v4 等）时，模型列表可能仍留在旧版本/根 /v1/models
//    （如百度千帆 base 是 /v2，但模型列表只在根 /v1/models 上）。
function modelListUrls(baseUrl) {
  const urls = []
  const push = url => {
    if (url && !urls.includes(url)) urls.push(url)
  }
  const base = String(baseUrl ?? '').trim()
  push(apiUrl(base, '/v1/models'))
  try {
    const parsed = new URL(base)
    const basePath = parsed.pathname.replace(/\/+$/, '')
    const candidates = new Set<string>()
    const stripped = basePath.replace(/\/(?:apps\/)?anthropic$/i, '')
    if (stripped !== basePath) candidates.add(stripped)
    const versioned = basePath.match(/^(.*?)\/(?:v\d+[a-z]*)(?:\/.*)?$/i)
    if (versioned) candidates.add(versioned[1])
    for (const candidate of candidates) {
      const prefix = candidate.replace(/\/+$/, '')
      push(apiUrl(`${parsed.origin}${prefix}`, '/v1/models'))
      if (!prefix) {
        // 千帆这类 OpenAI 兼容接口升到 /v2 后，Anthropic 前缀背后通常没有列表接口：
        // 先试公开/旧版 /v1/models，再试需要 Bearer 的官方 /v2/models，最后兜底 /models。
        push(`${parsed.origin}/v2/models`)
        push(`${parsed.origin}/models`)
      }
    }
  } catch {
    // apiUrl 已经验证过 baseUrl；这里解析失败只说明没有可回退的路径。
  }
  return urls
}

function positiveNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null
}

function findContext(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 5) return null
  for (const [key, child] of Object.entries(value as Record<string, any>)) {
    const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (CONTEXT_KEYS.has(normalized)) {
      const direct = positiveNumber(child)
      if (direct) return direct
    }
    if (child && typeof child === 'object') {
      const nested = findContext(child, depth + 1)
      if (nested) return nested
    }
  }
  return null
}

function findThinking(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 5) return null
  for (const [key, child] of Object.entries(value as Record<string, any>)) {
    const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (THINKING_KEYS.has(normalized)) {
      if (typeof child === 'boolean') return child ? 'on' : 'off'
      if (Array.isArray(child) && child.length) return 'on'
      if (child && typeof child === 'object') {
        if (child.enabled === false || child.supported === false) return 'off'
        if (child.enabled === true || child.supported === true || child.type === 'enabled') return 'on'
        const nested = findThinking(child, depth + 1)
        if (nested) return nested
      }
    }
    if (child && typeof child === 'object') {
      const nested = findThinking(child, depth + 1)
      if (nested) return nested
    }
  }
  return null
}

function modelEntries(json) {
  if (Array.isArray(json)) return json
  if (Array.isArray(json?.data)) return json.data
  if (Array.isArray(json?.models)) return json.models
  return []
}

function selectModel(entries, modelId) {
  return entries.find(entry => String(entry?.id ?? entry?.name ?? entry?.model ?? '') === modelId) ?? null
}

async function getJson(url, config, fetchImpl) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { accept: 'application/json', ...headersFor(config) },
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) return null
  try {
    return await response.json()
  } catch {
    return null
  }
}

// 列出接口上的模型：配置面板用它在填写 Base URL 与密钥后直接给出候选，避免手抄模型 ID。
// 与 probeModel 不同，这里失败要说出原因——用户正等着一个列表，静默返回空会被读成“该接口没有模型”。
export async function listModels(config, { fetchImpl = fetch, timeoutMs = 8000 }: any = {}) {
  if (!config?.baseUrl) throw new Error('接口地址不能为空')
  // 这两个原生协议不提供 /v1/models；直接报一个能照做的提示，比让用户看 404 好。
  if (config.provider === 'zai-agent') {
    throw new Error('Agent Chat 协议没有模型列表接口；请手动填写 agentId，模型名仅作本机标注')
  }
  if (config.provider === 'dashscope') {
    throw new Error('DashScope 原生协议没有模型列表接口；请手动填写模型 ID')
  }
  const requests = []
  for (const url of modelListUrls(config.baseUrl)) {
    for (const headers of headerVariants(config)) requests.push({ url, headers })
  }
  const deadline = Date.now() + timeoutMs
  const failures = []
  let sawEmpty = false
  for (const { url, headers } of requests) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      failures.push(new Error(`探测超时（${Math.round(timeoutMs / 1000)} 秒）：${url}`))
      break
    }
    let response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(Math.max(1, Math.ceil(remaining))),
      })
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new Error(`探测超时（${Math.round(timeoutMs / 1000)} 秒）：${url}`)
      }
      failures.push(new Error(`无法连接 ${url}：${error.message}`))
      continue
    }
    if (!response.ok) {
      // 带上游返回的一小段正文：401 与 404 的提示不同，用户才知道该改密钥还是改地址。
      let detail = ''
      try {
        detail = (await response.text()).trim().slice(0, 200)
      } catch {
        // 读不到正文时只报状态码，用户仍能据此判断。
      }
      failures.push(new Error(`模型列表请求失败：HTTP ${response.status}${detail ? ` — ${detail}` : ''}`))
      continue
    }
    let json
    try {
      json = await response.json()
    } catch {
      failures.push(new Error('模型列表不是合法 JSON：确认接口地址指向 OpenAI 兼容的 /v1 端点'))
      continue
    }
    const models = modelEntries(json)
      .map(entry => String(entry?.id ?? entry?.name ?? entry?.model ?? '').trim())
      .filter(Boolean)
    if (!models.length) {
      sawEmpty = true
      continue
    }
    return [...new Set(models)]
  }
  if (sawEmpty) throw new Error('接口没有返回任何模型；可以手动填写模型 ID')
  throw failures.at(-1) ?? new Error('模型列表请求失败：接口没有返回模型')
}

export async function probeModel(config, { fetchImpl = fetch }: any = {}) {
  const result = {
    maxContextTokens: null,
    thinkingMode: null,
    source: 'unknown',
    checked: [],
  }
  if (!config.baseUrl || !config.model) return result

  const listUrl = apiUrl(config.baseUrl, '/v1/models')
  result.checked.push(listUrl)
  let metadata = null
  try {
    const list = await getJson(listUrl, config, fetchImpl)
    metadata = selectModel(modelEntries(list), config.model)
  } catch {
  }

  if (metadata) {
    result.source = 'models'
  } else {
    const detailUrl = apiUrl(config.baseUrl, `/v1/models/${encodeURIComponent(config.model)}`)
    result.checked.push(detailUrl)
    try {
      const detail = await getJson(detailUrl, config, fetchImpl)
      metadata = detail?.data ?? detail?.model ?? detail
    } catch {
    }
    if (metadata) result.source = 'model-detail'
  }

  if (metadata) {
    result.maxContextTokens = findContext(metadata)
    result.thinkingMode = findThinking(metadata)
  }
  return result
}
