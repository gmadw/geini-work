
import { MODE_HELP, MODES } from './permissions.ts'

export const BUILTIN_COMMANDS = [
  { name: 'help', args: '', description: 'show commands' },
  { name: 'mode', args: '<name>', description: 'set permission mode; bare /mode opens a picker' },
  { name: 'model', args: '', description: 'register a model step by step: protocol, base URL, API key, model ID, display name' },
  { name: 'models', args: '', description: 'pick a registered model and switch the runtime config to it' },
  { name: 'copy', args: '[last]', description: 'copy the conversation to the clipboard' },
  { name: 'paste', args: '', description: 'attach a clipboard image to the next message' },
  { name: 'mic', args: '[秒数]', description: 'record from the microphone and transcribe it into the input (ASR)' },
  { name: 'read', args: '[on|off]', description: 'toggle reading assistant replies aloud (TTS)' },
  { name: 'todos', args: '', description: 'show the task list' },
  { name: 'goal', args: '[resume|clear]', description: 'show the persistent goal; resume or clear it' },
  { name: 'compact', args: '', description: 'compact context now' },
  { name: 'review', args: '[--staged|路径]', description: 'review current changes without modifying files' },
  { name: 'commit', args: '[说明]', description: 'stage related changes and create a git commit (no push)' },
  { name: 'why', args: '[turn]', description: 'explain a turn: injected context, why each tool ran, tokens and cost' },
  { name: 'replay', args: '[turn]', description: 'replay the ledger frame by frame, including compacted messages' },
  { name: 'cd', args: '[dir]', description: 'switch workspace and start a fresh session; bare /cd prints the current one' },
  { name: 'subdirs', args: '[add <dir...>|remove <dir...>|clear]', description: 'manage workspace subdirectories (readable/writable secondary roots; primary stays default output)' },
  { name: 'branch', args: '[name]', description: 'show the current git branch, or create and switch to a new branch' },
  { name: 'worktree', args: '[name]', description: 'enter a worktree, /worktree exit to leave' },
  { name: 'skills', args: '[on|off <name>]', description: 'list skills and their switch; bare /skills opens a picker' },
  { name: 'memory', args: '[review]', description: 'list long-term memory; review shows derived lessons awaiting a decision' },
  { name: 'insights', args: '[days]', description: 'cross-session metrics, trends and derived lessons' },
  { name: 'profile', args: '[show]', description: 'regenerate ~/.geini/USER.md from this machine; show prints it' },
  { name: 'plugins', args: '', description: 'list loaded plugins' },
  { name: 'mcp', args: '[on|off <name|all> | trust <name> on|off]', description: 'list MCP servers, toggle switch or readOnlyHint trust; bare /mcp opens a picker' },
  { name: 'clear', args: '', description: 'clear conversation history' },
  { name: 'new', args: '[unassigned]', description: 'open a fresh session in a new tab; /new unassigned starts an assistant session without a project' },
  { name: 'assistant', args: '[on|off|auto on|off]', description: 'toggle assistant mode or delegated planning and safety review' },
  { name: 'advisor', args: '[on|off|model <名称>|问题]', description: 'toggle read-only advisor collaboration or ask the advisor once' },
  { name: 'sessions', args: '', description: 'list saved sessions' },
  { name: 'session', args: '[路径|目录]', description: 'read another agent session .jsonl into context; bare /session picks from recent files' },
  { name: 'resume', args: '[id|index]', description: 'pick a saved session and continue it' },
  { name: 'lang', args: '[zh|en]', description: 'switch interface language (zh/en)' },
  { name: 'exit', args: '', description: 'quit' },
]

export function commandList(runtime?) {
  const custom = Object.entries((runtime?.commands ?? {}) as Record<string, any>).map(([name, command]) => ({
    name,
    args: '',
    description: command.plugin ? `custom command (${command.plugin})` : 'custom command',
  }))
  return [...BUILTIN_COMMANDS, ...custom]
}

export function formatCommandHelp(list = BUILTIN_COMMANDS) {
  return list
    .map(command => `/${command.name}${command.args ? ` ${command.args}` : ''}`.padEnd(22) + command.description)
    .join('\n')
}

export function filterCommands(list, query) {
  const prefix = String(query ?? '').toLowerCase()
  const matches = list.filter(command => command.name.toLowerCase().startsWith(prefix))
  // 精确命中排第一：否则输入 /session 会被同前缀的 /sessions 抢先，回车就选输错了。
  const exact = matches.filter(command => command.name.toLowerCase() === prefix)
  const rest = matches.filter(command => command.name.toLowerCase() !== prefix)
  // 内置命令本身就有二十来个：上限太小会把插件/自定义命令整段挤掉。
  return [...exact, ...rest].slice(0, 40)
}

