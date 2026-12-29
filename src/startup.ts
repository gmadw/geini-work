import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, chmod, constants, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseArgs } from './cli.ts'
import { loadConfig } from './config.ts'
import { bundledRgName, resetRgCache, rgCacheDir } from './ripgrep.ts'
import { defaultEntryPath, isWritableDir } from './install.ts'

// 共享启动预检：仓库启动器（start.ts）与 npm 可执行入口（bin/geini-cli.mjs）共用同一套
// ripgrep 准备、模型配置判定与纯本地子命令白名单，避免两处各写一份逻辑漂移。

export const STARTUP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const RG_VERSION = '14.1.1'
const RG_RELEASE_BASE = `https://github.com/BurntSushi/ripgrep/releases/download/${RG_VERSION}`
const LOCAL_ONLY_SUBCOMMANDS = ['config', 'sessions', 'memory', 'version', 'policy', 'dataset', 'skill', 'profile']

export function bundledRgDir(root = STARTUP_ROOT) {
  return path.join(root, 'vendor', 'rg')
}

export function ripgrepTarget(platform = process.platform, arch = process.arch) {
  let target
  let file
  let note = ''

  if (platform === 'win32') {
    file = 'rg.exe'
    if (arch === 'arm64') {
      target = 'x86_64-pc-windows-msvc'
      note = 'Windows ARM64 暂无官方原生包，使用 x64 兼容版本。'
    } else if (arch === 'ia32') {
      target = 'i686-pc-windows-msvc'
    } else if (arch === 'x64') {
      target = 'x86_64-pc-windows-msvc'
    } else {
      throw new Error(`不支持自动下载 ripgrep 的架构：${platform}/${arch}`)
    }
  } else if (platform === 'linux') {
    if (arch === 'arm64') {
      file = 'rg-linux-arm64'
      target = 'aarch64-unknown-linux-gnu'
    } else if (arch === 'x64') {
      file = 'rg-linux-x64'
      target = 'x86_64-unknown-linux-musl'
    } else {
      throw new Error(`不支持自动下载 ripgrep 的架构：${platform}/${arch}`)
    }
  } else if (platform === 'darwin') {
    if (arch === 'arm64') {
      file = 'rg-darwin-arm64'
      target = 'aarch64-apple-darwin'
    } else if (arch === 'x64') {
      file = 'rg-darwin-x64'
      target = 'x86_64-apple-darwin'
    } else {
      throw new Error(`不支持自动下载 ripgrep 的架构：${platform}/${arch}`)
    }
  } else {
    throw new Error(`不支持自动下载 ripgrep 的平台：${platform}/${arch}`)
  }

  const extension = platform === 'win32' ? 'zip' : 'tar.gz'
  const archiveName = `ripgrep-${RG_VERSION}-${target}.${extension}`
  return {
    file,
    executable: platform === 'win32' ? 'rg.exe' : 'rg',
    archiveName,
    member: `ripgrep-${RG_VERSION}-${target}/${platform === 'win32' ? 'rg.exe' : 'rg'}`,
    url: `${RG_RELEASE_BASE}/${archiveName}`,
    checksumUrl: `${RG_RELEASE_BASE}/${archiveName}.sha256`,
    note,
  }
}

export function verifyChecksum(data, checksumText) {
  const expected = String(checksumText).match(/\b[a-fA-F0-9]{64}\b/)?.[0].toLowerCase()
  if (!expected) {
    throw new Error('ripgrep 校验文件格式无效')
  }
  const actual = createHash('sha256').update(data).digest('hex')
  if (actual !== expected) throw new Error('ripgrep 下载文件 SHA-256 校验失败')
}

export function isModelConfigured(config) {
  return Boolean(String(config?.model ?? '').trim() && String(config?.apiKey ?? '').trim())
}

