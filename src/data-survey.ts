// F005 数据勘察的文件遍历与单文件流式扫描层（DataMap 的 IO 协作者；不写产物、不碰缓存、不记账本）。
// 路径边界：resolveWorkspaceReadPath（~ 展开 / sub_dirs 定位）+ resolveInsideAny（realpath 防 ../ 与符号链接逃逸）。

import { createReadStream } from 'node:fs'
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'

import {
  DATA_MAP_DEFAULTS,
  countLogLevels,
  detectDataKind,
  detectTimeRange,
  parseDelimitedLine,
  profileDelimited,
  profileJsonText,
  profileJsonl,
  sniffBinary,
} from '../core/data-map.ts'
import { resolveInsideAny } from './path-guard.ts'
import { canonicalSubDirs, resolveWorkspaceReadPath } from './workspace-roots.ts'

export const DATA_SURVEY_LIMITS = Object.freeze({
  maxCountBytes: 256 * 1024 * 1024,
  maxCountLines: 5_000_000,
  jsonParseMaxBytes: 1024 * 1024,
  chunkBytes: 64 * 1024,
  tailLines: 200,
})

const SKIP_DIRS = new Set(['node_modules', '.git', '.geini', '.backup', 'dist', 'build', '.next', '__pycache__'])

export const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
export const toPosix = value => String(value).split(path.sep).join('/')

// 与 src/tools.ts 的 globToRegExp 同款转换；复制而非导入以避免 src/tools.ts -> data-tools -> data-map 循环依赖。
function globToRegExp(pattern) {
  let out = ''
  const text = String(pattern ?? '').replace(/\\/g, '/')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '*') {
      if (text[i + 1] === '*') {
        i++
        if (text[i + 1] === '/') {
          i++
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      out += '\\' + ch
    } else {
      out += ch
    }
  }
  return new RegExp(`^${out}$`)
}

async function safeReal(target) {
  try {
    return await realpath(target)
  } catch {
    // 目标尚未 resolve 到真实路径（如权限或瞬态删除）时返回 null，由调用方回退到原路径。
    return null
  }
}

function allowedRootsFor(cwdAbs, subDirs, readRoots) {
  const roots = [cwdAbs, ...canonicalSubDirs(cwdAbs, subDirs)]
  for (const item of Array.isArray(readRoots) ? readRoots : []) {
    if (typeof item === 'string' && item.trim()) roots.push(path.resolve(cwdAbs, item.trim()))
  }
  return [...new Set(roots)]
}

export async function resolveWorkspaceDataReadPath(cwd, subDirs, readRoots, target, label = 'DataMap') {
  const cwdAbs = path.resolve(String(cwd || '.'))
  const resolved = await resolveWorkspaceReadPath(cwdAbs, subDirs ?? [], target ?? '.')
  const roots = allowedRootsFor(cwdAbs, subDirs, readRoots)
  try {
    const full = await resolveInsideAny(roots, resolved)
    return { full, cwdAbs: (await safeReal(cwdAbs)) ?? cwdAbs, roots }
  } catch (error) {
    throw new Error(
      `${label} 拒绝读取工作区外路径 "${target ?? '.'}"（解析为 ${resolved}）：${error.message}。` +
      '请改用当前工作区（或已声明的 sub_dirs / read_roots）内的路径。',
    )
  }
}

function sniffDelimiter(headerLine, fallback) {
  const line = String(headerLine ?? '')
  if (!line) return fallback
  const candidates = [',', '\t', ';']
  let best = fallback
  let bestCount = parseDelimitedLine(line, fallback).length
  for (const candidate of candidates) {
    const count = parseDelimitedLine(line, candidate).length
    if (count > bestCount) {
      bestCount = count
      best = candidate
    }
  }
  return best
}

