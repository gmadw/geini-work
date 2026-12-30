// 外部 ACP runner 与宿主信任边界之间的桥：
// 1. session/request_permission 不再二选一全放/全拒：交互宿主走宿主权限询问（不持久化 allow_always），
//    无人值守默认拒绝、仅按父会话显式 unattendedGrant 放行白名单内 kind；readOnly 硬拒。
// 2. fs/read_text_file / fs/write_text_file 先做独立于权限模式的 realpath 硬边界校验（写只允许 workspaceRoot，
//    bypassPermissions 与 autoApprove 都不能越过），再经宿主 Agent.runTool 走完整的守卫/hooks/权限/账本/脱敏链。
// 3. 所有权限决定写 acp_permission 账本并在 geini why 渲染；凭证只来自宿主配置绑定来源，绝不取自模型入参。

import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { redactSecrets } from '../core/insights/guards.ts'
import { guardToolUse } from '../core/guard.ts'
import { executeTool } from './tools.ts'
import { authorize } from './permissions.ts'
import { resolveInside, resolveInsideAny } from './path-guard.ts'
import { assertWritableTarget } from './workspace-boundary.ts'

const READ_LIKE_KINDS = new Set(['read', 'search', 'think'])

function digestOf(text) {
  return createHash('sha256').update(String(text)).digest('hex').slice(0, 16)
}

function positiveIntOr(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 ? n : fallback
}

// 协议只接受选中某个 option；绝不替用户自动选择 allow_always（持久/连坐授权）。
export function selectAcpPermissionOutcome(params, allow) {
  const options = Array.isArray(params?.options) ? params.options : []
  const reject = options.find(item => item?.kind === 'reject_once')
    ?? options.find(item => String(item?.kind ?? '').startsWith('reject'))
  const rejected = reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' }
  if (!allow) return rejected
  const once = options.find(item => item?.kind === 'allow_once')
  // 若 runner 只提供 allow_always 而没有 allow_once，宁可拒绝也不把一次性批准升级成持久授权。
  return once ? { outcome: 'selected', optionId: once.optionId } : rejected
}

// 无人值守下 ACP 权限请求的白名单裁决（纯函数）：只有宿主显式 unattendedGrant 覆盖对应档位才放行。
export function unattendedAllowsAcpKind(kind, unattendedGrant, mode = '') {
  const grants = Array.isArray(unattendedGrant) ? unattendedGrant : []
  const key = String(kind ?? '').toLowerCase()
  const hasBypass = grants.includes('bypassPermissions')
  const hasAcceptEdits = hasBypass || grants.includes('acceptEdits')
  if (READ_LIKE_KINDS.has(key)) return grants.length > 0 || mode === 'plan'
  if (key === 'edit') return hasAcceptEdits
  if (key === 'execute') return hasBypass
  return false
}

// HTTP ACP bearer token 只从宿主配置文件绑定到精确 URL 的配置读取，绝不接受模型入参里的 token / tokenEnv。
export function resolveHttpAcpToken(config: any = {}, targetUrl = '', env: any = process.env) {
  const configuredUrl = String(config?.acpHttpUrl ?? '').trim()
  if (!configuredUrl) return undefined
  try {
    if (new URL(configuredUrl).origin !== new URL(String(targetUrl)).origin) return undefined
  } catch {
    return undefined
  }
  const envName = String(config?.acpHttpTokenEnv ?? '').trim()
  if (envName) {
    const value = env?.[envName]
    if (typeof value === 'string' && value.length > 0) return value
  }
  if (typeof config?.acpHttpToken === 'string' && config.acpHttpToken) return config.acpHttpToken
  return undefined
}

async function readRawSlice(absPath, line, limit) {
  const raw = await readFile(absPath, 'utf8')
  if (line === undefined && limit === undefined) return raw
  const lines = raw.split('\n')
  const start = positiveIntOr(line, 1) - 1
  const end = limit === undefined ? lines.length : start + Math.max(0, Math.floor(Number(limit) || 0))
  return lines.slice(start, end).join('\n')
}

