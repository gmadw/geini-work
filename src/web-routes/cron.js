// Web 宿主 cron 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { sessionsDir } from '../config.js'
import { addJob, loadCron, removeJob, resolveJobCwd, runJobById, updateJob } from '../cron.js'
import { HttpError, readJson, sendJson } from '../http-utils.js'
import { stat } from 'node:fs/promises'
import path from 'node:path'

export function createCronRoutes(api) {
  const {
    assertCronWorkspace, cwd, publicCronJobView, readCronInput, samePath, state,
  } = api
  return [
    {
      method: 'GET',
      path: '/api/cron',
      handler: async (req, res, url, method) => {
        let jobs
        try {
          jobs = (await loadCron()).jobs
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, {
          ok: true,
          jobs: await Promise.all(jobs.map(job => publicCronJobView(job, cwd))),
          scheduler: {
            active: Boolean(api.scheduler),
            intervalMs: api.scheduler?.intervalMs ?? null,
          },
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/cron/run',
      handler: async (req, res, url, method) => {
        if (!api.cronRun) throw new HttpError(400, '这个 web 实例没有内置调度器：在终端用 geini cron run <id> 补跑')
        const body = await readJson(req)
        const id = String(body.id ?? '').trim()
        if (!id) throw new HttpError(400, '要补跑哪一条任务？请在 id 里写明')
        let job
        try {
          job = (await loadCron()).jobs.find(item => item.id === id)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        if (!job) throw new HttpError(404, `找不到定时任务 ${id}`)
        if (job.kind) throw new HttpError(400, '内置任务不跑模型：只能在终端里用 geini cron run 补跑')
        let outcome
        try {
          outcome = await runJobById({ id, run: api.cronRun })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        const updated = (await loadCron()).jobs.find(item => item.id === id)
        sendJson(res, 200, {
          ok: true,
          job: updated ? await publicCronJobView(updated, cwd) : null,
          result: { started: outcome.started, durationMs: outcome.durationMs },
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/cron',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const input = readCronInput(body, state.cwd)
        // 关闭「每次新会话」= 绑定当前会话续跑；会话 id 与工作区都由服务端取，浏览器不能指定任意会话。
        const sessionId = body.newSession === false ? state.session.id : null
        const cwd = sessionId ? state.session.cwd : (input.cwd ?? state.cwd)
        await assertCronWorkspace(cwd)
        let job
        try {
          job = await addJob({
            ...input,
            cwd,
            sessionId,
            permissionMode: 'bypassPermissions',
            unattendedApproval: ['bypassPermissions'],
          })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, job: await publicCronJobView(job, cwd) })
        return
      },
    },
    {
      method: 'PATCH',
      path: '/api/cron',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const id = String(body.id ?? '').trim()
        if (!id) throw new HttpError(400, '要改哪一条任务？请在 id 里写明')
        let existing
        try {
          existing = (await loadCron()).jobs.find(job => job.id === id)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        if (!existing) throw new HttpError(404, `找不到定时任务 ${id}`)
        if (existing.kind) throw new HttpError(400, '内置任务不跑模型：只能在终端里用 geini cron 修改')
        const patch = readCronInput(body, state.cwd)
        // 没写 newSession 就保留原来的会话绑定：编辑一条绑在旧会话上的任务，
        // 不该因为表单没动过就悄悄改绑到当前会话。
        if (body.newSession === true) patch.sessionId = null
        else if (body.newSession === false) {
          patch.sessionId = state.session.id
          patch.cwd = state.session.cwd
        }
        if (Object.hasOwn(patch, 'cwd')) await assertCronWorkspace(patch.cwd)
        // 任务绑着会话时不能悄悄换工作区：会话文件不在新工作区里，下次触发仍会 ENOENT。
        const nextSessionId = Object.hasOwn(patch, 'sessionId') ? patch.sessionId : (existing.sessionId ?? null)
        if (nextSessionId && body.newSession !== false && Object.hasOwn(patch, 'cwd') && patch.cwd) {
          const oldCwd = existing.cwd || await resolveJobCwd(existing, { fallbackCwd: cwd })
          if (!samePath(oldCwd, patch.cwd)) {
            let found = false
            try {
              found = Boolean(await stat(path.join(sessionsDir(patch.cwd), `${nextSessionId}.jsonl`)))
            } catch {
              found = false
            }
            if (!found) {
              throw new HttpError(
                400,
                `绑定的会话 ${nextSessionId} 不在所选工作区里：请改回原工作区，或打开「每次运行时都开启新会话」后再保存`,
              )
            }
          }
        }
        let job
        try {
          job = await updateJob(id, patch)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, job: await publicCronJobView(job, cwd) })
        return
      },
    },
    {
      method: 'DELETE',
      path: '/api/cron',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const id = String(body.id ?? '').trim()
        if (!id) throw new HttpError(400, '要删除哪一条任务？请在 id 里写明')
        let removed
        try {
          removed = await removeJob(id)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        sendJson(res, 200, { ok: true, removed: await publicCronJobView(removed, cwd) })
        return
      },
    },
  ]
}