export function parseCommand(input) {
  const body = String(input ?? '').replace(/^\//, '').trim()
  const [name = '', ...rest] = body.split(/\s+/)
  return { name, arg: rest.join(' ') }
}

// 内置命令里需要"把一段固定提示交给模型"的两个：审查与提交。
// 放在 core 是为了 TUI、REPL、Web 三端共用同一份提示词。
export function commandPrompt(name, arg = '') {
  const extra = String(arg ?? '').trim()
  if (name === 'review') {
    return [
      '审查当前工作区的代码改动。只读：不要修改、暂存或提交任何文件。',
      extra ? `审查范围：${extra}` : '审查范围：全部未提交改动（含已暂存）。',
      '步骤：',
      '1. 用 Bash 运行 `git status --short`，再运行 `git diff`（需要时加 `--staged` 或指定路径）拿到完整改动。',
      '2. 按「正确性 > 安全 > 可维护性 > 性能」检查：逻辑错误、边界条件、错误处理、并发与资源泄漏、密钥或越权、与项目约定不一致。',
      '3. 只报有证据的问题，每条给出 文件:行号、问题、为什么错、建议怎么改。',
      '4. 没发现问题就明确说没发现，不要为了凑数编造。',
      '输出：按「阻塞 / 建议 / 可选」分组，每条一到两行。',
    ].join('\n')
  }
  if (name === 'commit') {
    return [
      '准备提交当前改动，不要 push。',
      extra ? `额外要求：${extra}` : '',
      '步骤：',
      '1. `git status --short` 与 `git diff`（必要时 `--staged`）看清全部改动。',
      '2. 只暂存本次任务相关的文件；不要夹带无关改动、临时文件或密钥。',
      '3. 看 `git log -5 --oneline`，沿用现有提交信息的风格。',
      '4. 写一条简洁的提交信息：首行不超过 72 字符，说清「做了什么 / 为什么」，必要时补正文。',
      '5. 执行 `git commit`。',
      '6. 最后报告：提交哈希、提交信息、包含的文件、仍未提交的改动。',
    ].filter(Boolean).join('\n')
  }
  return null
}

export function argumentChoices(name, runtime?) {
  if (name === 'mode') {
    return MODES.map(mode => ({ value: mode, label: mode, description: MODE_HELP[mode] ?? '' }))
  }
  if (name === 'goal') {
    return [
      { value: 'resume', label: 'resume', description: 'return a paused, blocked or limited goal to active' },
      { value: 'clear', label: 'clear', description: 'remove the goal so a new one can be created' },
    ]
  }
  if (name === 'worktree') {
    return [{ value: 'exit', label: 'exit', description: 'leave the current worktree' }]
  }
  if (name === 'subdirs') {
    return [
      { value: 'add', label: 'add', description: 'add one or more subdirectories to this workspace' },
      { value: 'remove', label: 'remove', description: 'remove subdirectories by number or path' },
      { value: 'clear', label: 'clear', description: 'remove all subdirectories (keep files and primary)' },
    ]
  }
  if (name === 'read') {
    return [
      { value: 'on', label: 'on', description: 'read new assistant replies aloud' },
      { value: 'off', label: 'off', description: 'stop reading replies aloud' },
    ]
  }
  if (name === 'skills') {
    const registry = runtime?.extensions
    if (typeof registry?.skillChoices === 'function') return registry.skillChoices()
    const skills = runtime?.skills
    if (!(skills instanceof Map)) return null
    return [...skills.values()].map(skill => ({ value: skill.name, label: skill.name, description: '' }))
  }
  if (name === 'mcp') {
    const registry = runtime?.extensions
    if (typeof registry?.listMcp === 'function') {
      const choices = registry.listMcp().map(server => ({
        value: server.name,
        label: server.name,
        description: server.enabled ? `${server.tools.length} tools` : 'off',
      }))
      for (const error of runtime?.mcp?.errors ?? []) {
        if (choices.some(choice => choice.value === error.name)) continue
        choices.push({ value: error.name, label: error.name, description: `FAILED: ${error.error}` })
      }
      if (choices.length > 0 && !choices.some(choice => choice.value === 'all')) {
        choices.push({ value: 'all', label: 'all', description: 'list every server and tool' })
      }
      return choices
    }
    const clients = runtime?.mcp?.clients ?? []
    const errors = runtime?.mcp?.errors ?? []
    const choices = clients.map(client => ({
      value: client.name,
      label: client.name,
      description: `${client.tools?.length ?? 0} tools`,
    }))
    for (const error of errors) {
      choices.push({ value: error.name, label: error.name, description: `FAILED: ${error.error}` })
    }
    if (choices.length > 0 && !choices.some(choice => choice.value === 'all')) {
      choices.push({ value: 'all', label: 'all', description: 'list every server and tool' })
    }
    return choices
  }
  return null
}

export function resolveArgument(name, arg, runtime?) {
  const choices = argumentChoices(name, runtime)
  if (!choices || !arg) return arg
  const exact = choices.find(choice => choice.value.toLowerCase() === arg.toLowerCase())
  if (exact) return exact.value
  if (!/^\d+$/.test(arg)) return arg
  const index = Number(arg)
  return index >= 1 && index <= choices.length ? choices[index - 1].value : arg
}
