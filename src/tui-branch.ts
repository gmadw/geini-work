// TUI 标签的分支与工作区绑定：
// - 工作区绑定负责切换 cwd、标题序号，并清掉旧分支名；
// - 分支读取异步执行（git 是子进程，不能在每个绘制帧里同步跑），读到后触发重绘。
import { readGitBranch } from './git-branch.ts'
import { t } from '../core/i18n.ts'

export function bindLaneWorkspace(lane, nextCwd, { cwd, workspaceSeq, tabTitle, unassigned = false }) {
  const target = String(nextCwd || cwd)
  const flagged = unassigned === true
  if (lane.cwd === target && lane.ordinal && lane.unassigned === flagged) return
  const key = flagged ? '\0unassigned' : target
  const ordinal = (workspaceSeq.get(key) ?? 0) + 1
  workspaceSeq.set(key, ordinal)
  lane.cwd = target
  lane.unassigned = flagged
  lane.ordinal = ordinal
  lane.title = flagged ? `${t('未指定项目')} ${ordinal}` : tabTitle(target, ordinal)
  lane.branch = ''
}

export function createBranchRefresher(lane, { requestDraw, isActive }) {
  return async () => {
    if (lane.unassigned === true) {
      if (lane.branch) {
        lane.branch = ''
        requestDraw(lane, { force: true })
      }
      return ''
    }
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