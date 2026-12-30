import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { geiniPath } from './config.ts'
import { copyFolder } from './folder-import.ts'
import { parsePluginManifest } from './plugins.ts'
import { commitDirectorySwap, recoverDirectorySwaps } from './directory-swap.ts'
import {
  derivePluginName,
  exists,
  findPluginRoot,
  isPluginName,
  materializePluginSource,
} from './plugin-source.ts'

const MANIFEST_FILE = 'plugin.json'
const META_FILE = '.geini-plugin.json'

export function pluginsRoot() {
  return geiniPath('plugins')
}

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// 链接只解除链接本身：对 junction 递归删除有可能顺着删到用户指向的开发目录。
async function removeEntry(target) {
  const info = await lstat(target).catch(() => null)
  if (!info) return
  if (info.isSymbolicLink()) await unlink(target)
  else await rm(target, { recursive: true, force: true })
}

async function readManifest(dir) {
  const file = path.join(dir, MANIFEST_FILE)
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`缺少 plugin.json：${dir}`)
    throw error
  }
  try {
    return parsePluginManifest(text)
  } catch (error) {
    throw new Error(`plugin.json 无效（${file}）：${error.message}`)
  }
}

async function readMeta(dir) {
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, META_FILE), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    // 缺失或损坏都当成"没有记录安装来源"，update 会给出重新安装的提示。
    return null
  }
}

async function readInstalledInfo(dir) {
  try {
    const manifest = await readManifest(dir)
    return { name: manifest.name || path.basename(dir), version: manifest.version || '0.0.0' }
  } catch {
    // 坏插件也要能被 update/remove 修掉，元信息缺失不算致命错误。
    return null
  }
}

async function writeMeta(dir, meta) {
  await writeFile(path.join(dir, META_FILE), JSON.stringify(meta, null, 2) + '\n')
}

async function withStage(root, fn) {
  await mkdir(root, { recursive: true })
  const stage = path.join(root, `.stage-${process.pid}-${Date.now().toString(36)}`)
  await mkdir(stage, { recursive: true })
  try {
    return await fn(stage)
  } finally {
    // 清理失败不能盖住安装本身的错误或成功结果。
    await rm(stage, { recursive: true, force: true }).catch(() => {})
  }
}

// 把来源落到 stage/plugin：先取原始目录（拷贝/解压/clone），再定位插件根、校验 manifest。
async function stagePlugin(source, stage, { cwd, root, fetchImpl }) {
  const materialized = await materializePluginSource(source, stage, { cwd, fetchImpl })
  if (materialized.type === 'dir' && isInside(materialized.rawDir, root)) {
    throw new Error(
      `来源已经在插件目录里：${materialized.rawDir}\n请传外部目录，或对已安装插件用 geini plugin update <name>。`,
    )
  }
  const pluginRoot = await findPluginRoot(materialized.rawDir)
  const dest = path.join(stage, 'plugin')
  await copyFolder({ source: pluginRoot, dest })
  const manifest = await readManifest(dest)
  return {
    name: derivePluginName(manifest, path.basename(pluginRoot)),
    version: manifest.version || '0.0.0',
    description: manifest.description || '',
    manifest,
    pluginRoot: dest,
    source: materialized.recordedSource,
    type: materialized.type,
  }
}

async function swapInto(stagedDir, target, { overwrite = true, lockOptions, renameImpl }: any = {}) {
  return commitDirectorySwap({
    incoming: stagedDir,
    dest: target,
    overwrite,
    overwriteError: new Error(`目标插件目录已存在：${target}\n如需覆盖请加 --force（或用 geini plugin update）。`),
    ...(renameImpl ? { renameImpl } : {}),
  }, { lockOptions })
}

function buildPlan(staged, target, previous) {
  return {
    action: previous ? 'updated' : 'installed',
    name: staged.name,
    version: staged.version,
    description: staged.description,
    manifest: staged.manifest,
    dir: target,
    source: staged.source,
    type: staged.type,
    previousVersion: previous?.version ?? '',
  }
}

export async function installPlugin(source, {
  cwd = process.cwd(),
  root = pluginsRoot(),
  force = false,
  fetchImpl = fetch,
  onPlan,
  approve,
  dryRun = false,
  renameImpl,
  lockOptions,
}: any = {}) {
  return withStage(root, async stage => {
    const staged = await stagePlugin(source, stage, { cwd, root, fetchImpl })
    const target = path.join(root, staged.name)
    const existed = await exists(target)
    if (existed && !force) {
      throw new Error(
        `插件 ${staged.name} 已安装（${target}）。\n升级用 geini plugin update ${staged.name}，覆盖安装加 --force。`,
      )
    }
    const previous = existed ? await readInstalledInfo(target) : null
    const plan = buildPlan(staged, target, previous)
    await onPlan?.(plan)
    if (dryRun) return { ...plan, action: 'dry-run' }
    if (approve && !(await approve(plan))) throw new Error(`已取消安装 ${plan.name}。`)
    await writeMeta(staged.pluginRoot, {
      source: staged.source,
      type: staged.type,
      installedAt: new Date().toISOString(),
      version: staged.version,
    })
    await recoverDirectorySwaps(root).catch(() => {
      // 其它插件的残留备份清理失败不阻断当前安装；本目标在 swap 锁内还会再做一次定向恢复。
    })
    await swapInto(staged.pluginRoot, target, { overwrite: force, renameImpl, lockOptions })
    return plan
  })
}

