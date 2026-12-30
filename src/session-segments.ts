// 长会话存储治理：字节偏移旁车索引（O(1) 句柄读取）与分段封存（zstd + manifest 原子提交）。
// 权威数据永远是 append-only <session>.jsonl 与已封存的 <id>.segments/*.jsonl.zst；
// .recall-idx 与 manifest 都可重建，manifest 是封存提交的唯一原子指针。

import { createHash } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { zstdCompress } from 'node:zlib'
import { withFileLock } from './file-lock.ts'
import { streamSegmentLines } from './session-stream.ts'

const compress = promisify(zstdCompress)

const SEGMENT_VERSION = 1
const READ_CHUNK_BYTES = 64 * 1024
export const DEFAULT_SEAL_BYTES = 32 * 1024 * 1024
export const DEFAULT_SCAN_BYTES = 64 * 1024 * 1024
const SEGMENT_TARGET_BYTES = 8 * 1024 * 1024
const KEEP_TAIL_MAX = 4 * 1024 * 1024

export function sealThresholdBytes(override?: any) {
  const value = Number(override ?? process.env.GEINI_SESSION_SEAL_BYTES)
  return Number.isFinite(value) && value >= 1024 ? Math.floor(value) : DEFAULT_SEAL_BYTES
}

export function segmentsDirFor(file) {
  return String(file).replace(/\.jsonl$/, '.segments')
}

export function recallIndexFileFor(file) {
  return String(file).replace(/\.jsonl$/, '.recall-idx')
}

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex')
}

function manifestFileFor(file) {
  return path.join(segmentsDirFor(file), 'manifest.json')
}

function emptyManifest(file) {
  return {
    version: SEGMENT_VERSION,
    sessionId: path.basename(String(file), '.jsonl'),
    segments: [],
    sealedLines: 0,
    pendingTrim: null,
  }
}

async function readRawManifest(file) {
  let raw
  try {
    raw = await readFile(manifestFileFor(file), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`会话分段元数据损坏（${manifestFileFor(file)}）：${error.message}。请备份该文件后删除它（.zst 段仍保留）`)
  }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== SEGMENT_VERSION || !Array.isArray(parsed.segments)) {
    throw new Error(`会话分段元数据版本不支持或格式错误：${manifestFileFor(file)}`)
  }
  const segments = []
  let sealedLines = 0
  for (const item of parsed.segments) {
    const fileRel = String(item?.file ?? '')
    if (!/^\d{4}\.jsonl\.zst$/.test(fileRel)) throw new Error(`会话分段文件名不合法：${fileRel}`)
    const startLine = Number(item.startLine)
    const lines = Number(item.lines)
    if (!Number.isInteger(startLine) || startLine !== sealedLines + 1 || !Number.isInteger(lines) || lines <= 0) {
      throw new Error(`会话分段行号不连续：${fileRel}`)
    }
    segments.push({
      file: fileRel,
      startLine,
      endLine: startLine + lines - 1,
      lines,
      rawBytes: Math.max(0, Number(item.rawBytes) || 0),
      compressedBytes: Math.max(0, Number(item.compressedBytes) || 0),
      sha256: String(item.sha256 ?? ''),
      createdAt: Number(item.createdAt) || 0,
    })
    sealedLines += lines
  }
  if (Number(parsed.sealedLines) !== sealedLines) throw new Error(`会话分段行数总和不一致：${manifestFileFor(file)}`)
  return {
    version: SEGMENT_VERSION,
    sessionId: String(parsed.sessionId ?? path.basename(String(file), '.jsonl')),
    segments,
    sealedLines,
    pendingTrim: parsed.pendingTrim && typeof parsed.pendingTrim === 'object' ? parsed.pendingTrim : null,
  }
}

async function writeFileAtomicDurable(file, data) {
  const dir = path.dirname(file)
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  const handle = await open(temp, 'w')
  try {
    await handle.writeFile(data)
    await handle.sync().catch(() => {})
  } finally {
    await handle.close()
  }
  await rename(temp, file)
}

async function writeManifest(file, manifest) {
  const dir = segmentsDirFor(file)
  await writeManifestRaw(dir, manifest)
}

async function writeManifestRaw(dir, manifest) {
  const file = path.join(dir, 'manifest.json')
  await writeFileAtomicDurable(file, `${JSON.stringify(manifest, null, 2)}\n`)
}

async function hashFileRange(file, start, length) {
  const hash = createHash('sha256')
  const handle = await open(file, 'r')
  try {
    let remaining = length
    let position = start
    const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES)
    while (remaining > 0) {
      const size = Math.min(buf.length, remaining)
      const { bytesRead } = await handle.read(buf, 0, size, position)
      if (!bytesRead) break
      hash.update(buf.subarray(0, bytesRead))
      remaining -= bytesRead
      position += bytesRead
    }
  } finally {
    await handle.close()
  }
  return hash.digest('hex')
}

