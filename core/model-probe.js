import { apiUrl } from './api-url.js'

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

function positiveNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null
}

function findContext(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 5) return null
  for (const [key, child] of Object.entries(value)) {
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
  for (const [key, child] of Object.entries(value)) {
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
export async function listModels(config, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  if (!config?.baseUrl) throw new Error('接口地址不能为空')
  // 这两个原生协议不提供 /v1/models；直接报一个能照做的提示，比让用户看 404 好。
  if (config.provider === 'zai-agent') {
    throw new Error('Agent Chat 协议没有模型列表接口；请手动填写 agentId，模型名仅作本机标注')
  }
  if (config.provider === 'dashscope') {
    throw new Error('DashScope 原生协议没有模型列表接口；请手动填写模型 ID')
  }
  const url = apiUrl(config.baseUrl, '/v1/models')
  let response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json', ...headersFor(config) },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error(`探测超时（${Math.round(timeoutMs / 1000)} 秒）：${url}`)
    }
    throw new Error(`无法连接 ${url}：${error.message}`)
  }
  if (!response.ok) {
    // 带上游返回的一小段正文：401 与 404 的提示不同，用户才知道该改密钥还是改地址。
    let detail = ''
    try {
      detail = (await response.text()).trim().slice(0, 200)
    } catch {
      // 读不到正文时只报状态码，用户仍能据此判断。
    }
    throw new Error(`模型列表请求失败：HTTP ${response.status}${detail ? ` — ${detail}` : ''}`)
  }
  let json
  try {
    json = await response.json()
  } catch {
    throw new Error('模型列表不是合法 JSON：确认接口地址指向 OpenAI 兼容的 /v1 端点')
  }
  const models = modelEntries(json)
    .map(entry => String(entry?.id ?? entry?.name ?? entry?.model ?? '').trim())
    .filter(Boolean)
  if (!models.length) throw new Error('接口没有返回任何模型；可以手动填写模型 ID')
  return [...new Set(models)]
}

export async function probeModel(config, { fetchImpl = fetch } = {}) {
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
