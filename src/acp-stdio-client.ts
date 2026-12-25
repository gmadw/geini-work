import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { resolveInsideAny } from './path-guard.ts'

const PROTOCOL_VERSION = 1
// 远端 agent 一次任务常常要跑几分钟，默认比 HTTP 版宽，单个 runner 可覆盖。
export const DEFAULT_RUNNER_TIMEOUT_MS = 600_000
const STDERR_KEEP = 4000

export class AcpRunnerError extends Error {
  declare code: any
  declare stderr: any

  constructor(message, { code = null, stderr = '' }: any = {}) {
    super(message)
    this.name = 'AcpRunnerError'
    this.code = code
    this.stderr = stderr
  }
}

// Windows 上 .cmd/.bat 不能直接被执行，只能通过 shell 拉起；参数来自用户写的配置，
// 提示词走 stdin，不经过命令行，所以这里不存在注入面。
// npm 安装的 CLI 往往只有 .cmd/.ps1 两个 shim：CreateProcess 找不到裸名字，
// 必须按 PATHEXT 自己解析，否则 spawn 直接 ENOENT（.ps1 不能直接执行，跳过）。
function resolveCommand(command, env) {
  if (process.platform !== 'win32') return command
  if (command.includes('/') || command.includes('\\')) return command
  const pathEnv = env.PATH || env.Path || ''
  const exts = ['.exe', '.cmd', '.bat', '.com']
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext)
      try {
        if (statSync(candidate).isFile()) return candidate
      } catch {
        // 这个目录里没有候选文件，继续下一个。
      }
    }
  }
  return command
}

function spawnRunner(command, args, { cwd, env }) {
  const mergedEnv = { ...process.env, ...env }
  const resolved = resolveCommand(command, mergedEnv)
  const options: any = {
    cwd,
    env: mergedEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved)) {
    return spawn(resolved, args, { ...options, shell: true })
  }
  return spawn(resolved, args, options)
}

/**
 * 以子进程方式拉起一个本机 ACP agent（stdio JSON-RPC），
 * 与 src/acp-stdio.js 的服务端实现互为对端。
 */
export class AcpRunnerClient {
  declare name: any
  declare args: any
  declare cwd: any
  declare timeoutMs: any
  declare autoApprove: any
  declare readOnly: any
  declare allowedRoots: any
  declare blocked: any
  declare onUpdate: any
  declare onTool: any
  declare text: any
  declare sessionId: any

  declare command: any
  declare runnerEnv: any
  declare child: any
  declare stderrTail: any
  declare pending: any
  declare nextId: any
  declare closed: any
  declare exitInfo: any
  declare reader: any
  declare agentInfo: any

  constructor({
    name = 'runner',
    command,
    args = [],
    env = {},
    cwd = process.cwd(),
    timeoutMs = DEFAULT_RUNNER_TIMEOUT_MS,
    autoApprove = false,
    readOnly = false,
    allowedRoots = null,
    onUpdate,
    onTool,
  }: any = {}) {
    if (!command) throw new AcpRunnerError(`runner "${name}" 缺少 command`)
    this.name = name
    this.command = command
    this.args = [...args]
    this.runnerEnv = env
    this.cwd = cwd
    this.timeoutMs = timeoutMs
    this.autoApprove = autoApprove
    // 只读验证通道：即使 runner 配置了 autoApprove，也一律拒绝写与命令权限。
    // 这是“验证不污染现场”的第一道闸，第二道是调用方的 git status 前后比对。
    this.readOnly = readOnly === true
    this.allowedRoots = Array.isArray(allowedRoots) && allowedRoots.length
      ? allowedRoots.map(item => String(item))
      : null
    this.blocked = []
    this.onUpdate = onUpdate
    this.onTool = onTool
    this.text = ''
    this.sessionId = null
    this.child = null
    this.stderrTail = ''
    this.pending = new Map()
    this.nextId = 1
    this.closed = false
  }

