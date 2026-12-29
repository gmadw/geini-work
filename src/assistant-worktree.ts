// Route worktree 隔离、显式合并与补丁应用（Node 层 git 操作）。
// 安全不变量：从不 force 删 worktree、从不 force 删分支；主工作区有已跟踪改动时拒绝合并；
// merge 冲突先 merge --abort 恢复原分支再如实报告，worktree 与分支都保留给人工或后续任务处理。

import { spawn } from 'node:child_process'
import { access, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

const GIT_MAX_BUFFER = 64 * 1024 * 1024
const repoLocks = new Map()

export function gitRun(cwd, args) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('git', args, { cwd, windowsHide: true, env: process.env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', chunk => {
      stderr += chunk.toString()
    })
    child.on('error', error => reject(new Error(`git 不可用：${error.message}`)))
    child.on('close', code => {
      if (code === 0) {
        resolve(stdout)
        return
      }
      const error: any = new Error(`git ${args.slice(0, 3).join(' ')} 失败（exit ${code}）：${(stderr.trim() || stdout.trim()).slice(0, 800)}`)
      error.stderr = stderr
      error.stdout = stdout
      error.code = code
      reject(error)
    })
  })
}

export async function gitTry(cwd, args) {
  try {
    return { ok: true, stdout: await gitRun(cwd, args), stderr: '', code: 0 }
  } catch (error) {
    return { ok: false, stdout: error.stdout ?? '', stderr: error.stderr || error.message, code: error.code ?? -1 }
  }
}

export async function withRepoLock(root, fn) {
  const key = process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root)
  const previous = repoLocks.get(key) ?? Promise.resolve()
  const next = previous.then(fn, fn)
  const guard = next.catch(() => {})
  repoLocks.set(key, guard)
  try {
    return await next
  } finally {
    if (repoLocks.get(key) === guard) repoLocks.delete(key)
  }
}

async function gitRoot(cwd) {
  const out: any = await gitRun(cwd, ['rev-parse', '--show-toplevel'])
  return path.resolve(out.trim())
}

async function gitCommonDir(root) {
  const out = (await gitRun(root, ['rev-parse', '--git-common-dir'])).trim()
  return path.resolve(root, out)
}

async function pathExists(target) {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await writeFile(temp, JSON.stringify(value, null, 2), 'utf8')
  await rename(temp, file)
}

export function safeWorktreeSegment(value, fallback = 'x', maxLength = 32) {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
  return (cleaned || fallback).slice(0, maxLength)
}

export function taskWorktreeName(runId, taskId) {
  const tail = safeWorktreeSegment(runId || `fg${Date.now().toString(36)}`, 'run', 40).slice(-22)
  return safeWorktreeSegment(`wt-${tail}-${safeWorktreeSegment(taskId, 't', 24)}`, 'wt-task', 56)
}

async function readWorktreeMeta(root, name) {
  try {
    const dir = await gitCommonDir(root)
    return JSON.parse(await readFile(path.join(dir, 'geini-worktrees', `${safeWorktreeSegment(name)}.json`), 'utf8'))
  } catch {
    // 元数据不存在或损坏时按无记录处理：分支名与 target 仍由确定性规则推导。
    return null
  }
}

async function saveWorktreeMeta(root, meta) {
  const dir = await gitCommonDir(root)
  await writeJsonAtomic(path.join(dir, 'geini-worktrees', `${safeWorktreeSegment(meta.name)}.json`), meta)
}

