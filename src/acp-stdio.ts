import readline from 'node:readline'
import { Agent } from './agent.ts'
import { Session } from './session.ts'
import { MODES, assertModeForHost } from './permissions.ts'
import { acpQuestionOptions, acpQuestionAnswer } from './acp-question.ts'
export { acpQuestionOptions, acpQuestionAnswer } from './acp-question.ts'

const PROTOCOL_VERSION = 1
const AGENT_INFO = { name: 'geini', version: '0.1.0' }

const SEARCH_TOOLS = new Set(['Read', 'Glob', 'Grep'])
const EDIT_TOOLS = new Set(['Write', 'Edit'])

function toolKind(name) {
  if (SEARCH_TOOLS.has(name)) return 'search'
  if (EDIT_TOOLS.has(name)) return 'edit'
  if (name === 'Bash') return 'execute'
  return 'other'
}

function promptToText(prompt) {
  if (typeof prompt === 'string') return prompt.trim()
  const parts = Array.isArray(prompt) ? prompt : []
  const texts = []
  for (const block of parts) {
    if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text)
  }
  return texts.join('\n').trim()
}

export function createStdioAcpAgent({ cwd, config, runtime, mode = 'default', input = process.stdin, output = process.stdout }: any) {
  // stdio ACP 与 HTTP ACP 是同一类远程执行面：驱动它的是客户端，bypassPermissions 下
  // 连审批面都不会出现。所以策略也对齐——不提供无人值守授权，高权限模式直接拒绝。
  const gate = requested =>
    assertModeForHost(requested, { interactive: false, host: 'geini acp stdio', allow: [] })
  const startupMode = gate(mode)
  const sessions = new Map()
  const pending = new Map()
  const activeAgents = new Set<any>()
  const activeRequests = new Set()
  let nextRequestId = 1
  let clientCapabilities = {}
  let closed = false
  let resolveClosed
  const closedPromise = new Promise(resolve => {
    resolveClosed = resolve
  })

  const write = message => {
    try {
      if (!output.writableEnded && !output.destroyed) output.write(JSON.stringify(message) + '\n')
    } catch {
      // 客户端断开导致管道写入失败时走 error/close 统一收尾，不从协议循环里抛未处理异常。
    }
  }
  const notify = (method, params) => write({ jsonrpc: '2.0', method, params })
  const respond = (id, result) => write({ jsonrpc: '2.0', id, result })
  const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } })

  const requestToClient = (method, params, timeout = 120_000) =>
    new Promise((resolve, reject) => {
      const id = nextRequestId++
      const timer = setTimeout(() => {
        pending.delete(id)
        resolve(null)
      }, timeout)
      const entry = {
        sessionId: params?.sessionId ?? null,
        resolve: value => {
          clearTimeout(timer)
          pending.delete(id)
          resolve(value)
        },
        reject: error => {
          clearTimeout(timer)
          pending.delete(id)
          reject(error)
        },
      }
      pending.set(id, entry)
      write({ jsonrpc: '2.0', id, method, params })
    })

  const cancelSessionState = state => {
    state.cancelled = true
    state.cancelledThrough = state.promptSeq
    for (const entry of [...pending.values()]) {
      if (entry.sessionId === state.sessionId) entry.resolve(null)
    }
    state.controller?.abort()
    state.agent?.abort?.()
  }

  const cleanup = () => {
    if (closed) return
    closed = true
    rl.close()
    output.off?.('error', cleanup)
    for (const entry of [...pending.values()]) entry.resolve(null)
    pending.clear()
    for (const state of sessions.values()) cancelSessionState(state)
    for (const agent of activeAgents) agent.abort?.()
    if (activeRequests.size === 0) resolveClosed()
  }

  const rl = readline.createInterface({ input, terminal: false })
  rl.once('close', cleanup)
  input.once('end', cleanup)
  // stdout/输出流 EPIPE 触发 'error' 事件时若没有监听器会直接崩进程；接到 error 走统一关闭。
  output.on?.('error', cleanup)

  rl.on('line', line => {
    if (closed) return
    const text = line.trim()
    if (!text) return

    let message
    try {
      message = JSON.parse(text)
    } catch {
      return
    }

    if (message.id !== undefined && message.method === undefined) {
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      if (message.error) entry.reject(new Error(message.error.message ?? 'client error'))
      else entry.resolve(message.result)
      return
    }

    if (message.id === undefined) {
      if (message.method === 'session/cancel') {
        const state = sessions.get(message.params?.sessionId)
        if (state) cancelSessionState(state)
      }
      return
    }

    const task = handleRequest(message).catch(error => fail(message.id, -32000, error.message))
    activeRequests.add(task)
    const settled = () => {
      activeRequests.delete(task)
      if (closed && activeRequests.size === 0) resolveClosed()
    }
    task.then(settled, settled)
  })

  async function handleRequest(message) {
    switch (message.method) {
      case 'initialize': {
        clientCapabilities = message.params?.clientCapabilities ?? {}
        respond(message.id, {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: {
            promptCapabilities: { image: false, audio: false, embeddedContext: false },
          },
          authMethods: [],
          agentInfo: AGENT_INFO,
        })
        return
      }

      case 'session/new': {
        const sessionCwd = message.params?.cwd ?? cwd
        const requestedMode = message.params?.modeId ?? startupMode
        if (!MODES.includes(requestedMode)) {
          fail(message.id, -32602, `invalid mode: ${requestedMode}`)
          return
        }
        let sessionMode
        try {
          sessionMode = gate(requestedMode)
        } catch (error) {
          fail(message.id, -32602, error.message)
          return
        }
        const sessionId = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
        const session = new Session(sessionCwd, { id: `acp-${sessionId}` })
        const state: any = {
          sessionId,
          sessionCwd,
          mode: sessionMode,
          cancelled: false,
          promptSeq: 0,
          cancelledThrough: 0,
          agent: null,
          controller: new AbortController(),
          queue: Promise.resolve(),
        }

        state.createAgent = controller => new Agent({
          config,
          cwd: sessionCwd,
          session,
          runtime,
          mode: state.mode,
          // 客户端在远端：账本必须如实记成无人值守，否则事后分不清"有人批"和"没人看"。
          unattended: true,
          signal: controller.signal,
          output: () => {},
          rawOutput: text => {
            if (!text) return
            notify('session/update', {
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text },
              },
            })
          },
          ask: async ({ toolName, input, question }) => {
            const toolCallId = `tc_${Date.now().toString(36)}`
            const result: any = await requestToClient('session/request_permission', {
              sessionId,
              toolCall: {
                toolCallId,
                title: question ?? toolName,
                kind: toolKind(toolName),
                rawInput: input ?? {},
              },
              options: [
                { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
              ],
            })
            const outcome = result?.outcome
            if (!outcome || outcome.outcome !== 'selected') return 'n'
            return outcome.optionId === 'allow' ? 'y' : 'n'
          },
          askChoice: async question => {
            const toolCallId = `tq_${Date.now().toString(36)}`
            let result = null
            try {
              result = await requestToClient('session/request_permission', {
                sessionId,
                toolCall: {
                  toolCallId,
                  title: question.header ? `${question.header}：${question.question}` : question.question,
                  kind: 'other',
                  rawInput: {
                    question: question.question,
                    header: question.header,
                    options: question.options.map(option => ({
                      index: option.index,
                      label: option.label,
                      description: option.description,
                      recommended: option.recommended,
                    })),
                  },
                },
                options: acpQuestionOptions(question),
              })
            } catch {
              // 客户端报错或断开连接：与超时同样按已取消收尾，不能让一次提问把整轮打断。
              return { kind: 'cancelled' }
            }
            return acpQuestionAnswer(question, result)
          },
          events: {
            onToolStart: (name, input, id) =>
              notify('session/update', {
                sessionId,
                update: {
                  sessionUpdate: 'tool_call',
                  toolCallId: id,
                  title: name,
                  kind: toolKind(name),
                  status: 'in_progress',
                  rawInput: input ?? {},
                },
              }),
            onToolEnd: (id, result) =>
              notify('session/update', {
                sessionId,
                update: {
                  sessionUpdate: 'tool_call_update',
                  toolCallId: id,
                  status: result?.is_error ? 'failed' : 'completed',
                },
              }),
          },
        })

        const agent = state.createAgent(state.controller)
        activeAgents.add(agent)
        try {
          await agent.init()
        } catch (error) {
          activeAgents.delete(agent)
          throw error
        }
        state.agent = agent
        sessions.set(sessionId, state)
        respond(message.id, { sessionId })
        return
      }

      case 'session/prompt': {
        const state = sessions.get(message.params?.sessionId)
        if (!state?.agent) {
          fail(message.id, -32602, 'unknown session')
          return
        }
        const prompt = promptToText(message.params?.prompt)
        if (!prompt) {
          fail(message.id, -32602, 'prompt is required')
          return
        }

        const seq = ++state.promptSeq
        const run = state.queue.then(async () => {
          if (closed) return
          // 在排入队列后、轮到执行前收到的取消：直接回 cancelled，绝不重置标志后照常跑。
          if (seq <= state.cancelledThrough) {
            respond(message.id, { stopReason: 'cancelled' })
            return
          }
          state.cancelled = false
          try {
            if (state.agent.aborted || state.agent.signal?.aborted) {
              const previous = state.agent
              state.controller = new AbortController()
              state.agent = state.createAgent(state.controller)
              state.agent.messages = previous.messages
              activeAgents.delete(previous)
              activeAgents.add(state.agent)
              await state.agent.init()
            }
            state.agent.mode = state.mode
            await state.agent.send(prompt)
            respond(message.id, { stopReason: state.cancelled ? 'cancelled' : 'end_turn' })
          } catch (error) {
            if (state.cancelled) respond(message.id, { stopReason: 'cancelled' })
            else fail(message.id, -32000, error.message)
          }
        })
        state.queue = run.catch(() => {})
        await run
        return
      }

      case 'session/load':
        fail(message.id, -32601, 'session/load is not supported (no persisted ACP sessions)')
        return

      case 'session/set_mode': {
        const state = sessions.get(message.params?.sessionId)
        if (!state?.agent) {
          fail(message.id, -32602, 'unknown session')
          return
        }
        const nextMode = message.params?.modeId
        if (!MODES.includes(nextMode)) {
          fail(message.id, -32602, `invalid mode: ${nextMode}`)
          return
        }
        try {
          gate(nextMode)
        } catch (error) {
          fail(message.id, -32602, error.message)
          return
        }
        state.mode = nextMode
        state.agent.mode = nextMode
        respond(message.id, {})
        return
      }

      default:
        fail(message.id, -32601, `method not found: ${message.method}`)
    }
  }

  return {
    sessions,
    closed: closedPromise,
    clientCapabilities: () => clientCapabilities,
    close: () => {
      cleanup()
      return closedPromise
    },
  }
}