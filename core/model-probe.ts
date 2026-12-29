import { apiUrl } from './api-url.ts'
import { probeToolCalling } from './tool-probe.ts'

const CONTEXT_KEYS = new Set([
  'contextlength',
  'contextwindow',
  'contextwindowsize',
  'maxcontextlength',
  'maxcontexttokens',
  'maxmodellen',
  'maxinputtokens',
  'inputtokenlimit',
  'inputcontextlength',
  'loadedcontextlength',
  'effectivecontextlength',
])

const THINKING_KEYS = new Set([
  'supportsthinking',
  'supportreasoning',
  'reasoning',
  'thinking',
  'capabilities',
])

function headersFor(config) {
  const key = String(config.apiKey ?? '').trim()
  if (config.provider === 'anthropic') {
    return {
      ...(key ? { 'x-api-key': key } : {}),
      'anthropic-version': '2023-06-01',
    }
  }
  return key ? { authorization: `Bearer ${key}` } : {}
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
  return key ? [bearer, anthropic] : [base]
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
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const text = typeof value === 'string' ? value.trim() : value
  if (text === '') return null
  const number = Number(text)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null
}

function isContextKey(key) {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
  if (CONTEXT_KEYS.has(normalized)) return true
  // Ollama 的 model_info 把字段挂在架构命名空间下（如 "gemma4.context_length"）。
  const dot = key.lastIndexOf('.')
  if (dot < 0) return false
  return CONTEXT_KEYS.has(key.slice(dot + 1).replace(/[^a-z0-9]/gi, '').toLowerCase())
}

