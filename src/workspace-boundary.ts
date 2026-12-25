// Route Worker 的文件路径硬边界：workspaceRoot 可写，readRoots 额外只读，跨项目写默认拒绝。
// 校验发生在 Agent.runTool 调工具之前（不依赖提示词自觉）；Bash 不在此按参数路径判死，仍走权限模式与沙箱。

import { realpathSync } from 'node:fs'
import path from 'node:path'
import { isInside, resolveInside, resolveInsideAny } from './path-guard.ts'

const FILE_READ_TOOLS = new Set(['Read', 'ViewMedia'])
const FILE_WRITE_TOOLS = new Set(['Write', 'Edit'])
const DIR_READ_TOOLS = new Set(['Glob', 'Grep', 'ProjectProfile'])

function safeReal(target) {
  try {
    return realpathSync.native(target)
  } catch {
    return null
  }
}

// resolveInside 对尚不存在的新建文件退化为字面比较；向上找最近存在的祖先目录补做 realpath，
// 防止借 workspace 内的符号链接子目录把新文件写到 workspaceRoot 外。
async function assertWritableTarget(root, full) {
  await resolveInside(root, full)
  const realRoot = safeReal(root) ?? path.resolve(root)
  let cursor = full
  while (!safeReal(cursor) && path.dirname(cursor) !== cursor) cursor = path.dirname(cursor)
  const realAncestor = safeReal(cursor)
  if (realAncestor && !isInside(realRoot, realAncestor)) {
    throw new Error(`路径 "${full}" 所在目录经符号链接指向了工作区外`)
  }
}

export async function workspaceBoundaryError({ name, input = {}, cwd, boundary = null, toolReadOnly = false }: any = {}) {
  if (!boundary) return null
  const base = String(cwd ?? boundary.workspaceRoot ?? '').trim()
  const workspaceRoot = path.resolve(base, String(boundary.workspaceRoot ?? cwd ?? '.').trim() || '.')
  const readRoots = (Array.isArray(boundary.readRoots) ? boundary.readRoots : [])
    .map(item => String(item ?? '').trim())
    .filter(Boolean)
    .map(item => path.resolve(base, item))
  const allRoots = [workspaceRoot, ...readRoots]

  if (boundary.readOnly === true && toolReadOnly !== true) {
    return `[workspace_boundary] 只读侦察（scout）任务只允许 readOnly 工具，已拦截 ${name}；需要写文件请改用普通任务并限定在目标 project 内。`
  }

  if (FILE_WRITE_TOOLS.has(name)) {
    const raw = input?.file_path
    if (typeof raw !== 'string' || !raw.trim()) return null
    const full = path.resolve(base, raw)
    try {
      await assertWritableTarget(workspaceRoot, full)
      return null
    } catch (error) {
      const inRead = readRoots.length
        ? await resolveInsideAny(readRoots, full).then(() => true).catch(() => false)
        : false
      const hint = inRead
        ? '该路径位于 read_roots 只读引用范围内，跨项目写入默认拒绝'
        : error.message
      return `[workspace_boundary] 拒绝 ${name} ${full}：${hint}（可写根目录 workspaceRoot 是 ${workspaceRoot}）。要把改动落到其它项目，请另派 project 指向该项目的任务或用 worktree + RouteManage merge / apply_patch。`
    }
  }

  const candidate = FILE_READ_TOOLS.has(name) ? input?.file_path : DIR_READ_TOOLS.has(name) ? (input?.path ?? '.') : null
  if (typeof candidate !== 'string' || !candidate.trim()) return null
  const full = path.resolve(base, candidate)
  try {
    await resolveInsideAny(allRoots, full)
    return null
  } catch (error) {
    return `[workspace_boundary] 拒绝 ${name} 读取 ${full}：路径不在允许的只读范围内（允许 ${allRoots.join('；')}）。如确需读取该工作区，请在 Route 任务的 read_roots 里声明该项目或目录。`
  }
}
