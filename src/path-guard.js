import path from 'node:path'
import { realpathSync } from 'node:fs'

// Windows 路径比较不区分大小写：先折叠再算相对路径，避免 C:\Repo 与 c:\repo 被当成两个目录。
function fold(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function realPath(target) {
  try {
    // native 版本会把 Windows 8.3 短名展开成长名；普通 realpathSync 对目录会保留短名，
    // 与文件的结果不一致，正好把同一个目录判成两个。
    return realpathSync.native(target)
  } catch {
    return null
  }
}

function realPair(base, full) {
  const realBase = realPath(base)
  const realFull = realPath(full)
  return realBase && realFull ? { base: realBase, full: realFull } : null
}

export function isInside(root, target) {
  const base = path.resolve(String(root ?? ''))
  const full = path.resolve(base, String(target ?? ''))
  const absoluteTarget = path.isAbsolute(String(target ?? ''))
  const relative = path.relative(fold(base), fold(full))
  const literal = relative === ''
    || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  // Windows 的临时目录常是 8.3 短名：绝对路径可能用长名指向短名根目录，
  // 字面比较会说“不在里面”，但真实路径是同一个目录。真实路径能解析时以它为准。
  const real = realPair(base, full)
  if (!real) return literal
  const realRelative = path.relative(fold(real.base), fold(real.full))
  const realInside = realRelative === ''
    || (realRelative !== '..' && !realRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(realRelative))
  return realInside && (literal || absoluteTarget)
}

// 先按字面路径拦住 “../”，再用 realpath 拦住符号链接逃逸：
// 只查字符串会让一个指向仓库外的 junction 直接绕过只读边界。
export async function resolveInside(root, target) {
  const rootInput = String(root ?? '').trim()
  if (!rootInput) throw new Error('根目录不能为空')
  const baseInput = path.resolve(rootInput)
  const full = path.resolve(baseInput, String(target ?? '.'))
  if (!isInside(baseInput, full)) {
    throw new Error(`路径 "${full}" 不在工作区 "${baseInput}" 内`)
  }

  // 工作区本身不存在时保留字面路径，后续读取会给出更具体的 ENOENT。
  const realBase = realPath(baseInput) ?? baseInput
  const realFull = realPath(full)
  if (realFull && !isInside(realBase, realFull)) {
    throw new Error(`路径 "${full}" 经符号链接指向了工作区外`)
  }
  return realFull ?? full
}

export async function resolveInsideAny(roots, target) {
  const list = (Array.isArray(roots) ? roots : [roots]).map(item => String(item ?? '')).filter(Boolean)
  if (list.length === 0) throw new Error('没有可用的根目录')
  let lastError = null
  for (const root of list) {
    try {
      return await resolveInside(root, target)
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error(`路径 "${target}" 不在允许的根目录内`)
}
