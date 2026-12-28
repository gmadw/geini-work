// AI生成
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { formatDiagnostics, newDiagnostics, staticTextDiagnostics } from '../core/static-diagnostics.ts'

function fileExists(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

function importStatus(file, specifier) {
  const target = path.resolve(path.dirname(file), specifier)
  const extension = path.extname(target)
  const sourceExtension = path.extname(file)
  const typeScriptSource = ['.ts', '.mts', '.tsx'].includes(sourceExtension)
  if (typeScriptSource && !extension) {
    const candidates = ['.ts', '.mts', '.tsx', '.js', '.mjs', '.json']
    if (candidates.some(suffix => fileExists(`${target}${suffix}`))) return 'extension'
  }
  if (fileExists(target)) return true
  const candidates = extension ? [] : ['.ts', '.mts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json']
  if (candidates.some(suffix => fileExists(`${target}${suffix}`))) return true
  if (!extension && ['.ts', '.mts', '.tsx', '.js', '.mjs'].some(suffix => fileExists(path.join(target, `index${suffix}`)))) return true
  return false
}

export function editDiagnostics(file, before, after) {
  const options = text => ({
    file,
    text,
    importExists: specifier => importStatus(file, specifier),
  })
  const previous = staticTextDiagnostics(options(before))
  const current = staticTextDiagnostics(options(after))
  return formatDiagnostics(file, newDiagnostics(previous, current))
}
