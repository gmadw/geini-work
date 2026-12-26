// Web 宿主 branch 域路由：读取当前工作区的 git 分支、创建并切换新分支。

import { t } from '../../core/i18n.ts'
import { createGitBranch, readGitBranch } from '../git-branch.ts'
import { HttpError, readJson, sendJson } from '../http-utils.ts'

export function createBranchRoutes(api) {
  const { runningInside, state } = api
  return [
    {
      method: 'GET',
      path: '/api/branch',
      handler: async (req, res, url, method) => {
        sendJson(res, 200, { ok: true, ...(await readGitBranch(state.cwd)) })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/branch',
      handler: async (req, res, url, method) => {
        // 中途换分支会把正在跑的任务的文件状态换掉：等工作区里的任务收尾再切。
        if (runningInside(state.cwd)) throw new HttpError(409, t('当前工作区有任务在运行：等它结束再创建分支'))
        const body = await readJson(req)
        try {
          sendJson(res, 200, { ok: true, ...(await createGitBranch(state.cwd, String(body.name ?? ''))) })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      },
    },
  ]
}