
import { Agent } from './agent.js'
import { handleReplCommand } from './repl.js'

export const WEB_SERVER_COMMANDS = new Set([
  'todos',
  'compact',
  'worktree',
  'skills',
  'memory',
  'plugins',
  'mcp',
  'advisor',
])

export function isWebServerCommand(name) {
  return WEB_SERVER_COMMANDS.has(String(name ?? '').trim())
}

export async function runWebCommand({ name, arg = '', config, runtime, state }) {
  const agent = new Agent({
    config,
    cwd: state.cwd,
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
  state.advisor = agent.advisorEnabled === true
  return { lines, cwd: agent.cwd, mode: agent.mode, advisor: state.advisor }
}
