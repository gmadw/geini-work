// 主目录 + 子目录的 Node 适配层：路径规范化、落盘（workspace-state.json）、工具路径解析与子目录约定读取。
import { stat, readFile } from 'node:fs/promises'
import path from 'node:path'

import {
  MAX_SUB_DIRS,
  MAX_SUBDIR_INSTRUCTION_CHARS,
  buildWorkspacePromptBlocks,
} from '../core/workspace-roots.ts'
import { projectStateDir } from './config.ts'
import { HttpError } from './http-utils.ts'
import { readState, setWorkspaceMeta } from './workspace-state.ts'
import { expandHome } from './workdir.ts'
import { readTextFile } from './text-file.ts'
import { pathKey } from './path-identity.ts'

const SUBDIR_FILE = ['AGENTS.md', 'GEINI.md']

function localKey(target) {
  return pathKey(target)
}

export function sameLocalPath(a, b) {
  if (!a || !b) return false
  return localKey(a) === localKey(b)
}

export function canonicalSubDirs(primaryDir, list) {
  const base = path.resolve(String(primaryDir || '.'))
  const baseKey = localKey(base)
  const seen = new Set([baseKey])
  const out = []
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== 'string' || !item.trim()) continue
    const full = path.resolve(base, expandHome(item.trim()))
    const key = localKey(full)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(full)
    if (out.length >= MAX_SUB_DIRS) break
  }
  return out
}

export async function validateSubDirs(primaryDir, list, assertDir = null) {
  if (!Array.isArray(list)) throw new HttpError(400, 'subDirs must be an array of directory paths')
  if (list.length > 256) throw new HttpError(400, 'subDirs 列表过长，请一次传合理数量的子目录')
  const base = path.resolve(String(primaryDir || '.'))
  const baseKey = localKey(base)
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new HttpError(400, 'subDirs 里的每一项都必须是非空目录路径字符串')
    }
    const full = path.resolve(base, expandHome(item.trim()))
    const key = localKey(full)
    if (key === baseKey) throw new HttpError(400, `子目录不能与主目录相同：${full}`)
    if (seen.has(key)) continue
    if (out.length >= MAX_SUB_DIRS) {
      throw new HttpError(400, `子目录最多 ${MAX_SUB_DIRS} 个：请先移除不再需要的子目录`)
    }
    if (typeof assertDir === 'function') await assertDir(full)
    else {
      let info = null
      try {
        info = await stat(full)
      } catch {
        throw new HttpError(404, `目录不存在：${full}`)
      }
      if (!info.isDirectory()) throw new HttpError(400, `不是目录：${full}`)
    }
    seen.add(key)
    out.push(full)
  }
  return out
}

export async function loadWorkspaceSubDirs(cwd) {
  if (!cwd) return []
  try {
    const state = await readState(projectStateDir(cwd))
    return canonicalSubDirs(cwd, state.subDirs)
  } catch {
    // 状态文件损坏或不可读时按无子目录启动，不阻塞主目录使用。
    return []
  }
}

export async function saveWorkspaceSubDirs(cwd, subDirs) {
  const list = canonicalSubDirs(cwd, subDirs)
  await setWorkspaceMeta(projectStateDir(cwd), { subDirs: list.length ? list : undefined })
  return list
}

// 把目录范围同步给当前工作区正在跑的任务：内存列表与存活 Agent 的提示一起更新。
export async function syncRunningSubDirs(state, cwd, subDirs) {
  const tasks = state?.tasks?.values ? [...state.tasks.values()] : []
  for (const task of tasks) {
    if (!sameLocalPath(task.cwd, cwd)) continue
    task.subDirs = subDirs
    if (typeof task.agent?.setSubDirs === 'function') {
      await task.agent.setSubDirs(subDirs).catch(() => {
        // 单个运行中 Agent 的提示刷新失败不阻塞配置保存；下一轮重建 Agent 时会带上最新 subDirs。
      })
    }
  }
}