async function cleanupOrphanSegments(file, manifest) {
  const dir = segmentsDirFor(file)
  let names
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const referenced = new Set((manifest?.segments ?? []).map(item => item.file))
  const removed = []
  for (const name of names) {
    if (name === 'manifest.json' || name === 'lock' || name.endsWith('.lock')) continue
    if (referenced.has(name)) continue
    if (!/(\.jsonl\.zst|\.tmp)$/.test(name)) continue
    await rm(path.join(dir, name), { force: true }).catch(() => {})
    removed.push(name)
  }
  return removed
}

async function recoverLocked(file, manifest) {
  let current = manifest
  const pending = current?.pendingTrim
  if (pending) {
    const info = await stat(file).catch(() => null)
    if (info && info.size === Number(pending.beforeSize)) {
      const beforeHash = await hashFileRange(file, 0, info.size)
      if (beforeHash === pending.beforeHash) {
        const tail = Buffer.alloc(Number(pending.afterSize))
        const handle = await open(file, 'r')
        try {
          await handle.read(tail, 0, tail.length, Number(pending.cutBytes))
        } finally {
          await handle.close()
        }
        await writeFileAtomicDurable(file, tail)
      }
    }
    const after = await stat(file).catch(() => null)
    if (!after || after.size === Number(pending.afterSize)) {
      current = { ...current, pendingTrim: null }
      await writeManifest(file, current)
    }
  }
  return current
}

// 读取/启动时的透明恢复：完成上次崩溃遗留的 pendingTrim，清理未被 manifest 引用的孤儿 .zst 段。
export async function recoverSessionFile(file, { cleanup = true } = {}) {
  const dir = segmentsDirFor(file)
  let manifest
  try {
    manifest = await readRawManifest(file)
  } catch (error) {
    throw error
  }
  const hasDir = await stat(dir).then(info => info.isDirectory()).catch(() => false)
  if (!manifest && !hasDir) return null
  if (manifest && !manifest.pendingTrim && !cleanup) return manifest
  return withFileLock(path.join(dir, 'lock'), async () => {
    const fresh = await readRawManifest(file)
    const current = fresh ? await recoverLocked(file, fresh) : fresh
    if (cleanup) await cleanupOrphanSegments(file, current)
    return current
  })
}

async function readExact(file, buffer, offset, length, position) {
  const handle = await open(file, 'r')
  try {
    let done = 0
    while (done < length) {
      const { bytesRead } = await handle.read(buffer, offset + done, length - done, position + done)
      if (!bytesRead) break
      done += bytesRead
    }
    return done
  } finally {
    await handle.close()
  }
}

async function findCutOffset(file, desiredCut) {
  const handle = await open(file, 'r')
  try {
    let position = Math.max(0, desiredCut)
    const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES)
    while (position > 0) {
      const start = Math.max(0, position - buf.length)
      const length = position - start
      const { bytesRead } = await handle.read(buf, 0, length, start)
      const idx = buf.subarray(0, bytesRead).lastIndexOf(0x0a)
      if (idx >= 0) return start + idx + 1
      position = start
    }
    return 0
  } finally {
    await handle.close()
  }
}

async function readRangeBuffer(file, start, length) {
  const buffer = Buffer.alloc(Math.max(0, length))
  if (length > 0) await readExact(file, buffer, 0, length, start)
  return buffer
}

// 找到 [start, end) 内最后一个换行之后的位置；没有换行时返回 end 自身（由调用方保证不切碎行）。
async function findLineBoundary(file, start, end, fileSize) {
  if (end >= fileSize) return end
  const handle = await open(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, end - start))
    let position = end
    while (position > start) {
      const readStart = Math.max(start, position - buf.length)
      const length = position - readStart
      const { bytesRead } = await handle.read(buf, 0, length, readStart)
      const idx = buf.subarray(0, bytesRead).lastIndexOf(0x0a)
      if (idx >= 0) return readStart + idx + 1
      position = readStart
    }
    return end
  } finally {
    await handle.close()
  }
}

function nextSegmentIndex(segments) {
  let max = 0
  for (const item of segments) {
    const n = Number(String(item.file).slice(0, 4))
    if (Number.isInteger(n) && n > max) max = n
  }
  return max + 1
}

