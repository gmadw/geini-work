// Recall 字节偏移旁车索引与流式扫描：句柄只读目标行偏移附近的小区间，关键词扫描按预算流式截断。
import { createHash } from 'node:crypto'
import { open, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { writeFileAtomic } from './fs-atomic.ts'
import { DEFAULT_SCAN_BYTES, recoverSessionFile, segmentsDirFor, recallIndexFileFor } from './session-segments.ts'
import { streamSegmentLines, findLineInSegment } from './session-stream.ts'

const INDEX_VERSION = 1
const CHUNK_BYTES = 256 * 1024
const READ_CHUNK_BYTES = 64 * 1024

function sha256Hex(input: any) {
  return createHash('sha256').update(input).digest('hex')
}

async function readExact(file: string, buffer: Buffer, offset: number, length: number, position: number) {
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


async function buildLineIndex(file, info) {
  const offsets = [0]
  const compactionPositions = []
  const token = Buffer.from('"compaction"')
  const handle = await open(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(CHUNK_BYTES)
    let position = 0
    let carry = Buffer.alloc(0)
    while (true) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, position)
      if (!bytesRead) break
      const chunk = buf.subarray(0, bytesRead)
      for (let i = 0; i < bytesRead; i += 1) {
        if (chunk[i] === 0x0a) offsets.push(position + i + 1)
      }
      const search = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const base = position - carry.length
      let at = search.indexOf(token)
      while (at >= 0) {
        compactionPositions.push(base + at)
        at = search.indexOf(token, at + 1)
      }
      carry = Buffer.from(chunk.subarray(Math.max(0, bytesRead - token.length + 1)))
      position += bytesRead
    }
  } finally {
    await handle.close()
  }
  const compactionLines = []
  for (const pos of compactionPositions) {
    let lo = 0
    let hi = offsets.length - 1
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (offsets[mid] <= pos) lo = mid
      else hi = mid - 1
    }
    if (compactionLines[compactionLines.length - 1] !== lo + 1) compactionLines.push(lo + 1)
  }
  // 末行哈希：取最后一个非空行（用于 mtime 粒度不足时仍能发现追加/改写）。
  let lastLineHash = sha256Hex('')
  for (let i = offsets.length - 1; i >= 0; i -= 1) {
    const start = offsets[i]
    if (start >= info.size) continue
    const end = offsets[i + 1] === undefined ? info.size : offsets[i + 1] - 1
    if (end <= start) continue
    const buf = Buffer.alloc(end - start)
    await readExact(file, buf, 0, buf.length, start)
    lastLineHash = sha256Hex(buf)
    break
  }
  return {
    version: INDEX_VERSION,
    size: info.size,
    mtimeMs: Math.floor(info.mtimeMs),
    lastLineHash,
    lineCount: offsets.length,
    offsets,
    compactionLines,
  }
}

async function loadLineIndex(file, info, cache = null) {
  if (cache?.has(file)) {
    const cached = cache.get(file)
    if (cached.size === info.size && cached.mtimeMs === Math.floor(info.mtimeMs)) return cached
  }
  let index = null
  try {
    const parsed = JSON.parse(await readFile(recallIndexFileFor(file), 'utf8'))
    if (parsed?.version === INDEX_VERSION && parsed.size === info.size && parsed.mtimeMs === Math.floor(info.mtimeMs) &&
        parsed.lastLineHash && Array.isArray(parsed.offsets) && parsed.offsets.length > 0 && parsed.offsets[0] === 0) {
      index = parsed
    }
  } catch {
    index = null
  }
  if (!index) {
    index = await buildLineIndex(file, info)
    try {
      await writeFileAtomic(recallIndexFileFor(file), JSON.stringify(index))
    } catch {
      // 索引是旁车缓存：写失败下次重建即可，不影响读取。
    }
  }
  cache?.set(file, index)
  return index
}