export async function updatePlugin(name, {
  cwd = process.cwd(),
  root = pluginsRoot(),
  fetchImpl = fetch,
  onPlan,
  approve,
  dryRun = false,
  renameImpl,
  lockOptions,
}: any = {}) {
  if (!isPluginName(name)) throw new Error(`插件名不合法：${name}`)
  const target = path.join(root, name)
  if (!(await exists(target))) throw new Error(`没有安装插件 ${name}（${target}）`)
  const meta = await readMeta(target)
  if (!meta?.source) {
    throw new Error(`插件 ${name} 没有记录安装来源，无法更新。\n请用 geini plugin install <来源> 重新安装。`)
  }
  return withStage(root, async stage => {
    const staged = await stagePlugin(meta.source, stage, { cwd, root, fetchImpl })
    if (staged.name !== name) {
      throw new Error(
        `来源里的插件名变成了 ${staged.name}（安装时是 ${name}），拒绝覆盖。\n`
          + `确认要改名的话，先 geini plugin remove ${name} 再重新安装。`,
      )
    }
    const previous = await readInstalledInfo(target)
    const plan = { ...buildPlan(staged, target, previous), name, source: meta.source, action: 'updated' }
    await onPlan?.(plan)
    if (dryRun) return { ...plan, action: 'dry-run' }
    if (approve && !(await approve(plan))) throw new Error(`已取消更新 ${name}。`)
    await writeMeta(staged.pluginRoot, {
      source: meta.source,
      type: staged.type,
      installedAt: new Date().toISOString(),
      version: staged.version,
    })
    await swapInto(staged.pluginRoot, target, { overwrite: true, renameImpl, lockOptions })
    return plan
  })
}

export async function updateAllPlugins({ cwd = process.cwd(), root = pluginsRoot(), fetchImpl = fetch, onResult, approve, dryRun = false }: any = {}) {
  const updated = []
  const failed = []
  const skipped = []
  for (const item of await listPlugins({ root })) {
    if (!item.valid) {
      failed.push({ name: item.id, error: item.error })
      onResult?.({ name: item.id, error: item.error })
      continue
    }
    if (!item.source) {
      skipped.push({ name: item.id })
      onResult?.({ name: item.id, skipped: true })
      continue
    }
    try {
      const result = await updatePlugin(item.id, { cwd, root, fetchImpl, approve, dryRun })
      updated.push(result)
      onResult?.(result)
    } catch (error) {
      if (String(error?.message ?? '').startsWith('已取消')) throw error
      failed.push({ name: item.id, error: error.message })
      onResult?.({ name: item.id, error: error.message })
    }
  }
  return { updated, failed, skipped }
}

export async function removePlugin(name, { root = pluginsRoot() }: any = {}) {
  if (!isPluginName(name)) throw new Error(`插件名不合法：${name}（只能是单层插件目录名）`)
  const target = path.join(root, name)
  if (!(await exists(target))) throw new Error(`没有安装插件 ${name}（${target}）`)
  await removeEntry(target)
  return { name, dir: target }
}

export async function listPlugins({ root = pluginsRoot() }: any = {}) {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const items = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !(entry.isDirectory() || entry.isSymbolicLink())) continue
    const dir = path.join(root, entry.name)
    const item: any = {
      id: entry.name,
      name: entry.name,
      version: '',
      description: '',
      source: '',
      type: '',
      installedAt: '',
      dir,
      valid: true,
      error: '',
    }
    if (entry.isSymbolicLink()) {
      item.link = true
      item.target = await realpath(dir).catch(() => '')
      if (!item.target) {
        item.valid = false
        item.error = `软链接目标不可用：${dir}`
        items.push(item)
        continue
      }
      if (!(await stat(dir).catch(() => null))?.isDirectory()) {
        item.valid = false
        item.error = `软链接指向的不是目录：${item.target}`
        items.push(item)
        continue
      }
    }
    try {
      const manifest = await readManifest(dir)
      item.name = manifest.name || entry.name
      item.version = manifest.version || '0.0.0'
      item.description = manifest.description || ''
      if (item.name !== entry.name) {
        item.warning = `plugin.json 的 name（${item.name}）与目录名（${entry.name}）不一致`
      }
    } catch (error) {
      item.valid = false
      item.error = error.message
    }
    const meta = await readMeta(dir)
    if (meta) {
      item.source = typeof meta.source === 'string' ? meta.source : ''
      item.type = typeof meta.type === 'string' ? meta.type : ''
      item.installedAt = typeof meta.installedAt === 'string' ? meta.installedAt : ''
    }
    items.push(item)
  }
  return items.sort((a, b) => a.id.localeCompare(b.id))
}
