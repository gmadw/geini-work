export const MODES = ['default', 'acceptEdits', 'bypassPermissions', 'plan']

export const MODE_HELP = {
  default: 'ask before writes and shell commands',
  acceptEdits: 'auto-approve Write/Edit, still ask for shell',
  plan: 'read-only, block every change',
  bypassPermissions: 'never ask (dangerous)',
}

const WRITE_TOOLS = new Set(['Write', 'Edit'])
const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'TodoWrite', 'Skill', 'Verify'])

export function isReadOnlyBashCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return false
  const normalized = command.trim()
  if (/[\r\n&|;<>`]/.test(normalized) || normalized.includes('$(')) return false
  const [executable, ...args] = normalized.split(/\s+/)
  const name = executable.toLowerCase()
  if (name === 'ipconfig') {
    return args.length === 0 || args.every(arg => ['/all', '/displaydns', '/?'].includes(arg.toLowerCase()))
  }
  if (['node', 'npm', 'python', 'python3'].includes(name)) {
    return args.length === 1 && ['--version', '-v', '-V'].includes(args[0])
  }
  return false
}

export class PermissionError extends Error {
  declare blockedBy: any
  constructor(message, { blockedBy = null }: any = {}) {
    super(message)
    this.name = 'PermissionError'
    // 拒绝的归属：宿主按它区分"守卫拒绝"/"用户拒绝"/"计划模式拦下"，不要一律记成 plan。
    this.blockedBy = blockedBy
  }
}

export function decide({ toolName, input, mode, readOnly, isReadOnlyTool, guard }: any) {
  // 安全守卫的 deny 是终态，先于权限模式判定：模式只回答"要不要问人"，
  // 不回答"能不能越过守卫"。顺序反了，bypassPermissions 就成了危险命令的开关。
  if (guard?.action === 'deny') {
    return {
      allowed: false,
      blockedBy: 'guard',
      reason: guard.reason || `安全守卫拒绝了 ${toolName}`,
    }
  }

  if (mode === 'bypassPermissions') return { allowed: true }

  const declared = readOnly === undefined
    ? (typeof isReadOnlyTool === 'function' ? isReadOnlyTool(toolName) === true : false) ||
      READ_ONLY_TOOLS.has(toolName)
    : readOnly === true
  const isReadOnly = declared || (toolName === 'Bash' && isReadOnlyBashCommand(input?.command))

  if (mode === 'plan') {
    if (!isReadOnly) {
      return {
        allowed: false,
        reason: `Plan mode blocks ${toolName}. Switch mode to make changes.`,
      }
    }
    return { allowed: true }
  }

  if (isReadOnly) return { allowed: true }
  if (WRITE_TOOLS.has(toolName) && mode === 'acceptEdits') return { allowed: true }

  const prompt =
    toolName === 'Bash'
      ? `Bash: ${input?.command ?? ''}`
      : input?.file_path
        ? `${toolName} ${input.file_path}`
        : toolName
  return { allowed: null, prompt }
}

export async function authorize({ toolName, input, mode, ask, readOnly, isReadOnlyTool, guard }: any) {
  const verdict = decide({ toolName, input, mode, readOnly, isReadOnlyTool, guard })
  if (verdict.allowed === true) return true
  if (verdict.allowed === false) throw new PermissionError(verdict.reason, { blockedBy: verdict.blockedBy })

  const answer = await ask({
    toolName,
    input,
    question: `Allow ${verdict.prompt}? [y/N/a=always]`,
  })
  const normalized = String(answer ?? '').trim().toLowerCase()
  if (normalized === 'a' || normalized === 'always') return { remember: true }
  return normalized === 'y' || normalized === 'yes'
}

// 无人值守宿主（管道 / CI / cron / 子代理 / ACP）不能替人批准：
// decide() 在这两种模式下会在调用 ask 之前直接放行，宿主硬编码的"拒绝"会被短路，
// 于是无人看着的时候写文件与命令执行全部自动通过。所以把闸门前移到入口。
export const UNATTENDED_UNSAFE_MODES = ['acceptEdits', 'bypassPermissions']

// 授权只承认"点名"：bypassPermissions 覆盖 acceptEdits（前者是后者的超集），
// 反向不成立——授了 acceptEdits 绝不放行 bypassPermissions。
const MODE_RANK = { acceptEdits: 1, bypassPermissions: 2 }

// 授权值的唯一入口。CLI 传字符串（逗号分隔），cron job 传数组。
// 认不出的模式直接报错：把 "bypass" 之类的笔误静默当成"没授权"会让人以为开关失效。
export function parseUnattendedGrant(value) {
  if (value === undefined || value === null || value === '') return []
  const list = Array.isArray(value) ? value : String(value).split(',')
  const modes = []
  for (const raw of list) {
    const mode = String(raw ?? '').trim()
    if (!mode) continue
    if (!UNATTENDED_UNSAFE_MODES.includes(mode)) {
      throw new PermissionError(
        `无人值守授权里的模式无效："${mode}"。只能是 ${UNATTENDED_UNSAFE_MODES.join(' 或 ')}。`,
      )
    }
    if (!modes.includes(mode)) modes.push(mode)
  }
  return modes
}

export function allowsUnattendedMode(allow, mode) {
  if (!UNATTENDED_UNSAFE_MODES.includes(mode)) return true
  const granted = Array.isArray(allow) ? allow : parseUnattendedGrant(allow)
  const need = MODE_RANK[mode]
  return granted.some(item => (MODE_RANK[item] ?? 0) >= need)
}

// 授权生效时给操作者的一句明确告知：无人值守自动批准是有人担责的决定，不能悄悄发生。
export function formatUnattendedNotice({ host = 'geini', mode, source = 'explicit opt-in' }: any = {}) {
  return `[unattended] ${host} 以 ${mode} 运行：写文件与命令执行不再等待人工批准（授权来源：${source}）`
}

// 各宿主怎么授权各不相同：给错指引会让人去改一个根本不生效的地方。
const GRANT_HINTS = {
  cron: job => `在该任务的 cron.json 条目上加 "unattendedApproval": ["${job}"]（geini cron add --allow-unattended ${job}）`,
  acp: () => 'ACP 服务不提供无人值守授权，请改用 cron 任务或 -p',
  subagent: job => `由父会话授权：父会话加 --allow-unattended ${job}，子代理只能继承`,
  repl: job => `REPL / TUI 只在终端里交互运行时才允许高权限；无人值守请改用 -p 并加 --allow-unattended ${job}`,
  web: () => 'geini web 绑定非 loopback 地址时不提供无人值守授权；请改用 loopback，或用 -p 并加 --allow-unattended',
  print: job => `本次运行加 --allow-unattended ${job}`,
  sdk: job => `在宿主里显式传 unattendedGrant: ["${job}"]（createHostAgent 参数），或把 permissionMode 降回 default / plan`,
}

function grantHint(host, mode) {
  const key = /cron/i.test(host)
    ? 'cron'
    : /sdk/i.test(host)
      ? 'sdk'
      : /acp/i.test(host)
      ? 'acp'
      : /子代理/.test(host)
        ? 'subagent'
        : /web/i.test(host)
          ? 'web'
          : /repl|tui/i.test(host)
            ? 'repl'
            : 'print'
  return GRANT_HINTS[key](mode)
}

export function assertModeForHost(mode, { interactive, host = 'geini', allow }: any = {}) {
  // 只有显式声明"有人在旁边"才算有人：漏传 interactive 一律按无人值守处理，
  // 否则新增入口会默认放行。
  if (interactive === true) return mode
  if (!UNATTENDED_UNSAFE_MODES.includes(mode)) return mode
  if (allowsUnattendedMode(allow, mode)) return mode
  throw new PermissionError(
    `${host} 运行在无人值守环境，不能使用 ${mode}：` +
      '该模式会在提问之前直接放行写文件与命令执行。' +
      '要么改用 default（写操作会被拒绝）或 plan（只读）；' +
      `要么显式授权：${grantHint(host, mode)}。`,
  )
}
