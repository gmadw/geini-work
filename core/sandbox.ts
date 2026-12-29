// 沙箱的第一层：配置校验、策略文本、以及"这次运行有没有隔离"的表述。
// 真正的隔离由外部程序执行（Linux 的 bwrap、macOS 的 sandbox-exec），
// 探测与包装在 src/sandbox.ts；这里只放纯逻辑，便于在任何平台上测试。

import { resolveContainerNetwork } from './exec-backend.ts'

export const SANDBOX_MODES = ['off', 'auto', 'require']
export const SANDBOX_NETWORKS = ['host', 'ask', 'none']

export const SANDBOX_MODE_HELP = {
  off: '不隔离（默认）',
  auto: '能隔离就隔离，不可用则降级并提示',
  require: '必须隔离；后端不可用时拒绝 Bash 命令（不降级）',
}

// 认不出的取值直接报错：把 "required"、"bwrap" 这类笔误静默当成 off，
// 会让人以为已经开了隔离，而实际什么都没做。
export function normalizeSandbox(raw) {
  const input = typeof raw === 'string' ? { mode: raw } : (raw && typeof raw === 'object' ? raw : {})
  const mode = input.mode ?? 'off'
  if (!SANDBOX_MODES.includes(mode)) {
    throw new Error(`sandbox.mode 无效："${mode}"。只能是 ${SANDBOX_MODES.join(' / ')}。`)
  }
  const network = input.network ?? 'host'
  if (!SANDBOX_NETWORKS.includes(network)) {
    throw new Error(`sandbox.network 无效："${network}"。只能是 ${SANDBOX_NETWORKS.join(' / ')}。`)
  }
  return { mode, network }
}

// 账本里存的紧凑形态：只留判断"这次有没有隔离"需要的事实。
export function sandboxSummary(status: any = {}) {
  return {
    mode: status.mode ?? 'off',
    network: status.network ?? 'host',
    backend: status.backend ?? 'none',
    available: status.available === true,
  }
}

// 启动提示只在"有话说"时返回文本：off 且没有被显式关掉时保持安静，
// 否则每个会话都先刷一行"没有沙箱"，很快会被当成噪声忽略，等于没提示。
export function formatSandboxNotice(status: any = {}) {
  const mode = status.mode ?? 'off'
  if (mode === 'off') {
    if (status.source === 'flag') return '[sandbox] 已按 --no-sandbox 关闭隔离，本次命令不受沙箱约束'
    if (status.source === 'job') return '[sandbox] 该任务声明不使用沙箱，命令不受沙箱约束'
    return ''
  }
  const network = status.network ?? 'host'
  const where = `mode=${mode} · network=${network}`
  if (status.available) {
    if (status.backend === 'docker') {
      const netNote = network === 'none' ? '容器断网' : network === 'ask' ? '联网逐条询问放行，未放行命令断网' : '容器默认可联网'
      const detail = status.reason ? ` · ${status.reason}` : ''
      return `[sandbox] docker 容器隔离已启用（${where} · ${netNote}）${detail}`
    }
    return `[sandbox] ${status.backend} 已启用（${where}）`
  }
  const reason = status.reason || '没有可用的后端'
  // require 拿不到隔离时不能降级成"无隔离执行"：说清命令会被拒绝，并给出解除办法。
  if (mode === 'require') {
    return `[sandbox] 不可用：${reason}（${where}）；Bash 命令将被拒绝。把 sandbox.mode 改为 auto 可降级为无隔离执行，或本次启动加 --no-sandbox`
  }
  return `[sandbox] 不可用：${reason}（${where}）；命令将以无隔离方式执行`
}

// 把“本地文件系统沙箱”和“Docker 执行后端”合成一份统一的隔离状态，供预检、提示与账本使用。
// 注意不改调用方持有的原始 sandbox：本地 wrapWithSandbox 仍只认 bwrap/seatbelt，docker 走 dockerArgv。
// ssh 只是远端 shell，不提供任何沙箱隔离承诺，因此不能顶替 require。
export function effectiveSandboxStatus(sandbox: any = {}, execution: any = null): any {
  const base = sandbox && typeof sandbox === 'object' ? sandbox : {}
  const mode = base.mode ?? 'off'
  if (mode === 'off' || execution?.backend !== 'docker') {
    if (mode === 'require' && base.available !== true && execution?.backend === 'ssh' && execution?.invalid !== true) {
      return { ...base, reason: `${base.reason || '本地沙箱不可用'}；execution.backend=ssh 仅切换远端 shell，不提供沙箱隔离` }
    }
    return base
  }
  const network = resolveContainerNetwork(execution, base)
  if (base.available !== true && execution?.available === true && execution?.invalid !== true) {
    const localNote = base.reason ? `本地沙箱不可用（${base.reason}）` : '本地无内置沙箱后端'
    return {
      ...base,
      available: true,
      degraded: false,
      backend: 'docker',
      localBackend: base.backend ?? 'none',
      localReason: base.reason ?? '',
      network,
      reason: `${localNote}，改由 Docker 容器提供命令隔离`,
    }
  }
  if (base.available !== true && mode === 'require' && execution?.invalid !== true) {
    const dockerReason = execution?.reason || '本机找不到可用的 docker 客户端'
    const localReason = base.reason || '本地沙箱不可用'
    return { ...base, network, reason: `${localReason}；Docker 后端也不可用（${dockerReason}）` }
  }
  return { ...base, network: base.network ?? network }
}