export async function ensureTaskWorktree({ projectPath, runId = '', taskId }) {
  let root
  try {
    root = await gitRoot(projectPath)
  } catch {
    throw new Error(`项目目录 ${projectPath} 不是 Git 仓库，不能用 worktree 隔离：先在该目录 git init，或去掉任务的 worktree 参数`)
  }
  let name = taskWorktreeName(runId, taskId)
  const targetFor = value => path.join(root, '.worktrees', value)
  const entries = await listWorktreesDetailed(root)
  while (!entries.some(item => path.resolve(item.path) === path.resolve(targetFor(name))) && (await pathExists(targetFor(name)))) {
    name = `${name}-${Math.random().toString(36).slice(2, 5)}`
  }
  const branch = `geini/${name}`
  const existing = entries.find(item => item.branch === branch || path.resolve(item.path) === path.resolve(targetFor(name)))
  if (existing) {
    const priorMeta = await readWorktreeMeta(root, name)
    const baseBranch = await currentBranch(root)
    const mergeBase = await gitTry(root, ['merge-base', existing.branch || branch, 'HEAD'])
    const fallbackBase = mergeBase.ok ? mergeBase.stdout.trim() : ''
    const meta = priorMeta ?? { name, branch: existing.branch || branch, baseCommit: fallbackBase, baseBranch, projectPath: path.resolve(projectPath) }
    const saved = { name: meta.name || name, branch: existing.branch || branch, target: existing.path, baseCommit: meta.baseCommit || fallbackBase, baseBranch: meta.baseBranch || baseBranch, projectPath: path.resolve(projectPath) }
    await saveWorktreeMeta(root, saved)
    return { ...saved, path: existing.path, root, reused: true }
  }

  const target = targetFor(name)
  await mkdir(path.dirname(target), { recursive: true })
  if ((await gitTry(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).ok) await gitRun(root, ['worktree', 'add', target, branch])
  else await gitRun(root, ['worktree', 'add', '-b', branch, target, 'HEAD'])
  const baseCommit = (await gitRun(target, ['rev-parse', 'HEAD'])).trim()
  const meta = { name, branch, target, baseCommit, baseBranch: await currentBranch(root), projectPath: path.resolve(projectPath) }
  await saveWorktreeMeta(root, meta)
  return { ...meta, path: target, root, reused: false }
}

async function currentBranch(cwd) {
  const res = await gitTry(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  return res.ok ? res.stdout.trim() : ''
}

async function listWorktreesDetailed(root) {
  const out = (await gitTry(root, ['worktree', 'list', '--porcelain'])).stdout
  const entries = []
  let item = null
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (item) entries.push(item)
      item = { path: line.slice('worktree '.length).trim(), branch: '' }
    } else if (line.startsWith('branch ') && item) {
      item.branch = line.slice('branch '.length).trim().replace('refs/heads/', '')
    }
  }
  if (item) entries.push(item)
  return entries
}

export async function commitWorktreeChanges(worktreePath, message) {
  const status = await gitTry(worktreePath, ['status', '--porcelain'])
  if (!status.ok) return { ok: false, commit: '', error: status.stderr }
  if (!status.stdout.trim()) {
    const head = await gitTry(worktreePath, ['rev-parse', 'HEAD'])
    return { ok: true, commit: head.ok ? head.stdout.trim() : '', changed: false }
  }
  await gitRun(worktreePath, ['add', '-A'])
  const committed = await gitTry(worktreePath, [
    '-c', 'user.name=geini work',
    '-c', 'user.email=geini-work@localhost',
    'commit', '-m', message,
  ])
  if (!committed.ok) return { ok: false, commit: '', error: committed.stderr }
  const head = await gitTry(worktreePath, ['rev-parse', 'HEAD'])
  return { ok: true, commit: head.ok ? head.stdout.trim() : '', changed: true }
}

export async function collectBranchDiff({ root, branch, baseCommit }) {
  const diff = baseCommit
    ? await gitTry(root, ['diff', '--binary', '--full-index', baseCommit, branch])
    : await gitTry(root, ['diff', '--binary', '--full-index', branch])
  const names = baseCommit
    ? await gitTry(root, ['diff', '--name-only', baseCommit, branch])
    : await gitTry(root, ['diff', '--name-only', branch])
  const statRes = baseCommit
    ? await gitTry(root, ['diff', '--shortstat', baseCommit, branch])
    : await gitTry(root, ['diff', '--shortstat', branch])
  const files = names.ok ? names.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []
  return {
    diff: diff.ok ? diff.stdout : '',
    files,
    diffStat: statRes.ok ? statRes.stdout.trim().replace(/\s+/g, ' ') : '',
  }
}