export async function applyWorkspaceSubDirs(state, cwd, { subDirs, persist = false, assertDir }: any = {}) {
  const next = subDirs === undefined
    ? await loadWorkspaceSubDirs(cwd)
    : await validateSubDirs(cwd, subDirs, assertDir)
  state.subDirs = next
  if (persist) await saveWorkspaceSubDirs(cwd, next)
  await syncRunningSubDirs(state, cwd, next)
  return next
}

async function existsTarget(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

export function resolveWorkspaceWritePath(cwd, input) {
  const base = path.resolve(String(cwd || '.'))
  const raw = String(input ?? '').trim()
  return path.resolve(base, expandHome(raw || '.'))
}

// 读/改路径顺序：显式绝对路径或 .. 直接解析；普通相对路径先看主目录（存在即用），
// 主目录没有时才在子目录里找——唯一命中自动定位，多处命中报错列出候选让模型询问，绝不猜。
export async function resolveWorkspaceReadPath(cwd, subDirs, input) {
  const base = path.resolve(String(cwd || '.'))
  const raw = String(input ?? '').trim() || '.'
  const expanded = expandHome(raw)
  const primaryFull = path.resolve(base, expanded)
  const explicit = path.isAbsolute(expanded)
    || raw === '..'
    || raw.startsWith(`..${path.sep}`)
    || raw.startsWith('../')
    || raw.startsWith('~')
  if (explicit) return primaryFull
  if (await existsTarget(primaryFull)) return primaryFull

  const dirs = canonicalSubDirs(base, subDirs)
  if (!dirs.length) return primaryFull
  const candidates = dirs.map(dir => path.resolve(dir, expanded))
  const hits = (await Promise.all(candidates.map(async item => ((await existsTarget(item)) ? item : null)))).filter(Boolean)
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) {
    throw new Error(
      `相对路径 "${raw}" 在多个子目录中都存在：\n- ${hits.join('\n- ')}\n` +
      '存在同名歧义，不要猜测：若上下文已明确属于哪个子目录请改用完整路径重试，否则先用 AskUserQuestion 询问用户。',
    )
  }
  return primaryFull
}

export function displayToolPath(cwd, file) {
  const base = path.resolve(String(cwd || '.'))
  const full = path.resolve(base, String(file))
  const rel = path.relative(base, full)
  const inside = rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
  return (inside ? rel : full).split(path.sep).join('/')
}

async function readFirstInstruction(dir) {
  for (const fileName of SUBDIR_FILE) {
    try {
      const text = (await readTextFile(path.join(dir, fileName), { allowUtf16: true })).trim()
      if (!text) continue
      return {
        dir,
        fileName,
        filePath: path.join(dir, fileName),
        content: text.slice(0, MAX_SUBDIR_INSTRUCTION_CHARS),
        truncated: text.length > MAX_SUBDIR_INSTRUCTION_CHARS,
      }
    } catch {
      // 子目录没有该约定文件或无权读取时继续看下一个候选文件名。
    }
  }
  return null
}

export async function workspaceRootBlocks(cwd, subDirs) {
  const list = canonicalSubDirs(cwd, subDirs)
  if (!list.length) return []
  const entries = await Promise.all(list.map(dir => readFirstInstruction(dir)))
  return buildWorkspacePromptBlocks(cwd, list, entries.filter(Boolean))
}

export async function applyAgentSubDirs(agent, next) {
  const clean = canonicalSubDirs(agent.cwd, next)
  agent.ctx.subDirs = clean
  agent.contextMessageBuilt = false
  await agent.buildSystem({ prompt: '' })
  // 会话进行中改子目录属于上下文变化：按既有 system_changed 口径落账，/why 能查到原因。
  if (agent.turn > 0 && typeof agent.recordInjection === 'function') {
    await agent.recordInjection('system_changed').catch(() => {
      // 账本旁路写入失败不影响子目录范围已经生效这一事实。
    })
  }
  return clean
}