// 只按偏移读取目标行所在的小字节区间（不整文件加载）；openImpl 可注入用于测试统计 read 大小。
export async function readLineFromActiveFile(file, localLine, { index, openImpl = open }: any = {}) {
  const idx = index
  if (!idx || !Number.isInteger(localLine) || localLine < 1 || localLine > idx.offsets.length) return null
  const start = idx.offsets[localLine - 1]
  if (start >= idx.size) return ''
  const end = idx.offsets[localLine] === undefined ? idx.size : idx.offsets[localLine] - 1
  if (end < start) return ''
  const length = Math.min(end - start, idx.size - start)
  const handle = await openImpl(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    const result = await handle.read(buf, 0, length, start)
    return buf.subarray(0, result.bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

// 按全局行号读取一行（先查封存段，再走活跃文件字节索引），返回 null 表示行号不存在。
export async function readSessionLine(file, lineNumber, { cache = null }: any = {}) {
  const n = Number(lineNumber)
  if (!Number.isInteger(n) || n < 1) return null
  const manifest = await recoverSessionFile(file, { cleanup: false })
  if (manifest?.sealedLines && n <= manifest.sealedLines) {
    const segment = manifest.segments.find(item => n >= item.startLine && n <= item.endLine)
    if (!segment) return null
    const line = await findLineInSegment(path.join(segmentsDirFor(file), segment.file), n - segment.startLine + 1)
    return line === null ? null : { line, source: 'segment', lineCount: manifest.sealedLines }
  }
  const info = await stat(file).catch(() => null)
  if (!info) return null
  const sealed = manifest?.sealedLines ?? 0
  const local = n - sealed
  const index = await loadLineIndex(file, info, cache)
  const line = await readLineFromActiveFile(file, local, { index })
  if (line === null) return null
  return { line, source: 'active', lineCount: sealed + index.offsets.length }
}

// 流式扫描整份会话（封存段 + 活跃尾部）：按块读行，跨块残行拼接，预算耗尽如实标 partial。
export async function scanTranscriptLines(file, onLine, { budgetBytes = DEFAULT_SCAN_BYTES, state = null }: any = {}) {
  const budget = Number(budgetBytes) > 0 ? Math.floor(Number(budgetBytes)) : DEFAULT_SCAN_BYTES
  const scan = state ?? { scannedBytes: 0, partial: false, scannedSegments: 0 }
  const manifest = await recoverSessionFile(file, { cleanup: false })
  const emit = (lineNumber, line, origin) => {
    const bytes = Buffer.byteLength(line, 'utf8') + 1
    if (scan.scannedBytes + bytes > budget && scan.scannedBytes > 0) {
      scan.partial = true
      return false
    }
    scan.scannedBytes += bytes
    onLine(lineNumber, line, origin)
    return true
  }
  if (manifest?.segments?.length) {
    const dir = segmentsDirFor(file)
    for (const segment of manifest.segments) {
      if (scan.partial) break
      if (scan.scannedBytes >= budget) {
        scan.partial = true
        break
      }
      scan.scannedSegments += 1
      let lineNumber = segment.startLine
      for await (const line of streamSegmentLines(path.join(dir, segment.file))) {
        if (!emit(lineNumber, line, 'segment')) break
        lineNumber += 1
      }
    }
  }
  if (scan.partial) return scan
  const info = await stat(file).catch(() => null)
  if (!info) return scan
  const sealed = manifest?.sealedLines ?? 0
  if (info.size === 0) return scan
  const handle = await open(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(CHUNK_BYTES)
    let position = 0
    let lineNumber = sealed + 1
    let leftover = Buffer.alloc(0)
    while (true) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, position)
      if (!bytesRead) break
      position += bytesRead
      let data = leftover.length ? Buffer.concat([leftover, buf.subarray(0, bytesRead)]) : Buffer.from(buf.subarray(0, bytesRead))
      let newline = data.indexOf(0x0a)
      while (newline >= 0) {
        const line = data.subarray(0, newline).toString('utf8')
        if (!emit(lineNumber, line, 'active')) return scan
        lineNumber += 1
        data = data.subarray(newline + 1)
        newline = data.indexOf(0x0a)
      }
      leftover = Buffer.from(data)
    }
    if (leftover.length) emit(lineNumber, leftover.toString('utf8'), 'active')
  } finally {
    await handle.close()
  }
  return scan
}
