import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export function expandHome(input, home = os.homedir()) {
  const text = String(input ?? '').trim()
  if (text === '~') return home
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(home, text.slice(2))
  return text
}

export function resolveDirectory(cwd, input, home?) {
  const expanded = expandHome(input, home)
  if (!expanded) throw new Error('directory must not be empty')
  return path.resolve(cwd, expanded)
}

export async function checkDirectory(dir) {
  try {
    const info = await stat(dir)
    return info.isDirectory() ? null : `not a directory: ${dir}`
  } catch (error) {
    if (error.code === 'ENOENT') return `no such directory: ${dir}`
    if (error.code === 'EACCES' || error.code === 'EPERM') return `permission denied: ${dir}`
    return `cannot open ${dir}: ${error.message}`
  }
}

export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}