export function needsRg(argv) {
  const opts = parseArgs(argv)
  if (opts.help || opts.version || argv.includes('--version')) return false
  const sub = opts._[0]
  if (!sub) return true
  if (LOCAL_ONLY_SUBCOMMANDS.includes(sub)) return false
  if (sub === 'cron') return !['list', 'add'].includes(opts._[1] ?? 'list')
  if (sub === 'acp') return !['call'].includes(opts._[1])
  return true
}

export function needsModelConfig(argv) {
  const opts = parseArgs(argv)
  if (opts.help || opts.mock || opts.version || argv.includes('--version')) return false

  const sub = opts._[0]
  if (!sub) return true
  if (LOCAL_ONLY_SUBCOMMANDS.includes(sub)) return false
  if (sub === 'cron') return !['list', 'add'].includes(opts._[1] ?? 'list')
  if (sub === 'acp') return opts._[1] !== 'call'
  return true
}

export function installDisabled(env = process.env) {
  return /^(1|true|yes|on)$/i.test(String(env.GEINI_NO_INSTALL ?? '').trim())
}

function isUsableRg(command, env = process.env) {
  try {
    const result = spawnSync(command, ['--version'], {
      timeout: 3000,
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, ...env },
    })
    return result.status === 0
  } catch {
    return false
  }
}

