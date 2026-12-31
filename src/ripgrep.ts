import { spawn, spawnSync } from 'node:child_process'
import { access, chmod, constants, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

let cached

// 用户级 ripgrep 缓存目录：包内 vendor 只读或全局安装时，下载结果落在这里并跨进程复用。
// 每次动态读环境变量，测试覆盖 GEINI_HOME 后无需重新加载模块。
export function rgCacheDir(env = process.env) {
  const home = String(env.GEINI_HOME ?? '').trim()
  return join(home ? resolve(home) : join(homedir(), '.geini'), 'cache', 'rg')
}

export function bundledRgName(platform = process.platform, arch = process.arch) {
  const cpu = arch === 'arm64' ? 'arm64' : 'x64'
  if (platform === 'win32') return 'rg.exe'
  if (platform === 'darwin') return `rg-darwin-${cpu}`
  return `rg-linux-${cpu}`
}

async function isExecutable(file) {
  try {
    await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function ensureExecutable(file) {
  if (process.platform === 'win32') return
  try {
    const info = await stat(file)
    if ((info.mode & 0o111) === 0) await chmod(file, info.mode | 0o755)
  } catch {
  }
}

function probePathBinary() {
  try {
    const result = spawnSync('rg', ['--version'], { timeout: 3000, windowsHide: true })
    return result.status === 0
  } catch {
    return false
  }
}

export function rgCandidatePaths({ env = process.env }: any = {}) {
  const bundled = fileURLToPath(new URL(`../vendor/rg/${bundledRgName()}`, import.meta.url))
  const legacy = fileURLToPath(new URL('../vendor/rg/rg', import.meta.url))
  const name = bundledRgName()
  const near = process.execPath ? dirname(process.execPath) : ''
  const beside = near ? [join(near, name), join(near, 'vendor', 'rg', name), join(near, 'rg', name)] : []
  const cacheCandidate = join(rgCacheDir(env), bundledRgName())
  return [env.GEINI_RG, bundled, cacheCandidate, ...beside, legacy, '/usr/bin/rg', '/usr/local/bin/rg'].filter(Boolean)
}

export async function resolveRgPath() {
  if (cached !== undefined) return cached

  for (const candidate of rgCandidatePaths()) {
    if (await isExecutable(candidate)) {
      cached = candidate
      return cached
    }
    await ensureExecutable(candidate)
    if (await isExecutable(candidate)) {
      cached = candidate
      return cached
    }
  }

  if (probePathBinary()) {
    cached = 'rg'
    return cached
  }

  cached = null
  return cached
}

export function resetRgCache() {
  cached = undefined
}

function buildArgs(input, searchPath) {
  const mode = input.output_mode ?? 'content'
  const multilineJson = Boolean(input.multiline) && mode === 'content'
  const args = ['--color', 'never', '--no-messages', '--with-filename']
  if (input['-i']) args.push('-i')
  if (input.glob) args.push('--glob', input.glob)

  if (multilineJson) {
    args.push('--multiline', '--multiline-dotall', '--json')
  } else if (mode === 'files_with_matches') {
    args.push('--files-with-matches')
  } else if (mode === 'count') {
    args.push('--count')
  } else {
    args.push('--line-number', '--no-heading')
  }

  args.push('--regexp', input.pattern)
  args.push('--', searchPath)
  return args
}

function normalizePath(line, mode) {
  // 只有 Windows 的 rg 输出用反斜杠作分隔符；POSIX 文件名里的 \ 是合法字符，不能改写。
  const slash = value => (process.platform === 'win32' ? value.replace(/\\/g, '/') : value)
  if (mode === 'content') {
    const match = line.match(/^(.*?):(\d+):([\s\S]*)$/)
    if (match) return `${slash(match[1])}:${match[2]}:${match[3]}`
  } else if (mode === 'count') {
    const match = line.match(/^(.*?):(\d+)$/)
    if (match) return `${slash(match[1])}:${match[2]}`
  }
  return slash(line)
}

export function runRipgrep(input, { cwd, rgPath }) {
  const searchPath = input.path ?? '.'

  return new Promise((resolve, reject) => {
    const child = spawn(rgPath, buildArgs(input, searchPath), {
      cwd,
      env: process.env,
      windowsHide: true,
    })

    let stdout = ''
    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error('rg timed out after 60s'))
    }, 60_000)

    child.stdout.on('data', d => {
      stdout += d.toString()
    })
    child.stderr.on('data', d => {
      stderr += d.toString()
    })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)

      if (code === 1) {
        resolve(`No matches for /${input.pattern}/ under ${searchPath}`)
        return
      }
      if (code !== 0) {
        reject(new Error(`rg exited ${code}: ${stderr.trim().slice(0, 300)}`))
        return
      }

      const mode = input.output_mode ?? 'content'
      if (input.multiline && mode === 'content') {
        const hits = []
        for (const raw of stdout.split('\n')) {
          if (!raw.trim()) continue
          let event
          try {
            event = JSON.parse(raw)
          } catch {
            continue
          }
          if (event.type !== 'match') continue
          const data = event.data ?? {}
          const rel = String(data.path?.text ?? '').replace(/\\/g, '/')
          const lineNumber = data.line_number ?? 1
          const snippet = (data.submatches ?? [])
            .map(sub => String(sub.match?.text ?? ''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 200)
          hits.push(`${rel}:${lineNumber}:${snippet}`)
          if (hits.length >= (input.head_limit ?? 100)) break
        }
        resolve(
          hits.length === 0
            ? `No matches for /${input.pattern}/ under ${searchPath}`
            : hits.join('\n'),
        )
        return
      }

      const lines = stdout
        .replace(/\r\n/g, '\n')
        .split('\n')
        .filter(Boolean)
        .map(line => normalizePath(line, mode))
      // 与内置实现保持同一个默认上限：没有 rg 或带 glob 回退时不该因为换实现就多返回 5 倍上下文。
      const limit = input.head_limit ?? 100
      const kept = lines.slice(0, limit)
      resolve(kept.length === 0 ? `No matches for /${input.pattern}/ under ${searchPath}` : kept.join('\n'))
    })
  })
}