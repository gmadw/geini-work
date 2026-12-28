// Web 宿主 workspace 域路由：路由描述为 { method, path, handler }（动态路径用 pattern 正则）

import { openFile } from '../browser.ts'
import { FolderLimitError, copyFolder, inspectFolder } from '../folder-import.ts'
import { HttpError, readBytes, readJson, sendJson } from '../http-utils.ts'
import { createBranchRoutes } from './branch.ts'
import { createSubDirsRoutes } from './subdirs.ts'
import { displayToolPath, loadWorkspaceSubDirs, saveWorkspaceSubDirs, syncRunningSubDirs, validateSubDirs } from '../workspace-roots.ts'
import { addRecallRoot, browseRecall, injectRecall, readRecall, recallRootInfo, recallRoots, recentRecall, removeRecallRoot } from '../recall-source.ts'
import { Session } from '../session.ts'
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { isUnassignedWorkspace, prepareWorkspaceState, publicCwd } from '../unassigned-workspace.ts'

export function createWorkspaceRoutes(api) {
  const {
    IMAGE_TYPES, MAX_PREVIEW_BYTES, MAX_UPLOAD_BYTES, anyRunning, assertDirectory, cwd, directoryListing, isInside,
    openWorkspaceFolder, producedContains, ready, rescanExtensions, resetExtensions, resolveUserPath, runningTask, runtime,
    sanitizeUploadName, securityHeaders, sessionSummaries, state,
  } = api
  return [
    ...createBranchRoutes(api),
    ...createSubDirsRoutes(api),
    {
      method: 'GET',
      path: '/api/fs',
      handler: async (req, res, url, method) => {
        const target = resolveUserPath(state.unassigned ? homedir() : state.cwd, url.searchParams.get('path') ?? '')
        // 会话目录常在 .geini 这类点开头目录里：根目录选择器显式要显示它们。
        const dots = url.searchParams.get('dots') === '1'
        sendJson(res, 200, { ...(await directoryListing(target, { dots })), cwd: publicCwd(state) })
        return
      },
    },
    {
      method: 'GET',
      path: '/api/recall',
      handler: async (req, res, url, method) => {
        if (url.searchParams.get('recent') === '1') {
          const limit = Number(url.searchParams.get('limit')) || 12
          sendJson(res, 200, { ok: true, roots: recallRoots(), files: await recentRecall({ limit }) })
          return
        }
        const target = String(url.searchParams.get('path') ?? '').trim()
        try {
          sendJson(res, 200, { ok: true, ...(await browseRecall(target)) })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      },
    },
    {
      method: 'POST',
      path: '/api/recall',
      handler: async (req, res, url, method) => {
        // 运行中再往上下文里塞长消息会和本轮的工具结果抢位置，等收尾后再读。
        if (runningTask(state.session.id)) throw new HttpError(409, '这一轮还在跑：等它结束再读会话档案')
        const body = await readJson(req)
        const file = String(body.path ?? '').trim()
        if (!file) throw new HttpError(400, 'path is required')
        let read
        try {
          read = await readRecall(file)
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        await injectRecall(state.messages, state.session, read)
        // 读进来的是节选；后续追问想翻细节时需要 session-recall 的 search/read 工具。
        let mcp = true
        let mcpError = ''
        try {
          const turnRuntime = await ready
          if (typeof turnRuntime?.extensions?.enableMcp !== 'function') throw new Error('extensions are not available')
          await turnRuntime.extensions.enableMcp('session-recall')
        } catch (error) {
          mcp = false
          mcpError = error.message
        }
        sendJson(res, 200, {
          ok: true,
          file: read.file,
          total: read.total,
          shown: read.shown,
          omitted: read.omitted,
          preview: read.preview,
          mcp,
          mcpError,
        })
        return
      },
    },
    {
      method: 'GET',
      path: '/api/recall-roots',
      handler: async (req, res, url, method) => {
        sendJson(res, 200, { ok: true, ...recallRootInfo() })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/recall-roots',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        try {
          const result = method === 'POST' ? addRecallRoot(body.path) : removeRecallRoot(body.path)
          sendJson(res, 200, { ok: true, ...result })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      },
    },
    {
      method: 'DELETE',
      path: '/api/recall-roots',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        try {
          const result = method === 'POST' ? addRecallRoot(body.path) : removeRecallRoot(body.path)
          sendJson(res, 200, { ok: true, ...result })
        } catch (error) {
          throw new HttpError(400, error.message)
        }
        return
      },
    },
    {
      method: 'GET',
      path: '/api/file',
      handler: async (req, res, url, method) => {
        const requested = String(url.searchParams.get('path') ?? '').trim()
        if (!requested) throw new HttpError(400, 'path is required')
        const target = resolveUserPath(state.cwd, requested)
        const sessionId = String(url.searchParams.get('session') ?? state.session.id).trim()
        const inRoots = isInside(target, state.cwd) || (state.subDirs ?? []).some(dir => isInside(target, dir))
        if (!inRoots && !(await producedContains(sessionId, target))) {
          throw new HttpError(403, '只能预览当前工作区（主目录与子目录）或本会话产出过的文件')
        }
        let info
        try {
          info = await stat(target)
        } catch {
          throw new HttpError(404, `文件不存在：${target}`)
        }
        if (!info.isFile()) throw new HttpError(400, `不是文件：${target}`)

        const ext = path.extname(target).toLowerCase()
        const imageType = IMAGE_TYPES[ext]
        if (imageType && url.searchParams.get('raw') === '1') {
          if (info.size > MAX_UPLOAD_BYTES) throw new HttpError(413, '图片超过 25 MB，无法预览')
          const data = await readFile(target)
          res.writeHead(200, {
            'content-type': imageType,
            'content-length': data.length,
            'cache-control': 'no-store',
            ...securityHeaders(target),
          })
          res.end(data)
          return
        }

        const base = {
          ok: true,
          path: target,
          rel: displayToolPath(state.cwd, target),
          name: path.basename(target),
          size: info.size,
        }
        if (imageType) {
          sendJson(res, 200, { ...base, kind: 'image', mime: imageType })
          return
        }

        const take = Math.min(info.size, MAX_PREVIEW_BYTES)
        let buffer = Buffer.alloc(0)
        if (take > 0) {
          const handle = await open(target, 'r')
          try {
            buffer = Buffer.alloc(take)
            await handle.read(buffer, 0, take, 0)
          } finally {
            await handle.close()
          }
        }
        if (buffer.includes(0)) {
          sendJson(res, 200, { ...base, kind: 'binary' })
          return
        }
        sendJson(res, 200, {
          ...base,
          kind: 'text',
          truncated: info.size > take,
          text: buffer.toString('utf8'),
        })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/open-workspace',
      handler: async (req, res, url, method) => {
        if (state.unassigned === true) throw new HttpError(400, '当前还没有指定项目：请先选择项目目录')
        sendJson(res, 200, await openWorkspaceFolder(state.cwd))
        return
      },
    },
    {
      method: 'POST',
      path: '/api/open',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const requested = String(body.path ?? '').trim()
        if (!requested) throw new HttpError(400, 'path is required')
        const target = resolveUserPath(state.cwd, requested)
        const sessionId = String(body.session ?? state.session.id).trim()
        if (!(await producedContains(sessionId, target))) {
          throw new HttpError(403, '只能打开本会话产出过的文件')
        }
        let info
        try {
          info = await stat(target)
        } catch {
          throw new HttpError(404, `文件不存在：${target}`)
        }
        if (!info.isFile()) throw new HttpError(400, `不是文件：${target}`)
        const opened: any = await openFile(target)
        if (!opened.ok) throw new HttpError(500, opened.error)
        sendJson(res, 200, { ok: true, path: target })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/upload',
      handler: async (req, res, url, method) => {
        const buffer: any = await readBytes(req, MAX_UPLOAD_BYTES)
        if (!buffer.length) throw new HttpError(400, 'file is empty')
        let raw = String(req.headers['x-filename'] ?? '')
        try {
          raw = decodeURIComponent(raw)
        } catch {
        }
        const name = sanitizeUploadName(raw)
        if (!name) throw new HttpError(400, 'x-filename header is required')
        const dir = path.join(state.cwd, '.geini', 'uploads')
        await mkdir(dir, { recursive: true })
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
        const suffix = Math.random().toString(36).slice(2, 6)
        const file = path.join(dir, `${stamp}-${suffix}-${name}`)
        await writeFile(file, buffer)
        const rel = path.relative(state.cwd, file).split(path.sep).join('/')
        sendJson(res, 200, { ok: true, path: file, rel, name, size: buffer.length })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/folder',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const raw = String(body.path ?? '').trim()
        if (!raw) throw new HttpError(400, 'path is required')
        const mode = String(body.mode ?? 'inspect')
        if (!['inspect', 'link', 'copy'].includes(mode)) throw new HttpError(400, `unknown mode: ${mode}`)
        const target = resolveUserPath(state.cwd, raw)
        await assertDirectory(target)
        const name = path.basename(target) || target
        if (mode === 'link') {
          sendJson(res, 200, { ok: true, mode, path: target, name })
          return
        }
        const scan = await inspectFolder(target)
        if (mode === 'inspect') {
          sendJson(res, 200, { ok: true, mode, path: target, name, ...scan })
          return
        }
        const dir = path.join(state.cwd, '.geini', 'uploads')
        if (isInside(target, dir)) throw new HttpError(400, '这个文件夹已经在工作区的上传目录里')
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
        const suffix = Math.random().toString(36).slice(2, 6)
        const dest = path.join(dir, `${stamp}-${suffix}-${sanitizeUploadName(name) || 'folder'}`)
        let copied
        try {
          copied = await copyFolder({ source: target, dest })
        } catch (error) {
          if (error instanceof FolderLimitError) throw new HttpError(413, error.message)
          throw error
        }
        const rel = path.relative(state.cwd, dest).split(path.sep).join('/')
        sendJson(res, 200, { ok: true, mode, path: dest, source: target, rel, name, ...copied })
        return
      },
    },
    {
      method: 'POST',
      path: '/api/cwd',
      handler: async (req, res, url, method) => {
        const body = await readJson(req)
        const raw = String(body.path ?? '').trim()
        if (!raw) throw new HttpError(400, 'path is required')
        const target = resolveUserPath(state.unassigned ? homedir() : state.cwd, raw)
        await assertDirectory(target)
        const wantsSubDirs = body.subDirs !== undefined && body.subDirs !== null
        const nextSubDirs = wantsSubDirs
          ? await validateSubDirs(target, body.subDirs, assertDirectory)
          : await loadWorkspaceSubDirs(target)
        const previous = state.cwd
        const keep = body.keep === true && state.unassigned !== true
        const { unassigned } = await prepareWorkspaceState(state, target, { subDirs: nextSubDirs })
        if (wantsSubDirs) await saveWorkspaceSubDirs(target, nextSubDirs)
        await syncRunningSubDirs(state, target, nextSubDirs)
        if (!keep) {
          state.session = new Session(target)
          state.messages = []
          state.checkpoint = null
          state.files = new Map()
          state.advisor = false
          // 有任务在跑时不重扫技能：共享 runtime 的清单会被这轮工具调用用到。
          if (!anyRunning()) {
            await rescanExtensions(api.activeRuntime, target)
            await resetExtensions(api.activeRuntime)
          }
        }
        sendJson(res, 200, {
          ok: true,
          cwd: unassigned ? null : target,
          unassigned,
          subDirs: nextSubDirs,
          previous: isUnassignedWorkspace(previous) ? null : previous,
          keep,
          sessionId: state.session.id,
          sessionDir: state.session.dir,
          messages: state.messages.length,
          sessions: await sessionSummaries(target),
        })
        return
      },
    },
  ]
}
