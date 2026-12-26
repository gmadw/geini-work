import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { CONFIG_DIR, projectStateDir } from './config.ts'
import { writeFileAtomic } from './fs-atomic.ts'
import { MAX_SUB_DIRS } from '../core/workspace-roots.ts'

const STATE_FILE = 'workspace-state.json'
const WORKSPACE_FILE = 'workspace.json'
const SAFE_ID = /^[A-Za-z0-9._-]+$/

export function assertSessionId(id) {
  if (!SAFE_ID.test(String(id)) || id === '.' || id === '..') {
    throw new Error(`会话 id 无效：${id}（只允许字母、数字、. _ -）`)
  }
}

function stateFile(projectDir) {
  return path.join(projectDir, STATE_FILE)
}

function emptyState() {
  return { version: 1, pinned: false, archived: false, sessions: {} }
}

function normalize(raw) {
  const state: any = emptyState()
  if (!raw || typeof raw !== 'object') return state
  state.pinned = raw.pinned === true
  state.archived = raw.archived === true
  // 工作区最近使用的模型只存登记表里的名字，密钥与端点仍留在 models.json。
  // 没有这条时保持字段缺省，避免每次写 state 都塞一个空字符串。
  if (typeof raw.model === 'string' && raw.model.trim()) state.model = raw.model.trim()
  if (Array.isArray(raw.subDirs)) {
    const dirs = [...new Set(raw.subDirs.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()))]
    if (dirs.length) state.subDirs = dirs.slice(0, MAX_SUB_DIRS)
  }
  if (raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)) {
    for (const [id, value] of Object.entries(raw.sessions as Record<string, any>)) {
      if (!SAFE_ID.test(id) || !value || typeof value !== 'object') continue
      const entry: any = {}
      if (typeof value.title === 'string') entry.title = value.title
      if (value.archived === true) entry.archived = true
      if (typeof value.archivedAt === 'string') entry.archivedAt = value.archivedAt
      if (typeof value.renamedAt === 'string') entry.renamedAt = value.renamedAt
      state.sessions[id] = entry
    }
  }
  return state
}

export async function readState(projectDir) {
  let raw
  try {
    raw = JSON.parse(await readFile(stateFile(projectDir), 'utf8'))
  } catch {
    return { ...emptyState(), exists: false }
  }
  return { ...normalize(raw), exists: true }
}

export async function writeState(projectDir, value) {
  await mkdir(projectDir, { recursive: true })
  const state = normalize(value)
  const temp = path.join(projectDir, `.${STATE_FILE}.${process.pid}.tmp`)
  await writeFile(temp, JSON.stringify(state, null, 2) + '\n', 'utf8')
  await rename(temp, stateFile(projectDir))
}

export async function updateState(projectDir, change) {
  const current = await readState(projectDir)
  const next = await change({ ...current, exists: undefined })
  await writeState(projectDir, next ?? current)
  return readState(projectDir)
}

// 宽松解码手写 JSON 字符串里的 Windows 路径：只认真正的转义（\\、\"、\/、\uXXXX），
// 单反斜杠（\t、\n、\a…）按路径字符保留，避免 G:\tmp 被标准 JSON.parse 吃成制表符。
function decodeLooseJsonPath(raw) {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = raw[i + 1]
    if (next === undefined) {
      out += ch
      continue
    }
    if (next === '\\' || next === '"' || next === '/') {
      out += next
      i += 1
      continue
    }
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) {
      out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16))
      i += 5
      continue
    }
    out += ch
  }
  return out
}

function workspaceFieldFromText(text) {
  const marker = /"workspace"\s*:\s*"/.exec(text)
  if (!marker) return null
  // 引号后面紧跟字段分隔符（或文件结束）才算路径收尾；手写的未转义引号继续算作内容。
  const closes = rest => /^\s*(?:[,}]|$)/.test(rest)
  let raw = ''
  for (let i = marker.index + marker[0].length; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\') {
      const next = text[i + 1]
      // `"G:\"`：末尾反斜杠与收尾引号相邻，原文里路径就是反斜杠结尾。
      if (next === '"' && closes(text.slice(i + 2))) return decodeLooseJsonPath(`${raw}\\`)
      raw += ch + (next ?? '')
      i += 1
      continue
    }
    if (ch === '"') {
      if (closes(text.slice(i + 1))) return decodeLooseJsonPath(raw)
      raw += ch
      continue
    }
    raw += ch
  }
  return null
}

