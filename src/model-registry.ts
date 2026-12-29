// 模型登记表：~/.geini/models.json，一条模型一份端点、密钥与调优参数。
// 浏览器面板、输入坞按钮与终端共用同一份文件；激活哪一条由 web-server 写回 config.json。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { configEntry, defaultOutputTokens, entryConfigPatch, findActiveEntry, isLocalBaseUrl, normalizeModelEntry } from '../core/model-registry.ts'
import { localWindowPresetPatch } from '../core/aci-config.ts'

function withAciModelFields(raw, normalized) {
  const out = { ...normalized }
  for (const key of ['localWindowPreset', 'promptProfile', 'toolProfile', 'selfCorrectionMode']) {
    if (raw?.[key] !== undefined) out[key] = raw[key]
  }
  return out
}

export function modelRegistryFile() {
  return process.env.GEINI_MODEL_REGISTRY || geiniPath('models.json')
}

function parseRegistry(raw, file) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`模型登记表 ${file} 不是有效的 JSON：${error.message}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`模型登记表 ${file} 必须是 JSON 对象`)
  }
  const list = parsed.models
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new Error(`模型登记表 ${file} 的 models 必须是数组`)
  return list
}

export async function loadModelRegistry({ file = modelRegistryFile() }: any = {}) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { file, exists: false, models: [] }
    throw new Error(`无法读取模型登记表 ${file}：${error.message}`)
  }
  const models = parseRegistry(raw, file).map(entry => withAciModelFields(entry, normalizeModelEntry(entry?.name, entry)))
  return { file, exists: true, models }
}

export async function saveModelRegistry(models, { file = modelRegistryFile() }: any = {}) {
  const payload = { models: models.map(entry => withAciModelFields(entry, normalizeModelEntry(entry.name, entry))) }
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await rename(temp, file)
  return { file, models: payload.models }
}

// 把当前生效配置登记进 models.json：同一 provider / 端点 / 模型的条目原位更新，
// 名称保持不变；没有这条时按模型 ID 自动取名补一条。
// 返回 added=false 表示原本就登记过，这次只是把密钥、长度、思考档位同步进去。
export async function registerConfigModel(config, { file = modelRegistryFile(), name, create = true }: any = {}) {
  const loaded = await loadModelRegistry({ file })
  const existing = findActiveEntry(loaded.models, config)
  // 只改上下文长度、思考档位这类参数时不要把默认模型凭空登记成一条；
  // 但已经在目录里的模型要同步这些字段，切走再切回来才还是同一套配置。
  if (!existing && !create) return null
  const taken = loaded.models.filter(item => item.name !== existing?.name).map(item => item.name)
  const entry = configEntry(config, { name: existing?.name ?? name, taken })
  const saved = await upsertModelEntry(entry, { file })
  return { file: saved.file, models: saved.models, entry, added: !existing }
}

// 已经登记就原样返回，没登记才写盘：给 /models 与 Web 宿主做「切换前补登」用，
// 避免每次列表都重写一份 models.json。
export async function ensureConfigModelRegistered(config, { file = modelRegistryFile(), name }: any = {}) {
  const loaded = await loadModelRegistry({ file })
  const existing = findActiveEntry(loaded.models, config)
  if (existing) return { file: loaded.file, models: loaded.models, entry: existing, added: false }
  return registerConfigModel(config, { file, name })
}

// 同名即覆盖：面板的「编辑」走的就是这条路，不需要额外的 PATCH。
export async function upsertModelEntry(entry, { file = modelRegistryFile() }: any = {}) {
  const loaded = await loadModelRegistry({ file })
  const next = loaded.models.filter(item => item.name !== entry.name)
  next.push(entry)
  // 名称排序让左页每次打开的顺序都一样，不受保存先后影响。
  next.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
  const saved = await saveModelRegistry(next, { file })
  return { file, models: saved.models, saved: entry }
}

export async function removeModelEntry(name, { file = modelRegistryFile() }: any = {}) {
  const loaded = await loadModelRegistry({ file })
  const kept = loaded.models.filter(entry => entry.name !== name)
  if (kept.length === loaded.models.length) throw new Error(`没有名为「${name}」的模型`)
  const saved = await saveModelRegistry(kept, { file })
  return { file, removed: name, models: saved.models }
}

// 按登记名（精确、再大小写不敏感）、provider/model 或唯一的模型 ID 找条目。
// 子任务/画像/cron/顾问共用这一份解析，避免各处内联出不同规则。
export function findModelEntry(models = [], wanted) {
  const needle = String(wanted ?? '').trim()
  if (!needle) return null
  const list = Array.isArray(models) ? models : []
  const exact = list.find(entry => entry?.name === needle)
  if (exact) return exact
  const lower = needle.toLowerCase()
  const byName = list.find(entry => String(entry?.name ?? '').toLowerCase() === lower)
  if (byName) return byName
  const slash = needle.indexOf('/')
  if (slash > 0) {
    const provider = needle.slice(0, slash).toLowerCase()
    const model = needle.slice(slash + 1)
    const byProvider = list.filter(
      entry => String(entry?.provider ?? '').toLowerCase() === provider && entry?.model === model,
    )
    if (byProvider.length) return byProvider[0]
  }
  const byModel = list.filter(entry => entry?.model === needle)
  return byModel.length === 1 ? byModel[0] : null
}

export async function resolveModelEntry(wanted, { file = modelRegistryFile() }: any = {}) {
  const loaded = await loadModelRegistry({ file })
  const entry = findModelEntry(loaded.models, wanted)
  if (!entry) {
    throw new Error(`模型 "${wanted}" 不在模型登记表里：先运行 geini models 登记，或检查 ${loaded.file}`)
  }
  return entry
}

// 把模型条目叠加到现有配置上，返回新对象：并发子任务各自换 client，绝不修改宿主共享的 config。
export function applyModelEntry(baseConfig: any = {}, entry) {
  const pricing = entry?.pricing
    ? { ...(baseConfig.pricing ?? {}), [entry.model]: entry.pricing }
    : baseConfig.pricing
  const preset = entry?.localWindowPreset ? localWindowPresetPatch(entry.localWindowPreset) : {}
  const maxContextTokens = entry.maxContextTokens ?? preset.maxContextTokens ?? baseConfig.maxContextTokens
  const localDefault = isLocalBaseUrl(entry.baseUrl) ? defaultOutputTokens(maxContextTokens) : 0
  return {
    ...baseConfig,
    ...entryConfigPatch(entry),
    maxTokens: entry.maxTokens ?? preset.maxTokens ?? (localDefault || baseConfig.maxTokens),
    maxContextTokens,
    compactThresholdRatio: entry.compactThresholdRatio ?? preset.compactThresholdRatio ?? baseConfig.compactThresholdRatio,
    postTurnCompactRatio: entry.postTurnCompactRatio ?? preset.postTurnCompactRatio ?? baseConfig.postTurnCompactRatio,
    promptProfile: entry.promptProfile ?? preset.promptProfile ?? baseConfig.promptProfile,
    toolProfile: entry.toolProfile ?? preset.toolProfile ?? baseConfig.toolProfile,
    pricing,
    // mock 是整机离线模式：测试与离线演示不能因为指定了登记模型就访问网络。
    mock: baseConfig.mock === true,
  }
}
