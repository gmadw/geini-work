import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'

// 产出文件识别：优先信显式的 produced 事件；旧会话没有事件时，
// 从工具输入/结果里挑出图片路径，并用修改时间把“只是读过”的旧图排掉。
export const IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif', '.svg',
])

// 构建/打包产物：只认二进制、压缩包、文档与音视频，避免把源码和配置也算成“产出”。
export const ARTIFACT_EXTENSIONS = new Set([
  '.exe', '.msi', '.msix', '.appx', '.dmg', '.pkg', '.deb', '.rpm', '.apk', '.aab', '.ipa',
  '.app', '.appimage', '.snap', '.flatpak', '.jar', '.war', '.ear', '.class', '.wasm',
  '.bin', '.img', '.iso', '.dll', '.so', '.dylib', '.node', '.a', '.lib', '.o', '.obj',
  '.pdb', '.elf',
  '.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.zst', '.asar', '.vsix',
  '.crx', '.xpi', '.whl',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp', '.rtf', '.epub',
  '.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac', '.mp4', '.mov', '.webm', '.mkv', '.avi',
])

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__',
  '.geini', '.cache', '.tmp', '.backup', '.worktrees', '.fast', '.impeccable', '.office-claw',
])
const MAX_SCAN_CHARS = 20_000
const MAX_CANDIDATES = 40
const MAX_WALK_ENTRIES = 15_000
const MAX_WALK_RESULTS = 400
const MAX_DEPTH = 12
const WINDOW_MS = 2_000

export function isImageFile(file) {
  return IMAGE_EXTENSIONS.has(path.extname(String(file ?? '')).toLowerCase())
}

export function isArtifactFile(file) {
  return ARTIFACT_EXTENSIONS.has(path.extname(String(file ?? '')).toLowerCase())
}

