import { spawn } from 'node:child_process'
import { copyFile, lstat, mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { extractZip, isZipArchive } from './plugin-zip.ts'
import { sha256File } from './extension-lock.ts'

const MANIFEST_FILE = 'plugin.json'
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const ARCHIVE_PATTERN = /\.(tar|tar\.gz|tgz|zip)$/i

export function isPluginName(name) {
  return NAME_PATTERN.test(String(name ?? ''))
}

// manifest 里的 name 直接当目录名，必须先收敛成安全名字，避免 ../ 之类的路径穿越。
export function derivePluginName(manifest, fallback = '') {
  const raw = String(manifest?.name || fallback || '').trim()
  if (isPluginName(raw)) return raw
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64)
  if (!isPluginName(cleaned)) {
    throw new Error(`插件名不合法：「${raw}」。name 只能包含字母、数字、点、下划线和连字符，且不能以符号开头。`)
  }
  return cleaned
}

export function classifyPluginSource(source) {
  const raw = String(source ?? '').trim()
  if (!raw) throw new Error('缺少插件来源。用法：geini plugin install <目录|压缩包|git 地址|URL>')
  if (/^git\+/i.test(raw)) return { type: 'git', value: raw.slice(4) }
  if (/^git@[^:]+:.+/.test(raw)) return { type: 'git', value: raw }
  if (/^(ssh|git):\/\/\S+/i.test(raw)) return { type: 'git', value: raw }
  if (/^https?:\/\//i.test(raw)) {
    const bare = raw.replace(/[?#].*$/, '').replace(/\/+$/, '')
    if (/\.git$/i.test(bare)) return { type: 'git', value: raw }
    if (ARCHIVE_PATTERN.test(bare)) return { type: 'archive', value: raw }
    if (/^https?:\/\/(www\.)?(github|gitlab)\.com\/[^/]+\/[^/]+$/i.test(bare)) return { type: 'git', value: raw }
    throw new Error(
      `无法识别的插件 URL：${raw}\n`
        + '支持：.git 仓库地址、GitHub/GitLab 仓库主页、git+ssh://…、或 .tar/.tar.gz/.tgz/.zip 压缩包 URL。',
    )
  }
  return { type: 'path', value: raw }
}

function expandHome(value) {
  if (value === '~') return os.homedir()
  return value.replace(/^~(?=[\\/])/, os.homedir())
}

export async function exists(target) {
  try {
    await lstat(target)
    return true
  } catch {
    return false
  }
}

export async function isFile(target) {
  try {
    return (await stat(target)).isFile()
  } catch {
    return false
  }
}

// 软链接 / Windows junction 的 Dirent 不是目录，但目标是目录；插件发现要认这一层。
export async function isDirectoryEntry(dir, entry) {
  if (entry.isDirectory()) return true
  if (!entry.isSymbolicLink()) return false
  try {
    return (await stat(path.join(dir, entry.name))).isDirectory()
  } catch {
    // 断链或链接目标不可读时当作不存在，由调用方决定是否报错。
    return false
  }
}

async function inspectLocalSource(value, cwd) {
  const abs = path.resolve(cwd, expandHome(value))
  let info
  try {
    info = await stat(abs)
  } catch {
    throw new Error(`找不到插件来源：${value}（解析为 ${abs}）。请检查路径，或改用 git 地址 / 压缩包 URL。`)
  }
  if (info.isDirectory()) return { type: 'dir', path: abs }
  if (info.isFile()) {
    if (!ARCHIVE_PATTERN.test(abs)) {
      throw new Error(`不支持的压缩包格式：${abs}（支持 .tar / .tar.gz / .tgz / .zip）`)
    }
    return { type: 'archive', path: abs }
  }
  throw new Error(`插件来源既不是目录也不是文件：${abs}`)
}

// 压缩包与 clone 结果常带一层同名目录：只有唯一候选时才自动下探，多候选就要求用户指明。
export async function findPluginRoot(dir) {
  if (await isFile(path.join(dir, MANIFEST_FILE))) return dir
  // 读不出来的目录走下面的"没有 plugin.json"报错，这里不单独失败。
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const candidates = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !(await isDirectoryEntry(dir, entry))) continue
    const child = path.join(dir, entry.name)
    if (await isFile(path.join(child, MANIFEST_FILE))) candidates.push(child)
  }
  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1) {
    const names = candidates.map(candidate => path.basename(candidate)).join(', ')
    throw new Error(`来源里找到多个 plugin.json（${names}），请把要安装的那个目录单独传进来。`)
  }
  throw new Error(`插件来源里没有 plugin.json：${dir}\n插件根目录必须包含 plugin.json。`)
}

