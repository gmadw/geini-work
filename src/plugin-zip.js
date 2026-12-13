import { mkdir, open, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const MAX_EXTRACT_BYTES = 200 * 1024 * 1024
const MAX_ENTRIES = 10_000

function zipError(file, detail) {
  return new Error(`解压 zip 失败：${file}（${detail}）`)
}

export async function isZipArchive(file) {
  if (/\.zip$/i.test(file)) return true
  let handle
  try {
    handle = await open(file, 'r')
  } catch {
    return false
  }
  try {
    const head = Buffer.alloc(4)
    const { bytesRead } = await handle.read(head, 0, 4, 0)
    return bytesRead === 4 && head.readUInt32LE(0) === LOCAL_SIGNATURE
  } finally {
    await handle.close()
  }
}

// 条目名来自压缩包，属于不可信输入：反斜杠归一化后仍要挡住绝对路径和 .. 越界（zip-slip）。
function safeEntryName(raw) {
  const name = String(raw).replace(/\\/g, '/').replace(/\/+$/, '')
  if (!name) return ''
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')) {
    throw new Error(`压缩包里有非法路径：${raw}`)
  }
  const normalized = path.posix.normalize(name)
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`压缩包里的路径越界：${raw}`)
  }
  return normalized
}

function findEndOfCentralDirectory(buffer) {
  // 注释最长 65535 字节，EOCD 固定 22 字节。
  const floor = Math.max(0, buffer.length - 65_557)
  for (let i = buffer.length - 22; i >= floor; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) return i
  }
  return -1
}

export async function extractZip(file, dest) {
  const buffer = await readFile(file)
  if (buffer.length > MAX_EXTRACT_BYTES) {
    throw zipError(file, `文件超过 ${MAX_EXTRACT_BYTES / 1024 / 1024}MB`)
  }
  const eocd = findEndOfCentralDirectory(buffer)
  if (eocd < 0) throw zipError(file, '找不到中央目录，不是有效的 zip')

  const count = buffer.readUInt16LE(eocd + 10)
  const directorySize = buffer.readUInt32LE(eocd + 12)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  if (count === 0xffff || directoryOffset === 0xffffffff) {
    throw zipError(file, 'zip64 暂不支持，请先解压后按目录安装')
  }
  if (count > MAX_ENTRIES) throw zipError(file, `条目超过 ${MAX_ENTRIES} 个`)
  if (directoryOffset + directorySize > buffer.length) throw zipError(file, '中央目录越界，文件可能已损坏')

  const root = path.resolve(dest)
  await mkdir(root, { recursive: true })
  let pointer = directoryOffset
  let totalBytes = 0

  for (let index = 0; index < count; index++) {
    if (pointer + 46 > buffer.length || buffer.readUInt32LE(pointer) !== CENTRAL_SIGNATURE) {
      throw zipError(file, '中央目录项损坏')
    }
    const flags = buffer.readUInt16LE(pointer + 8)
    const method = buffer.readUInt16LE(pointer + 10)
    const compressedSize = buffer.readUInt32LE(pointer + 20)
    const uncompressedSize = buffer.readUInt32LE(pointer + 24)
    const nameLength = buffer.readUInt16LE(pointer + 28)
    const extraLength = buffer.readUInt16LE(pointer + 30)
    const commentLength = buffer.readUInt16LE(pointer + 32)
    const localOffset = buffer.readUInt32LE(pointer + 42)
    const rawName = buffer.toString('utf8', pointer + 46, pointer + 46 + nameLength)
    pointer += 46 + nameLength + extraLength + commentLength

    if (flags & 0x1) throw zipError(file, '不支持加密的 zip，请先解压后按目录安装')
    const isDirectoryEntry = /[\\/]$/.test(rawName)
    const name = safeEntryName(rawName)
    if (!name) continue
    const target = path.resolve(root, name)
    const relative = path.relative(root, target)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw zipError(file, `路径越界：${rawName}`)
    }
    if (isDirectoryEntry) {
      await mkdir(target, { recursive: true })
      continue
    }

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw zipError(file, `条目头损坏：${name}`)
    }
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28)
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buffer.length) throw zipError(file, `条目数据不完整：${name}`)
    const data = buffer.subarray(dataStart, dataEnd)

    let content
    if (method === 0) {
      content = data
    } else if (method === 8) {
      try {
        content = inflateRawSync(data, { maxOutputLength: Math.max(MAX_EXTRACT_BYTES - totalBytes, 1) })
      } catch (error) {
        throw zipError(file, `解压 ${name} 失败：${error.message}`)
      }
    } else {
      throw zipError(file, `不支持的压缩方式 ${method}（仅支持 store / deflate）：${name}`)
    }
    if (uncompressedSize > 0 && content.length !== uncompressedSize) {
      throw zipError(file, `大小校验失败：${name}`)
    }
    totalBytes += content.length
    if (totalBytes > MAX_EXTRACT_BYTES) throw zipError(file, `解压后超过 ${MAX_EXTRACT_BYTES / 1024 / 1024}MB`)

    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}
