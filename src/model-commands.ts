
// /model 与 /models 的宿主无关实现：TUI 提供 choose / readText，REPL 复用同一段流程。
// 只读写既有的模型登记表与配置文件，不另建存储，也不在这里输出密钥原文。
import { DEFAULTS, PROVIDERS, saveConfig } from './config.ts'
import { ensureConfigModelRegistered, loadModelRegistry, upsertModelEntry } from './model-registry.ts'
import { defaultOutputTokens, entryConfigPatch, findActiveEntry, isLocalBaseUrl, normalizeModelEntry } from '../core/model-registry.ts'

const PROVIDER_LABELS = {
  anthropic: 'Anthropic Messages',
  openai: 'OpenAI Chat Completions',
  responses: 'OpenAI Responses',
}

const PROVIDER_HINTS = {
  anthropic: 'Claude 与 Anthropic 兼容端点',
  openai: '大多数兼容网关（DeepSeek、SiliconFlow 等）',
  responses: 'OpenAI Responses API',
}

function providerChoices() {
  return PROVIDERS.map(provider => ({
    value: provider,
    label: `${provider} · ${PROVIDER_LABELS[provider]}`,
    description: PROVIDER_HINTS[provider],
  }))
}

function isValidBaseUrl(value) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:'
}

async function askText(readText, prompt, options = {}) {
  const value = await readText(prompt, options)
  if (value === undefined || value === null) return null
  return String(value).trim()
}

function cancelled(output) {
  output?.('已取消添加模型。')
  return null
}

export async function addModelInteractive({ choose, readText, output, file }: any = {}) {
  if (typeof choose !== 'function' || typeof readText !== 'function') {
    output?.('分步添加模型需要交互式输入：请在 TUI 里输入 /model，或打开 geini web 的「模型设置」→「添加模型」。')
    return null
  }

  const provider = await choose('API 协议', providerChoices(), null)
  if (!provider) return cancelled(output)

  const baseUrl = await askText(readText, 'BASE URL')
  if (baseUrl === null) return cancelled(output)
  if (!baseUrl) {
    output?.('添加模型失败：BASE URL 不能为空。')
    return null
  }
  if (!isValidBaseUrl(baseUrl)) {
    output?.('添加模型失败：BASE URL 必须是合法的 HTTP/HTTPS 地址。')
    return null
  }

  // 密钥只会交给登记表（0600 写入）；这里不打印、不写入会话正文。
  const apiKey = await askText(readText, 'API Key', { secret: true })
  if (apiKey === null) return cancelled(output)

  const model = await askText(readText, '模型 ID')
  if (model === null) return cancelled(output)
  if (!model) {
    output?.('添加模型失败：模型 ID 不能为空。')
    return null
  }

  const name = await askText(readText, '模型显示名称')
  if (name === null) return cancelled(output)
  if (!name) {
    output?.('添加模型失败：模型显示名称不能为空。')
    return null
  }

  let entry
  try {
    entry = normalizeModelEntry(name, {
      provider,
      baseUrl,
      apiKey,
      model,
      thinking: 'auto',
    })
  } catch (error) {
    output?.(`添加模型失败：${error.message}`)
    return null
  }

  try {
    const loaded = await loadModelRegistry({ file })
    const overwritten = loaded.models.some(item => item.name === entry.name)
    const saved = await upsertModelEntry(entry, { file })
    output?.(
      `已添加模型「${entry.name}」：${entry.provider} · ${entry.model}（${saved.file}）${overwritten ? '，同名条目已覆盖' : ''}`,
    )
    output?.('没有自动启用；用 /models 选择要使用的模型。')
    return saved
  } catch (error) {
    output?.(`添加模型失败：${error.message}`)
    return null
  }
}

// 与 Web 面板的 activationPatch 一致：端点、模型、密钥、思考档位、长度与单价一起写回。
export function activationPatch(entry, config: any = {}) {
  const patch = entryConfigPatch(entry)
  patch.maxContextTokens = entry.maxContextTokens ?? DEFAULTS.maxContextTokens
  patch.maxTokens = entry.maxTokens ?? (isLocalBaseUrl(patch.baseUrl) ? defaultOutputTokens(patch.maxContextTokens) : DEFAULTS.maxTokens)
  const table = { ...(config?.pricing && typeof config.pricing === 'object' ? config.pricing : {}) }
  if (entry.pricing) table[entry.model] = { ...entry.pricing }
  else delete table[entry.model]
  patch.pricing = table
  return patch
}

function describeModels(models, active) {
  return [
    '模型登记表：',
    ...models.map(entry => {
      const mark = entry.name === active?.name ? '*' : ' '
      return `${mark} ${entry.name}  ${entry.provider} · ${entry.model}`
    }),
    '用 /models 选择要切换的模型。',
  ].join('\n')
}

export async function switchModelInteractive({ choose, output, config, applyConfig, file }: any = {}) {
  const live = config ?? {}
  let registry
  let adopted = null
  try {
    registry = await loadModelRegistry({ file })
  } catch (error) {
    output?.(`读取模型登记表失败：${error.message}`)
    return null
  }
  // 旧版本只在 config.json 里存过模型：先补登到 models.json，否则切走就会把
  // 端点与密钥一起覆盖掉，这台模型在 /models 里再也找不回来。
  if (!live.mock && String(live.model ?? '').trim() && !findActiveEntry(registry.models, live)) {
    try {
      const registered = await ensureConfigModelRegistered(live, { file })
      registry = { ...registry, models: registered.models }
      if (registered.added) adopted = registered
    } catch (error) {
      output?.(`补登当前模型失败，已取消切换以免丢失配置：${error.message}`)
      return null
    }
  }
  if (adopted) {
    output?.(`当前模型不在登记表里，已补登为「${adopted.entry.name}」（${adopted.file}）。`)
  }
  if (registry.models.length === 0) {
    output?.('模型登记表为空：先在 TUI 输入 /model 添加一条，或打开 geini web 的「模型设置」→「添加模型」。')
    return null
  }

  const active = findActiveEntry(registry.models, live)
  if (typeof choose !== 'function') {
    output?.(describeModels(registry.models, active))
    return null
  }

  const items = registry.models.map(entry => ({
    value: entry.name,
    label: entry.name,
    description: `${entry.provider} · ${entry.model}`,
  }))
  const picked = await choose('选择模型', items, active?.name ?? null)
  if (!picked) {
    output?.('切换已取消。')
    output?.(describeModels(registry.models, active))
    return null
  }

  const entry = registry.models.find(item => item.name === picked)
  if (!entry) {
    output?.(`模型登记表里没有「${picked}」。`)
    return null
  }

  const patch = activationPatch(entry, live)
  try {
    if (typeof applyConfig === 'function') {
      // TUI：由宿主换一个新 config 对象并让各标签下一轮重建客户端，运行中的一轮不受影响。
      await applyConfig(patch)
    } else {
      const saved = await saveConfig(patch)
      for (const key of Object.keys(patch)) live[key] = saved[key] ?? patch[key]
    }
  } catch (error) {
    output?.(`切换模型失败：${error.message}`)
    return null
  }

  output?.(`已切换模型「${entry.name}」：${entry.provider} · ${entry.model}。配置已保存为默认，下一轮开始生效。`)
  return { entry, patch, changed: true }
}
