// POSIX 私有目录/文件权限辅助：会话、锁、暂存内容默认不应被同机其他用户读取。
// Windows 忽略 mode，由用户档案 ACL 保护，这里只保持原有行为。

import { appendFile, chmod, lstat, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const IS_POSIX = process.platform !== 'win32'

function uidTag() {
  try {
    return typeof process.getuid === 'function' ? String(process.getuid()) : 'user'
  } catch {
    return 'user'
  }
}

// 共享 /tmp 下的每用户私有根：不能在固定共享名目录里放可写数据。
export function privateTempDir(...parts) {
  const name = IS_POSIX ? `geini-${uidTag()}` : 'geini'
  return path.join(tmpdir(), name, ...parts)
}

// 只在新建目录时收紧权限；已存在的用户目录（例如共享 GEINI_HOME）不静默改 mode。
export async function ensurePrivateDir(dir, mode = 0o700) {
  if (!IS_POSIX) {
    await mkdir(dir, { recursive: true })
    return
  }
  try {
    const info = await lstat(dir)
    if (!info.isDirectory() && !info.isSymbolicLink()) throw new Error(`不是目录：${dir}`)
    return
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  await mkdir(dir, { recursive: true, mode })
  await chmod(dir, mode).catch(() => {
    // 某些文件系统不支持完整 POSIX mode；目录已创建，继续走后续写入并交给系统权限判断。
  })
}

// 给 /tmp 下的固定子目录用：已存在时必须是本人所有且没有组/其他用户权限，否则拒绝复用。
export async function assertPrivateDir(dir, mode = 0o700) {
  if (!IS_POSIX) {
    await mkdir(dir, { recursive: true })
    return
  }
  let existed = false
  try {
    const info = await lstat(dir)
    existed = true
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`临时目录不安全（不是普通目录）：${dir}`)
    const uid = typeof process.getuid === 'function' ? process.getuid() : null
    if (uid !== null && info.uid !== uid) throw new Error(`临时目录不安全（属主不是当前用户）：${dir}`)
    if ((info.mode & 0o077) !== 0) throw new Error(`临时目录不安全（对其他用户可见或可写）：${dir}`)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (!existed) {
    await mkdir(dir, { recursive: true, mode })
    await chmod(dir, mode).catch(() => {
      // 同 ensurePrivateDir：mode 受限时后续仍按用户目录使用。
    })
  }
}

// appendFile 的 mode 只在新建文件时生效：已有文件的权限不会被悄悄扩大或改变。
export async function appendPrivateFile(file, text) {
  await appendFile(file, text, { encoding: 'utf8', mode: 0o600 })
}

export async function chmodPrivate(file, mode = 0o600) {
  if (!IS_POSIX) return
  await chmod(file, mode).catch(() => {
    // 清理阶段失败不应盖住主流程错误。
  })
}
