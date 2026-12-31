

import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import { editTool, writeTool } from './file-edit-tools.ts'
import { createSymbolTools } from './symbol-tools.ts'
import { resolveRgPath, runRipgrep } from './ripgrep.ts'
import { wrapWithSandbox } from './sandbox.ts'
import { dockerArgv, dockerCleanupArgv, dockerContainerName, resolveContainerNetwork, resolveStrictContainerNetwork, sshArgv, sshRemoteKillArgv } from '../core/exec-backend.ts'
import { bashPreflight, resolveExecution } from './execution.ts'
import { createBoundedBytes, decodeProcessOutput, terminateProcessTree } from './process-utils.ts'
import { WEB_TOOLS } from './web-tools.ts'
import { DB_TOOLS } from './db-tools.ts'
import { DATA_TOOLS } from './data-tools.ts'
import { prepareToolInput, resolveSchemaMode } from '../core/tool-schema.ts'
import { isToolResultEnvelope } from '../core/tool-result.ts'
import { formatUnknownToolError, indexToolForm } from '../core/tool-aci.ts'
import { ACI_TOOLS } from './aci-tools.ts'
import { createMemoryTool } from './memory-tool.ts'
import { createGoalTool } from './goal-tool.ts'
import { createQuestionTool } from './question-tool.ts'
import { createRecallTool } from './session-recall.ts'
import { createDigestTool } from './digest.ts'
import { projectProfile } from './project-profile.ts'
import { checkPort, findFreePort, findPidByPort, killPid, listListeningPorts } from './ports.ts'
import { createAdvisorTool } from './advisor.ts'
import { normalizeShellCommand } from './shell-command.ts'
import { selectShell } from './shell-runtime.ts'
import { mediaReferencesFromPaths } from './media.ts'
import { headTailPreview } from '../core/tool-output.ts'
import { normalizeEol } from '../core/eol.ts'
import { formatLongBashOutput } from './bash-output.ts'
import { initToolRegistry, TOOL_BY_NAME, registerTool, createToolRegistry, toolDefinitions } from './tool-registry.ts'
import { resolveWorkspaceReadPath, displayToolPath } from './workspace-roots.ts'

export { TOOL_BY_NAME, registerTool, createToolRegistry, toolDefinitions }

const MAX_OUTPUT = 30_000
const BASH_CAPTURE_BYTES = 4 * 1024 * 1024
const READ_LINE_LIMIT = 2000
const SKIP_DIRS = new Set(['node_modules', '.git', '.geini', '.backup', 'dist', 'build', '.next', '__pycache__'])

function truncate(text, limit = MAX_OUTPUT) {
  return headTailPreview(text, limit).text
}

function globToRegExp(pattern) {
  let out = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        i++
        if (pattern[i + 1] === '/') {
          i++
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      out += '\\' + ch
    } else {
      out += ch
    }
  }
  return new RegExp(`^${out}$`)
}

async function walk(root, onFile) {
  // 先 stat 判断类型：path 指向单个文件时直接访问该文件，不能对文件 readdir 触发 ENOTDIR。
  const info = await stat(root)
  if (info.isFile()) {
    await onFile(root)
    return
  }
  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      await walk(path.join(root, entry.name), onFile)
    } else if (entry.isFile()) {
      await onFile(path.join(root, entry.name))
    }
  }
}

async function readTool(input, ctx) {
  const file = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.file_path)
  const offset = Math.max(0, Math.floor((input.offset ?? 1) - 1))
  const limit = Math.max(0, Math.floor(input.limit ?? READ_LINE_LIMIT))
  const selected = []
  let total = 0
  const lines = readline.createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  })

  for await (const line of lines) {
    const lineNumber = total + 1
    total = lineNumber
    if (lineNumber > offset && selected.length < limit) selected.push(`${lineNumber}\t${line}`)
  }

  if (!ctx.readFiles) ctx.readFiles = new Set()
  ctx.readFiles.add(file)
  const numbered = selected.join('\n')
  const note =
    total > offset + limit
      ? `\n\n[... ${total - offset - limit} more lines; use offset=${offset + limit + 1} ...]`
      : ''
  return truncate(numbered + note)
}