const MAX_UNTRACKED_DIFF_FILES = 100

async function collectUntrackedSharedDiff(cwd) {
  const top = await gitTry(cwd, ['rev-parse', '--show-toplevel'])
  const repoRoot = top.ok && top.stdout.trim() ? top.stdout.trim() : cwd
  const listed = await gitTry(cwd, ['ls-files', '--full-name', '--others', '--exclude-standard', '-z'])
  if (!listed.ok || !listed.stdout) return { diff: '', files: [] }
  const candidates = listed.stdout
    .split('\0')
    .map(file => file.replace(/\\/g, '/').trim())
    // .geini 是宿主运行状态目录，即使仓库 .gitignore 漏配也绝不混进任务补丁。
    .filter(file => file && file !== '.geini' && !file.startsWith('.geini/'))
  const chunks = []
  const files = []
  for (const file of candidates.slice(0, MAX_UNTRACKED_DIFF_FILES)) {
    // 不执行 git add（共享目录下会污染用户暂存区）；git diff --no-index 对新增文件返回 code=1，stdout 仍是合法补丁。
    const res = await gitTry(repoRoot, ['diff', '--no-index', '--binary', '--full-index', '--', '/dev/null', file])
    if (!res.stdout.includes('diff --git ') || !(res.ok || Number(res.code) === 1)) continue
    const chunk = res.stdout.endsWith('\n') ? res.stdout : `${res.stdout}\n`
    chunks.push(chunk)
    files.push(file)
  }
  return { diff: chunks.join(''), files }
}

export async function collectSharedDiff({ cwd, baseCommit }) {
  if (!baseCommit) return { diff: '', files: [], diffStat: '' }
  const diff = await gitTry(cwd, ['diff', '--binary', '--full-index', baseCommit])
  const names = await gitTry(cwd, ['diff', '--name-only', baseCommit])
  const statRes = await gitTry(cwd, ['diff', '--shortstat', baseCommit])
  const untracked = await collectUntrackedSharedDiff(cwd)
  const trackedDiff = diff.ok ? diff.stdout : ''
  return {
    diff: [trackedDiff, untracked.diff].filter(Boolean).map(part => (part.endsWith('\n') ? part : `${part}\n`)).join(''),
    files: [...new Set([...(names.ok ? names.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []), ...untracked.files])],
    diffStat: statRes.ok ? statRes.stdout.trim().replace(/\s+/g, ' ') : '',
  }
}

async function cleanupWorktree(root, target, branch) {
  let worktreeRemoved = false
  let cleanupWarning = ''
  if (target && (await pathExists(target))) {
    const removed = await gitTry(root, ['worktree', 'remove', target])
    worktreeRemoved = removed.ok
    if (!removed.ok) cleanupWarning = `worktree 目录未自动清理（可能有未跟踪或改动文件）：${removed.stderr.slice(0, 300)}`
  } else {
    worktreeRemoved = true
  }
  // -d 非强制删除：分支未合并或仍被其它 worktree 占用时 git 会自己拒绝。
  await gitTry(root, ['branch', '-d', branch])
  return { worktreeRemoved, cleanupWarning }
}

