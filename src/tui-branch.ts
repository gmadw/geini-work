// TUI 标签的分支与工作区绑定：
// - 工作区绑定负责切换 cwd、标题序号，并清掉旧分支名；
// - 分支读取异步执行（git 是子进程，不能在每个绘制帧里同步跑），读到后触发重绘。
import { readGitBranch } from './git-branch.ts'

export function bindLaneWorkspace(lane, nextCwd, { cwd, workspaceSeq, tabTitle }) {
  const target = String(nextCwd || cwd)
  if (lane.cwd === target && lane.ordinal) return
  const ordinal = (workspaceSeq.get(target) ?? 0) + 1
  workspaceSeq.set(target, ordinal)
  lane.cwd = target
  lane.ordinal = ordinal
  lane.title = tabTitle(target, ordinal)
  lane.branch = ''
}

export function createBranchRefresher(lane, { requestDraw, isActive }) {
  return async () => {
    const target = lane.cwd
    const info = await readGitBranch(target).catch(() => null)
    // 读完目录又被切走就丢弃这次结果，避免把旧仓库的分支挂到新目录上。
    if (!info || !isActive() || lane.closed || lane.cwd !== target) return info?.label ?? ''
    if (lane.branch !== info.label) {
      lane.branch = info.label
      requestDraw(lane, { force: true })
    }
    return info.label
  }
}