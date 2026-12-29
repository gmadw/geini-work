// 可插拔 Bash 执行后端的纯逻辑：配置归一化、docker/ssh 命令行拼装与拒绝文案。
// 这里不碰进程与环境，只决定“命令应该在哪执行、参数长什么样”；可用性探测在宿主层 src/execution.ts。

export const EXEC_BACKENDS = ['local', 'docker', 'ssh']
const DOCKER_IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/
const SSH_TARGET_RE = /^[A-Za-z0-9_][A-Za-z0-9._@:-]{0,127}$/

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
      docker: { image },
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

// docker 后端：把宿主工作目录挂到容器的 /workspace，在容器里跑 /bin/sh -c。
// host 用默认 bridge；none 断网；ask 与 seatbelt/bwrap 语义一致（默认断网，联网在权限门单次放行后传 host）。
export function dockerArgv({ command, cwd, network = 'host' }, docker) {
  const args = ['run', '--rm', '-i', '-v', `${cwd}:/workspace`, '-w', '/workspace']
  if (network === 'none' || network === 'ask') args.push('--network', 'none')
  args.push(String(docker?.image ?? ''), '/bin/sh', '-c', String(command ?? ''))
  return args
}

// ssh 后端：-T 不分配 TTY，避免管道阻塞；目标主机/端口来自已校验的配置。
export function sshArgv({ command, target, port = 22, workdir = '' }) {
  const args = ['-T']
  if (Number(port) && Number(port) !== 22) args.push('-p', String(port))
  const dir = String(workdir ?? '').trim()
  const remote = dir ? `cd ${shellSingleQuote(dir)} && ${command}` : String(command ?? '')
  args.push(String(target ?? ''), remote)
  return args
}

// 写进 /api/state 与账本的精简状态，不含任何密钥。
export function executionSummary(status) {
  const backend = status?.backend ?? 'local'
  const summary: any = { backend, available: status?.available !== false }
  if (status?.reason) summary.reason = status.reason
  if (backend === 'docker') summary.image = status?.docker?.image ?? ''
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