export async function mergeWorktreeBranch({ projectPath, branch, worktreePath = '', message = '', cleanup = true }) {
  let root
  try {
    root = await gitRoot(projectPath)
  } catch {
    return { status: 'refused', error: `原项目 ${projectPath} 不是 Git 仓库，无法合并分支 ${branch}` }
  }
  return withRepoLock(root, async () => {
    if (!(await gitTry(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).ok) {
      return { status: 'refused', error: `分支 ${branch} 不存在：worktree 任务尚未生成分支或已被清理` }
    }
    const targetBranch = await currentBranch(root)
    if (!targetBranch) {
      return { status: 'refused', error: '目标仓库当前处于 detached HEAD，无法安全合并：请先切到目标分支再执行 merge' }
    }
    const dirty = await gitTry(root, ['status', '--porcelain', '--untracked-files=no'])
    if (!dirty.ok || dirty.stdout.trim()) {
      return {
        status: 'refused',
        error: `目标工作区 ${root} 有未提交的已跟踪文件改动，为避免 merge 冲突恢复覆盖现场已拒绝合并：请先提交或 stash 后再 merge`,
      }
    }

    let commitError = ''
    if (worktreePath && (await pathExists(worktreePath))) {
      const committed = await commitWorktreeChanges(worktreePath, `geini(worker): update ${branch} before merge`)
      if (!committed.ok) commitError = committed.error
      const wtDirty = await gitTry(worktreePath, ['status', '--porcelain', '--untracked-files=no'])
      if (wtDirty.ok && wtDirty.stdout.trim()) {
        return { status: 'refused', error: `worktree ${worktreePath} 内还有未提交改动${commitError ? `（自动提交失败：${commitError.slice(0, 200)}）` : ''}：请在该目录提交或处理后重试 merge` }
      }
    }

    const ahead = await gitTry(root, ['rev-list', '--count', `HEAD..${branch}`])
    if (ahead.ok && Number(ahead.stdout.trim()) === 0) {
      const cleanupInfo = cleanup ? await cleanupWorktree(root, worktreePath, branch) : { worktreeRemoved: false, cleanupWarning: '' }
      return { status: 'merged', branch, targetBranch, headCommit: (await gitRun(root, ['rev-parse', 'HEAD'])).trim(), alreadyUpToDate: true, ...cleanupInfo }
    }

    const merged = await gitTry(root, ['merge', '--no-ff', '-m', message || `Merge ${branch} from geini assistant`, branch])
    if (!merged.ok) {
      // merge 失败有两种情况：git 开始前就拒绝（此时没有 MERGE_HEAD，merge --abort 报错可忽略），
      // 或已进冲突态（abort 恢复 merge 前的干净 HEAD——上面已确认主工作区干净，所以 abort 不会丢用户未提交改动）。
      await gitTry(root, ['merge', '--abort'])
      const stillDirty = await gitTry(root, ['status', '--porcelain', '--untracked-files=no'])
      const cleanAgain = stillDirty.ok && !stillDirty.stdout.trim()
      return {
        status: cleanAgain ? 'conflict' : 'failed',
        branch,
        targetBranch,
        error: `合并 ${branch} 到 ${targetBranch} 发生冲突或失败，已中止合并并保留原分支现场：${(merged.stderr || merged.stdout).trim().slice(0, 500)}`,
      }
    }
    const headCommit = (await gitRun(root, ['rev-parse', 'HEAD'])).trim()
    const cleanupInfo = cleanup ? await cleanupWorktree(root, worktreePath, branch) : { worktreeRemoved: false, cleanupWarning: '' }
    return { status: 'merged', branch, targetBranch, mergeCommit: headCommit, ...cleanupInfo }
  })
}

export async function applyPatchToWorkspace({ targetPath, patchPath, checkOnly = false }) {
  let info
  try {
    info = await stat(patchPath)
  } catch {
    return { ok: false, error: `补丁文件不存在：${patchPath}` }
  }
  if (!info.isFile()) return { ok: false, error: `补丁路径不是文件：${patchPath}` }
  if (info.size === 0) return { ok: false, error: `补丁文件为空：${patchPath}` }

  const numstat = await gitTry(targetPath, ['apply', '--numstat', patchPath])
  const files = numstat.ok
    ? numstat.stdout.split(/\r?\n/).map(line => line.split('\t')[2]).filter(Boolean)
    : []
  const checked = await gitTry(targetPath, ['apply', '--check', patchPath])
  if (!checked.ok) {
    return {
      ok: false,
      files,
      error: `git apply --check 未通过（目标未做任何改动）：${(checked.stderr || checked.stdout).trim().slice(0, 600)}`,
    }
  }
  if (checkOnly) return { ok: true, checkOnly: true, files }
  const applied = await gitTry(targetPath, ['apply', '--whitespace=nowarn', patchPath])
  if (!applied.ok) {
    return { ok: false, files, error: `git apply 应用失败：${(applied.stderr || applied.stdout).trim().slice(0, 600)}` }
  }
  return { ok: true, files }
}
