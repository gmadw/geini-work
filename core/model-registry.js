// 模型登记表内核：条目形状、思考档位与配置三件套的换算、当前配置落在哪一条。
// 纯函数，不碰文件也不碰 node:；读写在 src/model-registry.js，面板在 web/model-registry.js。

// 五档思考强度。auto = 请求里不带任何思考参数，让模型按自己的默认行为走。
export const THINKING_LEVELS = ['auto', 'off', 'medium', 'high', 'max']

// 档位 → 配置里的三件套。面板与输入坞按钮都只认档位，写回时由这里展开。
export const THINKING_PATCH = {
  auto: { thinkingMode: 'auto' },
  off: { thinkingMode: 'off' },
  medium: { thinkingMode: 'on', reasoningEffort: 'medium', thinkingBudgetTokens: 8192 },
  high: { thinkingMode: 'on', reasoningEffort: 'high', thinkingBudgetTokens: 16384 },
  max: { thinkingMode: 'on', reasoningEffort: 'high', thinkingBudgetTokens: 32768 },
}

export const THINKING_LABELS = {
  auto: '默认',
  off: '关闭',
  medium: '中',
  high: '高',
  max: '最高',
}

export const THINKING_HINTS = {
  auto: '不发思考参数，按模型默认',
  off: '明确关掉思考',
  medium: '思考预算 8,192 tokens',
  high: '思考预算 16,384 tokens',
  max: '思考预算 32,768 tokens',
}

const PRICE_FIELDS = ['input', 'output', 'cacheRead']
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// 当前配置落在哪一档：auto 之外的三件套都可能被终端改过，按最接近的一档认。
export function thinkingLevel(config = {}) {
  if (config.thinkingMode === 'off') return 'off'
  if (config.thinkingMode !== 'on') return 'auto'
  if (config.reasoningEffort === 'high') {
    return Number(config.thinkingBudgetTokens) >= THINKING_PATCH.max.thinkingBudgetTokens ? 'max' : 'high'
  }
  return 'medium'
}

export function thinkingPatch(level) {
  const patch = THINKING_PATCH[level]
  if (!patch) throw new Error(`思考强度必须是以下值之一：${THINKING_LEVELS.join(', ')}`)
  return { ...patch }
}

function readCount(raw, label) {
  if (raw === undefined || raw === null || raw === '') return null
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label}必须是正整数，留空则用默认值`)
  }
  return value
}

function readPrice(raw, label) {
  if (raw === undefined || raw === null || raw === '') return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${label}必须是非负数`)
  return value
}

// 空闲时段可以登记多段：写数组即可，老的单段对象也认，读出来一律是数组。
// 同一段里价目留空 = 该档回落正常价。
function normalizeOffPeak(raw, where) {
  if (raw === undefined || raw === null) return null
  const list = Array.isArray(raw) ? raw : [raw]
  const slots = []
  for (const [index, item] of list.entries()) {
    const label = `${where}的 offPeak[${index}]`
    if (!isPlainObject(item)) throw new Error(`${label} 必须是对象`)
    const slot = {}
    for (const field of ['from', 'to']) {
      const text = String(item[field] ?? '').trim()
      if (!CLOCK.test(text)) throw new Error(`${label}.${field} 必须是 HH:MM`)
      slot[field] = text
    }
    for (const field of PRICE_FIELDS) {
      const value = readPrice(item[field], `${where}的谷时 ${field} `)
      if (value !== undefined) slot[field] = value
    }
    slots.push(slot)
  }
  return slots.length ? slots : null
}

// 单价跟着模型走：三个价都空且没有谷时价时整条留空，激活时会把配置里那条删掉。
function normalizePricing(raw, where) {
  if (raw === undefined || raw === null) return null
  if (!isPlainObject(raw)) throw new Error(`${where}的 pricing 必须是对象`)
  const entry = {}
  for (const field of PRICE_FIELDS) {
    const value = readPrice(raw[field], `${where}的 ${field} `)
    if (value !== undefined) entry[field] = value
  }
  if (raw.currency !== undefined && raw.currency !== null && String(raw.currency).trim()) {
    entry.currency = String(raw.currency).trim().toUpperCase()
  }
  const offPeak = normalizeOffPeak(raw.offPeak, where)
  if (offPeak) entry.offPeak = offPeak
  const priced = PRICE_FIELDS.some(field => entry[field] !== undefined) || Boolean(entry.offPeak)
  return priced ? entry : null
}

