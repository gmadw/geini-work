// 工作区 ↔ 模型记忆：每个工作区在 workspace-state.json 里只记一个
// models.json 登记名；切换回去时按名字取回端点、密钥、长度与思考档位。
// 密钥不复制到工作区状态里，删掉模型条目后这里会自然失效并回退到当前模型。
import { projectStateDir } from './config.ts'
import { readState, setWorkspaceMeta } from './workspace-state.ts'
import { ensureConfigModelRegistered, loadModelRegistry } from './model-registry.ts'
import { activationPatch } from './model-commands.ts'

export async function readWorkspaceModel(cwd) {
  if (!cwd) return ''
  const state: any = await readState(projectStateDir(cwd))
  return typeof state.model === 'string' ? state.model.trim() : ''
}

export async function setWorkspaceModel(cwd, name) {
  if (!cwd) return
  const value = String(name ?? '').trim()
  await setWorkspaceMeta(projectStateDir(cwd), { model: value || undefined })
}

// 离开工作区或在工作区里换了模型时调用：先把当前生效模型补登进目录，
// 再把登记名写进工作区状态。mock 会话不登记，避免把假模型写进真实目录。
export async function rememberWorkspaceModel(cwd, config, { file }: any = {}) {
  if (!cwd || config?.mock) return null
  if (!String(config?.model ?? '').trim()) return null
  const registered = await ensureConfigModelRegistered(config, { file })
  await setWorkspaceModel(cwd, registered.entry.name)
  return registered.entry
}

// 取目标工作区记住的模型；条目被删掉或名字对不上时返回 null，由调用方保留当前模型。
export async function workspaceModelFor(cwd, config, { file }: any = {}) {
  if (!cwd || config?.mock) return null
  const name = await readWorkspaceModel(cwd)
  if (!name) return null
  const loaded = await loadModelRegistry({ file })
  const entry = loaded.models.find(item => item.name === name)
  if (!entry) return null
  return { name, entry, patch: activationPatch(entry, config) }
}

// 启动时用：命中工作区记忆就返回一份合并后的配置，不改 config.json。
// 这样同一个全局默认下，A 工作区仍能自动回到它上次用的模型。
export async function configForWorkspace(config, cwd, options = {}) {
  const found = await workspaceModelFor(cwd, config, options)
  return found ? { ...config, ...found.patch } : config
}
