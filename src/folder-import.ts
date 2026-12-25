import path from 'node:path'
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises'

export const FOLDER_LIMITS = { files: 5000, bytes: 200 * 1024 * 1024 }

export const FOLDER_SKIP = [
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.venv',
  '__pycache__',
  '.geini',
  '.tmp',
  '.cache',
  '.DS_Store',
  '.fast',
  '.impeccable',
  '.office-claw',
  '.backup',
  '.worktrees',
]

const SKIP = new Set(FOLDER_SKIP)
const MAX_DEPTH = 32

export class FolderLimitError extends Error {
  declare limits: any

  declare scan: any

  constructor(scan, limits) {
    super(`文件夹超出上限：${scan.files} 个文件 · ${formatBytes(scan.bytes)}，上限 ${limits.files} 个 · ${formatBytes(limits.bytes)}`)
    this.name = 'FolderLimitError'
    this.scan = scan
    this.limits = limits
  }
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function tally() {
  return { files: 0, bytes: 0, dirs: 0, skipped: new Set(), unreadable: 0, truncated: false }
}

function finish(out, limits) {
  return {
    files: out.files,
    bytes: out.bytes,
    dirs: out.dirs,
    skipped: [...out.skipped].slice(0, 12),
    unreadable: out.unreadable,
    truncated: out.truncated,
    over: out.files > limits.files || out.bytes > limits.bytes,
    limits: { files: limits.files, bytes: limits.bytes },
  }
}

export async function inspectFolder(dir, limits = FOLDER_LIMITS) {
  const out = tally()
  const stack = [{ dir, depth: 0 }]
  while (stack.length) {
    const current = stack.pop()
    let entries
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      out.unreadable += 1
      continue
    }
    for (const entry of entries) {
      if (SKIP.has(entry.name)) {
        out.skipped.add(entry.name)
        continue
      }
      const full = path.join(current.dir, entry.name)
      if (entry.isSymbolicLink()) {
        out.skipped.add(entry.name)
        continue
      }
      if (entry.isDirectory()) {
        out.dirs += 1
        if (current.depth < MAX_DEPTH) stack.push({ dir: full, depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      out.files += 1
      try {
        out.bytes += (await stat(full)).size
      } catch {
        out.unreadable += 1
      }
      if (out.files > limits.files || out.bytes > limits.bytes) {
        out.truncated = true
        return finish(out, limits)
      }
    }
  }
  return finish(out, limits)
}

export async function copyFolder({ source, dest, limits = FOLDER_LIMITS }) {
  const scan = await inspectFolder(source, limits)
  if (scan.over) throw new FolderLimitError(scan, limits)

  await mkdir(dest, { recursive: true })
  const copied = { files: 0, bytes: 0, skipped: new Set(scan.skipped) }
  const stack = [{ from: source, to: dest, depth: 0 }]
  while (stack.length) {
    const current = stack.pop()
    let entries
    try {
      entries = await readdir(current.from, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (SKIP.has(entry.name) || entry.isSymbolicLink()) {
        copied.skipped.add(entry.name)
        continue
      }
      const from = path.join(current.from, entry.name)
      const to = path.join(current.to, entry.name)
      if (entry.isDirectory()) {
        await mkdir(to, { recursive: true })
        if (current.depth < MAX_DEPTH) stack.push({ from, to, depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      await copyFile(from, to)
      copied.files += 1
      try {
        copied.bytes += (await stat(to)).size
      } catch {
        copied.bytes += 0
      }
      if (copied.files > limits.files || copied.bytes > limits.bytes) {
        throw new FolderLimitError({ files: copied.files, bytes: copied.bytes }, limits)
      }
    }
  }
  return {
    files: copied.files,
    bytes: copied.bytes,
    skipped: [...copied.skipped].slice(0, 12),
    dirs: scan.dirs,
  }
}