async function healWorkspaceFile(projectDir, workspace, text) {
  const updatedAt = /"updatedAt"\s*:\s*"([^"]*)"/.exec(text)?.[1] || new Date().toISOString()
  try {
    await writeFileAtomic(path.join(projectDir, WORKSPACE_FILE), JSON.stringify({ workspace, updatedAt }) + '\n')
  } catch {
    // 只读或没有权限时不挡读取：本次返回已修正的路径，文件留给下次可写时再修。
  }
}

export async function readWorkspace(projectDir) {
  let text
  try {
    text = await readFile(path.join(projectDir, WORKSPACE_FILE), 'utf8')
  } catch {
    return null
  }
  let workspace = null
  let broken = false
  try {
    const raw = JSON.parse(text)
    workspace = typeof raw?.workspace === 'string' && raw.workspace.trim() ? raw.workspace : null
    // 手写/外部工具写出的 `"workspace": "G:\tmp"` 会让 JSON.parse 把 \t 变成控制字符：
    // 路径里出现控制字符说明盘上是单反斜杠写法，改为从原文恢复真实路径。
    if (workspace && /[\x00-\x1f]/.test(workspace)) {
      workspace = null
      broken = true
    }
  } catch {
    broken = true
  }
  if (broken) {
    workspace = workspaceFieldFromText(text)
    if (workspace && /[\x00-\x1f]/.test(workspace)) workspace = null
  }
  if (!workspace) return null
  if (broken) await healWorkspaceFile(projectDir, workspace, text)
  return workspace
}

export function isProjectDir(projectDir) {
  const root = path.resolve(CONFIG_DIR, 'projects')
  const target = path.resolve(projectDir)
  return target !== root && path.dirname(target) === root
}

export async function listProjectDirs() {
  const root = path.join(CONFIG_DIR, 'projects')
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  return entries.filter(entry => entry.isDirectory()).map(entry => path.join(root, entry.name))
}

export async function listSessionIds(projectDir) {
  let names
  try {
    names = await readdir(path.join(projectDir, 'sessions'))
  } catch {
    return []
  }
  return names.filter(name => name.endsWith('.jsonl')).map(name => name.slice(0, -'.jsonl'.length))
}

export async function setSessionMeta(projectDir, id, patch) {
  assertSessionId(id)
  return updateState(projectDir, state => {
    const current = state.sessions[id] ?? {}
    const next = { ...current, ...patch }
    for (const key of Object.keys(next)) {
      if (next[key] === undefined || next[key] === null || next[key] === '') delete next[key]
    }
    if (Object.keys(next).length) state.sessions[id] = next
    else delete state.sessions[id]
    return state
  })
}

export async function removeSessionMeta(projectDir, id) {
  assertSessionId(id)
  return updateState(projectDir, state => {
    delete state.sessions[id]
    return state
  })
}

export async function setWorkspaceMeta(projectDir, patch) {
  return updateState(projectDir, state => ({ ...state, ...patch }))
}

export async function deleteSessionFile(projectDir, id) {
  assertSessionId(id)
  if (!isProjectDir(projectDir)) throw new Error('会话目录不在工作区存储区内')
  await unlink(path.join(projectDir, 'sessions', `${id}.jsonl`))
}

export async function deleteProject(projectDir) {
  if (!isProjectDir(projectDir)) throw new Error('工作区目录不在存储区内，拒绝删除')
  await rm(projectDir, { recursive: true, force: true })
}

function defaultState(state) {
  return !state.pinned && !state.archived && !state.model && !(state.subDirs?.length) && Object.keys(state.sessions).length === 0
}

// 删掉最后一个会话后，工作区目录里通常只剩 workspace.json 与空 sessions 目录。
// 这类纯记录壳没有保留价值，随会话一起清掉；但记忆、置顶/归档状态、模型选择和产物必须留着。
export async function pruneProjectIfEmpty(projectDir) {
  if (!isProjectDir(projectDir)) return false
  if ((await listSessionIds(projectDir)).length > 0) return false
  const state = await readState(projectDir)
  if (!defaultState(state)) return false

  const removable = new Set([WORKSPACE_FILE, STATE_FILE, 'sessions'])
  let entries
  try {
    entries = await readdir(projectDir, { withFileTypes: true })
  } catch {
    return false
  }
  // 有 memory.md / memory.cold.md / 备份或任何不认识的产物时不清：宁可留目录，也不误删。
  if (entries.some(entry => !removable.has(entry.name))) return false
  await rm(projectDir, { recursive: true, force: true })
  return true
}