// 封存已闭合的早期段落：写完整临时段 → fsync → 原子换 manifest → 原子裁剪活跃尾部。
// 任何中断点都由 manifest.pendingTrim + 孤儿清理恢复，不丢不重。
export async function sealSessionFile(file, { maxBytes = sealThresholdBytes(), keepTailBytes }: any = {}) {
  const threshold = sealThresholdBytes(maxBytes)
  const dir = segmentsDirFor(file)
  return withFileLock(path.join(dir, 'lock'), async () => {
    let manifest = await readRawManifest(file)
    if (manifest) manifest = await recoverLocked(file, manifest)
    else manifest = emptyManifest(file)
    const info = await stat(file).catch(() => null)
    if (!info || !info.isFile() || info.size < threshold) return { sealed: false, activeBytes: info?.size ?? 0, manifest }
    const keep = Number(keepTailBytes) > 0
      ? Math.max(256, Math.min(Math.floor(info.size / 2), Math.floor(Number(keepTailBytes))))
      : Math.max(512, Math.min(KEEP_TAIL_MAX, Math.floor(threshold / 8), Math.floor(info.size / 4)))
    const desiredCut = Math.max(0, info.size - keep)
    const cut = await findCutOffset(file, desiredCut)
    if (cut <= 0 || cut >= info.size) return { sealed: false, activeBytes: info.size, manifest }
    const tail = await readRangeBuffer(file, cut, info.size - cut)
    const beforeHashObj = createHash('sha256')
    const newSegments = []
    let startLine = manifest.sealedLines + 1
    let index = nextSegmentIndex(manifest.segments)
    const createdAt = Date.now()
    await mkdir(dir, { recursive: true })
    let position = 0
    while (position < cut) {
      let end = Math.min(cut, position + SEGMENT_TARGET_BYTES)
      if (end < cut) end = await findLineBoundary(file, position, end, info.size)
      if (end <= position) {
        // 单行超过目标段长：容忍整行进入当前段（不切碎 JSON 行）。
        end = await findLineBoundary(file, position, cut, info.size)
        if (end <= position) end = cut
      }
      const chunk = await readRangeBuffer(file, position, end - position)
      beforeHashObj.update(chunk)
      const lines = chunk.reduce((total, byte) => total + (byte === 0x0a ? 1 : 0), 0)
      if (lines <= 0) throw new Error('会话封存失败：分段内没有完整行')
      const compressed = await compress(chunk)
      const name = `${String(index).padStart(4, '0')}.jsonl.zst`
      await writeFileAtomicDurable(path.join(dir, name), compressed)
      newSegments.push({
        file: name,
        startLine,
        endLine: startLine + lines - 1,
        lines,
        rawBytes: chunk.length,
        compressedBytes: compressed.length,
        sha256: sha256Hex(chunk),
        createdAt,
      })
      startLine += lines
      index += 1
      position = end
    }
    beforeHashObj.update(tail)
    const beforeHash = beforeHashObj.digest('hex')
    const next = {
      ...manifest,
      segments: [...manifest.segments, ...newSegments],
      sealedLines: manifest.sealedLines + newSegments.reduce((total, item) => total + item.lines, 0),
      pendingTrim: {
        beforeSize: info.size,
        beforeHash,
        cutBytes: cut,
        afterSize: tail.length,
        afterHash: sha256Hex(tail),
      },
    }
    // 单一原子提交点：manifest 换到包含新段的新版本后，才裁剪活跃文件。
    await writeManifest(file, next)
    await writeFileAtomicDurable(file, tail)
    next.pendingTrim = null
    await writeManifest(file, next)
    return { sealed: true, activeBytes: tail.length, manifest: next, newSegments }
  })
}

export async function maybeSealSession(file, { maxBytes = sealThresholdBytes() }: any = {}) {
  const info = await stat(file).catch(() => null)
  const threshold = sealThresholdBytes(maxBytes)
  if (!info || !info.isFile() || info.size < threshold) return { sealed: false, activeBytes: info?.size ?? 0 }
  return sealSessionFile(file, { maxBytes: threshold })
}

// 透明读取整份会话原文（封存段按顺序解压 + 活跃尾部），why / replay / Session.load 共用。
export async function readTranscriptText(file) {
  const manifest = await recoverSessionFile(file, { cleanup: true })
  const parts = []
  if (manifest?.segments?.length) {
    const dir = segmentsDirFor(file)
    for (const segment of manifest.segments) {
      const chunks = []
      for await (const line of streamSegmentLines(path.join(dir, segment.file))) chunks.push(line)
      parts.push(`${chunks.join('\n')}${chunks.length ? '\n' : ''}`)
    }
  }
  try {
    parts.push(await readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code !== 'ENOENT' || parts.length === 0) throw error
  }
  return parts.join('')
}