async function readFirstBytes(filePath, limit = DATA_SURVEY_LIMITS.chunkBytes) {
  const handle = await open(filePath, 'r')
  try {
    const buf = Buffer.alloc(limit)
    const { bytesRead } = await handle.read(buf, 0, limit, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

function countNewlines(text) {
  let count = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count++
  return count
}

// 64KiB 块流式扫描：前 sampleLines 条非空行 + 后 200 条非空行（有界缓冲，内存与文件大小无关）+ 物理行数统计。
// 超 256 MiB 或 500 万行立即停止并标记 linesCapped，不谎报一个没数完的行数。
async function scanTextLines(filePath, sampleLines) {
  const limits = DATA_SURVEY_LIMITS
  const stream = createReadStream(filePath, { highWaterMark: limits.chunkBytes })
  const decoder = new StringDecoder('utf8')
  const head: string[] = []
  const tail: string[] = []
  let carry = ''
  let lineCount = 0
  let bytesRead = 0
  let linesCapped = false
  let firstRawLine = ''

  const handleLine = raw => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (!firstRawLine && line.trim()) firstRawLine = line
    if (line.trim() === '') return
    if (head.length < sampleLines) head.push(line)
    tail.push(line)
    if (tail.length > limits.tailLines) tail.shift()
  }

  try {
    for await (const chunk of stream) {
      bytesRead += chunk.length
      const parts = (carry + decoder.write(chunk)).split('\n')
      carry = parts.pop() ?? ''
      if (carry.length > 262144) carry = carry.slice(0, 262144)
      for (const part of parts) handleLine(part)
      lineCount += parts.length
      if (bytesRead >= limits.maxCountBytes || lineCount >= limits.maxCountLines) {
        linesCapped = true
        stream.destroy()
        break
      }
    }
  } catch (error) {
    if (!linesCapped) throw error
  } finally {
    stream.destroy()
  }

  if (!linesCapped) {
    const rest = decoder.end() + carry
    if (rest.length > 0 || (bytesRead > 0 && lineCount === 0)) {
      handleLine(rest)
      lineCount++
    }
  }

  return {
    bytesRead,
    lines: linesCapped ? null : lineCount,
    linesCapped,
    head,
    tail,
    firstRawLine,
  }
}

export async function profileDataFile(full, size, sampleLines) {
  const limits = DATA_SURVEY_LIMITS
  const kind = detectDataKind(full)
  const firstBuf = await readFirstBytes(full)
  if (sniffBinary(firstBuf.toString('utf8'))) {
    return { kind: 'binary', binary: true, bytes: size, lines: null }
  }

  if (kind === 'json') {
    if (size > limits.jsonParseMaxBytes) {
      const scanned = await scanTextLines(full, Math.min(sampleLines, 5))
      return {
        kind,
        bytes: size,
        lines: scanned.lines,
        linesCapped: scanned.linesCapped,
        timeRange: detectTimeRange([...scanned.head, ...scanned.tail]),
        note: 'JSON 超过 1 MiB 未做结构解析，用 JsonQuery 按路径取数',
      }
    }
    const text = (await readFile(full)).toString('utf8')
    const lineCount = text.length === 0 ? 0 : countNewlines(text) + (text.endsWith('\n') ? 0 : 1)
    const base: any = { kind, bytes: size, lines: lineCount, timeRange: detectTimeRange(text.split(/\r?\n/).slice(0, 500)) }
    try {
      Object.assign(base, profileJsonText(text))
    } catch (error) {
      base.note = `JSON 语法无效（${error.message}），未解析结构`
    }
    return base
  }

  const scanned = await scanTextLines(full, sampleLines)
  const samplePool = [...scanned.head, ...scanned.tail]
  const base: any = {
    kind,
    bytes: size,
    lines: scanned.lines,
    linesCapped: scanned.linesCapped,
    timeRange: detectTimeRange(samplePool),
  }
  if (kind === 'csv' || kind === 'tsv') {
    const fallback = kind === 'tsv' ? '\t' : ','
    const delimiter = sniffDelimiter(scanned.firstRawLine || scanned.head[0] || '', fallback)
    Object.assign(base, profileDelimited(scanned.head, { delimiter }))
  } else if (kind === 'jsonl') {
    Object.assign(base, profileJsonl(scanned.head))
  } else if (kind === 'log') {
    base.levels = countLogLevels(scanned.head)
  }
  return base
}

// 目录遍历按码点排序（确定性）、跳过 SKIP_DIRS 与 artifactsDir 自身（防地图把自己刚写的 JSON 扫进去导致缓存永不命中）。
export async function collectSurveyFiles(targetFull, isDir, glob, cwdAbs, maxFiles, artifactsDir) {
  const baseDir = isDir ? targetFull : path.dirname(targetFull)
  const artifactAbs = artifactsDir ? path.resolve(artifactsDir) : null
  const globRe = glob && String(glob).trim() ? globToRegExp(String(glob).trim()) : null
  const found: string[] = []
  let overflow = false

  async function walk(dir) {
    if (overflow) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (dir === targetFull) throw new Error(`DataMap 无法读取目录 ${dir}（${error.message}）：请检查目录权限。`)
      return
    }
    entries.sort((a, b) => byCodePoint(a.name, b.name))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        if (artifactAbs && path.resolve(full) === artifactAbs) continue
        await walk(full)
      } else if (entry.isFile()) {
        const relRoot = toPosix(path.relative(baseDir, full))
        const relCwd = toPosix(path.relative(cwdAbs, full))
        if (globRe && !globRe.test(relRoot) && !globRe.test(relCwd) && !globRe.test(entry.name)) continue
        found.push(full)
        if (found.length > maxFiles) {
          overflow = true
          return
        }
      }
      if (overflow) return
    }
  }

  if (isDir) await walk(targetFull)
  else found.push(targetFull)

  const selected = found.slice(0, maxFiles).sort((a, b) =>
    byCodePoint(toPosix(path.relative(baseDir, a)), toPosix(path.relative(baseDir, b))),
  )
  return { files: selected, truncated: overflow, filesScanned: overflow ? `${maxFiles}+` : selected.length, baseDir }
}