function runProcess(command, args, hint, { cwd }: any = {}) {
  return new Promise<string>((resolve, reject) => {
    let stderr = ''
    let child
    try {
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    } catch (error) {
      reject(new Error(`${hint}：${error.message}`))
      return
    }
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-4000)
    })
    child.on('error', error => {
      reject(new Error(error.code === 'ENOENT' ? `${command} 未安装或不在 PATH 里。${hint}` : `${hint}：${error.message}`))
    })
    child.on('close', code => {
      if (code === 0) {
        resolve(stderr)
        return
      }
      const detail = stderr.trim() ? `：${stderr.trim()}` : ''
      reject(new Error(`${hint}（exit ${code}）${detail}`))
    })
  })
}

function runCapture(command, args, { cwd }: any = {}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let child
    try {
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      reject(error)
      return
    }
    child.stdout.on('data', chunk => {
      stdout = (stdout + chunk).slice(-4000)
    })
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-2000)
    })
    child.on('error', reject)
    child.on('close', code => {
      if (code === 0) resolve(stdout.trim())
      else reject(new Error(`${command} 失败（exit ${code}）${stderr.trim() ? `：${stderr.trim()}` : ''}`))
    })
  })
}

async function download(url, file, fetchImpl) {
  const response = await fetchImpl(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'geini-plugin' },
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`下载失败：${url}（HTTP ${response.status}）`)
  await writeFile(file, Buffer.from(await response.arrayBuffer()))
}

async function extractArchive(file, dest) {
  if (await isZipArchive(file)) {
    await extractZip(file, dest)
    return
  }
  // GNU tar 会把带盘符的绝对路径（C:\…）当成 host:path；把压缩包复制进 stage，
  // 全部用相对文件名调用，Windows 与 POSIX 的 tar 实现都不会误解析。
  const stage = path.dirname(dest)
  const local = path.join(stage, `plugin-archive${path.extname(file) || '.tar'}`)
  if (path.resolve(file) !== path.resolve(local)) await copyFile(file, local)
  await runProcess(
    'tar',
    ['-xf', path.basename(local), '-C', path.basename(dest)],
    `解压失败：${file}（需要系统 tar 才能解 .tar/.tar.gz/.tgz）`,
    { cwd: stage },
  )
}

function archiveSuffix(url) {
  const bare = url.replace(/[?#].*$/, '')
  const match = bare.match(ARCHIVE_PATTERN)
  return match ? match[0].toLowerCase() : '.tar'
}

// 把来源落到 stage 下的原始目录；本地路径记绝对路径（换目录后 update 仍可用），
// URL / git 记原样（git+ 前缀决定更新时的取法）。
export async function materializePluginSource(source, stage, { cwd = process.cwd(), fetchImpl = fetch }: any = {}) {
  const spec = classifyPluginSource(source)
  const rawSource = String(source ?? '').trim()

  if (spec.type === 'path') {
    const local = await inspectLocalSource(spec.value, cwd)
    if (local.type === 'dir') return { rawDir: local.path, recordedSource: local.path, type: 'dir', resolved: {} }
    const rawDir = path.join(stage, 'source')
    await mkdir(rawDir, { recursive: true })
    const archiveSha256 = await sha256File(local.path)
    await extractArchive(local.path, rawDir)
    return { rawDir, recordedSource: local.path, type: 'archive', resolved: { archiveSha256 } }
  }

  if (spec.type === 'archive') {
    const file = path.join(stage, `download${archiveSuffix(spec.value)}`)
    await download(spec.value, file, fetchImpl)
    const rawDir = path.join(stage, 'source')
    await mkdir(rawDir, { recursive: true })
    const archiveSha256 = await sha256File(file)
    await extractArchive(file, rawDir)
    return { rawDir, recordedSource: rawSource, type: 'archive', resolved: { archiveSha256 } }
  }

  const rawDir = path.join(stage, 'source')
  await runProcess('git', ['clone', '--depth', '1', '--', spec.value, rawDir], `git clone ${spec.value} 失败（需要安装 git，并确认仓库可访问）`)
  let commit = ''
  try {
    commit = await runCapture('git', ['-C', rawDir, 'rev-parse', 'HEAD'])
  } catch {
    // 某些受限 git 环境无法读 HEAD；目录树哈希仍会完整锁定安装内容。
    commit = ''
  }
  return { rawDir, recordedSource: rawSource, type: 'git', resolved: commit ? { commit } : {} }
}
