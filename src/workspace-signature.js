
import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gitArgs } from './git-args.js'

const execFileAsync = promisify(execFile)
const MAX_STATUS_ENTRIES = 20

async function gitStatus(cwd) {
  try {
    const { stdout } = await execFileAsync('git', gitArgs(cwd, ['--no-optional-locks', 'status', '--porcelain=v1']), {
      cwd,
      windowsHide: true,
      timeout: 5_000,
      maxBuffer: 4 * 1024 * 1024,
    })
    return { status: stdout.trim(), degraded: null }
  } catch (error) {
    const reason = String(error?.stderr || error?.message || error).trim()
    return { status: null, degraded: reason || 'git status 不可用' }
  }
}

async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// 结构化快照同时返回签名与降级原因：无法取得 git 状态时，不能再静默等同于“工作区没变”。
export async function workspaceSnapshot(cwd, touchedFiles = []) {
  const parts = []
  const degraded = []
  const git = await gitStatus(cwd)
  if (git.status !== null) parts.push(git.status)
  if (git.degraded) degraded.push(`git: ${git.degraded}`)
  for (const file of touchedFiles) {
    try {
      parts.push(`${file}:${await hashFile(file)}`)
    } catch (error) {
      if (error?.code === 'ENOENT') parts.push(`${file}:gone`)
      else {
        parts.push(`${file}:unreadable`)
        degraded.push(`${file}: ${error.message}`)
      }
    }
  }
  return { signature: parts.join('\n'), degraded }
}

// 兼容旧调用；新主链路使用 workspaceSnapshot 以保留降级信息。
export async function workspaceSignature(cwd, touchedFiles = []) {
  return (await workspaceSnapshot(cwd, touchedFiles)).signature
}

export async function gitStatusSnapshot(cwd, maxEntries = MAX_STATUS_ENTRIES) {
  const git = await gitStatus(cwd)
  if (git.status === null) return { summary: '', degraded: git.degraded ? [git.degraded] : [] }
  const lines = git.status ? git.status.split('\n') : []
  const more = lines.length > maxEntries ? `\n…还有 ${lines.length - maxEntries} 项` : ''
  return { summary: `${lines.slice(0, maxEntries).join('\n')}${more}`, degraded: [] }
}

// 压缩后重建包用的 git 状态摘要：条目封顶，避免把一整个未跟踪目录塞回上下文。
export async function gitStatusSummary(cwd, maxEntries = MAX_STATUS_ENTRIES) {
  return (await gitStatusSnapshot(cwd, maxEntries)).summary
}