async function isExecutable(file) {
  try {
    await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function findRg({ root = STARTUP_ROOT, env = process.env }: any = {}) {
  const candidates = [
    [env.GEINI_RG, 'GEINI_RG'],
    [path.join(bundledRgDir(root), bundledRgName()), 'vendor'],
    [path.join(rgCacheDir(env), bundledRgName()), 'cache'],
  ]
  for (const [candidate, source] of candidates) {
    if (candidate && (await isExecutable(candidate)) && isUsableRg(candidate, env)) {
      return { source, path: candidate }
    }
  }
  if (isUsableRg('rg', env)) return { source: 'PATH', path: 'rg' }
  return null
}

// 默认下载落点：仓库/本地可写时用包内 vendor/rg；全局 npm 安装目录只读时退回用户缓存
// ~/.geini/cache/rg（或 $GEINI_HOME/cache/rg），下载一次跨进程复用，不再每次启动重下。
export async function defaultRgInstallDir({ root = STARTUP_ROOT, env = process.env }: any = {}) {
  const vendorDir = bundledRgDir(root)
  await mkdir(vendorDir, { recursive: true }).catch(() => {})
  if (await isWritableDir(vendorDir)) return { dir: vendorDir, source: 'vendor' }

  const cacheDir = rgCacheDir(env)
  await mkdir(cacheDir, { recursive: true })
  return { dir: cacheDir, source: 'cache' }
}

async function download(url, fetchImpl) {
  const response = await fetchImpl(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'geini-startup' },
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`下载失败：${url}（HTTP ${response.status}）`)
  return Buffer.from(await response.arrayBuffer())
}

export async function ensureRg({
  log = console.log,
  root = STARTUP_ROOT,
  env = process.env,
  dir = null,
  fetchImpl = (input: any, init?: any) => fetch(input, init),
  findRgImpl = findRg,
  platform = process.platform,
  arch = process.arch,
}: any = {}) {
  const found = await findRgImpl({ root, env })
  if (found) {
    log(`ripgrep: ${found.path} (${found.source})`)
    resetRgCache()
    return found
  }

  const target = ripgrepTarget(platform, arch)
  if (target.note) log(target.note)
  const installDir = dir ?? (await defaultRgInstallDir({ root, env })).dir
  log(`未找到 ripgrep，正在下载 ${target.archiveName} 到 ${installDir} ...`)
  await mkdir(installDir, { recursive: true })

  const [archive, checksum] = await Promise.all([
    download(target.url, fetchImpl),
    download(target.checksumUrl, fetchImpl),
  ])
  verifyChecksum(archive, checksum.toString('utf8'))

  const destination = path.join(installDir, target.file)
  const tempName = `${target.file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`
  const archivePath = path.join(installDir, `.${tempName}${path.extname(target.archiveName)}`)
  const extractDir = path.join(installDir, `.${tempName}.extract`)
  try {
    await writeFile(archivePath, archive)
    await mkdir(extractDir, { recursive: true })
    // Windows 的 .zip 只能由系统 bsdtar 解开（Git Bash 的 GNU tar 不支持 zip，且会把盘符冒号当远程主机）。
    const systemTar = path.join(env.SystemRoot || process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    const tarCommand = platform === 'win32'
      && await access(systemTar, constants.X_OK).then(() => true, () => false)
      ? systemTar
      : 'tar'
    const extracted = spawnSync(
      tarCommand,
      ['-xf', path.basename(archivePath), '-C', path.basename(extractDir), '--strip-components=1', target.member],
      { cwd: installDir, encoding: 'utf8', windowsHide: true, timeout: 30_000 },
    )
    if (extracted.error || extracted.status !== 0) {
      const detail = extracted.error?.message || extracted.stderr?.trim() || `exit ${extracted.status}`
      throw new Error(`解压 ripgrep 失败，请确认系统已安装 tar：${detail}`)
    }

    const tempExecutable = path.join(extractDir, target.executable)
    if (platform !== 'win32') await chmod(tempExecutable, 0o755)
    if (!isUsableRg(tempExecutable, env)) throw new Error(`ripgrep 已下载但无法运行：${tempExecutable}`)
    try {
      await rename(tempExecutable, destination)
    } catch (error) {
      if (!isUsableRg(destination, env)) throw error
    }
  } finally {
    await rm(archivePath, { force: true }).catch(() => {})
    await rm(extractDir, { recursive: true, force: true }).catch(() => {})
  }

  resetRgCache()
  log(`ripgrep: ${destination} (downloaded)`)
  return { source: 'downloaded', path: destination }
}

function configOverrides(opts) {
  return {
    model: opts.model,
    provider: opts.provider,
    baseUrl: opts.baseUrl,
    apiKey: opts.apiKey,
    permissionMode: opts.permissionMode,
    maxContextTokens: opts.maxContextTokens,
    thinkingMode: opts.thinkingMode,
    reasoningEffort: opts.reasoningEffort,
    thinkingBudgetTokens: opts.thinkingBudgetTokens,
    tui: opts.tui,
  }
}

function runConfigWizard(entry) {
  return new Promise((resolve, reject) => {
    const child = spawnSync(process.execPath, [entry, 'config'], {
      stdio: 'inherit',
      windowsHide: false,
    })
    if (child.error) reject(child.error)
    else resolve(child.status ?? 1)
  })
}

// ripgrep 与模型配置预检；不负责 PATH 启动器安装（npm 入口绝不能覆盖 npm 创建的 bin 链接）。
export async function runStartupPreflight(argv, {
  root = STARTUP_ROOT,
  entry = defaultEntryPath(root),
  log = console.log,
  env = process.env,
  configWizard = null,
}: any = {}) {
  const args = argv.filter(arg => arg !== '--no-install')
  if (needsRg(args)) await ensureRg({ log, root, env })
  if (!needsModelConfig(args)) return

  const opts = parseArgs(args)
  const overrides = configOverrides(opts)
  let config = await loadConfig(overrides)
  if (isModelConfigured(config)) return

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('当前不是交互式终端；请先运行 `geini config`（源码仓库内可运行 `node start.ts config`）完成模型配置。')
  }
  log('未检测到模型配置，正在打开模型配置页面 ...')
  const code = configWizard ? await configWizard(overrides) : await runConfigWizard(entry)
  if (code !== 0) throw new Error(`模型配置向导退出码非零：${code}`)
  config = await loadConfig(overrides)
  if (!isModelConfigured(config)) throw new Error('模型配置未完成，请重新运行 `geini config`。')
}
