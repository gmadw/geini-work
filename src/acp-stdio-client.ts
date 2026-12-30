import readline from 'node:readline'
import { readFile, writeFile } from 'node:fs/promises'
import { resolveInsideAny } from './path-guard.ts'
import { redactSecrets } from '../core/insights/guards.ts'
import { spawnRunner, killProcessTree } from './acp-spawn.ts'
export { spawnRunner } from './acp-spawn.ts'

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
    // stderr 可能带 API key / token：写入错误对象前先脱敏，防止随工具结果落进会话 JSONL。
    this.stderr = redactSecrets(stderr)
  }
}

/**
 * 以子进程方式拉起一个本机 ACP agent（stdio JSON-RPC），
 * 与 src/acp-stdio.ts 的服务端实现互为对端。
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
  declare onPermission: any
  declare fsBridge: any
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
    onPermission = null,
    fsBridge = null,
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
    this.onPermission = onPermission
    this.fsBridge = fsBridge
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
    // 子进程提前退出时立刻唤醒并拒绝所有 pending 请求：此前只有 error 事件触发 failAll，
    // 正常非零退出（如登录失败 process.exit(7)）会让 initialize 挂满整个 timeoutMs（默认 600s）。
    this.exitInfo.then(info => {
      if (this.closed) return
      this.failAll(new AcpRunnerError(
        `runner "${this.name}" 子进程提前退出${exitInfoText(info, this.stderrTail)}`,
        { stderr: this.stderrTail },
      ))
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
        fs: { readTextFile: true, writeTextFile: !this.readOnly && (Boolean(this.fsBridge) || this.autoApprove) },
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
      await this.killTree()
      await Promise.race([
        this.exitInfo,
        new Promise(resolve => setTimeout(() => resolve(null), 1500)),
      ])
    }
    // 有些 .cmd shim 会 fork 出真正的进程：只杀 cmd.exe 会留下它的子进程占着管道，
    // 父进程的事件循环也就退不掉。这里把管道一起销毁，并且不再让子进程挂住本进程。
    this.child.stdout?.destroy()
    this.child.stderr?.destroy()
    this.child.unref()
  }

  killTree() {
    return killProcessTree(this.child)
  }

  request(method, params, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new AcpRunnerError(`runner "${this.name}" 已关闭`))
        return
      }
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        try {
          this.notify('session/cancel', { sessionId: this.sessionId })
        } catch {
          // 子进程已经退出，取消通知发不出去，超时本身仍要报告。
        }
        // 超时说明对方已不再按协议响应：直接终止进程树（之前只等 1.5s 不杀进程，超时后子进程继续泄漏运行）。
        this.killTree().then(() => {
          reject(new AcpRunnerError(
            `runner "${this.name}" 在 ${Math.round(timeoutMs / 1000)}s 内没有响应 ${method}${exitInfoText(null, this.stderrTail)}`,
            { stderr: this.stderrTail },
          ))
        }, () => {
          reject(new AcpRunnerError(`runner "${this.name}" 在 ${Math.round(timeoutMs / 1000)}s 内没有响应 ${method}`))
        })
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
          redactSecrets(`runner "${this.name}" 返回错误：${message.error.message ?? 'unknown error'}${detail}`),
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
        const outcome = await this.resolvePermissionOutcome(params)
        const chosen = (params?.options ?? []).find(item => item?.optionId === outcome?.optionId)
        const denied = outcome?.outcome !== 'selected' || String(chosen?.kind ?? outcome?.optionId ?? '').startsWith('reject')
        if (denied) this.noteBlocked('permission', this.readOnly ? 'read-only' : this.onPermission ? 'host-denied' : 'autoApprove=false')
        this.respond(id, { outcome })
        return
      }
      case 'fs/read_text_file': {
        try {
          const content = this.fsBridge?.read
            ? await this.fsBridge.read(params)
            : await readTextFile(await this.readTarget(params?.path), params?.line, params?.limit)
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
        if (!this.fsBridge?.write && !this.autoApprove) {
          this.noteBlocked('write', 'autoApprove=false')
          this.fail(id, -32000, `runner "${this.name}" 未开启 autoApprove，拒绝写文件`)
          return
        }
        try {
          if (this.fsBridge?.write) await this.fsBridge.write(params)
          else await writeFile(await this.writeTarget(params?.path), params?.content ?? '', 'utf8')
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
  // autoApprove 也只选 allow_once（本次授权）；只有 allow_always 时退回拒绝，不替用户做持久/连坐授权。
  async resolvePermissionOutcome(params) {
    if (this.readOnly || typeof this.onPermission !== 'function') return this.permissionOutcome(params)
    try {
      const outcome = await this.onPermission(params)
      if (outcome && (outcome.outcome === 'selected' || outcome.outcome === 'cancelled')) return outcome
    } catch (error) {
      this.noteBlocked('permission', `bridge-error: ${error.message}`)
    }
    // 权限桥自身报错时必须 fail-closed：只给 reject/cancel 候选，绝不能让桥异常退化成 autoApprove 放行。
    const nonAllow = (params?.options ?? []).filter(item => !String(item?.kind ?? '').startsWith('allow'))
    return this.permissionOutcome({ ...params, options: nonAllow })
  }

  permissionOutcome(params) {
    const options = Array.isArray(params?.options) ? params.options : []
    const reject = options.find(item => item?.kind === 'reject_once')
      ?? options.find(item => String(item?.kind ?? '').startsWith('reject'))
    const rejected = reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' }
    if (this.readOnly || !this.autoApprove) return rejected
    const once = options.find(item => item?.kind === 'allow_once')
    return once ? { outcome: 'selected', optionId: once.optionId } : rejected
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
  const clean = redactSecrets(stderrTail ?? '')
  const parts = []
  if (info?.error) parts.push(`启动失败：${redactSecrets(info.error.message)}`)
  else if (info && info.code !== null) parts.push(`进程退出码 ${info.code}`)
  else if (info) parts.push('进程已退出')
  if (clean.trim()) parts.push(`stderr 末尾：${clean.trim().split('\n').slice(-3).join(' | ')}`)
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
    onPermission: options.onPermission,
    fsBridge: options.fsBridge,
  })
  const onAbort = () => { client.close().catch(() => {}) }
  if (options.signal) {
    if (options.signal.aborted) onAbort()
    else options.signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    await client.start()
    return await client.run(prompt, { timeoutMs: options.timeoutMs ?? runner.timeoutMs, cwd: options.cwd ?? runner.cwd ?? process.cwd() })
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
    await client.close()
  }
}