export function normalizeKey(file) {
  const resolved = path.resolve(String(file ?? ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

// 临时文件不是交付物：写到一半的 .part / .tmp、Office 锁文件、工作区里的 tmp/ 中间态。
// 把它们列进「产出文件」和「本轮改动」只会让人以为这一轮写了一堆垃圾。
// 系统 temp 目录本身不参与判断：工作区完全可能在 temp 下（测试、临时项目都是这样），
// 那时按“在不在 temp 里”筛会把整份清单清空。
const TEMP_DIRS = new Set(['tmp', 'temp', '.tmp', '.temp', '.tmp-live', '.cache', '.trash', 'thumbs'])
const TEMP_FILE = /^(?:~\$|\.~)|\.(?:tmp|temp|part|partial|crdownload|download|swp|swx|swo|dmp|lock)$/i

// 「tmp/ 这类目录名」只按工作区内层判断：工作区自己的父目录、系统 temp 目录都可能叫 tmp，
// 那不是“这一轮写出来的临时文件”，否则整份清单会被清空。
// 清单里偶尔会有相对路径（老会话记的是 cwd 下的相对路径），统一按 cwd 解析。
export function isTemporaryFile(file, { cwd }: any = {}) {
  const base = cwd ? path.resolve(String(cwd)) : process.cwd()
  const resolved = path.resolve(base, String(file ?? ''))
  const parts = normalizeKey(resolved).split(/[\\/]+/).filter(Boolean)
  const name = parts.pop() ?? ''
  if (!name) return false
  if (TEMP_FILE.test(name)) return true
  if (!cwd) return false
  const relative = path.relative(base, resolved)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false
  const dirs = relative.split(path.sep).filter(Boolean).slice(0, -1)
  return dirs.some(dir => TEMP_DIRS.has(dir.toLowerCase()))
}

export async function producedFileExists(file, { cwd }: any = {}) {
  try {
    const base = cwd ? path.resolve(String(cwd)) : process.cwd()
    const info = await stat(path.resolve(base, String(file ?? '')))
    return info.isFile()
  } catch {
    return false
  }
}

// 交付清单只留此刻还能点开的文件：先按路径排掉临时文件，再核实是否还在盘上
// （写出来又被删掉的文件不该继续挂在清单里）。
export async function pruneProducedFiles(list, { cwd }: any = {}) {
  const out = []
  for (const item of list ?? []) {
    const file = typeof item === 'string' ? { path: item } : item
    const target = String(file?.path ?? '')
    if (!target) continue
    if (isTemporaryFile(target, { cwd })) continue
    if (!(await producedFileExists(target, { cwd }))) continue
    out.push(file)
  }
  return out
}

export function describeProduced(file, cwd, tool = '产出') {
  const resolved = path.resolve(String(cwd || '.'), String(file))
  const relative = path.relative(cwd, resolved)
  const inside = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  return {
    path: resolved,
    rel: (inside ? relative : resolved).split(path.sep).join('/'),
    name: path.basename(resolved),
    tool,
    kind: isImageFile(resolved) ? 'image' : 'file',
    at: Date.now(),
  }
}

// 从一段文本里挑出看起来像本地图片的路径：引号里的完整路径、Windows 绝对路径、
// 以及 `chart.png` / `assets/chart.png` 这类相对路径。
export function extractImagePaths(text) {
  const source = String(text ?? '').slice(0, MAX_SCAN_CHARS)
  if (!source) return []
  const found = new Set<string>()
  const add = raw => {
    const value = String(raw ?? '')
      .trim()
      .replace(/^[("'`\s]+/, '')
      .replace(/[)"'`,.;:\s]+$/, '')
    if (!value || value.length > 500) return
    if (/^https?:\/\//i.test(value)) return
    if (!isImageFile(value)) return
    found.add(value)
  }
  for (const match of source.matchAll(/["'`]([^"'`\r\n]{2,})["'`]/g)) add(match[1])
  for (const match of source.matchAll(/[A-Za-z]:[\\/][^\s"'`<>|?*\r\n]+/g)) add(match[0])
  for (const match of source.matchAll(
    /(?:^|[\s(])((?:\.{0,2}[\\/])?[\w.-]+(?:[\\/][\w.-]+)*\.(?:png|jpe?g|gif|webp|bmp|ico|avif|svg))(?=$|[\s)"'`,;])/gi,
  )) {
    add(match[1])
  }
  return [...found].slice(0, MAX_CANDIDATES)
}

export async function imagesInText(text, { cwd, since = 0 }: any = {}) {
  const out = []
  const seen = new Set<string>()
  for (const candidate of extractImagePaths(text)) {
    const resolved = path.resolve(cwd, candidate)
    const key = normalizeKey(resolved)
    if (seen.has(key)) continue
    seen.add(key)
    try {
      const info = await stat(resolved)
      if (!info.isFile()) continue
      if (since && info.mtimeMs < since) continue
      out.push(describeProduced(resolved, cwd))
    } catch {
      // 文本里提到的图片可能不存在，或是一个还没写出来的路径
    }
  }
  return out
}

// 扫工作区里本轮新写出的文件。工具没有打印路径时（例如脚本直接落盘），靠它兜底。
async function recentMatchingFiles(root, since, accept, {
  maxEntries = MAX_WALK_ENTRIES,
  maxResults = MAX_WALK_RESULTS,
  maxDepth = MAX_DEPTH,
}: any = {}) {
  const results = []
  let visited = 0
  const walk = async (dir, depth) => {
    if (depth > maxDepth || visited >= maxEntries || results.length >= maxResults) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited >= maxEntries || results.length >= maxResults) return
      visited += 1
      if (entry.isSymbolicLink()) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile() || !accept(entry.name)) continue
      try {
        const info = await stat(full)
        if (info.mtimeMs >= since) results.push(full)
      } catch {
        // 扫描期间文件可能被删除，跳过即可
      }
    }
  }
  await walk(root, 0)
  return results
}

export async function recentImageFiles(root, since, options = {}) {
  return recentMatchingFiles(root, since, isImageFile, options)
}

// 图片 + 构建产物：任务收尾一次扫描同时补上两类漏网文件。
export async function recentProducedFiles(root, since, options = {}) {
  return recentMatchingFiles(root, since, file => isImageFile(file) || isArtifactFile(file), options)
}

function contentTexts(message) {
  if (typeof message?.content === 'string') return [message.content]
  if (!Array.isArray(message?.content)) return []
  const out = []
  for (const block of message.content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text') out.push(String(block.text ?? ''))
    else if (block.type === 'tool_result') out.push(String(block.content ?? ''))
    else if (block.type === 'tool_use') out.push(JSON.stringify(block.input ?? {}))
  }
  return out
}

export async function imagesFromTranscript(messages, { cwd, since = 0 }: any = {}) {
  const out = new Map()
  for (const message of messages ?? []) {
    for (const text of contentTexts(message)) {
      for (const entry of await imagesInText(text, { cwd, since })) {
        const key = normalizeKey(entry.path)
        if (!out.has(key)) out.set(key, entry)
      }
    }
  }
  return [...out.values()]
}

export async function producedFromEvents(events, { cwd }: any = {}) {
  const base = cwd || process.cwd()
  const out = new Map()
  const messages = []
  const calls = new Map()
  const written = []
  let earliest = 0
  for (const event of events ?? []) {
    if (event?.ts) {
      const time = Date.parse(event.ts)
      if (Number.isFinite(time) && (!earliest || time < earliest)) earliest = time
    }
    if (event?.type === 'message' && event.message) messages.push(event.message)
    else if (event?.type === 'compact' && Array.isArray(event.messages)) {
      messages.splice(0, messages.length, ...event.messages)
    } else if (event?.type === 'produced' && Array.isArray(event.files)) {
      for (const file of event.files) {
        if (!file?.path) continue
        out.set(normalizeKey(file.path), { ...file })
      }
    } else if (event?.type === 'ledger') {
      // 旧会话（升级前跑的定时任务、终端会话）没有 produced 事件：从账本里补出
      // 工具明确写盘的路径，等对应的 tool_result 成功后才算数。
      if (event.event === 'tool_call' && (event.name === 'Write' || event.name === 'Edit')) {
        const file = typeof event.input?.file_path === 'string' ? event.input.file_path.trim() : ''
        if (file) calls.set(event.id, { file, name: event.name })
      } else if (event.event === 'tool_result' && event.ok === true) {
        const call = calls.get(event.id)
        if (call) {
          calls.delete(event.id)
          written.push(call)
        }
      }
    }
  }
  for (const call of written) {
    const entry = describeProduced(call.file, base, call.name)
    const key = normalizeKey(entry.path)
    if (!out.has(key)) out.set(key, entry)
  }
  const since = earliest ? earliest - 5_000 : 0
  for (const entry of await imagesFromTranscript(messages, { cwd: base, since })) {
    const key = normalizeKey(entry.path)
    if (!out.has(key)) out.set(key, entry)
  }
  // 会话里记下的产出可能早已被删掉，或者本来就是临时文件：交出去的清单要先清一遍。
  return pruneProducedFiles([...out.values()], { cwd: base })
}

export { WINDOW_MS }
