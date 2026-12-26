
import { Agent } from './agent.ts'
import { handleReplCommand } from './repl.ts'
import { loadWorkspaceSubDirs } from './workspace-roots.ts'

export const WEB_SERVER_COMMANDS = new Set([
  'todos',
  'compact',
  'worktree',
  'skills',
  'memory',
  'plugins',
  'mcp',
  'advisor',
  'goal',
])

export function isWebServerCommand(name) {
  return WEB_SERVER_COMMANDS.has(String(name ?? '').trim())
}

export async function runWebCommand({ name, arg = '', config, runtime, state }) {
  const agent = new Agent({
    config,
    cwd: state.cwd, subDirs: state.subDirs ?? [],
    session: state.session,
    runtime,
    mode: state.mode,
    advisorEnabled: state.advisor === true,
    unattended: state.interactiveHost !== true,
    output: () => {},
    rawOutput: () => {},
    ask: async () => 'n',
  })
  agent.messages = state.messages
  await agent.init()
  // 跨轮命令（/goal resume|clear）要看见会话文件里的持久目标；新会话没有消息时跳过，避免无意义的恢复降级账本。
  if ((state.messages?.length ?? 0) > 0) await agent.restoreExecutionTraces()

  const lines = []
  const command = `/${name}${String(arg ?? '').trim() ? ` ${String(arg).trim()}` : ''}`
  await handleReplCommand(command, {
    agent,
    session: state.session,
    config,
    rl: { close: () => {} },
    output: text => lines.push(String(text)),
    runtime,
    choose: null,
  })

  state.messages = agent.messages
  state.mode = agent.mode
  state.cwd = agent.cwd
  state.subDirs = await loadWorkspaceSubDirs(agent.cwd)
  state.advisor = agent.advisorEnabled === true
  return { lines, cwd: agent.cwd, mode: agent.mode, advisor: state.advisor }
}
