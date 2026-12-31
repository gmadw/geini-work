// 沙箱的适配层：探测本机有没有可用的隔离后端，把配置 + 探测结果合成一次运行的沙箱状态，
// 并把要执行的命令包进那层隔离里（Linux: bwrap / macOS: sandbox-exec）。
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { formatSandboxNotice, formatSeatbeltProfile, normalizeSandbox } from '../core/sandbox.ts'

let detected = null

// bwrap 有版本号不等于能用：部分发行版（如 Ubuntu 24.04 起）用 AppArmor 限制
// 非特权 user namespace，`bwrap --version` 照常成功，真起沙箱才 EPERM。
// 所以探测必须真的起一次最小沙箱。
const BWRAP_SMOKE = ['--ro-bind', '/', '/', '--dev', '/dev', '--', '/bin/sh', '-c', 'true']
const SEATBELT_SMOKE = ['-p', '(version 1)(allow default)', '/bin/sh', '-c', 'true']

export function detectSandbox() {
  if (detected) return detected
  if (process.platform === 'win32') {
    detected = { available: false, backend: 'none', reason: 'Windows 未提供文件系统级隔离（需要原生 API 或容器）' }
    return detected
  }
  const probe = process.platform === 'darwin'
    ? { backend: 'seatbelt', command: 'sandbox-exec', args: ['-h'], smoke: SEATBELT_SMOKE }
    : { backend: 'bwrap', command: 'bwrap', args: ['--version'], smoke: BWRAP_SMOKE }
  const version = spawnSync(probe.command, probe.args, { timeout: 2000, stdio: 'ignore' })
  if (version.error) {
    detected = { available: false, backend: 'none', reason: `未找到 ${probe.command}` }
    return detected
  }
  // `sandbox-exec -h` 与 `bwrap --version` 只证明程序在，不证明策略能落地。
  const smoke = spawnSync(probe.command, probe.smoke, { timeout: 5000, stdio: 'ignore' })
  if (smoke.error || smoke.status !== 0) {
    detected = {
      available: false,
      backend: 'none',
      reason: probe.backend === 'bwrap'
        ? 'bwrap 存在但无法启动沙箱（可能禁用了非特权 user namespace）'
        : 'sandbox-exec 存在但策略被拒绝（系统可能已禁用 seatbelt）',
    }
    return detected
  }
  detected = { available: true, backend: probe.backend, reason: '' }
  return detected
}

// seatbelt 只认"允许写哪些路径"，所以要把临时目录一起放行；macOS 的 /tmp 与
// /var/folders 都是符号链接，内核看到的是 /private 下的真实路径，两个都得写。
export function seatbeltTmpDirs() {
  return [...new Set([
    tmpdir(),
    '/tmp',
    '/private/tmp',
    '/var/folders',
    '/private/var/folders',
  ].filter(Boolean))]
}

// bwrap 的参数表：根只读，工作区与临时目录可写。
// 顺序有意义——`--ro-bind / /` 之后再用 `--bind` 覆盖，才能得到"只读世界 + 可写一角"。
export function bwrapArgv({ cwd, network = 'host', tmpdir: tempDir = tmpdir() }: any = {}) {
  // 临时目录必须可写：测试、编译器、下载缓存都往 TMPDIR 写；不能只绑 /tmp，否则自定义 TMPDIR 时全失败。
  const tmpDirs = [...new Set([String(tempDir ?? ''), '/tmp'].filter(Boolean))]
    .filter(dir => existsSync(dir))
  const args = [
    '--die-with-parent',
    '--ro-bind', '/', '/',
    '--dev', '/dev',
    '--proc', '/proc',
    ...tmpDirs.flatMap(dir => ['--bind', dir, dir]),
    '--bind', String(cwd), String(cwd),
    '--chdir', String(cwd),
  ]
  // 网络默认跟配置走：host 共享宿主网络；none / ask 都断开——ask 的放行发生在权限门，
  // 放行后调用方会把这一条的 network 改成 host 再包。
  if (network !== 'host') args.push('--unshare-net')
  return args
}

// 把一条已经决定要跑的命令包进沙箱。返回 sandboxed 让调用方知道有没有真的包上。
// 注意：这里只负责"包"，不负责"要不要跑"——放行与否是权限门的事，两者不能混。
export function wrapWithSandbox({ command, args, cwd, detached = false }, status) {
  const plan = { command, args, detached, sandboxed: false, reason: '' }
  if (!status || status.mode === 'off') return plan
  if (!status.available) return { ...plan, reason: status.reason || '沙箱不可用' }
  if (status.backend === 'seatbelt') {
    // sandbox-exec 没有"--"分隔符约定，策略用 -p 内联传入；命令作为其后的第一个参数。
    return {
      command: 'sandbox-exec',
      args: ['-p', formatSeatbeltProfile({ cwd, tmpDirs: seatbeltTmpDirs(), network: status.network }), command, ...args],
      detached,
      sandboxed: true,
      reason: '',
    }
  }
  if (status.backend !== 'bwrap') return { ...plan, reason: `${status.backend} 包装尚未实现` }
  return {
    command: 'bwrap',
    args: [...bwrapArgv({ cwd, network: status.network }), '--', command, ...args],
    detached,
    sandboxed: true,
    reason: '',
  }
}

// mode 用于命令行覆盖（--no-sandbox）；source 决定提示怎么措辞（config / flag / job）。
export function resolveSandbox(raw, { mode, source }: any = {}) {
  const base = typeof raw === 'string' ? { mode: raw } : (raw ?? {})
  const config = normalizeSandbox(mode ? { ...base, mode } : base)
  const detection = detectSandbox()
  return {
    ...config,
    backend: detection.backend,
    available: detection.available,
    // 只有"要求隔离"却没隔离上才算降级；off 本来就是没隔离，不算异常。
    degraded: config.mode !== 'off' && !detection.available,
    reason: detection.reason,
    source: source ?? base.source ?? 'config',
  }
}

let announced = false

// 每个进程只说一次：子代理、每一轮都重复打印会把人训练成不看提示。
export function announceSandbox(status) {
  if (announced) return ''
  const text = formatSandboxNotice(status)
  if (!text) return ''
  announced = true
  process.stderr.write(`${text}\n`)
  return text
}

export function resetSandboxAnnouncement() {
  announced = false
}
