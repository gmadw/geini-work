import path from 'node:path'
import { realpathSync } from 'node:fs'
import { isPathInside } from './path-identity.ts'

// 路径比较统一走 canonical：Windows 折叠大小写，POSIX 解析符号链接与真实大小写；
// 目标尚不存在时向上找到最近的已存在祖先，避免“新建文件”绕过边界。
function realPath(target) {
  try {
    // native 版本会把 Windows 8.3 短名展开成长名；普通 realpathSync 对目录会保留短名，
    // 与文件的结果不一致，正好把同一个目录判成两个。
    return realpathSync.native(target)
  } catch {
    return null
  }
}

export function isInside(root, target) {
  const base = path.resolve(String(root ?? ''))
  const full = path.resolve(base, String(target ?? ''))
  return isPathInside(base, full, process.platform)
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