async function globTool(input, ctx) {
  const root = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.path ?? '.')
  const rootIsFile = (await stat(root)).isFile()
  const re = globToRegExp(input.pattern)
  const matches = []
  await walk(root, async file => {
    const rel = displayToolPath(ctx.cwd, file)
    const rootRel = rootIsFile ? path.basename(file) : path.relative(root, file).split(path.sep).join('/')
    if (re.test(rel) || re.test(rootRel)) matches.push(rel)
  })
  matches.sort()
  if (matches.length === 0) return `No files matched ${input.pattern} under ${root}`
  return truncate(matches.join('\n'))
}

async function grepBuiltin(input, ctx) {
  const root = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.path ?? '.')
  const rootIsFile = (await stat(root)).isFile()
  const flags = input['-i'] ? 'i' : ''
  const re = new RegExp(input.pattern, flags)
  const globRe = input.glob ? globToRegExp(input.glob) : null
  const mode = input.output_mode ?? 'content'
  const headLimit = input.head_limit ?? 100
  const hits = []

  await walk(root, async file => {
    const rel = displayToolPath(ctx.cwd, file)
    // 文件作为 root 时 path.relative(root, file) 是空串，glob 过滤必须退回文件名本身。
    const rootRel = rootIsFile ? path.basename(file) : path.relative(root, file).split(path.sep).join('/')
    if (globRe && !globRe.test(rel) && !globRe.test(rootRel)) return
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch {
      return
    }
    if (text.includes('\0')) return
    const source = normalizeEol(text)

    let fileCount = 0
    if (input.multiline) {
      const multiRe = new RegExp(input.pattern, `${flags}gs`)
      for (const match of source.matchAll(multiRe)) {
        fileCount++
        if (mode === 'content' && hits.length < headLimit) {
          const startLine = source.slice(0, match.index).split('\n').length
          const snippet = match[0].replace(/\s+/g, ' ').trim().slice(0, 200)
          hits.push(`${rel}:${startLine}:${snippet}`)
        }
        if (mode === 'content' && hits.length >= headLimit) break
      }
    } else {
      const lines = source.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue
        fileCount++
        if (mode === 'content' && hits.length < headLimit) {
          hits.push(`${rel}:${i + 1}:${lines[i]}`)
        }
      }
    }
    if (mode === 'files_with_matches' && fileCount > 0 && hits.length < headLimit) {
      hits.push(rel)
    } else if (mode === 'count' && fileCount > 0 && hits.length < headLimit) {
      hits.push(`${rel}:${fileCount}`)
    }
  })

  if (hits.length === 0) return `No matches for /${input.pattern}/ under ${root}`
  return truncate(hits.join('\n'))
}

async function grepTool(input, ctx) {
  const rgPath = await resolveRgPath()
  const resolvedPath = input.path === undefined ? null : await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.path)
  const relToCwd = resolvedPath ? path.relative(ctx.cwd, resolvedPath) : ''
  const useAbs = Boolean(resolvedPath && (relToCwd.startsWith('..') || path.isAbsolute(relToCwd)))
  const target = useAbs ? { ...input, path: resolvedPath } : input
  if (rgPath && !(target.path !== undefined && target.glob)) {
    try {
      return await runRipgrep(target, { cwd: ctx.cwd, rgPath })
    } catch {
    }
  }
  return grepBuiltin(input, ctx)
}

export function buildBashCommand(command, { cwd, shell: requestedShell = 'auto', sandbox = null, execution = null, runId = '', timeoutMs = 0 }: any = {}) {
  const exec = execution ?? { backend: 'local', available: true }
  let remote: any = null
  if (exec.backend === 'docker') {
    const strict = exec.docker?.securityProfile === 'strict'
    const network = strict ? resolveStrictContainerNetwork(exec) : resolveContainerNetwork(exec, sandbox)
    const name = strict ? dockerContainerName(runId || `t${Date.now().toString(36)}`) : ''
    remote = {
      command: 'docker',
      args: dockerArgv({ command, cwd, network, runId }, exec.docker),
      detached: false,
      sandboxed: false,
      dockerRun: strict && name ? { name, runId: runId || name } : null,
    }
  } else if (exec.backend === 'ssh') {
    remote = {
      command: 'ssh',
      args: sshArgv({ command, target: exec.ssh.target, port: exec.ssh.port, workdir: exec.ssh.workdir || '', runId, timeoutMs }),
      detached: false,
      sandboxed: false,
      sshRun: runId ? { runId, target: exec.ssh.target, port: exec.ssh.port } : null,
    }
  }
  const shell = selectShell(command, { requested: requestedShell })
  // 沙箱只包"真的要走 shell"的那条路径；远端后端自带容器/远端 shell，不再叠本地沙箱。
  if (remote) return remote
  return shell.kind === 'cmd'
    ? { command: normalizeShellCommand(command), args: null, detached: false, sandboxed: false }
    : wrapWithSandbox({ command: shell.command, args: ['-c', command], cwd, detached: shell.kind === 'posix' }, sandbox)
}

