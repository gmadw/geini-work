// 路径身份与边界的统一口径：解析符号链接/8.3 短名/大小写变体后再比较。
// Windows 上按平台规则折叠大小写；macOS 依赖 realpath 返回磁盘真实大小写，
// 不盲目 toLowerCase，避免在大小写敏感卷上合并两个不同目录。

import { realpathSync } from 'node:fs'
import path from 'node:path'

export function canonicalPath(target) {
  const resolved = path.resolve(String(target ?? ''))
  const tail = []
  let cursor = resolved
  for (;;) {
    try {
      const real = realpathSync.native(cursor)
      return tail.length ? path.join(real, ...tail.reverse()) : real
    } catch {
      const parent = path.dirname(cursor)
      if (parent === cursor) return resolved
      tail.push(path.basename(cursor))
      cursor = parent
    }
  }
}

export function pathKey(target, platform = process.platform) {
  const value = canonicalPath(target)
  return platform === 'win32' ? value.toLowerCase() : value
}

export function sameFilePath(left, right, platform = process.platform) {
  return pathKey(left, platform) === pathKey(right, platform)
}

export function isPathInside(parent, child, platform = process.platform) {
  const root = pathKey(parent, platform)
  const target = pathKey(child, platform)
  if (root === target) return true
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return target.startsWith(prefix)
}