function findContext(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 5) return null
  for (const [key, child] of Object.entries(value as Record<string, any>)) {
    if (isContextKey(key)) {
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

// 单个模型条目的上下文长度：优先当前实例实际生效的窗口，其次才是模型声明的上限。
// llama.cpp 的 meta.n_ctx 是已加载实例的请求窗口（--fit 可能按显存缩到比训练长度小），
// context_length 是训练长度；LM Studio 的 loaded_instances[].config.context_length 同理；
// vLLM 的 max_model_len、LM Studio 的 max_context_length 等交给通用字段匹配。
export function ollamaNumCtx(shown) {
  const parameters = shown?.parameters
  if (typeof parameters !== 'string') return null
  const m = /(?:^|\s)num_ctx\s+(\d+)/i.exec(parameters)
  return m ? positiveNumber(Number(m[1])) : null
}

function loadedContextLength(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (Array.isArray(entry.loaded_instances)) {
    for (const instance of entry.loaded_instances) {
      const loaded = positiveNumber(instance?.config?.context_length)
      if (loaded) return loaded
    }
  }
  return positiveNumber(entry.meta?.n_ctx)
}

export function modelContextLength(entry) {
  if (!entry || typeof entry !== 'object') return null
  return loadedContextLength(entry) ?? findContext(entry)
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
  if (Array.isArray(json?.data?.models)) return json.data.models
  return []
}

function entryId(entry) {
  return String(entry?.id ?? entry?.name ?? entry?.model ?? entry?.key ?? '').trim()
}

function selectModel(entries, modelId) {
  return entries.find(entry => entryId(entry) === modelId) ?? null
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
async function fetchModelEntries(config, { fetchImpl = fetch, timeoutMs = 8000 }: any = {}) {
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
    const entries = modelEntries(json).filter(entry => entryId(entry))
    if (!entries.length) {
      sawEmpty = true
      continue
    }
    return entries
  }
  if (sawEmpty) throw new Error('接口没有返回任何模型；可以手动填写模型 ID')
  throw failures.at(-1) ?? new Error('模型列表请求失败：接口没有返回模型')
}

export async function listModels(config, options: any = {}) {
  const entries = await fetchModelEntries(config, options)
  return [...new Set(entries.map(entryId).filter(Boolean))]
}

function isLocalHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true
  const private172 = host.match(/^172\.(\d+)\./)
  return Boolean(private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31)
}

async function fetchJsonQuiet(url, headers, { fetchImpl = fetch, method = 'GET', body, timeoutMs = 2500 }: any = {}) {
  try {
    const response = await fetchImpl(url, {
      method,
      headers: { accept: 'application/json', ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    })
    if (!response.ok) return null
    try {
      return await response.json()
    } catch {
      return null
    }
  } catch {
    return null
  }
}

// 本地推理服务的 /v1/models 常常只给 id（Ollama、LM Studio），真正的上下文长度在各自的原生接口里：
// LM Studio 的 /api/v1/models、/api/v0/models；Ollama 的 /api/ps（运行中实际生效）与 /api/show（模型上限）。
// 只在本地/内网地址且 /v1/models 没给出上下文时补充探测，失败按没有处理，不影响模型列表。
async function enrichLocalContexts(config, details: any[], { fetchImpl = fetch, timeoutMs = 8000, checkLoadedRuntime = false }: any = {}) {
  let base
  try {
    base = new URL(String(config.baseUrl ?? '').trim())
  } catch {
    return
  }
  if (!isLocalHost(base.hostname)) return
  const missing = () => details.filter(item => !item.maxContextTokens)
  // 默认保持“已有上下文就不发额外请求”的快速契约；仅 probeModel 传 checkLoadedRuntime 复核运行中实例窗口。
  const wantNativeList = () => checkLoadedRuntime || missing().length > 0
  const key = String(config.apiKey ?? '').trim()
  const headers = key ? { authorization: `Bearer ${key}`, 'x-api-key': key } : {}
  const deadline = Date.now() + Math.min(4000, timeoutMs)
  const remaining = () => deadline - Date.now()
  const merge = entries => {
    if (!Array.isArray(entries)) return
    const contexts = new Map()
    for (const entry of entries) {
      const id = entryId(entry)
      const loaded = loadedContextLength(entry)
      const context = loaded ?? modelContextLength(entry)
      if (id && context) contexts.set(id, { context, loaded: Boolean(loaded) })
    }
    if (!contexts.size) return
    for (const item of details) {
      const alias = item.id.endsWith(':latest') ? item.id.slice(0, -':latest'.length) : `${item.id}:latest`
      const found = contexts.get(item.id) ?? contexts.get(alias)
      if (!found) continue
      // 已加载实例的运行窗口优先于 /v1/models 给出的训练上限（如 LM Studio max_context_length=128k 但实际只加载了 8k）。
      if (found.loaded) item.maxContextTokens = found.context
      else if (!item.maxContextTokens) item.maxContextTokens = found.context
    }
  }
  if (!wantNativeList()) return
  for (const path of ['/api/v1/models', '/api/v0/models']) {
    if (!wantNativeList() || remaining() <= 0) break
    const json = await fetchJsonQuiet(`${base.origin}${path}`, headers, {
      fetchImpl,
      timeoutMs: Math.min(2500, remaining()),
    })
    merge(modelEntries(json))
  }
  if (!missing().length || remaining() <= 0) return
  const ps = await fetchJsonQuiet(`${base.origin}/api/ps`, headers, {
    fetchImpl,
    timeoutMs: Math.min(2500, remaining()),
  })
  if (!ps || !Array.isArray(ps.models)) return
  merge(ps.models)
  for (const item of missing()) {
    if (remaining() <= 0) break
    const shown = await fetchJsonQuiet(`${base.origin}/api/show`, headers, {
      fetchImpl,
      method: 'POST',
      body: { model: item.id },
      timeoutMs: Math.min(2500, remaining()),
    })
    const context = ollamaNumCtx(shown) ?? modelContextLength(shown?.model_info ?? shown)
    if (context) item.maxContextTokens = context
  }
}

// 与 listModels 同一套地址回退，额外带回每个模型在服务端元数据里能读到的上下文长度（没有为 null）。
export async function listModelDetails(config, options: any = {}) {
  const entries = await fetchModelEntries(config, options)
  const details = []
  const seen = new Set()
  for (const entry of entries) {
    const id = entryId(entry)
    if (!id || seen.has(id)) continue
    seen.add(id)
    details.push({ id, maxContextTokens: modelContextLength(entry) })
  }
  await enrichLocalContexts(config, details, options)
  return details
}

export async function probeModel(config, { fetchImpl = fetch, checkTools = false }: any = {}) {
  const result = {
    maxContextTokens: null,
    thinkingMode: null,
    source: 'unknown',
    checked: [],
  } as any
  if (!config.baseUrl || !config.model) return result

  const listUrl = apiUrl(config.baseUrl, '/v1/models')
  result.checked.push(listUrl)
  let metadata = null
  try {
    const list = await getJson(listUrl, config, fetchImpl)
    metadata = selectModel(modelEntries(list), config.model)
  } catch {
    // 本地端点可能不支持该元数据路由：忽略后回退下一种探测路径。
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
    result.maxContextTokens = modelContextLength(metadata)
    result.thinkingMode = findThinking(metadata)
  }
  // Ollama / LM Studio 的 /v1/models 往往不带窗口或只给训练上限：本地地址补探原生接口（运行中实例窗口优先）。
  // enrichLocalContexts 内部限定 isLocalHost，远端端点不会多发任何请求。
  const details = [{ id: config.model, maxContextTokens: result.maxContextTokens ?? null }]
  await enrichLocalContexts(config, details, { fetchImpl, checkLoadedRuntime: true })
  if (details[0].maxContextTokens && details[0].maxContextTokens !== result.maxContextTokens) {
    result.maxContextTokens = details[0].maxContextTokens
    result.source = result.source === 'unknown' ? 'native-local' : `${result.source}+native-local`
  }
  if (checkTools) {
    const probed = await probeToolCalling(config, { fetchImpl })
    result.toolCalling = probed.supported
    result.toolCallingReason = probed.reason
  }
  return result
}