// 超时/取消后的远端清理：docker rm -f 或 ssh 按 pgid 终止进程组。返回 true 表示清理已确认。
function runCleanupProcess(command, args, timeoutMs = 4000) {
  return new Promise<boolean>(resolve => {
    let settled = false
    let timer: any = null
    const finish = ok => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(ok)
    }
    let child
    try {
      child = spawn(command, args, { windowsHide: true, stdio: 'ignore' })
    } catch {
      resolve(false)
      return
    }
    timer = setTimeout(() => {
      try { terminateProcessTree(child) } catch { /* 清理命令自身超时：按未确认处理 */ }
      finish(false)
    }, timeoutMs)
    timer.unref?.()
    child.on('error', () => finish(false))
    child.on('close', code => finish(code === 0))
  })
}

function runBash(command, { cwd, timeout, shell: requestedShell = 'auto', allowBackground = false, sandbox = null, execution = null }) {
  const effectiveTimeout = timeout ?? 120_000
  return new Promise(resolve => {
    const runId = `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const wrapped = buildBashCommand(command, { cwd, shell: requestedShell, sandbox, execution, runId, timeoutMs: effectiveTimeout })
    const child = wrapped.args === null
      ? spawn(wrapped.command, { cwd, env: process.env, windowsHide: true, shell: true })
      : spawn(wrapped.command, wrapped.args, { cwd, env: process.env, windowsHide: true, detached: wrapped.detached })

    // 按字节收集，等子进程结束后再逐行判断 UTF-8 / GBK：cmd 与 javac 的中文
    // 报错是 GBK，而多数现代 CLI 是 UTF-8，只在开头猜编码会把其中一种弄成乱码。
    // 采集缓冲放宽到单流 4 MiB，把完整输出交给 bashTool 归档到文件后再做头尾预览；
    // 不能在子进程结束前先截到 30k，否则归档文件拿到的也是丢掉中段的残文。
    const stdout = createBoundedBytes(BASH_CAPTURE_BYTES)
    const stderr = createBoundedBytes(BASH_CAPTURE_BYTES)
    child.stdout?.on('data', chunk => stdout.add(chunk))
    child.stderr?.on('data', chunk => stderr.add(chunk))
    const timeoutMs = timeout ?? 120_000
    const startedAt = Date.now()
    let killed = false
    let settled = false
    let backgrounded = false
    let settleBackground = null
    let forcedFinish = null
    let cleanupInfo: any = null
    let pendingCleanup: Promise<void> | null = null
    let cleanupFinished = false
    let pendingCode: any = null

    const decoded = buffer => decodeProcessOutput(buffer.buffer)

    const collect = code => {
      const parts = []
      const outText = decoded(stdout)
      const errText = decoded(stderr)
      if (outText.trim()) parts.push(outText.trimEnd())
      if (errText.trim()) parts.push(`[stderr]\n${errText.trimEnd()}`)
      if (stdout.truncated || stderr.truncated) {
        parts.push('[capture limit] 输出超过单流 4 MiB 采集缓冲，超出部分未保留；长日志请重定向到文件后用 Read 分页读取')
      }
      return { parts, code }
    }

    const finish = (code, error = null) => {
      if (settled) return
      // 远端清理是一次异步往返：close/兜底定时器先到时先记住退出码，等清理结果出来再收尾。
      if (!error && killed && pendingCleanup && !cleanupFinished) {
        pendingCode = code
        return
      }
      settled = true
      clearTimeout(timer)
      if (forcedFinish) clearTimeout(forcedFinish)
      if (error) {
        resolve({ text: truncate(`[spawn error] ${error.message}`), background: null, cleanup: null })
        return
      }
      const { parts } = collect(code)
      if (killed) parts.push(`[killed after ${timeoutMs}ms]`)
      // 沙箱里的失败常长成 EROFS / EACCES：不说清是被沙箱挡的，模型会当成环境坏了去瞎猜。
      if (wrapped.sandboxed && code !== 0) {
        parts.push(`[sandbox] 该命令在 bwrap 内执行：根只读，只有工作区与临时目录可写${sandbox?.network !== 'host' ? '，且无网络' : ''}`)
      }
      // 容器/远端进程超时被终止后，清理是否真正完成必须如实回报，不能默认它已经没了。
      if (cleanupInfo) {
        if (cleanupInfo.kind === 'docker') {
          parts.push(cleanupInfo.confirmed
            ? `[docker] 容器 ${cleanupInfo.name} 清理已确认（docker rm -f 成功）`
            : `[docker] 容器 ${cleanupInfo.name} 清理未确认：请手动执行 docker rm -f ${cleanupInfo.name}`)
        } else {
          parts.push(cleanupInfo.confirmed
            ? '[ssh] 远端进程组清理已确认（remote_cleanup: confirmed）'
            : `[ssh] 远端进程可能仍在运行（remote_cleanup: unverified）：请登录 ${cleanupInfo.target} 检查并终止遗留进程`)
        }
      }
      parts.push(`[exit code: ${code}]`)
      resolve({ text: parts.join('\n'), background: null, cleanup: cleanupInfo })
    }

    const timer = setTimeout(() => {
      if (settled) return
      // 超时后不杀进程：把"等待"从这一轮摘出去，进程结束时由宿主把输出回注成一条隐藏消息。
      if (allowBackground) {
        settled = true
        backgrounded = true
        clearTimeout(timer)
        // 父进程先退出时不该被这个后台子进程吊住；同时保留 close 事件用于回注。
        try {
          (child as any).unref()
          (child.stdout as any)?.unref?.()
          (child.stderr as any)?.unref?.()
        } catch {
          // unref 只是尽力而为，失败时进程仍会随子进程结束才退出。
        }
        resolve({
          text: `[background] 命令超过 ${timeoutMs}ms 仍在运行，已转入后台。不要轮询：它结束时宿主会把输出作为一条隐藏消息注入本会话，你继续做别的事。`,
          background: {
            command,
            startedAt,
            completion: new Promise(done => {
              settleBackground = done
            }),
          },
        })
        return
      }
      killed = true
      terminateProcessTree(child)
      child.stdin?.destroy()
      child.stdout?.destroy()
      child.stderr?.destroy()
      if (wrapped.dockerRun || wrapped.sshRun) {
        // strict 容器 / ssh 远端任务在本地客户端被杀后未必立刻退出：发远端清理并如实记录是否确认。
        const cleanup = async () => {
          if (wrapped.dockerRun) {
            const confirmed = await runCleanupProcess('docker', dockerCleanupArgv(wrapped.dockerRun.name))
            cleanupInfo = { kind: 'docker', name: wrapped.dockerRun.name, runId, confirmed }
          } else if (wrapped.sshRun) {
            const confirmed = await runCleanupProcess('ssh', sshRemoteKillArgv(wrapped.sshRun))
            cleanupInfo = { kind: 'ssh', target: wrapped.sshRun.target, runId, confirmed, remoteCleanup: confirmed ? 'confirmed' : 'unverified' }
          }
        }
        forcedFinish = setTimeout(() => finish(null), 8_000)
        forcedFinish.unref?.()
        pendingCleanup = cleanup().catch(() => {
          // 清理过程本身异常：cleanupInfo 保持 null，按未确认收尾。
        }).finally(() => {
          cleanupFinished = true
          if (settled) return
          if (forcedFinish) clearTimeout(forcedFinish)
          const code = pendingCode ?? null
          forcedFinish = setTimeout(() => finish(code), 200)
          forcedFinish.unref?.()
        })
      } else {
        // close 会在进程树及其 stdio 真正退出后触发；立即 finish 会让调用方在进程仍持有 cwd 时继续。
        forcedFinish = setTimeout(() => finish(null), 1_000)
        forcedFinish.unref?.()
      }
    }, timeoutMs)

    child.on('close', code => {
      if (backgrounded) {
        const { parts } = collect(code)
        parts.push(`[exit code: ${code}]`)
        settleBackground?.({ code, output: parts.join('\n'), durationMs: Date.now() - startedAt })
        return
      }
      finish(code)
    })
    child.on('error', error => finish(null, error))
  })
}

async function bashTool(input, ctx) {
  // 工具层兜底：不经过 Agent.runTool 的直接调用（子代理、脚本、测试）同样不能绕过 require 或不可用的执行后端。
  const preflight = bashPreflight(ctx?.config, ctx?.sandbox, ctx?.execution, 'Bash')
  if (preflight) return preflight.reason
  const deadline = Number(ctx.deadline) || 0
  const remaining = deadline > 0 ? deadline - Date.now() : null
  if (remaining !== null && remaining <= 0) throw new Error('本轮墙钟预算已用尽，不再启动新的 Bash 命令')
  // 前台最多等 10 分钟（默认 2 分钟）：模型传超大 timeout 会把主循环挂半小时以上；超时后任务可转后台继续跑。
  const inputTimeout = input.timeout === undefined || input.timeout === null ? undefined : Math.min(600_000, Math.max(1, Number(input.timeout) || 120_000))
  const timeout = remaining === null ? inputTimeout : Math.max(1, Math.min(inputTimeout ?? 120_000, remaining))
  // 只有"工具自己的超时"才转后台：被本轮墙钟预算掐断的命令必须当场结束，
  // 否则预算墙就形同虚设。并发上限由宿主给，超了就当普通超时处理。
  // 没写 timeout 等于默认 120s；不能拿 0 去比 remaining，否则墙钟 < 120s 时任何命令都会被误判成"用户自己设了更短的超时"。
  const requestedTimeout = inputTimeout ?? 120_000
  const execStatus = ctx?.execution ?? resolveExecution(ctx?.config?.execution)
  // 远端后端（docker/ssh）不转后台：客户端脱手后容器/远端进程失去监控与清理句柄，
  // 超时必须当场终止并走远端清理，而不是裸 unref 后承诺“结束会回注”。
  const remoteBackend = execStatus?.backend === 'docker' || execStatus?.backend === 'ssh'
  const allowBackground =
    !remoteBackend
    && typeof ctx?.startBackground === 'function'
    && (typeof ctx?.canBackground !== 'function' || ctx.canBackground())
    && (remaining === null || requestedTimeout < remaining)
  const result: any = await runBash(input.command, {
    cwd: ctx.cwd,
    timeout,
    shell: input.shell,
    allowBackground,
    sandbox: ctx?.sandbox ?? null, execution: execStatus,
  })
  if (result.cleanup) {
    const event = result.cleanup.kind === 'docker' ? 'docker_cleanup' : 'remote_cleanup'
    await ctx?.logLedger?.(event, {
      runId: result.cleanup.runId,
      confirmed: result.cleanup.confirmed,
      ...(result.cleanup.name ? { container: result.cleanup.name } : {}),
      ...(result.cleanup.target ? { target: result.cleanup.target } : {}),
      ...(result.cleanup.remoteCleanup ? { remoteCleanup: result.cleanup.remoteCleanup } : {}),
    })
  }
  if (remaining !== null && Date.now() >= deadline && result.text.includes('[killed after')) {
    throw new Error(`Bash 超过本轮墙钟预算，已在剩余 ${timeout}ms 额度内中止`)
  }
  if (result.background) {
    const handle = ctx.startBackground({ command: input.command, ...result.background })
    if (handle) return backgroundToolResult(handle, result.text)
  }
  const text = result.text
  return text.length <= MAX_OUTPUT ? text : formatLongBashOutput(text, ctx, MAX_OUTPUT)
}

// 媒体工具不能把几 MB 的 base64 塞进 tool_result 文本里：那会烧掉上下文，模型也读不懂。
// 用独立的标记把引用交给 Agent，由消息装配阶段展开成 provider 原生的媒体块。
const MEDIA_RESULT = Symbol('geini.mediaResult')

export function mediaToolResult(refs, text) {
  return { [MEDIA_RESULT]: true, text, media: refs }
}

export function isMediaToolResult(value) {
  return Boolean(value && value[MEDIA_RESULT] === true)
}

// 转后台的 Bash 结果：文本照常进 tool_result，句柄交给宿主，等进程结束时回注。
const BACKGROUND_RESULT = Symbol('geini.backgroundResult')

export function backgroundToolResult(handle, text) {
  return { [BACKGROUND_RESULT]: true, text, handle }
}

export function isBackgroundToolResult(value) {
  return Boolean(value && value[BACKGROUND_RESULT] === true)
}

async function waitTool(input, ctx) {
  if (typeof ctx?.waitForBackground !== 'function') {
    throw new Error('Wait 只能等当前 Agent 启动的后台任务；请先用 Bash 的 timeout 把长命令转后台')
  }
  return ctx.waitForBackground({ handle: input?.handle, timeout: input?.timeout })
}

async function viewMediaTool(input, ctx) {
  const raw = String(input?.file_path ?? '').trim()
  if (!raw) throw new Error('file_path 不能为空：请给出要查看的图片、视频或音频文件路径')
  const file = await resolveWorkspaceReadPath(ctx?.cwd ?? process.cwd(), ctx?.subDirs, raw)
  const refs = await mediaReferencesFromPaths([file], ctx?.cwd ?? process.cwd())
  const ref = refs[0]
  return mediaToolResult(
    refs,
    `已加载 ${ref.kind} 附件 ${ref.name}（${ref.mediaType}，${ref.size} 字节），模型可以直接分析其内容。`,
  )
}

const TODO_STATUSES = new Set(['pending', 'in_progress', 'completed'])

async function todoTool(input, ctx) {
  const todos = Array.isArray(input.todos) ? input.todos : []
  ctx.todos = todos
  const lines = todos.map(t => {
    const mark = t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '
    return `[${mark}] ${t.content}`
  })
  // 不写 status 的清单在界面上只能全按「未开始」显示，进度条和计数永远停在 0。
  // 清单照常生效（否则用户连计划都看不到），但要把缺口明确告诉模型，让它下次补上。
  const missing = todos.filter(t => !TODO_STATUSES.has(t?.status)).length
  const note = missing
    ? `\n\n注意：${missing} 项没有写 status（必须是 pending / in_progress / completed 之一）。缺了它，界面只能把这些项显示成「未开始」，用户看到的是 0/${todos.length}。下次调用请给每一项都写上 status。`
    : ''
  return `Todos (${todos.length}):\n${lines.join('\n')}${note}`
}

async function projectProfileTool(input, ctx) {
  const dir = await resolveWorkspaceReadPath(ctx.cwd, ctx.subDirs, input.path ?? '.')
  return (await projectProfile(dir)).text
}

async function portCheckTool(input, ctx) {
  const host = String(input.host ?? '127.0.0.1').trim() || '127.0.0.1'
  const action = String(input.action ?? (input.port === undefined ? 'list' : 'check')).toLowerCase()
  if (action === 'list') {
    const rows = (await listListeningPorts()).sort((a, b) => a.port - b.port)
    if (rows.length === 0) return '没有读到监听中的 TCP 端口（netstat/lsof/ss 均不可用或确实为空）'
    return rows.slice(0, 200)
      .map(row => `tcp  ${row.address}:${row.port}  pid=${Number.isInteger(row.pid) ? row.pid : '?'}${row.process ? `  ${row.process}` : ''}`)
      .join('\n')
  }
  if (action === 'free') {
    const port = await findFreePort({ host })
    return `空闲端口：${port}（${host}）`
  }
  if (action !== 'check') throw new Error(`未知 action "${input.action}"：只支持 check、free、list`)
  const port = Number(input.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('port 必须是 1–65535 的整数')
  const timeoutMs = Math.min(Math.max(Number(input.timeoutMs) || 3000, 100), 30_000)
  const result: any = await checkPort({ host, port, timeoutMs })
  return `${host}:${port}  ${result.open ? 'OPEN' : 'CLOSED'}  (${result.elapsedMs}ms)${result.detail ? `  ${result.detail}` : ''}`
}

async function portKillTool(input) {
  let pid = Number(input.pid)
  if (!Number.isInteger(pid) || pid <= 0) {
    const port = Number(input.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('需要 port 或 pid 之一')
    const found = await findPidByPort(port)
    if (!found) throw new Error(`端口 ${port} 没有找到监听进程`)
    pid = found.pid
  }
  return killPid(pid)
}

function toolSearchTool({ names }, ctx) {
  const list = Array.isArray(names) ? names.map(name => String(name ?? '').trim()).filter(Boolean) : []
  if (list.length === 0) return '没有要查询的工具名。'
  const out = []
  for (const name of list) {
    const tool = ctx?.registry?.get?.(name) ?? TOOL_BY_NAME.get(name)
    if (!tool) {
      out.push(`## ${name}\n未注册。`)
      continue
    }
    // 子代理的工具集是收窄过的：查得到定义不等于调得动，不能从这里把 Task / Verify 漏出去。
    if (ctx?.allowedTools && !ctx.allowedTools.has(name)) {
      out.push(`## ${name}\n当前会话不可用。`)
      continue
    }
    out.push(`## ${name}\n${tool.description}\n\`\`\`json\n${JSON.stringify(tool.input_schema ?? {})}\n\`\`\``)
  }
  return out.join('\n\n')
}

