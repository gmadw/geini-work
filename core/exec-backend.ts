// 可插拔 Bash 执行后端的纯逻辑：配置归一化、docker/ssh 命令行拼装与拒绝文案。
// 这里不碰进程与环境，只决定“命令应该在哪执行、参数长什么样”；可用性探测在宿主层 src/execution.ts。

export const EXEC_BACKENDS = ['local', 'docker', 'ssh']
export const DOCKER_SECURITY_PROFILES = ['standard', 'strict']
const DOCKER_IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/
const SSH_TARGET_RE = /^[A-Za-z0-9_][A-Za-z0-9._@:-]{0,127}$/
const DOCKER_USER_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,31})?$/
const DOCKER_MEMORY_RE = /^[1-9][0-9]*[bkmgBKMG]?$/
const RUN_ID_SAFE_RE = /[^a-z0-9_.-]+/g

// 把配置里的 execution 归一化成完整结构；任何非法字段都写进 errors 而不是抛异常，
// 这样调用方可以一次性把问题全部告诉用户。
export function normalizeExecution(raw) {
  const errors = []
  const source = typeof raw === 'string' ? { backend: raw } : (raw && typeof raw === 'object' ? raw : {})
  const backend = String(source.backend ?? 'local').trim().toLowerCase() || 'local'
  if (!EXEC_BACKENDS.includes(backend)) {
    errors.push(`execution.backend 无效："${backend}"（支持 ${EXEC_BACKENDS.join(' / ')}）`)
  }
  const dockerRaw = source.docker && typeof source.docker === 'object' ? source.docker : {}
  const image = String(dockerRaw.image ?? '').trim()
  if (backend === 'docker') {
    if (!image) errors.push('execution.backend=docker 需要 execution.docker.image（例如 alpine:3.20 或你的项目镜像）')
    else if (!DOCKER_IMAGE_RE.test(image)) errors.push(`execution.docker.image 无效："${image}"（不能含空白，也不能以 - 开头或带 shell 元字符）`)
  }
  // 安全档位：standard 保持历史行为；strict 默认断网、只读根文件系统、非 root、cap-drop ALL 与资源上限。
  const profileRaw = dockerRaw.securityProfile ?? dockerRaw.profile ?? 'standard'
  const securityProfile = String(profileRaw ?? '').trim().toLowerCase() || 'standard'
  if (!DOCKER_SECURITY_PROFILES.includes(securityProfile)) {
    errors.push(`execution.docker.securityProfile 无效："${profileRaw}"（支持 ${DOCKER_SECURITY_PROFILES.join(' / ')}）`)
  }
  const user = String(dockerRaw.user ?? '').trim()
  if (user && !DOCKER_USER_RE.test(user)) {
    errors.push(`execution.docker.user 无效："${user}"（例如 65534:65534 或 nobody）`)
  }
  const limitsRaw = dockerRaw.limits && typeof dockerRaw.limits === 'object' ? dockerRaw.limits : {}
  const limits: any = {}
  if (limitsRaw.cpus !== undefined && limitsRaw.cpus !== null && limitsRaw.cpus !== '') {
    const cpus = Number(limitsRaw.cpus)
    if (!Number.isFinite(cpus) || cpus <= 0) errors.push(`execution.docker.limits.cpus 必须是正数（分配到的 CPU 核数上限）`)
    else limits.cpus = cpus
  }
  if (limitsRaw.memory !== undefined && limitsRaw.memory !== null && limitsRaw.memory !== '') {
    const memory = String(limitsRaw.memory).trim()
    if (!DOCKER_MEMORY_RE.test(memory)) errors.push(`execution.docker.limits.memory 无效："${limitsRaw.memory}"（例如 512m 或 1073741824）`)
    else limits.memory = memory
  }
  if (limitsRaw.pids !== undefined && limitsRaw.pids !== null && limitsRaw.pids !== '') {
    const pids = Number(limitsRaw.pids)
    if (!Number.isInteger(pids) || pids <= 0) errors.push(`execution.docker.limits.pids 必须是正整数（容器内最大进程数）`)
    else limits.pids = pids
  }
  const sshRaw = source.ssh && typeof source.ssh === 'object' ? source.ssh : {}
  const target = String(sshRaw.target ?? '').trim()
  if (backend === 'ssh') {
    if (!target) errors.push('execution.backend=ssh 需要 execution.ssh.target（user@host 或 ~/.ssh/config 里的别名）')
    else if (!SSH_TARGET_RE.test(target)) errors.push(`execution.ssh.target 无效："${target}"（只允许字母、数字、点、下划线和 @ : -）`)
  }
  const rawPort = sshRaw.port ?? 22
  const port = Number(rawPort)
  if (backend === 'ssh' && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    errors.push(`execution.ssh.port 无效："${rawPort}"（需要 1–65535 的整数）`)
  }
  const workdir = String(sshRaw.workdir ?? '').trim()
  if (workdir && /[\r\n\0]/.test(workdir)) errors.push('execution.ssh.workdir 不能包含换行或空字符')
  // execution.network 未显式给出时保留 null，让容器网络继承 sandbox.network；
  // 'ask' 是合法档位（默认断网、联网经权限门单次放行），非法笔误写进 errors 走 fail-closed。
  const rawNetwork = source.network
  let network = null
  if (rawNetwork !== undefined && rawNetwork !== null && String(rawNetwork).trim() !== '') {
    const candidate = String(rawNetwork).trim().toLowerCase()
    if (candidate === 'host' || candidate === 'none' || candidate === 'ask') network = candidate
    else errors.push(`execution.network 无效："${rawNetwork}"（支持 host / none / ask；省略则继承 sandbox.network）`)
  }
  return {
    config: {
      backend: EXEC_BACKENDS.includes(backend) ? backend : 'local',
      network,
      docker: { image, securityProfile: DOCKER_SECURITY_PROFILES.includes(securityProfile) ? securityProfile : 'standard', user, limits },
      ssh: { target, port: Number.isInteger(port) ? port : 22, workdir },
    },
    errors,
  }
}

