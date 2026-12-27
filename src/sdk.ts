// 嵌入出口（SDK）：给第三方宿主 / 自定义 UI 用的稳定门面。
// 契约：本文件导出的名字与行为按语义化版本维护；src/ 下其余模块属于内部实现，不承诺兼容。
// 零运行时依赖；Node >= 22.18 可直接运行（原生 TypeScript 类型剥离），不需要构建步骤。

import { Agent } from './agent.ts'
import { loadConfig } from './config.ts'
import { assertModeForHost, parseUnattendedGrant } from './permissions.ts'
import { createRuntime, shutdownRuntime } from './runtime.ts'
import { Session } from './session.ts'

export { Agent, Session, createRuntime, shutdownRuntime, loadConfig }

// 一次装配：loadConfig（overrides 可覆盖任意配置字段，如 { mock: true }）→ createRuntime →
// 新建或恢复会话 → 构造 Agent 并 init()。返回对象带 close()，宿主退出前必须调用以释放 MCP 等资源。
// 安全默认：unattended=true（无人值守），高权限模式在动手建资源之前就过闸门，未授权当场抛错；
// 交互宿主请显式传 unattended:false 并提供 ask；不传 ask 时所有询问一律按拒绝处理。
export async function createHostAgent({
  cwd = process.cwd(),
  config: overrides = {},
  session = null,
  resume = null,
  mode = null,
  unattended = true,
  unattendedGrant = [],
  ask = null,
  output = text => process.stdout.write(`${text}\n`),
  rawOutput = text => process.stdout.write(text),
  enableMcp = true,
  enablePlugins = true,
  agentsHome,
}: any = {}) {
  const config = await loadConfig({ ...overrides })
  // 笔误（如 'bypass'）在建任何资源之前当场报错，不静默当成「没授权」。
  const grant = parseUnattendedGrant(unattendedGrant)
  const resolvedMode = assertModeForHost(mode ?? config.permissionMode ?? 'default', {
    interactive: unattended === false,
    host: 'geini sdk',
    allow: grant,
  })
  let messages = []
  if (resume && !session) {
    try {
      messages = await Session.resumeMessages(cwd, resume)
    } catch (error) {
      // 会话文件不存在时给宿主一句能照着改的提示，而不是裸 ENOENT 路径。
      if (error?.code === 'ENOENT') {
        throw new Error(`找不到可恢复的会话：${resume}（用 Session.list(cwd) 查看可用会话）`)
      }
      throw error
    }
    if (messages.length === 0) throw new Error(`会话 ${resume} 没有可恢复的消息（用 Session.list(cwd) 查看可用会话）`)
  }
  const runtime = await createRuntime({ cwd, enableMcp, enablePlugins, agentsHome })
  try {
    const target = session ?? (resume ? new Session(cwd, { id: resume }) : new Session(cwd))
    const agent = new Agent({
      config,
      cwd,
      session: target,
      runtime,
      mode: resolvedMode,
      unattended,
      unattendedGrant: grant,
      output,
      rawOutput,
      ask: ask ?? (async () => 'n'),
    })
    await agent.init()
    if (messages.length) agent.restoreMessages(messages)
    // 串行化 send：Agent.send 直接改写 this.round / inputAbort / turnFailures，并发 send 会互踩并交叉消息。
    // close 等待在跑的一轮收尾后再拆 runtime，且只执行一次；关闭后拒绝新的 send。
    let closed = false
    let tail = Promise.resolve()
    let closePromise = null
    return {
      agent,
      runtime,
      session: target,
      config,
      send: (prompt, options) => {
        if (closed) return Promise.reject(new Error('Host agent 已关闭，不能继续 send'))
        const run = tail.then(() => {
          if (closed) throw new Error('Host agent 已关闭，不能继续 send')
          return agent.send(prompt, options)
        })
        tail = run.then(() => undefined, () => undefined)
        return run
      },
      close: () => {
        if (closePromise) return closePromise
        closed = true
        const finish = () => shutdownRuntime(runtime)
        closePromise = tail.then(finish, finish)
        return closePromise
      },
    }
  } catch (error) {
    // 装配失败也要把已开的 runtime 关掉，避免宿主拿到半成品后泄漏子进程。
    await shutdownRuntime(runtime)
    throw error
  }
}