// mode=require 的底线：后端不可用时拒绝启动命令，而不是静默跑在无隔离环境里。
// Windows 没有内核级文件系统隔离（bwrap / sandbox-exec 均不可用），这条让 Windows 上的 require 也是诚实的。
export function sandboxRefusal(status: any = {}, toolName = 'Bash') {
  if (status?.mode !== 'require' || status?.available === true) return ''
  const reason = status.reason || '没有可用的隔离后端'
  return (
    `[sandbox] 已拒绝 ${toolName}：sandbox.mode=require 要求必须隔离，但当前环境没有可用的沙箱后端（${reason}）。命令没有执行。` +
    '改法：把 sandbox.mode 调成 auto（可用则隔离，不可用则明确提示后无隔离执行）或 off，或本次启动加 --no-sandbox；' +
    'Linux 可安装 bwrap，macOS 使用系统自带的 sandbox-exec；Windows 暂无内置的沙箱后端，需要隔离请在 WSL2 或容器里运行 geini'
  )
}

// 给 Web /api/state 与账本用的一份紧凑报告：不暴露内部检测缓存，只留人要看的事实。
export function sandboxReport(status: any = {}) {
  return {
    ...sandboxSummary(status),
    degraded: status.degraded === true,
    reason: status.reason ?? '',
    notice: formatSandboxNotice(status),
    refusal: sandboxRefusal(status),
  }
}

// 会联网的命令：`network: ask` 时把它们拦成"要人点头"。
// 只认包管理器与传输类动词，不猜脚本内部行为——`node -e "fetch(...)"` 这类留给守卫与人工。
// 命中只是"问一次"，不是拒绝；误报的代价是多点一次确认，漏报的代价是悄悄联网。
const NETWORK_COMMANDS: any[] = [
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci|create|publish|update)\b/i, '包安装/发布'],
  [/\b(?:pip|pip3|python3?\s+-m\s+pip)\s+install\b/i, 'pip 安装'],
  [/\b(?:apt|apt-get|yum|dnf|apk|brew|choco|scoop|winget)\s+(?:install|update|upgrade|add)\b/i, '系统包安装'],
  [/\bgit\s+(?:clone|fetch|pull|push|ls-remote|submodule)\b/i, 'git 远端操作'],
  [/\b(?:curl|wget|aria2c)\b/i, '下载'],
  [/\b(?:ssh|scp|sftp|rsync)\b/i, '远程传输'],
  [/\b(?:docker|podman)\s+(?:pull|push|login)\b/i, '镜像拉取'],
  [/\b(?:go|cargo|gem|composer|dotnet|nuget|mvn|gradle)\s+(?:get|install|restore|publish)\b/i, '依赖下载'],
  [/\bnpx\s/i, 'npx 拉取'],
  [/\b(?:aws|az|gcloud|gsutil|kubectl|terraform)\b/i, '云/集群命令'],
]

// 返回命中的类别名（写进提问原因），没命中返回 null。
export function matchNetworkCommand(command) {
  const text = String(command ?? '')
  if (!text.trim()) return null
  for (const [pattern, label] of NETWORK_COMMANDS) {
    const match = pattern.exec(text)
    if (match) return `${label}（${match[0].trim()}）`
  }
  return null
}

// 把路径塞进 SBPL 字符串字面量：反斜杠与双引号不转义会让整份策略语法错位，
// 而语法错的策略在 macOS 上不会被拒绝——它会静默变成另一套规则。
function sbplString(value) {
  return `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

// macOS 的 seatbelt：内核按策略强制，不支持"换一个文件系统视图"，只支持"允许/拒绝某类操作"。
// 所以这里用 `(allow default)` 打底再收窄 —— 反过来写 `(deny default)` 要逐条放行
// dyld、mach lookup、sysctl 等一大堆东西，挂一漏万，命令几乎跑不起来。
// SBPL 的规则是"最后匹配的生效"，因此 deny 必须写在 allow 之后。
export function formatSeatbeltProfile({ cwd, tmpDirs = [], network = 'host' }: any = {}) {
  const writable = [cwd, ...tmpDirs].filter(Boolean)
  const lines = [
    '(version 1)',
    '(allow default)',
  ]
  // network=ask 的语义是"默认断网，联网要人点头"：所以它也断，与 none 同档。
  if (network !== 'host') lines.push('(deny network*)')
  lines.push('(deny file-write*)')
  lines.push('(allow file-write*')
  for (const dir of writable) lines.push(`  (subpath ${sbplString(dir)})`)
  // /dev/null 与 shell 重定向：不放行会让 `cmd > /dev/null` 这类日常写法直接失败。
  lines.push('  (literal "/dev/null")', '  (literal "/dev/stdout")', '  (literal "/dev/stderr")')
  lines.push('  (subpath "/dev/fd")')
  lines.push(')')
  return `${lines.join('\n')}\n`
}
