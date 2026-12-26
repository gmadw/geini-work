// 顶栏 git 分支按钮、浮层与 /branch 提示里的中文动态句子 → 英文。
export const BRANCH_PATTERNS: Array<[RegExp, string]> = [
  [/^当前分支 (.+) · 点击新建分支$/, 'Current branch $1 · Click to create a branch'],
  [/^当前分支 (.+)，点击新建分支$/, 'Current branch $1, click to create a branch'],
  [/^HEAD 游离在 (.+) · 点击新建分支$/, 'Detached HEAD at $1 · Click to create a branch'],
  [/^HEAD 游离在 (.+)，点击新建分支$/, 'Detached HEAD at $1, click to create a branch'],
  [/^从 (.+) 创建并切换$/, 'Create and switch from $1'],
  [/^已创建并切换到分支 (.+)$/, 'Created and switched to branch $1'],
]