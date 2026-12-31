
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'


let cached = null

function which(command) {
  if (process.platform !== 'win32') return []
  const result = spawnSync('where.exe', [command], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 2_000,
  })
  if (result.status !== 0) return []
  return String(result.stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

function pushUnique(list, value) {
  const file = String(value ?? '').trim()
  if (file && !list.some(item => item.toLowerCase() === file.toLowerCase())) list.push(file)
}

// POSIX 侧同样不能假定 /bin/sh 存在：Termux/Android 的 shell 在 $PREFIX/bin，
// 优先顺序保持普通 Linux 仍用 /bin/sh（行为不变），Termux 用 $PREFIX/bin/sh。
export function findPosixShell({ platform = process.platform, env = process.env, exists = existsSync }: any = {}) {
  const termux = platform === 'android' || Boolean(env.TERMUX_VERSION) || String(env.PREFIX ?? '').includes('com.termux')
  const candidates = []
  if (termux) candidates.push(env.PREFIX ? path.join(env.PREFIX, 'bin', 'sh') : '')
  candidates.push('/bin/sh', env.SHELL || '')
  if (termux || platform === 'android') candidates.push('/system/bin/sh')
  candidates.push('/usr/bin/sh')
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate
  }
  return 'sh'
}

// 纯检测逻辑可注入 exists / which，测试不依赖本机安装状态。
export function findGitBash({ env = process.env, exists = existsSync, locate = which }: any = {}) {
  const candidates = []
  pushUnique(candidates, env.GEINI_GIT_BASH)
  for (const key of ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']) {
    if (env[key]) {
      const suffix = key === 'LOCALAPPDATA' ? ['Programs', 'Git', 'bin', 'bash.exe'] : ['Git', 'bin', 'bash.exe']
      pushUnique(candidates, path.win32.join(env[key], ...suffix))
    }
  }
  // 标准安装路径已经命中时不必再 spawn where.exe 查 PATH（Windows 上一次约 150ms 同步阻塞）；
  // locate 的结果本来就排在环境变量候选之后，提前返回不改变优先级。
  const known = candidates.find(file => exists(file))
  if (known) return known
  for (const git of locate('git')) {
    const dir = path.win32.dirname(git)
    pushUnique(candidates, path.win32.join(dir, 'bash.exe'))
    pushUnique(candidates, path.win32.join(path.win32.dirname(dir), 'bin', 'bash.exe'))
  }
  for (const bash of locate('bash')) {
    // System32\bash.exe 通常是 WSL；它不是 Git Bash，也不能把工作区语义混进 Linux 子系统。
    if (/\\Windows\\System32\\bash\.exe$/i.test(bash)) continue
    if (/\\Git\\(?:bin|usr\\bin)\\bash\.exe$/i.test(bash)) pushUnique(candidates, bash)
  }
  return candidates.find(file => exists(file)) ?? null
}

export function detectShell() {
  if (cached) return cached
  if (process.platform !== 'win32') {
    cached = { kind: 'posix', command: findPosixShell(), gitBash: null }
    return cached
  }
  const gitBash = findGitBash()
  cached = gitBash
    ? { kind: 'git-bash', command: gitBash, gitBash }
    : { kind: 'cmd', command: 'cmd.exe', gitBash: null }
  return cached
}

export function looksLikeCmdCommand(command) {
  const source = String(command ?? '')
  return /2\s*>\s*nul|%[^\s%]+%|\.(?:cmd|bat)(?:\s|"|$)|(?:^|(?:&&|\||;)\s*)(?:dir|type|findstr|move|copy|ren|del|rmdir|where|powershell|pwsh|cmd)(?:\s|$)/i.test(source)
    || /[^&>]&(?![&>])/.test(source)
}

export function selectShell(command, { requested = 'auto' }: any = {}) {
  const detected = detectShell()
  const choice = String(requested ?? 'auto').toLowerCase()
  if (detected.kind === 'posix') return detected
  if (choice === 'cmd') return { kind: 'cmd', command: 'cmd.exe', gitBash: detected.gitBash }
  if (choice === 'git-bash' || choice === 'bash') {
    if (!detected.gitBash) throw new Error('未检测到 Git Bash。可设置 GEINI_GIT_BASH 为 bash.exe 的完整路径，或改用 shell: "cmd"。')
    return { kind: 'git-bash', command: detected.gitBash, gitBash: detected.gitBash }
  }
  if (choice !== 'auto') throw new Error(`未知 shell "${requested}"：只支持 auto / git-bash / cmd`)
  if (detected.gitBash && !looksLikeCmdCommand(command)) return detected
  return { kind: 'cmd', command: 'cmd.exe', gitBash: detected.gitBash }
}

export function shellEnvironmentDescription() {
  const detected = detectShell()
  if (detected.kind === 'posix') return detected.command
  if (detected.kind === 'git-bash') {
    return `auto（检测到 Git Bash: ${detected.command}；POSIX 命令用 Git Bash，Windows 命令用 cmd.exe）`
  }
  return 'cmd.exe（未检测到 Git Bash；Bash 只是工具名，不代表 POSIX shell）'
}