async function raceAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return 'n'
  let onAbort = () => {}
  const aborted = new Promise(resolve => {
    onAbort = () => resolve('n')
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([promise, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function kindLabel(kind) {
  const labels = {
    read: '读取文件', edit: '修改文件', delete: '删除文件', move: '移动文件',
    execute: '执行命令', fetch: '发起网络请求', search: '搜索', think: '思考/推理',
  }
  return labels[kind] ?? `执行操作（${kind}）`
}

export async function createAcpHostBridge(ctx: any = {}, {
  runnerName = 'runner',
  cwd,
  requestedCwd,
  readOnly = false,
  allowedRoots = null,
  writeRoot = '',
}: any = {}) {
  const base = path.resolve(String(cwd || ctx?.cwd || process.cwd()))
  const boundary = ctx?.workspaceBoundary ?? null
  const effectiveWriteRoot = path.resolve(base, String(writeRoot || boundary?.workspaceRoot || '.').trim() || '.')
  const boundaryReadRoots = (Array.isArray(boundary?.readRoots) ? boundary.readRoots : []).map(item => path.resolve(base, String(item)))
  const readAllowedRoots = Array.isArray(allowedRoots) && allowedRoots.length > 0
    ? allowedRoots.map(item => path.resolve(base, String(item)))
    : [...new Set([effectiveWriteRoot, ...boundaryReadRoots])]
  const effectiveReadOnly = readOnly === true || boundary?.readOnly === true

  const ctxRequestPermission = typeof ctx?.requestPermission === 'function'
    ? opts => ctx.requestPermission(opts)
    : typeof ctx?.ask === 'function'
      ? opts => ctx.ask(opts.question)
      : null
  const unattended = ctx?.unattended === true
  const canPrompt = !unattended && typeof ctxRequestPermission === 'function'
  const promptSignal = ctx?.signal

  const logAcp = async (event, data) => {
    try {
      if (typeof ctx?.logLedger === 'function') await ctx.logLedger(event, data)
    } catch {
      // 账本旁路写失败不能改变权限决策本身。
    }
  }

  // cwd 必须在允许根内；只有交互宿主且用户在提示卡上显式同意时，才为本次运行扩大到批准目录。
  let sessionCwd
  const candidateCwd = path.resolve(base, String(requestedCwd ?? base))
  try {
    sessionCwd = await resolveInsideAny(readAllowedRoots, candidateCwd)
  } catch (error) {
    if (!canPrompt) {
      throw new Error(
        `[workspace_boundary] AcpCall 工作目录 ${candidateCwd} 不在允许的根范围内（${readAllowedRoots.join('、')}），已拒绝启动 runner。`,
      )
    }
    const answer = await raceAbort(ctxRequestPermission({
      toolName: `AcpCwd:${runnerName}`,
      input: { cwd: candidateCwd, allowedRoots: readAllowedRoots },
      allowAlways: false,
      question: `外部 ACP runner「${runnerName}」请求在允许根之外的工作目录运行：${candidateCwd}\n（允许根：${readAllowedRoots.join('、')}；仅本次运行生效）[y/N]`,
    }), promptSignal)
    const approved = ['y', 'yes', 'a'].includes(String(answer ?? '').trim().toLowerCase())
    await logAcp('acp_permission', {
      action: approved ? 'allow' : 'deny',
      name: 'AcpCall',
      runner: runnerName,
      kind: 'cwd',
      source: 'user-cwd-scope',
      digest: digestOf(candidateCwd),
      reason: approved ? '用户批准本次在指定工作目录运行' : '工作目录超出允许根且未获用户批准',
      command: candidateCwd.slice(0, 160),
    })
    if (!approved) {
      throw new Error(`[workspace_boundary] AcpCall 工作目录 ${candidateCwd} 超出允许根，用户未批准扩大范围（${error.message}）`)
    }
    sessionCwd = candidateCwd
  }

  const onPermission = async (params, signal = promptSignal) => {
    const toolCall = params?.toolCall && typeof params.toolCall === 'object' ? params.toolCall : {}
    const kind = String(toolCall.kind ?? 'other').toLowerCase()
    const rawInput = toolCall.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput : {}
    const commandText = typeof rawInput.command === 'string' ? rawInput.command : ''
    const locPath = Array.isArray(toolCall.locations) && toolCall.locations[0]?.path ? String(toolCall.locations[0].path) : ''
    const pathText = typeof rawInput.file_path === 'string' ? rawInput.file_path : typeof rawInput.path === 'string' ? rawInput.path : locPath
    const digest = digestOf(`${kind}:${commandText || pathText}:${toolCall.title ?? ''}`)
    const summary = redactSecrets(String(commandText || pathText || toolCall.title || '(无摘要)')).replace(/\s+/g, ' ').slice(0, 160)
    const baseEvent = { name: 'AcpCall', runner: runnerName, kind, digest, command: summary }

    const bridgeMode = ctx?.mode ?? ctx?.config?.permissionMode ?? 'default'
    const guardTool = kind === 'execute' ? 'Bash' : kind === 'read' ? 'Read' : 'Edit'
    const guardInput = kind === 'execute' ? { command: commandText || summary } : { file_path: pathText || summary }
    const builtinGuard = guardToolUse(guardTool, guardInput)

    if (effectiveReadOnly) {
      await logAcp('acp_permission', { ...baseEvent, action: 'deny', source: 'read-only', reason: '只读通道硬拒一切远端权限请求' })
      return selectAcpPermissionOutcome(params, false)
    }

    // 内置安全守卫 deny 与 workspaceRoot 文件写硬边界都先于权限模式与用户弹窗：bypassPermissions 也不能越过。
    if (builtinGuard?.action === 'deny') {
      await logAcp('acp_permission', { ...baseEvent, action: 'deny', source: 'builtin-guard', reason: builtinGuard.reason })
      return selectAcpPermissionOutcome(params, false)
    }

    const writePaths = []
    if (!READ_LIKE_KINDS.has(kind)) {
      if (pathText) writePaths.push(pathText)
      if (Array.isArray(toolCall.locations)) {
        for (const loc of toolCall.locations) if (loc?.path && !writePaths.includes(String(loc.path))) writePaths.push(String(loc.path))
      }
    }
    for (const p of writePaths) {
      const abs = path.resolve(sessionCwd, p)
      try {
        await resolveInside(effectiveWriteRoot, abs)
        await assertWritableTarget(effectiveWriteRoot, abs)
      } catch (error) {
        await logAcp('acp_permission', {
          ...baseEvent, action: 'deny', source: 'workspace-boundary',
          command: abs.slice(0, 160),
          reason: `目标 ${abs} 超出可写根 ${effectiveWriteRoot}：${error.message}`,
        })
        return selectAcpPermissionOutcome(params, false)
      }
    }

    if (!canPrompt) {
      const allowed = unattendedAllowsAcpKind(kind, ctx?.unattendedGrant, bridgeMode) && builtinGuard?.action !== 'ask'
      await logAcp('acp_permission', {
        ...baseEvent,
        action: allowed ? 'allow' : 'deny',
        source: allowed ? 'unattended-grant' : 'unattended-default-deny',
        reason: allowed ? '命中宿主显式无人值守授权白名单（仅 allow_once）' : '无人值守下默认拒绝外部 runner 权限请求',
      })
      return selectAcpPermissionOutcome(params, allowed)
    }

    // 复用宿主权限模型（default 逐次问、acceptEdits 只放编辑、bypassPermissions 放界内非守卫拒绝项、plan 拒写），
    // 但远端只能拿到 allow_once：即使宿主输入 a 也绝不给 runner 返回 allow_always，也不写 Agent.autoApprove。
    const mappedTool = kind === 'execute' ? 'Bash' : kind === 'read' || kind === 'search' || kind === 'think' ? 'Read' : kind === 'fetch' ? 'WebFetch' : 'Edit'
    const mappedInput = kind === 'execute' ? { command: commandText || summary } : pathText ? { file_path: path.resolve(sessionCwd, pathText) } : { path: summary }
    let allowed = false
    let reason = ''
    try {
      const verdict: any = await authorize({
        toolName: mappedTool,
        input: mappedInput,
        mode: bridgeMode,
        readOnly: mappedTool === 'Read',
        registry: ctx?.registry,
        ask: async () => {
          const question =
            `外部 ACP runner「${runnerName}」请求${kindLabel(kind)}：${summary} [${digest.slice(0, 8)}]` +
            `${builtinGuard?.action === 'ask' ? `\n守卫提醒：${builtinGuard.reason}` : ''}\n（仅本次允许，不记永久授权）[y/N]`
          const answer = await raceAbort(ctxRequestPermission({
            toolName: `AcpPermission:${runnerName}`,
            input: { kind, summary, digest },
            allowAlways: false,
            question,
          }), signal)
          const norm = String(answer ?? '').trim().toLowerCase()
          return ['y', 'yes', 'a'].includes(norm) ? 'y' : 'n'
        },
      })
      allowed = verdict === true || verdict?.remember === true
      reason = allowed ? '宿主权限判定放行（映射为 allow_once）' : '用户拒绝了本次外部 runner 权限请求'
    } catch (error) {
      allowed = false
      reason = `宿主权限判定拒绝：${error.message}`
    }
    await logAcp('acp_permission', { ...baseEvent, action: allowed ? 'allow' : 'deny', source: `host-authorize:${bridgeMode}`, reason })
    return selectAcpPermissionOutcome(params, allowed)
  }

  const bridgeMode = ctx?.mode ?? ctx?.config?.permissionMode ?? 'default'
  const fallbackAuthorize = async (toolName, input) => {
    try {
      const verdict: any = await authorize({
        toolName,
        input,
        mode: bridgeMode,
        registry: ctx?.registry,
        ask: async ({ question }: any) => {
          if (!canPrompt) return 'n'
          const answer = await raceAbort(ctxRequestPermission({ toolName, input, allowAlways: false, question }), promptSignal)
          return answer ?? 'n'
        },
      })
      if (verdict === true || verdict?.remember === true) return
      throw new Error('Permission denied by user')
    } catch (error) {
      throw new Error(`宿主权限拒绝 ${toolName}：${error.message}`)
    }
  }

  const fsBridge = {
    read: async (params: any = {}) => {
      if (!params?.path) throw new Error('fs/read_text_file 缺少 path')
      const abs = path.resolve(sessionCwd, String(params.path))
      try {
        await resolveInsideAny(readAllowedRoots, abs)
      } catch (error) {
        await logAcp('acp_fs', { action: 'read', runner: runnerName, ok: false, path: abs.slice(0, 200), reason: error.message })
        throw new Error(`[workspace_boundary] 拒绝 ACP 读取 ${abs}：${error.message}（允许只读根：${readAllowedRoots.join('、')}）`)
      }
      if (typeof ctx?.runTool === 'function') {
        const gate = await ctx.runTool({
          type: 'tool_use',
          id: `acp-read-${Date.now()}-${randomBytes(4).toString('hex')}`,
          name: 'Read',
          input: { file_path: abs },
        })
        if (gate?.is_error) throw new Error(String(gate.content ?? '宿主拒绝读取文件'))
      } else {
        await fallbackAuthorize('Read', { file_path: abs })
      }
      const content = await readRawSlice(abs, params?.line, params?.limit)
      await logAcp('acp_fs', { action: 'read', runner: runnerName, ok: true, path: abs.slice(0, 200) })
      return content
    },

    write: async (params: any = {}) => {
      // 只读通道在任何权限判断与权限模式之前硬拒：bypassPermissions 与 autoApprove 都不能越过。
      if (effectiveReadOnly) {
        await logAcp('acp_fs', { action: 'write', runner: runnerName, ok: false, reason: 'read-only' })
        throw new Error(`runner "${runnerName}" 处于只读模式，拒绝写文件`)
      }
      if (!params?.path) throw new Error('fs/write_text_file 缺少 path')
      const abs = path.resolve(sessionCwd, String(params.path))
      try {
        await resolveInside(effectiveWriteRoot, abs)
        await assertWritableTarget(effectiveWriteRoot, abs)
      } catch (error) {
        await logAcp('acp_fs', { action: 'write', runner: runnerName, ok: false, path: abs.slice(0, 200), reason: error.message })
        throw new Error(
          `[workspace_boundary] 拒绝 ACP 写文件 ${abs}：${error.message}（可写根目录 workspaceRoot 是 ${effectiveWriteRoot}；` +
            'bypassPermissions、autoApprove 或权限弹窗确认均不能越过该边界）',
        )
      }

      if (typeof ctx?.runTool === 'function') {
        const res = await ctx.runTool({
          type: 'tool_use',
          id: `acp-write-${Date.now()}-${randomBytes(4).toString('hex')}`,
          name: 'Write',
          input: { file_path: abs, content: String(params?.content ?? '') },
        })
        if (res?.is_error) {
          await logAcp('acp_fs', { action: 'write', runner: runnerName, ok: false, path: abs.slice(0, 200), reason: String(res.content ?? '').slice(0, 200) })
          throw new Error(String(res.content ?? '宿主拒绝写文件'))
        }
      } else {
        await fallbackAuthorize('Write', { file_path: abs, content: String(params?.content ?? '') })
        await executeTool('Write', { file_path: abs, content: String(params?.content ?? '') }, { ...ctx, cwd: sessionCwd, config: ctx?.config ?? {} })
      }
      await logAcp('acp_fs', { action: 'write', runner: runnerName, ok: true, path: abs.slice(0, 200) })
    },
  }

  return {
    sessionCwd,
    allowedRoots: readAllowedRoots,
    writeRoot: effectiveWriteRoot,
    readOnly: effectiveReadOnly,
    onPermission,
    fsBridge,
  }
}
