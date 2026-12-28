// 「未指定项目」会话的公共锚点：助理可以在不绑定任何工作区的情况下工作，
// 但会话文件、看板与附件仍需要一个固定的落盘目录，这里统一放到配置目录下，
// 避免把用户自己的目录误当成一个真实工作区。

import path from 'node:path'
import { mkdir } from 'node:fs/promises'
import { CONFIG_DIR } from './config.ts'
import { loadWorkspaceSubDirs } from './workspace-roots.ts'

export const UNASSIGNED_LABEL = '未指定项目'

export function unassignedWorkspaceDir() {
  return path.join(CONFIG_DIR, 'unassigned-workspace')
}

// 未指定项目会话的交付目录：Router 与 Worker 只能把生成的文件写到这里，
// 附件仍留在 .geini/uploads，读写边界由 workspaceBoundary 强制。
export function unassignedOutputsDir() {
  return path.join(unassignedWorkspaceDir(), 'outputs')
}

export function isUnassignedWorkspace(dir) {
  if (!dir) return false
  const resolved = path.resolve(String(dir))
  const anchor = path.resolve(unassignedWorkspaceDir())
  return process.platform === 'win32'
    ? resolved.toLowerCase() === anchor.toLowerCase()
    : resolved === anchor
}

export async function ensureUnassignedOutputsDir() {
  const dir = unassignedOutputsDir()
  await mkdir(dir, { recursive: true })
  return dir
}

export async function ensureUnassignedWorkspaceDir() {
  const dir = unassignedWorkspaceDir()
  await mkdir(dir, { recursive: true })
  await ensureUnassignedOutputsDir()
  return dir
}

// Web 态切换工作区时同步维护 unassigned 标记与子目录；不重置会话本身，调用方决定是否新建 Session。
export async function prepareWorkspaceState(state, target, { subDirs }: any = {}) {
  const unassigned = isUnassignedWorkspace(target)
  const cwd = unassigned ? await ensureUnassignedWorkspaceDir() : target
  state.cwd = cwd
  state.unassigned = unassigned
  // 未指定项目时只允许助理模式：普通 Agent 需要一个真实工作区来执行工具。
  if (unassigned) state.assistant = true
  state.subDirs = subDirs ?? (unassigned ? [] : await loadWorkspaceSubDirs(cwd))
  return { cwd, unassigned }
}

export function publicCwd(state) {
  return state.unassigned === true ? null : state.cwd
}