export function normalizeModelEntry(name, raw) {
  const id = String(name ?? '').trim()
  if (!id) throw new Error('模型名称不能为空')
  if (id.length > 60) throw new Error('模型名称不要超过 60 个字符')
  if (!isPlainObject(raw)) throw new Error(`模型「${id}」的配置必须是对象`)

  const provider = String(raw.provider ?? '').trim()
  if (!provider) throw new Error(`模型「${id}」缺少 API 类型`)
  const baseUrl = String(raw.baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!baseUrl) throw new Error(`模型「${id}」缺少接口地址`)
  const model = String(raw.model ?? '').trim()
  if (!model) throw new Error(`模型「${id}」缺少模型 ID`)
  const thinking = String(raw.thinking ?? 'auto').trim()
  if (!THINKING_LEVELS.includes(thinking)) {
    throw new Error(`模型「${id}」的思考强度必须是以下值之一：${THINKING_LEVELS.join(', ')}`)
  }

  return {
    name: id,
    provider,
    baseUrl,
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    model,
    maxContextTokens: readCount(raw.maxContextTokens, `模型「${id}」的上下文长度`),
    maxTokens: readCount(raw.maxTokens, `模型「${id}」的输出长度`),
    thinking,
    // 只认显式 true；缺省是 false，未知模型不能被猜成能看图。
    supportsImages: raw.supportsImages === true,
    pricing: normalizePricing(raw.pricing, `模型「${id}」`),
  }
}

// 密钥只报告「有没有」：浏览器永远拿不到原文，页面上留空就表示沿用。
export function redactEntry(entry) {
  const { apiKey, ...rest } = entry
  return { ...rest, apiKeySet: Boolean(apiKey) }
}

// 同一条模型可能挂在不同端点下，所以三样都要对上才算「当前这一条」。
export function entryMatches(entry, config = {}) {
  return (
    entry.provider === config.provider &&
    entry.baseUrl === String(config.baseUrl ?? '').trim().replace(/\/+$/, '') &&
    entry.model === config.model
  )
}

export function findActiveEntry(entries, config, { name = '' } = {}) {
  const list = entries ?? []
  const wanted = String(name ?? '').trim()
  // 同一个 provider/端点/模型 ID 可能被登记成多条（不同显示名或密钥）：
  // 已知当前登记名时优先按名字消歧，否则按三件套取第一条。
  if (wanted) {
    const named = list.find(entry => entry.name === wanted && entryMatches(entry, config))
    if (named) return named
  }
  return list.find(entry => entryMatches(entry, config)) ?? null
}

// 顶栏与输入坞显示的名字：登记过就用名称，没登记就退到模型 ID 的末段，
// 完整的 ID 留在 tooltip 与面板里，不假装它有名字。
export function modelLabel(entry, modelId) {
  if (entry?.name) return entry.name
  const id = String(modelId ?? '').trim()
  if (!id) return '—'
  return id.split('/').pop() || id
}

// 一条模型 ID 该显示成什么名字：回答末尾、顶栏与输入坞共用这一套。
// 先认当前配置精确命中的那条（同一个 ID 可能挂在不同端点下，比如正式与高频两条）；
// 只有一条同 ID 的登记项时用它；多条又对不上当前配置就退到 ID 末段——宁可不给别名，也不猜错名字。
export function modelLabelFor(entries = [], config = {}, modelId = '') {
  const id = String(modelId ?? '').trim()
  if (!id) return ''
  const list = Array.isArray(entries) ? entries : []
  const active = String(config?.model ?? '').trim() === id ? findActiveEntry(list, config) : null
  if (active) return modelLabel(active, id)
  const matches = list.filter(entry => entry?.model === id)
  if (matches.length === 1) return modelLabel(matches[0], id)
  return modelLabel(null, id)
}

// 登记名默认取模型 ID 末段（qwen/qwen4-max → qwen4-max），重名从 _1 开始加后缀。
// 浏览器面板与服务端共用这条规则，避免同一个模型在两处得到不同名字。
export function displayNameFor(modelId, taken = []) {
  const id = String(modelId ?? '').trim()
  if (!id) return ''
  const tail = id.split('/').pop().trim() || id
  const used = new Set(taken.map(name => String(name ?? '').trim()).filter(Boolean))
  if (!used.has(tail)) return tail
  let index = 1
  while (used.has(`${tail}_${index}`)) index += 1
  return `${tail}_${index}`
}

// 当前生效配置 → 登记表条目。终端 geini config 保存后必须同步写一份到 models.json：
// 只写 config.json 的模型没有目录，之后 /model 添加别的模型再切换时会被覆盖掉。
export function configEntry(config = {}, { name, taken = [] } = {}) {
  const model = String(config.model ?? '').trim()
  const table = isPlainObject(config.pricing) ? config.pricing : {}
  const id = String(name ?? '').trim() || displayNameFor(model, taken)
  return normalizeModelEntry(id, {
    provider: config.provider,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model,
    maxContextTokens: config.maxContextTokens,
    maxTokens: config.maxTokens,
    thinking: thinkingLevel(config),
    pricing: table[model],
  })
}

// 激活一条 = 把它的端点、模型、长度与思考整体写回配置。
// 长度留空（null）时由调用方落回默认值；单价表要跟着现有配置合并，也留给调用方。
export function entryConfigPatch(entry) {
  return {
    provider: entry.provider,
    baseUrl: entry.baseUrl,
    model: entry.model,
    // 条目没存密钥就明确清空：换端点时不能沿用上一条模型的密钥。
    apiKey: entry.apiKey ?? '',
    ...thinkingPatch(entry.thinking),
  }
}