export const TOOLS = [
  {
    name: 'Read',
    readOnly: true,
    description:
      'Read a text file. Returns numbered lines. Use offset/limit for large files.',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute or relative path' },
        offset: { type: 'number', description: '1-based first line' },
        limit: { type: 'number', description: 'Lines to return (default 2000)' },
      },
      required: ['file_path'],
    },
    run: readTool,
  },
  {
    name: 'ViewMedia',
    readOnly: true,
    description:
      'Load an image, video or audio file into the conversation so you can inspect it. The file is encoded as base64 and sent as native media blocks. Video is sampled into frames; audio needs an OpenAI-compatible model (Anthropic Messages has no audio input). Max 25 MiB per file.',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute or workspace-relative path to a media file' },
      },
      required: ['file_path'],
    },
    run: viewMediaTool,
  },
  {
    name: 'Write',
    description: 'Write a file, creating parent directories. Overwrites existing files.',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['file_path', 'content'],
    },
    run: writeTool,
  },
  {
    name: 'Edit',
    description:
      'Replace an exact string in a file. old_string must match exactly once unless replace_all is set.',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
        replace_all: { type: 'boolean' },
      },
      required: ['file_path', 'old_string', 'new_string'],
    },
    run: editTool,
  },
  {
    name: 'Glob',
    readOnly: true,
    description: 'Find files by glob pattern (supports *, **, ?). Returns relative paths.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        path: { type: 'string', description: 'Directory to search (default cwd)' },
      },
      required: ['pattern'],
    },
    run: globTool,
  },
  {
    name: 'Grep',
    readOnly: true,
    description:
      'Search file contents by regular expression. output_mode: content | files_with_matches | count.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        path: { type: 'string' },
        glob: { type: 'string', description: 'Only search files matching this glob' },
        output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] },
        '-i': { type: 'boolean', description: 'Case-insensitive' },
        head_limit: { type: 'number' },
      },
      required: ['pattern'],
    },
    run: grepTool,
  },
  {
    name: 'Bash',
    description: 'Run a shell command in the working directory. Windows auto-detects Git Bash for POSIX commands and cmd.exe for Windows syntax. Returns stdout, stderr and exit code.',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        description: { type: 'string' },
        shell: { type: 'string', enum: ['auto', 'git-bash', 'cmd'], description: 'Shell selection (default auto)' },
        timeout: { type: 'number', description: 'Milliseconds (default 120000; foreground wait capped at 600000, longer commands continue in background)' },
      },
      required: ['command'],
    },
    run: bashTool,
  },
  {
    name: 'Wait',
    readOnly: true,
    description:
      'Wait for a background handle started by Bash (for example bg-1). Returns when the job finishes, when the timeout is reached, or immediately when the user interjects. Prefer this over polling with Bash sleep.',
    input_schema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: 'Background handle returned by Bash, e.g. bg-1' },
        timeout: { type: 'number', description: 'Maximum wait in milliseconds (default 30000)' },
      },
      required: ['handle'],
    },
    run: waitTool,
  },
  {
    name: 'TodoWrite',
    readOnly: true,
    description:
      'Replace the task list. Every item MUST carry all three fields: content, status (pending|in_progress|completed) and activeForm. status is what drives the progress display — items without it are shown as not started, so the user sees 0 progress.',
    input_schema: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string' },
              status: { type: 'string', description: '必须是 pending / in_progress / completed 之一；漏写时清单仍生效，但工具结果会提醒补上' },
              activeForm: { type: 'string' },
            },
            required: ['content'],
          },
        },
      },
      required: ['todos'],
    },
    run: todoTool,
  },
  {
    name: 'ProjectProfile',
    readOnly: true,
    description:
      '读取工作区清单，返回项目类型与真实的构建/测试/Lint 命令。动手前先调用，别猜 package.json / Maven 命令。',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录，默认当前工作区' },
      },
      required: [],
    },
    run: projectProfileTool,
  },
  {
    name: 'PortCheck',
    readOnly: true,
    description:
      '本地端口：check 探测某端口是否监听；free 找一个空闲端口；list 列出所有监听端口与 PID。',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['check', 'free', 'list'], description: '默认：给了 port 就是 check，否则 list' },
        host: { type: 'string', description: '主机，默认 127.0.0.1' },
        port: { type: 'number', description: '端口号 1–65535' },
        timeoutMs: { type: 'number', description: 'check 超时毫秒，默认 3000' },
      },
      required: [],
    },
    run: portCheckTool,
  },
  {
    name: 'PortKill',
    readOnly: false,
    description: '结束占用端口的进程：给 port 或 pid。会触发权限确认。',
    input_schema: {
      type: 'object',
      properties: {
        port: { type: 'number', description: '按端口找监听进程' },
        pid: { type: 'number', description: '直接指定进程号' },
      },
      required: [],
    },
    run: portKillTool,
  },
  createMemoryTool(),
  createGoalTool(),
  createAdvisorTool(),
  createQuestionTool(),
  createRecallTool(),
  createDigestTool(),
  {
    name: 'ToolSearch',
    readOnly: true,
    description:
      '取回工具的完整参数定义（含可选参数）。MCP 工具与精简参数表下的内置工具在清单里只有部分参数，调用前先用它查完整 schema；一次可以查多个。',
    input_schema: {
      type: 'object',
      properties: {
        names: { type: 'array', items: { type: 'string' }, description: '工具名列表' },
      },
      required: ['names'],
    },
    run: toolSearchTool,
  },
  ...createSymbolTools(),
  ...ACI_TOOLS,
  ...WEB_TOOLS,
  ...DB_TOOLS,
  ...DATA_TOOLS,
]

