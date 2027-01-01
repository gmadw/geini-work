
import { MODE_HELP, MODES } from './permissions.ts'
import { t } from './i18n.ts'

export const BUILTIN_COMMANDS = [
  { name: 'help', args: '', description: '显示命令列表' },
  { name: 'mode', args: '<名称>', description: '设置权限模式；单独 /mode 打开选择器' },
  { name: 'model', args: '', description: '分步登记模型：协议、Base URL、API Key、模型 ID、显示名称' },
  { name: 'models', args: '', description: '选择已登记的模型并切换运行配置' },
  { name: 'copy', args: '[last]', description: '复制对话到剪贴板' },
  { name: 'paste', args: '', description: '把剪贴板图片附加到下一条消息' },
  { name: 'mic', args: '[秒数]', description: '从麦克风录音并转写成输入内容（ASR）' },
  { name: 'read', args: '[on|off]', description: '切换是否自动朗读助手回复（TTS）' },
  { name: 'todos', args: '', description: '显示任务列表' },
  { name: 'goal', args: '[resume|clear]', description: '显示持久目标；resume 或 clear 可恢复/清理' },
  { name: 'compact', args: '', description: '立即压缩上下文' },
  { name: 'review', args: '[--staged | 路径]', description: '只读审查当前改动，不修改文件' },
  { name: 'commit', args: '[说明]', description: '暂存相关改动并创建 Git 提交（不 push）' },
  { name: 'why', args: '[轮次]', description: '解释某一轮：注入的上下文、每个工具为何执行、token 与费用' },
  { name: 'replay', args: '[轮次]', description: '逐帧回放账本，含被压缩的消息' },
  { name: 'cd', args: '[目录]', description: '切换工作区并新建会话；单独 /cd 打印当前工作区' },
  { name: 'subdirs', args: '[add <目录...>|remove <序号或目录...>|clear]', description: '管理附加的读写子目录；主目录仍为默认产出位置' },
  { name: 'branch', args: '[名称]', description: '查看当前 Git 分支，或创建并切换到新分支' },
  { name: 'worktree', args: '[名称]', description: '进入 worktree，/worktree exit 离开' },
  { name: 'skills', args: '[on|off <名称>]', description: '列出技能及其开关；单独 /skills 打开选择器' },
  { name: 'memory', args: '[review]', description: '列出长期记忆；review 显示待决定的沉淀经验' },
  { name: 'insights', args: '[天数]', description: '跨会话指标、趋势与沉淀经验' },
  { name: 'profile', args: '[show]', description: '从本机重新生成 ~/.geini/USER.md；show 打印内容' },
  { name: 'plugins', args: '', description: '列出已加载插件' },
  { name: 'mcp', args: '[on|off <名称|all> | trust <名称> on|off]', description: '列出 MCP 服务器、开关或只读提示信任；单独 /mcp 打开选择器' },
  { name: 'mcp-prompt', args: '<server>:<prompt> [key=value ...]', description: '按需拉取外部 MCP prompt 模板：先确认参数与预览，再插入输入框（不自动发送）' },
  { name: 'clear', args: '', description: '清空对话历史' },
  { name: 'new', args: '[unassigned]', description: '在新标签打开会话；/new unassigned 新建无项目助理会话' },
  { name: 'assistant', args: '[on|off|auto on|off]', description: '切换助理模式或委派规划与安全审查' },
  { name: 'advisor', args: '[on|off|model <名称>|问题]', description: '开启/关闭只读顾问协作，或向顾问提问一次' },
  { name: 'sessions', args: '', description: '列出保存的会话' },
  { name: 'session', args: '[路径|目录]', description: '读取其他智能体的会话文件到上下文；单独 /session 从最近文件中选择' },
  { name: 'resume', args: '[id|index]', description: '选择已保存的会话继续' },
  { name: 'lang', args: '[zh|en]', description: '切换界面语言（zh/en）' },
  { name: 'exit', args: '', description: '退出' },
]

function localizedCommand(command) {
  return {
    ...command,
    args: command.args ? t(command.args) : '',
    description: t(command.description),
  }
}

export function commandList(runtime?) {
  const custom = Object.entries((runtime?.commands ?? {}) as Record<string, any>).map(([name, command]) => ({
    name,
    args: '',
    description: t(command.plugin ? '自定义命令（{plugin}）' : '自定义命令', { plugin: command.plugin }),
  }))
  return [...BUILTIN_COMMANDS.map(localizedCommand), ...custom]
}

export function formatCommandHelp(list = BUILTIN_COMMANDS) {
  return list
    .map(localizedCommand)
    .map(command => {
      const head = `/${command.name}${command.args ? ` ${command.args}` : ''}`
      return (head.length >= 22 ? `${head} ` : head.padEnd(22)) + command.description
    })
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
    return MODES.map(mode => ({ value: mode, label: mode, description: t(MODE_HELP[mode] ?? '') }))
  }
  if (name === 'goal') {
    return [
      { value: 'resume', label: 'resume', description: t('把暂停、受阻或受限的目标恢复为活动状态') },
      { value: 'clear', label: 'clear', description: t('清除目标，以便重新创建') },
    ]
  }
  if (name === 'worktree') {
    return [{ value: 'exit', label: 'exit', description: t('离开当前 worktree') }]
  }
  if (name === 'subdirs') {
    return [
      { value: 'add', label: 'add', description: t('向当前工作区添加一个或多个子目录') },
      { value: 'remove', label: 'remove', description: t('按序号或路径移除子目录') },
      { value: 'clear', label: 'clear', description: t('移除全部子目录（保留文件与主目录）') },
    ]
  }
  if (name === 'read') {
    return [
      { value: 'on', label: 'on', description: t('自动朗读新的助手回复') },
      { value: 'off', label: 'off', description: t('停止自动朗读回复') },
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
        description: server.enabled ? t('{n} 个工具', { n: server.tools.length }) : t('关闭'),
      }))
      for (const error of runtime?.mcp?.errors ?? []) {
        if (choices.some(choice => choice.value === error.name)) continue
        choices.push({ value: error.name, label: error.name, description: t('失败：{error}', { error: error.error }) })
      }
      if (choices.length > 0 && !choices.some(choice => choice.value === 'all')) {
        choices.push({ value: 'all', label: 'all', description: t('列出全部服务器与工具（all）') })
      }
      return choices
    }
    const clients = runtime?.mcp?.clients ?? []
    const errors = runtime?.mcp?.errors ?? []
    const choices = clients.map(client => ({
      value: client.name,
      label: client.name,
      description: t('{n} 个工具', { n: client.tools?.length ?? 0 }),
    }))
    for (const error of errors) {
      choices.push({ value: error.name, label: error.name, description: t('失败：{error}', { error: error.error }) })
    }
    if (choices.length > 0 && !choices.some(choice => choice.value === 'all')) {
      choices.push({ value: 'all', label: 'all', description: t('列出全部服务器与工具（all）') })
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