  async start() {
    this.child = spawnRunner(this.command, this.args, { cwd: this.cwd, env: this.runnerEnv })
    this.exitInfo = new Promise(resolve => {
      this.child.once('exit', (code, signal) => resolve({ code, signal }))
      this.child.once('error', error => resolve({ code: null, signal: null, error }))
    })
    this.child.stderr.on('data', chunk => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-STDERR_KEEP)
    })
    this.child.on('error', error => this.failAll(error))
    this.child.stdin.on('error', () => {
      // 子进程提前退出时写 stdin 会报 EPIPE；真正的失败信息由 exit 与 failAll 补上。
    })

    const rl = readline.createInterface({ input: this.child.stdout })
    rl.on('line', line => this.handleLine(line))
    this.reader = rl

    const info: any = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        // 只读通道不要对外宣称可写：agent 会据此决定是否走客户端代理写文件。
        fs: { readTextFile: true, writeTextFile: this.autoApprove && !this.readOnly },
        terminal: false,
      },
    })
    if (info?.protocolVersion !== PROTOCOL_VERSION) {
      throw new AcpRunnerError(
        `runner "${this.name}" 协议版本不兼容：期望 ${PROTOCOL_VERSION}，实际 ${info?.protocolVersion ?? '未知'}`,
      )
    }
    this.agentInfo = info?.agentInfo ?? null
    return this.agentInfo
  }

  async run(prompt, { timeoutMs = this.timeoutMs, cwd = this.cwd }: any = {}) {
    const created: any = await this.request('session/new', { cwd, mcpServers: [] })
    if (!created?.sessionId) throw new AcpRunnerError(`runner "${this.name}" 未返回 sessionId`)
    this.sessionId = created.sessionId
    this.text = ''

    const done: any = await this.request(
      'session/prompt',
      { sessionId: this.sessionId, prompt: [{ type: 'text', text: prompt }] },
      timeoutMs,
    )
    return {
      sessionId: this.sessionId,
      stopReason: done?.stopReason ?? 'end_turn',
      text: this.text.trim(),
      agent: this.name,
      // 被只读策略挡下的动作要带回去：验证者可能“看起来给了结论”，
      // 但它试图执行的写/越界读取说明证据不可信。
      blocked: [...this.blocked],
    }
  }

  async close() {
    if (this.closed) return
    this.closed = true
    this.failAll(new AcpRunnerError(`runner "${this.name}" 已关闭`))
    try {
      this.reader?.close()
    } catch {
      // 读取端已经结束，关闭它是可选的清理动作。
    }
    if (!this.child) return
    try {
      this.child.stdin.end()
    } catch {
      // 子进程可能已经退出，stdin 早已关闭。
    }
    const exited = await Promise.race([
      this.exitInfo,
      new Promise(resolve => setTimeout(() => resolve(null), 1000)),
    ])
    if (!exited) {
      this.killTree()
    }
    // 有些 .cmd shim 会 fork 出真正的进程：只杀 cmd.exe 会留下它的子进程占着管道，
    // 父进程的事件循环也就退不掉。这里把管道一起销毁，并且不再让子进程挂住本进程。
    this.child.stdout?.destroy()
    this.child.stderr?.destroy()
    this.child.unref()
  }

  killTree() {
    if (!this.child) return
    if (process.platform === 'win32' && this.child.pid) {
      try {
        spawn('taskkill', ['/pid', String(this.child.pid), '/t', '/f'], {
          stdio: 'ignore',
          windowsHide: true,
        }).unref()
        return
      } catch {
        // taskkill 不可用时退回单个进程 kill。
      }
    }
    try {
      this.child.kill('SIGKILL')
    } catch {
      // 进程已经消失时 kill 会失败，忽略即可。
    }
  }

  request(method, params, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new AcpRunnerError(`runner "${this.name}" 已关闭`))
        return
      }
      const id = this.nextId++
      const timer = setTimeout(async () => {
        this.pending.delete(id)
        try {
          this.notify('session/cancel', { sessionId: this.sessionId })
        } catch {
          // 子进程已经退出，取消通知发不出去，超时本身仍要报告。
        }
        const info = await Promise.race([
          this.exitInfo,
          new Promise(inner => setTimeout(() => inner(null), 1500)),
        ])
        reject(new AcpRunnerError(
          `runner "${this.name}" 在 ${Math.round(timeoutMs / 1000)}s 内没有响应 ${method}${exitInfoText(info, this.stderrTail)}`,
          { stderr: this.stderrTail },
        ))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: value => {
          clearTimeout(timer)
          this.pending.delete(id)
          resolve(value)
        },
        reject: error => {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(error)
        },
      })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method, params) {
    this.write({ jsonrpc: '2.0', method, params })
  }

  write(message) {
    if (!this.child?.stdin.writable) throw new AcpRunnerError(`runner "${this.name}" 的 stdin 不可写`)
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  respond(id, result) {
    this.write({ jsonrpc: '2.0', id, result })
  }

  fail(id, code, message) {
    this.write({ jsonrpc: '2.0', id, error: { code, message } })
  }

  failAll(error) {
    for (const [, entry] of this.pending) entry.reject(error)
    this.pending.clear()
  }

  handleLine(line) {
    const text = line.trim()
    if (!text) return
    let message
    try {
      message = JSON.parse(text)
    } catch {
      // stdout 里混进非协议输出（有些 agent 会打日志），丢掉而不是崩掉整轮。
      return
    }

    if (message.id !== undefined && message.method === undefined) {
      const entry = this.pending.get(message.id)
      if (!entry) return
      if (message.error) {
        const detail = typeof message.error.data === 'string' ? `：${message.error.data}` : ''
        entry.reject(new AcpRunnerError(
          `runner "${this.name}" 返回错误：${message.error.message ?? 'unknown error'}${detail}`,
          { code: message.error.code ?? null, stderr: this.stderrTail },
        ))
      } else entry.resolve(message.result)
      return
    }

    if (message.id !== undefined && message.method) {
      this.handleAgentRequest(message).catch(error => {
        if (!this.closed) this.fail(message.id, -32000, error.message)
      })
      return
    }

    if (message.method === 'session/update') this.handleUpdate(message.params?.update)
  }

  handleUpdate(update) {
    if (!update) return
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      this.text += update.content.text
      this.onUpdate?.(update.content.text)
      return
    }
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      this.onTool?.(update)
    }
  }

  noteBlocked(kind, reason) {
    if (this.blocked.length < 20) this.blocked.push({ kind, reason: String(reason ?? '') })
  }

  async handleAgentRequest(message) {
    const { id, method, params } = message
    switch (method) {
      case 'session/request_permission': {
        const outcome = this.permissionOutcome(params)
        if (outcome.outcome !== 'selected' || String(outcome.optionId ?? '').startsWith('reject')) {
          this.noteBlocked('permission', this.readOnly ? 'read-only' : 'autoApprove=false')
        }
        this.respond(id, { outcome })
        return
      }
      case 'fs/read_text_file': {
        try {
          const target = await this.readTarget(params?.path)
          const content = await readTextFile(target, params?.line, params?.limit)
          this.respond(id, { content })
        } catch (error) {
          this.noteBlocked('read', error.message)
          this.fail(id, -32000, error.message)
        }
        return
      }
      case 'fs/write_text_file': {
        if (this.readOnly) {
          this.noteBlocked('write', 'read-only')
          this.fail(id, -32000, `runner "${this.name}" 处于只读验证模式，拒绝写文件`)
          return
        }
        if (!this.autoApprove) {
          this.noteBlocked('write', 'autoApprove=false')
          this.fail(id, -32000, `runner "${this.name}" 未开启 autoApprove，拒绝写文件`)
          return
        }
        try {
          const target = await this.writeTarget(params?.path)
          await writeFile(target, params?.content ?? '', 'utf8')
          this.respond(id, null)
        } catch (error) {
          this.noteBlocked('write', error.message)
          this.fail(id, -32000, error.message)
        }
        return
      }
      default:
        this.fail(id, -32601, `method not found: ${method}`)
    }
  }

  async readTarget(target) {
    if (!target) throw new AcpRunnerError('fs/read_text_file 缺少 path')
    if (!this.allowedRoots) return target
    return resolveInsideAny(this.allowedRoots, target)
  }

  async writeTarget(target) {
    if (!target) throw new AcpRunnerError('fs/write_text_file 缺少 path')
    if (!this.allowedRoots) return target
    return resolveInsideAny(this.allowedRoots, target)
  }

  // 协议只接受「选中某个选项」；没有可用选项时返回 cancelled，绝不替用户做决定。
  permissionOutcome(params) {
    const options = Array.isArray(params?.options) ? params.options : []
    const wanted = this.readOnly ? 'reject' : this.autoApprove ? 'allow' : 'reject'
    const option = options.find(item => String(item?.kind ?? '').startsWith(wanted))
    if (!option) return { outcome: 'cancelled' }
    return { outcome: 'selected', optionId: option.optionId }
  }
}

