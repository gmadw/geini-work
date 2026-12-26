// 工作区 Git 分支：读取当前分支，以及创建并切换到新分支（Web 顶栏与 TUI 共用）。
// 不缓存结果：分支可能被外部 git 命令或 Agent 自己切走，界面每次现读才准确。

import { t } from '../core/i18n.ts'
import { gitTry } from './assistant-worktree.ts'

export interface BranchInfo {
  repo: boolean
  name: string
  detached: boolean
  head: string
  label: string
}

export function branchLabel(info: Pick<BranchInfo, 'name' | 'detached' | 'head'>): string {
  if (info.name) return info.name
  if (info.detached && info.head) return `HEAD@${info.head}`
  return ''
}

export function emptyBranchInfo(): BranchInfo {
  return { repo: false, name: '', detached: false, head: '', label: '' }
}

// 普通分支与尚无提交的 unborn 分支都走 symbolic-ref（rev-parse HEAD 在空仓库里会失败）；
// HEAD 游离时退回短提交号；不在 git 工作树内（或 git 不可用）时返回 repo:false。
export async function readGitBranch(cwd: string): Promise<BranchInfo> {
  const info = emptyBranchInfo()
  if (!cwd) return info
  const inside = await gitTry(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (!inside.ok || inside.stdout.trim() !== 'true') return info
  info.repo = true
  const symbolic = await gitTry(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const name = symbolic.ok ? symbolic.stdout.trim() : ''
  if (name) {
    info.name = name
  } else {
    const sha = await gitTry(cwd, ['rev-parse', '--short', 'HEAD'])
    if (sha.ok) {
      info.detached = true
      info.head = sha.stdout.trim()
    }
  }
  info.label = branchLabel(info)
  return info
}

// 本地先拦明显不合法的输入给出直白提示，其余分支名规则交给 git check-ref-format 判定。
function branchNameProblem(name: string): string {
  if (!name) return t('请输入新分支名')
  if (/\s/.test(name)) return t('分支名不能包含空白字符')
  if (name.startsWith('-')) return t('分支名不能以 - 开头')
  return ''
}

export async function createGitBranch(cwd: string, rawName: string): Promise<BranchInfo> {
  const name = String(rawName ?? '').trim()
  const problem = branchNameProblem(name)
  if (problem) throw new Error(problem)
  const current = await readGitBranch(cwd)
  if (!current.repo) throw new Error(t('当前工作区不是 Git 仓库：请先在项目里运行 git init'))
  const format = await gitTry(cwd, ['check-ref-format', '--branch', name])
  if (!format.ok) throw new Error(t('分支名不合法：{name}', { name }))
  // 若分支名就是当前所在的分支，直接判重：空仓库里新分支还没有 ref 文件，rev-parse 查不到它。
  const exists = current.name === name || (await gitTry(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).ok
  if (exists) throw new Error(t('分支已存在：{name}', { name }))
  // checkout -b 而不是 switch -c：兼容更老的 git，且同样从当前 HEAD 创建并切换。
  const created = await gitTry(cwd, ['checkout', '-b', name])
  if (!created.ok) {
    const detail = (created.stderr || created.stdout || '')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)[0] ?? ''
    throw new Error(t('创建分支失败：{error}', { error: detail || name }))
  }
  return await readGitBranch(cwd)
}