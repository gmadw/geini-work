// REPL 的 git 分支协作：/branch 命令与 /cd 裸输出里的分支后缀。
import { t } from '../core/i18n.ts'
import { createGitBranch, readGitBranch } from './git-branch.ts'

// /cd 裸输出后追加「 · 分支 <name>」；非 git 仓库返回空串，保持既有输出不变。
export async function branchSuffix(cwd) {
  const info = await readGitBranch(cwd)
  return info.label ? ` · ${t('分支 {branch}', { branch: info.label })}` : ''
}

// /branch：裸参数看当前分支，带名字创建并切换。始终返回 false（命令循环继续）。
export async function runBranchCommand(arg, cwd, output) {
  const wanted = String(arg ?? '').trim()
  if (!wanted) {
    const info = await readGitBranch(cwd)
    if (!info.repo) {
      output(t('当前工作区不是 Git 仓库：{cwd}', { cwd }))
      return false
    }
    output(t('当前分支：{branch} · 用法：/branch <新分支名>', { branch: info.label || '—' }))
    return false
  }
  try {
    const info = await createGitBranch(cwd, wanted)
    output(t('已创建并切换到分支：{branch}', { branch: info.label }))
  } catch (error) {
    output(error.message)
  }
  return false
}