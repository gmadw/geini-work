// Route Worker 的文件路径硬边界：workspaceRoot 可写，readRoots 与 skillRoots（当前生效技能目录）额外只读，跨项目写默认拒绝。
// 校验发生在 Agent.runTool 调工具之前（不依赖提示词自觉）；Bash 不在此按参数路径判死，仍走权限模式与沙箱。

import { realpathSync } from 'node:fs'
import path from 'node:path'
import { isInside, resolveInside, resolveInsideAny } from './path-guard.ts'
import { resolveWorkspaceReadPath, resolveWorkspaceWritePath } from './workspace-roots.ts'

const FILE_WRITE_TOOLS = new Set(['Write', 'Edit', 'DbExecute'])
const DIR_READ_TOOLS = new Set(['Glob', 'Grep', 'ProjectProfile'])
const READ_PATH_TOOLS = new Set([
  'Read', 'ViewMedia', ...DIR_READ_TOOLS, 'DbQuery', 'DbSchema', 'DbFind', 'Digest', 'RepoOutline', 'FindSymbol',
  'TableQuery', 'DataMap',
])

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value : null
}

// 必须与工具自身的路径解析保持一致：Read/Edit/Glob/Grep/ViewMedia/ProjectProfile/RepoOutline/FindSymbol
// 支持 ~ 展开与子目录定位，Write 只做 ~ 展开落在主目录；Db 与 Digest 则直接按 cwd 解析 dbPath / dir / file_path。
// 若解析器本身报错（例如子目录同名歧义），返回 null 交给工具给出原生的可读错误，不误记成边界拦截。
async function resolveToolPath(name, input, base, subDirs) {
  try {
    if (name === 'Write') {
      const raw = nonEmpty(input?.file_path)
      return raw ? resolveWorkspaceWritePath(base, raw) : null
    }
    if (name === 'Edit' || name === 'Read' || name === 'ViewMedia' || name === 'TableQuery') {
      const raw = nonEmpty(input?.file_path)
      return raw ? await resolveWorkspaceReadPath(base, subDirs, raw) : null
    }
    if (name === 'DataMap') {
      if (nonEmpty(input?.file)) return null
      return await resolveWorkspaceReadPath(base, subDirs, nonEmpty(input?.path) ?? '.')
    }
    if (DIR_READ_TOOLS.has(name) || name === 'RepoOutline' || name === 'FindSymbol') {
      return await resolveWorkspaceReadPath(base, subDirs, input?.path ?? '.')
    }
    if (name === 'DbQuery' || name === 'DbSchema' || name === 'DbExecute') {
      const raw = nonEmpty(input?.dbPath)
      return raw ? path.resolve(base, raw) : null
    }
    if (name === 'DbFind') return nonEmpty(input?.dir) ? path.resolve(base, input.dir) : path.resolve(base)
    if (name === 'Digest') {
      const raw = nonEmpty(input?.file_path)
      return raw ? path.resolve(base, raw) : null
    }
    return null
  } catch {
    return null
  }
}

function safeReal(target) {
  try {
    return realpathSync.native(target)
  } catch {
    return null
  }
}

// resolveInside 对尚不存在的新建文件退化为字面比较；向上找最近存在的祖先目录补做 realpath，
// 防止借 workspace 内的符号链接子目录把新文件写到 workspaceRoot 外。
export async function assertWritableTarget(root, full) {
  await resolveInside(root, full)
  const realRoot = safeReal(root) ?? path.resolve(root)
  let cursor = full
  while (!safeReal(cursor) && path.dirname(cursor) !== cursor) cursor = path.dirname(cursor)
  const realAncestor = safeReal(cursor)
  if (realAncestor && !isInside(realRoot, realAncestor)) {
    throw new Error(`路径 "${full}" 所在目录经符号链接指向了工作区外`)
  }
}

export async function workspaceBoundaryError({ name, input = {}, cwd, boundary = null, toolReadOnly = false, subDirs = [], skillRoots = [] }: any = {}) {
  if (!boundary) return null
  const base = String(cwd ?? boundary.workspaceRoot ?? '').trim()
  const workspaceRoot = path.resolve(base, String(boundary.workspaceRoot ?? cwd ?? '.').trim() || '.')
  const readRoots = (Array.isArray(boundary.readRoots) ? boundary.readRoots : [])
    .map(item => String(item ?? '').trim())
    .filter(Boolean)
    .map(item => path.resolve(base, item))
  const skillDirs = (Array.isArray(skillRoots) ? skillRoots : [])
    .map(item => String(item ?? '').trim())
    .filter(Boolean)
    .map(item => path.resolve(base, item))
  // 注意：skillDirs 只并入读根（allRoots），写校验仍然只对 workspaceRoot 执行，技能目录永不因此可写。
  const allRoots = [...new Set([workspaceRoot, ...readRoots, ...skillDirs])]

  if (boundary.readOnly === true && toolReadOnly !== true) {
    return `[workspace_boundary] 只读侦察（scout）任务只允许 readOnly 工具，已拦截 ${name}；需要写文件请改用普通任务并限定在目标 project 内。`
  }

  if (!FILE_WRITE_TOOLS.has(name) && !READ_PATH_TOOLS.has(name)) return null
  const full = await resolveToolPath(name, input, base, subDirs)
  if (!full) return null

  if (FILE_WRITE_TOOLS.has(name)) {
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
      const hintTail = String(boundary.writeHint ?? '').trim() || '要把改动落到其它项目，请另派 project 指向该项目的任务或用 worktree + RouteManage merge / apply_patch。'
      return `[workspace_boundary] 拒绝 ${name} ${full}：${hint}（可写根目录 workspaceRoot 是 ${workspaceRoot}）。${hintTail}`
    }
  }

  try {
    await resolveInsideAny(allRoots, full)
    return null
  } catch (error) {
    return `[workspace_boundary] 拒绝 ${name} 读取 ${full}：路径不在允许的只读范围内（允许 ${allRoots.join('；')}）。如确需读取该工作区，请在 Route 任务的 read_roots 里声明该项目或目录。`
  }
}