// POSIX shell 单引号转义：'it'\''s'。远端目录会拼进 ssh 的远程命令行，必须防注入。
export function shellSingleQuote(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`
}

// 容器实际网络档位：execution.network 显式配置优先，否则继承 sandbox.network，再兜底 host。
export function resolveContainerNetwork(execution, sandbox) {
  const value = String(execution?.network ?? sandbox?.network ?? 'host').trim().toLowerCase()
  return value === 'none' || value === 'ask' || value === 'host' ? value : 'host'
}

// strict 档位的容器网络：默认断网；只有显式 execution.network='host'（含 ask 单次放行覆盖）才允许 host。
export function resolveStrictContainerNetwork(execution) {
  return execution?.network === 'host' ? 'host' : 'none'
}

export function dockerContainerName(runId) {
  const safe = String(runId ?? '').toLowerCase().replace(RUN_ID_SAFE_RE, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 48) || 'run'
  return `geini-${safe}`
}

// docker 后端：把宿主工作目录挂到容器的 /workspace，在容器里跑 /bin/sh -c。
// host 用默认 bridge；none 断网；ask 与 seatbelt/bwrap 语义一致（默认断网，联网在权限门单次放行后传 host）。
// securityProfile=strict 时追加加固参数：--init、--name/--label、只读根 + /tmp、cap-drop ALL、
// no-new-privileges、非 root --user、显式 --network 与可配置的 pids/memory/cpus 上限。
export function dockerArgv({ command, cwd, network = 'host', runId = '' }: any = {}, docker) {
  const strict = docker?.securityProfile === 'strict'
  if (!strict) {
    const args = ['run', '--rm', '-i', '-v', `${cwd}:/workspace`, '-w', '/workspace']
    if (network === 'none' || network === 'ask') args.push('--network', 'none')
    args.push(String(docker?.image ?? ''), '/bin/sh', '-c', String(command ?? ''))
    return args
  }
  const name = dockerContainerName(runId || `t${Date.now().toString(36)}`)
  const limits = docker?.limits && typeof docker.limits === 'object' ? docker.limits : {}
  const args = [
    'run', '--rm', '-i', '--init',
    '--name', name,
    '--label', `geini.run=${runId || name}`,
    '--label', 'geini.managed=true',
    '--read-only',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--user', String(docker?.user || '65534:65534'),
    '-v', `${cwd}:/workspace`,
    '-w', '/workspace',
    '--network', network === 'host' ? 'host' : 'none',
  ]
  if (limits.pids !== undefined) args.push('--pids-limit', String(limits.pids))
  if (limits.memory !== undefined) args.push('--memory', String(limits.memory))
  if (limits.cpus !== undefined) args.push('--cpus', String(limits.cpus))
  args.push(String(docker?.image ?? ''), '/bin/sh', '-c', String(command ?? ''))
  return args
}

// 清理命令：按容器名强制删除（超时/取消后 --rm 未必生效）。
export function dockerCleanupArgv(name) {
  return ['rm', '-f', String(name ?? '')]
}

// ssh 后端：-T 不分配 TTY，避免管道阻塞；目标主机/端口来自已校验的配置。
// 传入 runId 时启用远端加固包装：setsid 让远端命令成为独立进程组并写 pgid 文件，
// 远端 timeout 兜底，本地超时后用 sshRemoteKillArgv 按进程组发 TERM。
export function sshArgv({ command, target, port = 22, workdir = '', runId = '', timeoutMs = 0 }: any = {}) {
  const args = ['-T']
  if (Number(port) && Number(port) !== 22) args.push('-p', String(port))
  const dir = String(workdir ?? '').trim()
  const rawCommand = String(command ?? '')
  if (!runId) {
    const remote = dir ? `cd ${shellSingleQuote(dir)} && ${rawCommand}` : rawCommand
    args.push(String(target ?? ''), remote)
    return args
  }
  const safeId = String(runId).toLowerCase().replace(RUN_ID_SAFE_RE, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 48) || 'run'
  const pgidFile = `/tmp/geini-${safeId}.pgid`
  const timeoutSec = Number(timeoutMs) > 0 ? Math.max(1, Math.ceil(Number(timeoutMs) / 1000)) : 0
  const execPart = timeoutSec > 0
    ? `exec timeout -k 5 ${timeoutSec} sh -c ${shellSingleQuote(rawCommand)}`
    : `exec sh -c ${shellSingleQuote(rawCommand)}`
  const inner = `printf '%s\\n' "$$" > ${pgidFile}; ${execPart}`
  const script = `rm -f ${pgidFile}; if command -v setsid >/dev/null 2>&1; then exec setsid sh -c ${shellSingleQuote(inner)}; else exec sh -c ${shellSingleQuote(inner)}; fi`
  const remote = dir ? `cd ${shellSingleQuote(dir)} && ${script}` : script
  args.push(String(target ?? ''), remote)
  return args
}

// 本地超时后发给远端的清理命令：按 pgid 文件终止整个进程组并删除标记文件。
export function sshRemoteKillArgv({ target, port = 22, runId }: any = {}) {
  const safeId = String(runId ?? '').toLowerCase().replace(RUN_ID_SAFE_RE, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 48) || 'run'
  const pgidFile = `/tmp/geini-${safeId}.pgid`
  const script = `f=${pgidFile}; if [ -f "$f" ]; then p=$(cat "$f" 2>/dev/null); rm -f "$f"; if [ -n "$p" ]; then kill -TERM -"$p" 2>/dev/null || kill -TERM "$p" 2>/dev/null || true; fi; fi`
  const args = ['-T']
  if (Number(port) && Number(port) !== 22) args.push('-p', String(port))
  args.push(String(target ?? ''), script)
  return args
}

// 写进 /api/state 与账本的精简状态，不含任何密钥。
export function executionSummary(status) {
  const backend = status?.backend ?? 'local'
  const summary: any = { backend, available: status?.available !== false }
  if (status?.reason) summary.reason = status.reason
  if (backend === 'docker') {
    summary.image = status?.docker?.image ?? ''
    if (status?.docker?.securityProfile === 'strict') summary.securityProfile = 'strict'
  }
  if (backend === 'ssh') summary.target = status?.ssh?.target ?? ''
  return summary
}

// 配置了远端后端但本机缺命令时拒绝执行（fail-closed）：不能悄悄退回本地，否则同一条命令
// 会从“在容器里改文件”变成“在宿主上改文件”。
export function executionRefusal(status, toolName = 'Bash') {
  const backend = status?.backend ?? 'local'
  if (status?.invalid === true) {
    return `[execution] 已拒绝 ${toolName}：execution 配置有误（${status.reason || '字段无效'}）。命令没有执行。改法：修正 config.json 的 execution 配置，或删除该项使用 local。`
  }
  if (backend === 'local' || status?.available !== false) return null
  const reason = status?.reason || '本机找不到所需客户端'
  const fix = backend === 'docker'
    ? '安装并启动 Docker（docker --version 可用），或把 execution.backend 改回 local'
    : '确认 ssh 客户端可用（ssh -V 能输出）并已配置免密登录，或把 execution.backend 改回 local'
  return `[execution] 已拒绝 ${toolName}：execution.backend=${backend} 已配置，但本机不可用（${reason}）。命令没有执行。改法：${fix}。`
}
