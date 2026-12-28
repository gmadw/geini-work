import path from 'node:path'
import { stat } from 'node:fs/promises'

import { CONFIG_DIR, projectStateDir } from './config.ts'
import { Session } from './session.ts'
import { removeSubagents } from './subagent-store.ts'
import { UNASSIGNED_LABEL, isUnassignedWorkspace } from './unassigned-workspace.ts'
import {
  assertSessionId,
  deleteProject,
  deleteSessionFile,
  isProjectDir,
  listProjectDirs,
  pruneProjectIfEmpty,
  readState,
  readWorkspace,
  removeSessionMeta,
  setSessionMeta,
  setWorkspaceMeta,
} from './workspace-state.ts'

const LIMIT = 40

function samePath(left, right) {
  if (!left || !right) return false
  const a = process.platform === 'win32' ? path.resolve(left).toLowerCase() : path.resolve(left)
  const b = process.platform === 'win32' ? path.resolve(right).toLowerCase() : path.resolve(right)
  return a === b
}

function workspaceName(workspace, projectDir) {
  const parts = String(workspace ?? '').split(/[\\/]+/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : path.basename(projectDir)
}

function summary(item, group) {
  return {
    id: item.id,
    title: item.title || '',
    messages: item.messages,
    updatedAt: item.updatedAt,
    cwd: group.path ?? null,
    projectId: group.id,
    workspaceName: group.name,
    unassigned: group.unassigned === true,
    archived: item.archived === true,
    workspaceArchived: group.archived,
  }
}

export async function historySnapshot({ cwd, limit = LIMIT }: any = {}) {
  const projects = await Promise.all(
    (await listProjectDirs()).map(async projectDir => {
      const [state, workspace] = await Promise.all([readState(projectDir), readWorkspace(projectDir)])
      const sessions = await Session.summariesInProject(projectDir, { limit, state, includeArchived: true })
      return { projectDir, state, workspace, sessions }
    }),
  )

  const active = []
  const archived = []
  const archivedSessions = []
  for (const item of projects) {
    if (item.sessions.length === 0 && !item.state.exists) continue
    const unassigned = isUnassignedWorkspace(item.workspace)
    const group = {
      id: path.basename(item.projectDir),
      path: unassigned ? null : item.workspace ?? null,
      name: unassigned ? UNASSIGNED_LABEL : workspaceName(item.workspace, item.projectDir),
      unassigned,
      pinned: item.state.pinned,
      archived: item.state.archived,
      current: samePath(item.workspace, cwd),
      updatedAt: item.sessions[0]?.updatedAt ?? null,
    }
    const open = item.sessions.filter(session => !session.archived)
    const closed = item.sessions.filter(session => session.archived)
    const entry = { ...group, sessions: open.map(session => summary(session, group)), archivedCount: closed.length }
    archivedSessions.push(...closed.map(session => summary(session, group)))
    if (group.archived) {
      archived.push({ ...entry, sessions: open.map(session => summary(session, group)) })
    } else {
      active.push(entry)
    }
  }

  const byTime = (a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime()
  active.sort((a, b) => Number(b.pinned) - Number(a.pinned) || byTime(a, b))
  archived.sort(byTime)
  archivedSessions.sort(byTime)
  return {
    workspaces: active,
    archivedWorkspaces: archived,
    archivedSessions,
    sessions: active.flatMap(group => group.sessions),
  }
}

export async function ensureWorkspaceActive(cwd) {
  const projectDir = projectStateDir(cwd)
  const state = await readState(projectDir)
  if (state.archived === true) await setWorkspaceMeta(projectDir, { archived: false })
}

export async function resolveProject({ id, path: rawPath }: any = {}, cwd) {
  if (id !== undefined) {
    const key = String(id)
    assertSessionId(key)
    const projectDir = path.join(CONFIG_DIR, 'projects', key)
    if (!isProjectDir(projectDir)) throw new Error('工作区标识无效')
    try {
      if (!(await stat(projectDir)).isDirectory()) throw new Error('工作区不存在')
    } catch (error) {
      if (error instanceof Error && error.message === '工作区不存在') throw error
      throw new Error('工作区不存在')
    }
    return projectDir
  }
  const input = String(rawPath ?? '').trim()
  if (!input) throw new Error('缺少工作区路径')
  const target = path.resolve(cwd, input)
  const projectDir = projectStateDir(target)
  const workspace = await readWorkspace(projectDir)
  if (!workspace || !samePath(workspace, target)) throw new Error(`找不到工作区 ${target} 的历史记录`)
  return projectDir
}

export async function sessionAction({ id, action, title }: any, { cwd }) {
  assertSessionId(String(id ?? ''))
  const found = await Session.findWorkspace(String(id), { currentCwd: cwd })
  if (!found) throw new Error(`找不到会话 ${id}`)
  const projectDir = found.projectDir
  const now = new Date().toISOString()
  if (action === 'rename') {
    const name = String(title ?? '').trim().slice(0, 120)
    if (!name) throw new Error('会话标题不能为空')
    await setSessionMeta(projectDir, id, { title: name, renamedAt: now })
  } else if (action === 'archive') {
    await setSessionMeta(projectDir, id, { archived: true, archivedAt: now })
  } else if (action === 'unarchive') {
    await setSessionMeta(projectDir, id, { archived: undefined, archivedAt: undefined })
  } else if (action === 'delete') {
    await deleteSessionFile(projectDir, id)
    // 子代理的续跑句柄跟着会话走：会话没了，它的落盘目录也不该留下来。
    await removeSubagents(path.join(projectDir, 'sessions', `${id}.jsonl`))
    await removeSessionMeta(projectDir, id)
    await pruneProjectIfEmpty(projectDir)
  } else {
    throw new Error(`未知的会话操作：${action}`)
  }
  return { id, projectDir, action, ...(await historySnapshot({ cwd })) }
}

export async function workspaceAction({ id, path: target, action, pinned }: any, { cwd }) {
  const projectDir = await resolveProject({ id, path: target }, cwd)
  const workspace = await readWorkspace(projectDir)
  const affectsCurrent = samePath(workspace, cwd)
  const now = new Date().toISOString()
  if (action === 'archive') {
    await setWorkspaceMeta(projectDir, { archived: true, archivedAt: now })
  } else if (action === 'unarchive') {
    await setWorkspaceMeta(projectDir, { archived: false, archivedAt: undefined })
  } else if (action === 'pin') {
    await setWorkspaceMeta(projectDir, { pinned: pinned === undefined ? true : pinned === true })
  } else if (action === 'delete') {
    await deleteProject(projectDir)
  } else if (action === 'new-task') {
    await setWorkspaceMeta(projectDir, { archived: false, archivedAt: undefined })
  } else {
    throw new Error(`未知的工作区操作：${action}`)
  }
  return {
    id: path.basename(projectDir),
    projectDir,
    action,
    affectsCurrent,
    path: workspace ?? null,
    target: action === 'new-task' || action === 'unarchive' ? workspace ?? cwd : null,
    ...(await historySnapshot({ cwd })),
  }
}