async function readTextFile(target, line, limit) {
  if (!target) throw new AcpRunnerError('fs/read_text_file 缺少 path')
  const raw = await readFile(target, 'utf8')
  if (line === undefined && limit === undefined) return raw
  const lines = raw.split('\n')
  const start = Math.max(0, (Number(line) || 1) - 1)
  const end = limit === undefined ? lines.length : start + Number(limit)
  return lines.slice(start, end).join('\n')
}

function exitInfoText(info, stderrTail) {
  const parts = []
  if (info?.error) parts.push(`启动失败：${info.error.message}`)
  else if (info && info.code !== null) parts.push(`进程退出码 ${info.code}`)
  else if (info) parts.push('进程已退出')
  if (stderrTail.trim()) parts.push(`stderr 末尾：${stderrTail.trim().split('\n').slice(-3).join(' | ')}`)
  return parts.length ? `（${parts.join('；')}）` : ''
}

export async function runAcpRunner(runner, prompt, options: any = {}) {
  const client = new AcpRunnerClient({
    ...runner,
    cwd: options.cwd ?? runner.cwd ?? process.cwd(),
    timeoutMs: options.timeoutMs ?? runner.timeoutMs,
    // 调用方可以按本次用途收紧权限，但绝不能让配置里的 autoApprove 放宽只读通道。
    autoApprove: options.autoApprove === undefined ? runner.autoApprove : options.autoApprove === true,
    readOnly: options.readOnly === true,
    allowedRoots: options.allowedRoots,
    onUpdate: options.onUpdate,
    onTool: options.onTool,
  })
  try {
    await client.start()
    return await client.run(prompt, { timeoutMs: options.timeoutMs ?? runner.timeoutMs, cwd: options.cwd ?? runner.cwd ?? process.cwd() })
  } finally {
    await client.close()
  }
}
