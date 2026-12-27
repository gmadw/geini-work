// 跨工作区只读扫描：发现已注册、历史会话与运行板涉及的工作区，汇总正在执行与近期提交的任务/会话。
// 只读约束：绝不调用 loadRunRecords（它会把外部会话仍在跑的运行标成 interrupted 并写回磁盘）。

import { stat } from 'node:fs/promises'
import path from 'node:path'
import { normalizeName, resolveProject } from '../core/assistant/registry.ts'
import {
  assessRunEntry,
  mergeDiscoveredProjects,
  normalizeWorkspacePath,
  sameWorkspacePath,
} from '../core/assistant/supervision.ts'
import { liveRunBoardSnapshots } from './assistant-run-hub.ts'
import { listProjectDirs, readWorkspace } from './workspace-state.ts'
import { readSessionSupervisionSummary, readStoredRunsReadOnly, listRecentSessionFiles, DEFAULT_STALE_MS } from './supervision-store-read.ts'

export { readSessionSupervisionSummary, readStoredRunsReadOnly, DEFAULT_STALE_MS }

const DEFAULT_RECENT_WINDOW_MS = 30 * 60 * 1000

function safeName(name, fallback) {
  return normalizeName(name, fallback) || 'workspace'
}

async function isDirectory(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

// 发现候选工作区：路由表已注册项目 + geini 历史工作区记录 + 本进程运行板涉及的目录。
export async function discoverWorkspaceCandidates(state, { extraPaths = [], maxWorkspaces = 40 } = {}) {
  const candidates = new Map()
  const add = (rawPath, { name = '', registered = false, priority = 1 } = {}) => {
    const resolved = rawPath ? path.resolve(String(rawPath)) : ''
    if (!resolved) return
    const key = normalizeWorkspacePath(resolved).toLowerCase()
    const current = candidates.get(key)
    if (current) {
      current.registered = current.registered || registered
      current.priority = Math.max(current.priority, priority)
      if (!current.name && name) current.name = safeName(name, '')
      return
    }
    candidates.set(key, { path: resolved, name: safeName(name, ''), registered, priority })
  }

  for (const project of state.registry?.projects ?? []) {
    add(project.path, { name: project.name, registered: true, priority: 3 })
  }
  for (const extra of extraPaths) add(extra, { registered: false, priority: 4 })

  try {
    for (const projectDir of await listProjectDirs()) {
      const ws = await readWorkspace(projectDir).catch(() => null)
      if (ws) add(ws, { priority: 2 })
    }
  } catch {
    // 全局存储目录不可读时仍能扫描注册表与内存看板。
  }

  for (const board of liveRunBoardSnapshots()) {
    add(board.cwd, { priority: board.runs.some(run => run.status === 'running' || run.status === 'queued') ? 4 : 1 })
    for (const run of board.runs) {
      for (const entry of run.tasks ?? []) if (entry.projectPath) add(entry.projectPath, { name: entry.project, priority: 4 })
    }
  }

  return [...candidates.values()].sort((left, right) => right.priority - left.priority).slice(0, maxWorkspaces)
}

export function matchWorkspaceItem(state, candidates, wanted) {
  const needle = String(wanted ?? '').trim()
  if (!needle) return null
  const byRegistry = resolveProject(state.registry, needle)
  if (byRegistry) {
    return candidates.find(item => sameWorkspacePath(item.path, byRegistry.path))
      ?? { path: byRegistry.path, name: byRegistry.name, registered: true }
  }
  const lower = needle.toLowerCase()
  return candidates.find(item => item.name.toLowerCase() === lower)
    ?? candidates.find(item => sameWorkspacePath(item.path, path.resolve(needle)))
    ?? null
}

export async function scanSupervision(state, options: any = {}) {
  const now = options.now ?? Date.now()
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const recentWindowMs = options.recentWindowMs ?? DEFAULT_RECENT_WINDOW_MS
  const perWorkspaceRuns = options.perWorkspaceRuns ?? 8
  const perWorkspaceSessions = options.perWorkspaceSessions ?? 6
  const includeAll = options.includeAll === true
  const specificWorkspace = String(options.workspace ?? '').trim()
  const cache = new Map()

  const extraPaths = specificWorkspace && path.isAbsolute(specificWorkspace) ? [specificWorkspace] : []
  let candidates = await discoverWorkspaceCandidates(state, { extraPaths })

  if (specificWorkspace) {
    const matched = matchWorkspaceItem(state, candidates, specificWorkspace)
    if (matched) candidates = [matched]
    else {
      const asPath = path.resolve(specificWorkspace)
      if (await isDirectory(asPath)) candidates = [{ path: asPath, name: safeName(path.basename(asPath), 'workspace'), registered: false }]
      else throw new Error(`找不到工作区「${specificWorkspace}」：既不是路由表项目，也不是已发现的工作区名称或存在的目录路径`)
    }
  } else {
    const checked = await Promise.all(candidates.map(async item => (await isDirectory(item.path) ? item : null)))
    candidates = checked.filter(Boolean)
  }

  const boards = liveRunBoardSnapshots()
  const workspaces = []
  const discoveredForRegistry = []

  for (const candidate of candidates) {
    if (workspaces.length >= (options.maxWorkspaces ?? 40)) break
    const wsPath = candidate.path
    const items = []

    // 1. 运行任务：本进程实时看板（含其它会话看板与 cwd 在本工作区的看板）+ 磁盘只读记录。
    const liveBoardHere = boards.filter(board => sameWorkspacePath(board.cwd, wsPath))
    const runsById = new Map()
    for (const board of liveBoardHere) for (const run of board.runs ?? []) runsById.set(run.id, { run, live: true })
    for (const run of await readStoredRunsReadOnly(wsPath, { limit: perWorkspaceRuns * 2 })) {
      if (!runsById.has(run.id)) runsById.set(run.id, { run, live: false })
    }
    for (const board of boards) {
      for (const run of board.runs ?? []) {
        if (!run.tasks?.some(entry => sameWorkspacePath(entry.projectPath, wsPath))) continue
        if (!runsById.has(run.id)) runsById.set(run.id, { run, live: true, externalBoardCwd: board.cwd })
      }
    }

    const sortedRuns = [...runsById.values()].sort((left, right) => (right.run.updatedAt || 0) - (left.run.updatedAt || 0))
    for (const { run, live, externalBoardCwd } of sortedRuns) {
      for (const entry of run.tasks ?? []) {
        const belongsHere = entry.projectPath ? sameWorkspacePath(entry.projectPath, wsPath) : liveBoardHere.length > 0
        if (!belongsHere) continue
        const rawActive = entry.status === 'queued' || entry.status === 'running'
        const updatedAt = entry.updatedAt || run.updatedAt || 0
        const active = rawActive && (live && !externalBoardCwd ? true : now - updatedAt < staleMs)
        const effectiveStatus = rawActive && !active ? 'interrupted' : entry.status
        const quality = assessRunEntry({ ...entry, status: effectiveStatus, ok: effectiveStatus === entry.status ? entry.ok : false })
        const recentEnough = now - (entry.finishedAt || updatedAt) <= recentWindowMs
        const interesting = active || (rawActive && !active) || (includeAll || specificWorkspace ? true : recentEnough)
        if (!interesting) continue
        items.push({
          kind: 'run', workspace: candidate.name, workspacePath: wsPath,
          runId: run.id, runStatus: run.status, taskId: entry.id, sessionId: run.sessionId || '',
          storageCwd: externalBoardCwd || wsPath,
          ownBoard: Boolean(state.runs?.findRun?.(run.id)),
          liveBoard: Boolean(live && !externalBoardCwd),
          title: entry.spec?.goal?.slice(0, 80) || run.title,
          status: entry.status, effectiveStatus, endReason: entry.endReason || '',
          verification: entry.verification ?? null, openTodos: entry.openTodos ?? [],
          lastProgress: entry.lastProgress || entry.summary || entry.error || '',
          active, updatedAt, quality,
        })
      }
    }

    // 2. 普通会话：开放 turn（正在执行）或近期结束（尤其质量不达标/存疑）的会话。
    const sessionFiles = await listRecentSessionFiles(wsPath, {
      limit: perWorkspaceSessions, now, specificIds: options.sessionId ? [options.sessionId] : [],
    })
    for (const item of sessionFiles) {
      if (state.agent?.session?.id && item.id === state.agent.session.id) continue
      const record = await readSessionSupervisionSummary(wsPath, item.id, { now, staleMs, cache })
      if (!record) continue
      const summary = record.summary
      const recentEnough = summary.endedAt > 0 && now - summary.endedAt <= recentWindowMs
      const include = options.sessionId
        ? item.id === options.sessionId
        : summary.active || summary.stale || (includeAll || specificWorkspace ? true : recentEnough)
      if (!include) continue
      items.push({
        kind: 'session', workspace: candidate.name, workspacePath: wsPath, sessionId: item.id,
        title: summary.prompt || summary.goal || '(无提示词摘要)',
        status: summary.state === 'stale' ? '疑似失联/长命令执行中' : summary.status || (summary.active ? 'running' : 'idle'),
        endReason: summary.endReason, verification: summary.verification, openTodos: summary.openTodos,
        lastProgress: summary.prompt, active: summary.active, stale: summary.stale,
        updatedAt: summary.lastEventMs || item.mtimeMs, quality: summary.assessment,
      })
    }

    items.sort((left, right) => Number(right.active) - Number(left.active) || right.updatedAt - left.updatedAt)
    const limit = specificWorkspace || includeAll ? (options.itemLimit ?? 30) : 12
    if (items.length || candidate.registered) {
      workspaces.push({ name: candidate.name, path: wsPath, registered: candidate.registered, items: items.slice(0, limit) })
      discoveredForRegistry.push({ path: wsPath, name: candidate.name })
    }
  }

  workspaces.sort((left, right) => right.items.filter(item => item.active).length - left.items.filter(item => item.active).length)

  // 把自动发现且目录存在的工作区并入内存路由表（不落盘），Route/Supervise 就能直接按名字或路径引用。
  if (!options.noRegister) {
    const merged = mergeDiscoveredProjects(state.registry.projects, discoveredForRegistry)
    if (merged.added.length) state.registry.projects = merged.projects
  }

  const filtered = options.sessionId
    ? workspaces.filter(ws => ws.items.some(item => item.sessionId === options.sessionId)).map(ws => ({
        ...ws,
        items: ws.items.filter(item => item.sessionId === options.sessionId),
      }))
    : workspaces
  return { generatedAt: now, workspaces: filtered, ownBoardCwd: state.runs?.cwd || state.agent?.cwd || '' }
}
