import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, chmod, constants, mkdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseArgs } from './src/cli.ts'
import { loadConfig } from './src/config.ts'
import { bundledRgName } from './src/ripgrep.ts'
import { installGeiniCommand } from './src/install.ts'

const ROOT = fileURLToPath(new URL('.', import.meta.url))
const VENDOR_DIR = path.join(ROOT, 'vendor', 'rg')
const ENTRY = path.join(ROOT, 'bin', 'geini.ts')
const RG_VERSION = '14.1.1'
const RG_RELEASE_BASE = `https://github.com/BurntSushi/ripgrep/releases/download/${RG_VERSION}`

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

const LOCAL_ONLY_SUBCOMMANDS = ['config', 'sessions', 'memory', 'version', 'policy', 'dataset', 'skill', 'profile']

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

function isUsableRg(command) {
  try {
    const result = spawnSync(command, ['--version'], {
      timeout: 3000,
      windowsHide: true,
      stdio: 'ignore',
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

async function findRg() {
  const bundled = path.join(VENDOR_DIR, bundledRgName())
  for (const candidate of [process.env.GEINI_RG, bundled].filter(Boolean)) {
    if ((await isExecutable(candidate)) && isUsableRg(candidate)) {
      return { source: candidate === process.env.GEINI_RG ? 'GEINI_RG' : 'vendor', path: candidate }
    }
  }
  if (isUsableRg('rg')) return { source: 'PATH', path: 'rg' }
  return null
}

async function download(url) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'geini-startup' },
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`下载失败：${url}（HTTP ${response.status}）`)
  return Buffer.from(await response.arrayBuffer())
}

export async function ensureRg({ log = console.log } = {}) {
  const found = await findRg()
  if (found) {
    log(`ripgrep: ${found.path} (${found.source})`)
    return found
  }

  const target = ripgrepTarget()
  if (target.note) log(target.note)
  log(`未找到 ripgrep，正在下载 ${target.archiveName} ...`)
  await mkdir(VENDOR_DIR, { recursive: true })

  const [archive, checksum] = await Promise.all([
    download(target.url),
    download(target.checksumUrl),
  ])
  verifyChecksum(archive, checksum.toString('utf8'))

  const destination = path.join(VENDOR_DIR, target.file)
  const tempName = `${target.file}.${process.pid}.${Date.now()}`
  const archivePath = path.join(VENDOR_DIR, `.${tempName}${path.extname(target.archiveName)}`)
  const extractDir = path.join(VENDOR_DIR, `.${tempName}.extract`)
  await writeFile(archivePath, archive)
  await mkdir(extractDir, { recursive: true })
  // Windows 的 .zip 只能由系统 bsdtar 解开（Git Bash 的 GNU tar 不支持 zip，且会把盘符冒号当远程主机）。
  const systemTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  const tarCommand = process.platform === 'win32'
    && await access(systemTar, constants.X_OK).then(() => true, () => false)
    ? systemTar
    : 'tar'
  const extracted = spawnSync(
    tarCommand,
    ['-xf', path.basename(archivePath), '-C', path.basename(extractDir), '--strip-components=1', target.member],
    { cwd: VENDOR_DIR, encoding: 'utf8', windowsHide: true, timeout: 30_000 },
  )
  if (extracted.error || extracted.status !== 0) {
    const detail = extracted.error?.message || extracted.stderr?.trim() || `exit ${extracted.status}`
    throw new Error(`解压 ripgrep 失败，请确认系统已安装 tar：${detail}`)
  }

  const tempExecutable = path.join(extractDir, target.executable)
  if (process.platform !== 'win32') await chmod(tempExecutable, 0o755)
  if (!isUsableRg(tempExecutable)) throw new Error(`ripgrep 已下载但无法运行：${tempExecutable}`)
  try {
    await rename(tempExecutable, destination)
  } catch (error) {
    if (!isUsableRg(destination)) throw error
  }
  log(`ripgrep: ${destination} (downloaded)`)
  return { source: 'downloaded', path: destination }
}

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ENTRY, ...args], {
      cwd: process.env.GEINI_START_CWD || process.cwd(),
      stdio: 'inherit',
      windowsHide: true,
    })
    child.on('error', reject)
    child.on('close', code => resolve(code ?? 1))
  })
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

export function installDisabled(env = process.env) {
  return /^(1|true|yes|on)$/i.test(String(env.GEINI_NO_INSTALL ?? '').trim())
}

export async function main(argv = process.argv.slice(2), { log = console.log } = {}) {
  const args = argv.filter(arg => arg !== '--no-install')
  const opts = parseArgs(args)
  if (opts.help) return runNode(args)

  if (opts._[0] === 'install') {
    const result = await installGeiniCommand({ repoRoot: ROOT, entry: ENTRY, log, force: true })
    if (!result.ok) process.exitCode = 1
    return result.ok ? 0 : 1
  }

  if (!installDisabled() && !argv.includes('--no-install')) {
    await installGeiniCommand({ repoRoot: ROOT, entry: ENTRY, log })
  }

  if (needsRg(args)) await ensureRg({ log })
  if (!needsModelConfig(args)) return runNode(args)

  const overrides = configOverrides(opts)
  let config = await loadConfig(overrides)
  if (!isModelConfigured(config)) {
    log('未检测到模型配置，正在打开模型配置页面 ...')
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error('当前不是交互式终端；请先运行 `node start.ts config` 完成模型配置。')
    }
    const code = await runNode(['config'])
    if (code !== 0) return code
    config = await loadConfig(overrides)
    if (!isModelConfigured(config)) throw new Error('模型配置未完成，请重新运行 `node start.ts config`。')
  }

  return runNode(args)
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  main().catch(error => {
    process.stderr.write(`start: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