// 全局表只服务旧导入与内置/助理工具；runtime 的工具注册表见 tool-registry.ts。
initToolRegistry(TOOLS)

// MCP 工具的完整 schema 动辄几千 token，而一次任务里绝大多数从没被调用过。清单里只留名称和
// 一句话说明，模型要用时用 ToolSearch 取回完整定义——工具本身不增不减，前缀缓存不会被打爆，
// 模型也不会引用到一个已经不在清单里的工具。
export function toolIndexForm(tool, compact = false) {
  return indexToolForm(tool, { compactBuiltins: compact === true })
}

export async function executeTool(name, input, ctx) {
  const tool = ctx?.registry?.get?.(name) ?? TOOL_BY_NAME.get(name)
  if (!tool) {
    const all = (ctx?.registry?.list?.() ?? TOOLS).map(entry => entry.name)
    throw new Error(formatUnknownToolError(name, all))
  }
  let effectiveInput = input ?? {}
  if (ctx?.skipPrecheckAlreadyDone !== true) {
    const prepared = prepareToolInput(tool, effectiveInput, { coerce: ctx?.config?.inputCoercion !== false })
    if (ctx?.config?.toolSchemaPrecheck !== false && !prepared.ok) {
      if (resolveSchemaMode(tool, ctx?.config) === 'warn') {
        // warn 回退：不阻断执行，但必须留审计账本，不能悄悄吞掉 schema 与实现的偏差。
        try {
          await ctx?.logLedger?.('schema_precheck_warn', {
            name: tool.name,
            mode: 'warn',
            totalErrors: prepared.totalErrors,
            fields: prepared.errors.map(err => err.field),
          })
        } catch { /* 审计落盘失败不阻断工具本身 */ }
      } else {
        throw new Error(prepared.message)
      }
    }
    effectiveInput = prepared.input
  }
  const result = await tool.run(effectiveInput, ctx)
  if (isMediaToolResult(result)) return result
  if (isToolResultEnvelope(result)) {
    return ctx?.rawToolEnvelope === true ? result : result.content
  }
  return typeof result === 'string' ? result : JSON.stringify(result)
}