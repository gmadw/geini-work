// 会话文件解析：把不同智能体写出的 .jsonl 统一成「行号 + 角色 + 文本」。
// 白名单只认 roots() 里的目录：模型能搜到会话，但读不到任何一个随便给的本地文件。
// 零依赖，只用 node: 内置模块。

import { readdir, readFile, stat } from 'node:fs/promises'
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
// 用默认导入而不是命名导入：Node 22.15 以下没有 zstd 导出，命名导入会在加载期直接抛错。
import zlib from 'node:zlib'

const MAX_FILE_BYTES = 16 * 1024 * 1024
// 压缩文件的解压上限单独设：15 KB 的 zstd 可以解出上百 MB，不能按压缩后大小放行。
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024
const MAX_FILES = 300
const MAX_DEPTH = 6
const MAX_STORED_ROOTS = 100
const MAX_STORE_BYTES = 64 * 1024
export const MAX_MESSAGE_CHARS = 600

const HOME = homedir()
const GEINI_HOME = process.env.GEINI_HOME ? path.resolve(process.env.GEINI_HOME) : path.join(HOME, '.geini')
// 浏览器里添加的根目录落在这里；与 MCP、终端共用同一个 GEINI_HOME，
// 这样新进程和已经跑着的 session-recall 都能在下一次 roots() 时看见。
const ROOTS_FILE = path.join(GEINI_HOME, 'recall-roots.json')

const expand = value => String(value ?? '').trim().replace(/^~(?=$|[\\/])/, HOME)

export function canonical(target) {
  try {
    return realpathSync.native(target)
  } catch {
    try {
      return path.join(realpathSync.native(path.dirname(target)), path.basename(target))
    } catch {
      return target
    }
  }
}

export function storedRecallRoots() {
  try {
    const data = JSON.parse(readFileSync(ROOTS_FILE, 'utf8'))
    const list = Array.isArray(data) ? data : []
    return list
      .filter(item => typeof item === 'string' && item.trim())
      .map(item => canonical(path.resolve(expand(item))))
  } catch {
    // 文件还没建或暂时写坏都按空处理：自定义目录不能拖垮默认白名单。
    return []
  }
}

function saveStoredRoots(list) {
  mkdirSync(GEINI_HOME, { recursive: true })
  const body = `${JSON.stringify(list, null, 2)}\n`
  const temp = `${ROOTS_FILE}.${process.pid}.tmp`
  writeFileSync(temp, body, 'utf8')
  renameSync(temp, ROOTS_FILE)
}

function sameRoot(a, b) {
  return a.toLowerCase() === b.toLowerCase()
}

// 从浏览器/终端添加一个会话根目录。只收真实存在的目录，拒绝文件与重复项。
export function addRecallRoot(target) {
  const value = String(target ?? '').trim()
  if (!value) throw new Error('路径不能为空：选一个目录再添加')
  const resolved = canonical(path.resolve(expand(value)))
  let info
  try {
    info = statSync(resolved)
  } catch {
    throw new Error(`读不到这个目录：${resolved}`)
  }
  if (!info.isDirectory()) throw new Error(`不是目录：${resolved}`)

  const current = storedRecallRoots()
  const existing = current.find(root => sameRoot(root, resolved))
  if (!existing) {
    if (current.length >= MAX_STORED_ROOTS) throw new Error(`最多添加 ${MAX_STORED_ROOTS} 个根目录，先移除几个再加`)
    saveStoredRoots([...current, resolved])
  }
  return { root: resolved, roots: roots(), added: !existing }
}

export function removeRecallRoot(target) {
  const value = String(target ?? '').trim()
  if (!value) throw new Error('路径不能为空')
  const resolved = canonical(path.resolve(expand(value)))
  const current = storedRecallRoots()
  const next = current.filter(root => !sameRoot(root, resolved))
  if (next.length === current.length) throw new Error(`这个根目录没有添加过：${resolved}`)
  saveStoredRoots(next)
  return { root: resolved, roots: roots(), removed: true }
}

export function recallRootStore() {
  return ROOTS_FILE
}

// SESSION_RECALL_ROOTS 用分号追加/前置目录（不给分隔符的平台上也能写）。
export function roots() {
  const extra = String(process.env.SESSION_RECALL_ROOTS ?? '')
    .split(';')
    .map(expand)
    .filter(Boolean)
    .map(item => canonical(path.resolve(item)))
  const defaults = [
    path.join(GEINI_HOME, 'projects'),
    path.join(HOME, '.atomcode', 'sessions'),
    path.join(HOME, '.claude', 'projects'),
    path.join(HOME, '.codebuddy', 'projects'),
    path.join(HOME, '.codex', 'sessions'),
    path.join(HOME, '.dsh', 'sessions'),
    path.join(HOME, '.minimax', 'v2', 'sessions'),
    path.join(HOME, '.qoder', 'projects'),
    path.join(HOME, '.qoder-cn', 'projects'),
    path.join(HOME, '.qwenworkcn', 'projects'),
    path.join(HOME, '.trae-cn', 'memory', 'projects'),  
    path.join(HOME, '.workbuddy', 'projects'),
  ].map(canonical)
  const seen = new Set()
  const all = []
  for (const root of [...extra, ...storedRecallRoots(), ...defaults]) {
    const key = root.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    all.push(root)
  }
  return all
}

// 目录也要落在白名单里：list_sessions 的 root 只能是受控目录。
export function ensureUnderRoot(target) {
  const value = String(target ?? '').trim()
  if (!value) throw new Error('path 不能为空：给一个会话文件的绝对路径，或先用 list_sessions 找到它')
  const resolved = canonical(path.resolve(expand(value)))
  const list = roots()
  const lower = resolved.toLowerCase()
  const hit = list.find(root => {
    const base = root.toLowerCase()
    return lower === base || lower.startsWith(`${base}${path.sep}`)
  })
  if (!hit) {
    throw new Error(`路径不在允许的目录内：${resolved}\n允许的根目录：\n${list.map(root => `  - ${root}`).join('\n')}`)
  }
  return resolved
}

// 会话文件的扩展名：普通 jsonl、带角色标记的 md，以及 append-only 的压缩 jsonl。
export function isSessionFile(name) {
  const lower = String(name ?? '').toLowerCase()
  if (lower === 'memory.jsonl' || lower === 'memory.md') return false
  return lower.endsWith('.jsonl') || lower.endsWith('.md') || lower.endsWith('.jsonl.zstd') || lower.endsWith('.jsonl.zst')
}

export function isZstdSession(name) {
  return /\.jsonl\.(zstd|zst)$/i.test(String(name ?? ''))
}

// 去掉扩展名后的会话名：session.v4.jsonl.zstd -> session.v4，assignment.md -> assignment。
export function sessionName(file) {
  return path.basename(file).replace(/\.jsonl\.(zstd|zst)$/i, '').replace(/\.(jsonl|md)$/i, '')
}

// append-only 的 zstd 文件由多个独立帧拼接：zstdDecompressSync 只解第一帧，
// 这里按 info.bytesWritten 逐帧推进，直到压缩流结束。
export function decompressZstd(buffer) {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    throw new Error('当前 Node 不支持 zstd 解压：请升级到 Node 22.15 及以上再读 .jsonl.zstd')
  }
  const chunks = []
  let offset = 0
  let total = 0
  while (offset < buffer.length) {
    let result
    try {
      result = zlib.zstdDecompressSync(buffer.subarray(offset), { info: true, maxOutputLength: MAX_UNPACKED_BYTES })
    } catch (error) {
      // 已经解出内容时，尾部残留的半个帧不该让整份会话失败。
      if (chunks.length) break
      throw new Error(`zstd 解压失败：${error.message}`)
    }
    const used = Number(result.engine?.bytesWritten ?? 0)
    if (!used) break
    total += result.buffer.length
    if (total > MAX_UNPACKED_BYTES) throw new Error(`解压后超过 ${MAX_UNPACKED_BYTES / 1024 / 1024} MB，先用 search_session 定位`)
    chunks.push(result.buffer)
    offset += used
  }
  if (!chunks.length) throw new Error('不是有效的 zstd 会话文件')
  return Buffer.concat(chunks)
}

// 读会话原文：普通文件直接读，压缩文件先按帧解压。search_session 也复用这一份。
export async function readSessionText(file) {
  const buffer = await readFile(file)
  return (isZstdSession(file) ? decompressZstd(buffer) : buffer).toString('utf8')
}

export function ensureSessionFile(target) {
  const resolved = ensureUnderRoot(target)
  if (!isSessionFile(path.basename(resolved))) throw new Error(`只支持 .jsonl、.jsonl.zstd 或带角色标记的 .md 会话文件：${resolved}`)
  return resolved
}

const TOOL_BLOCKS = new Set(['tool_use', 'tool_result', 'function_call', 'function_call_output'])

function blockText(block) {
  if (!block) return ''
  if (typeof block === 'string') return block
  // 工具调用与工具结果在长会话里占绝大多数，写进上下文只会挤掉真正的结论。
  if (TOOL_BLOCKS.has(block.type)) return ''
  if (typeof block.text === 'string') return block.text
  if (block.content !== undefined) return blockText(block.content)
  return ''
}

function contentText(content) {
  if (content === undefined || content === null) return ''
  const raw =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map(blockText).filter(Boolean).join('\n')
        : typeof content.text === 'string'
          ? content.text
          : ''
  // 注入型上下文（system-reminder）不是对话内容，剥掉再判断是否为空。
  return raw.replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, '').trim()
}

const SKIP_ROLES = new Set(['tool', 'system', 'developer'])
const KEPT_ROLES = new Set(['user', 'assistant', 'human', 'ai', 'model'])

// 兼容几种常见会话格式，而不是只认 geini 自己的：
//   geini       {ts, type:'message', message:{role, content}}
//   Claude Code {type:'user'|'assistant', message:{role, content}}
//   Codex       {type:'response_item', payload:{type:'message', role, content}}
//   OpenAI      {role, content}
//   DSH         {type:'user/message'|'assistant/message', data:{...}}（见 dshMessage）
// 只取正文 block：dsh 的 assistant 消息里混着 reasoning，把它当发言只会污染上下文。
function typedText(content) {
  if (content === undefined || content === null) return ''
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return typeof content.text === 'string' ? content.text.trim() : ''
  return content
    .filter(block => block && typeof block.text === 'string' && (!block.type || block.type === 'text'))
    .map(block => block.text)
    .join('\n')
    .trim()
}

// MiniMax（.minimax/v2/sessions/**/messages.jsonl）：
//   {message_id, turn_id, message:{role, content, canonicalTextRange:{startOffset,endOffset}}}
// canonicalTextRange 标出真实用户输入在 content 拼接文本里的区间，区间之前是 PTC 指令等注入；
// startOffset === endOffset 表示这条消息全是注入，不该算发言。
const MINIMAX_INJECT_PREFIXES = ['PTC is enabled for this turn.', '[runaway guard]']

function rawContentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return typeof content?.text === 'string' ? content.text : ''
  // 必须用空串拼接：canonicalTextRange 的偏移量按原始拼接文本计算，加分隔符会错位。
  return content.map(block => (block && typeof block.text === 'string' ? block.text : '')).join('')
}

function minimaxMessage(event) {
  if (!event.message_id || !event.turn_id || !event.message || typeof event.message !== 'object') return null
  const message = event.message
  const role = String(message.role ?? '').toLowerCase()
  if (role !== 'user' && role !== 'assistant') return { skip: true }
  if (role === 'assistant') {
    const text = typedText(message.content ?? message.text)
    return text ? { role, text } : { skip: true }
  }
  const range = message.canonicalTextRange
  const start = Number(range?.startOffset)
  const end = Number(range?.endOffset)
  if (Number.isFinite(start) && Number.isFinite(end)) {
    const text = rawContentText(message.content ?? message.text).slice(start, end).trim()
    return text ? { role, text } : { skip: true }
  }
  const text = rawContentText(message.content ?? message.text).trim()
  if (!text || MINIMAX_INJECT_PREFIXES.some(prefix => text.startsWith(prefix))) return { skip: true }
  return { role, text }
}

// DSH（.dsh/sessions/*/session.v4.jsonl.zstd）的事件格式：
//   {type:'user/message', data:{content:[{type:'text',text}], source:{kind:'user'}}}
//   {type:'assistant/message', data:{message:{content:[{type:'reasoning'|'text'}]}}}
// 注入型上下文（agent-instructions / runtime-context / skill-catalog / time-context）
// 也是 user/message，只有 source.kind==='user' 才是人说的话。
function dshMessage(event) {
  const kind = /^(user|assistant|system|tool)\/message$/.exec(String(event.type ?? ''))
  if (!kind) return null
  const role = kind[1]
  if (role !== 'user' && role !== 'assistant') return null
  const payload = event.data && typeof event.data === 'object' ? event.data : event
  const sourceKind = payload.source && typeof payload.source === 'object' ? String(payload.source.kind ?? '') : ''
  if (role === 'user' && sourceKind && sourceKind !== 'user') return null
  const message = payload.message && typeof payload.message === 'object' ? payload.message : payload
  const text = typedText(message.content ?? message.text)
  return text ? { role, text } : null
}

export function messageOf(event) {
  if (!event || typeof event !== 'object') return null
  const minimax = minimaxMessage(event)
  if (minimax) return minimax.skip ? null : minimax
  const dsh = dshMessage(event)
  if (dsh) return dsh
  const holder =
    (event.message && typeof event.message === 'object' && event.message) ||
    (event.payload?.message && typeof event.payload.message === 'object' && event.payload.message) ||
    (event.payload && typeof event.payload === 'object' && event.payload) ||
    event
  const role = String(holder.role ?? event.role ?? event.type ?? '').toLowerCase()
  if (!role || SKIP_ROLES.has(role) || !KEPT_ROLES.has(role)) return null
  const body = contentText(holder.content ?? holder.text ?? event.content ?? event.text)
  if (!body) return null
  const label = role === 'human' ? 'user' : role === 'ai' || role === 'model' ? 'assistant' : role
  return { role: label, text: body }
}

// Markdown 会话没有统一 schema，只认两类明确的角色标记，避免把普通 .md 文档当会话：
//   1) ## [ISO 时间戳] 需求 / ## [ISO 时间戳] 回复 —— 豆包 assignment.md 这类追加日志
//   2) ## User / ## Assistant 或正文里的 **User:** / **Assistant:** —— 通用对话转录
const MD_ROLES = new Map([
  ['user', 'user'], ['用户', 'user'], ['human', 'user'], ['我', 'user'], ['需求', 'user'], ['提问', 'user'],
  ['assistant', 'assistant'], ['助手', 'assistant'], ['ai', 'assistant'], ['model', 'assistant'], ['回复', 'assistant'], ['回答', 'assistant'],
])

function mdRole(label) {
  const key = String(label ?? '').trim().toLowerCase().replace(/[：:]$/, '')
  return MD_ROLES.get(key) ?? ''
}

// 返回 { role, ts, text }；text 是标题行上剩余的内容，可能为空（正文在下一行）。
function mdMarker(line) {
  const heading = /^#{1,6}\s+(.+)$/.exec(line)
  let rest = heading ? heading[1] : ''
  let ts = ''
  const dated = /^\[([^\]]+)\]\s*(.*)$/.exec(rest)
  if (dated) {
    ts = stamp(dated[1])
    rest = dated[2]
  }
  if (heading) {
    const split = /^(.+?)\s*[：:]\s*(.*)$/.exec(rest)
    const label = split ? split[1] : rest
    const role = mdRole(label)
    return role ? { role, ts, text: split ? split[2] : '' } : null
  }
  // 行内加粗标记：**User:** 正文 / **用户：** 正文。
  const bold = /^\*\*([^*]{1,24})\*\*\s*[：:]?\s*(.*)$/.exec(line)
  if (bold) {
    const role = mdRole(bold[1])
    if (role) return { role, ts, text: bold[2] }
  }
  return null
}

// 豆包一类写手会把路径里的 \、空格、下划线写成 &#92; / &#32; / &#95;。
// 不解码的话模型会把转义串当真路径用，所以只解数字实体，命名实体保持原样。
function decodeNumericEntities(text) {
  return text
    .replace(/&#(\d+);/g, (_, code) => {
      const value = Number(code)
      return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : _
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => {
      const value = Number.parseInt(code, 16)
      return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : _
    })
}

// md 的「一条发言」= 一个角色标记 + 到下一个标记前的正文；行号沿用源文件，便于 read_session 续读。
export async function loadMarkdownSession(file, info) {
  const raw = await readFile(file, 'utf8')
  const lines = raw.split('\n')
  const rows = []
  let current = null
  const flush = () => {
    if (!current) return
    const text = decodeNumericEntities(current.parts.join('\n')).trim()
    if (text) rows.push({ line: current.line, role: current.role, text, ts: current.ts })
    current = null
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const marker = mdMarker(line)
    // 任何标题都结束上一条发言：## Notes 这类小节的正文不该混进上一句用户提问。
    if (current && /^#{1,6}\s+/.test(line)) flush()
    if (marker) {
      flush()
      current = { line: index + 1, role: marker.role, ts: marker.ts, parts: marker.text ? [marker.text] : [] }
      continue
    }
    if (current) current.parts.push(line)
  }
  flush()
  return { file, size: info.size, mtime: info.mtimeMs, rows }
}

// 时间戳有的给 ISO 字符串，有的给毫秒数字，统一成 ISO。
export function stamp(value) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value === 'number' || (typeof value === 'string' && /^\d{11,}$/.test(value))) {
    const time = new Date(Number(value))
    return Number.isNaN(time.getTime()) ? String(value) : time.toISOString()
  }
  return String(value)
}

export function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

// 读一份会话：返回逐条消息（带行号）与统计。超过大小上限直接报错，避免把上下文打爆。
export async function loadSession(file) {
  const info = await stat(file).catch(() => null)
  if (!info) throw new Error(`读不到文件：${file}`)
  // 压缩文件的体积上限按解压后的量算，见 readSessionText。
  if (!isZstdSession(file) && info.size > MAX_FILE_BYTES) {
    throw new Error(
      `文件过大（${(info.size / 1024 / 1024).toFixed(1)} MB > ${MAX_FILE_BYTES / 1024 / 1024} MB），先裁剪或用 search_session 定位`,
    )
  }
  if (/\.md$/i.test(file)) return loadMarkdownSession(file, info)
  const raw = await readSessionText(file)
  const rows = []
  const lines = raw.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line.trim()) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      // 纯文本行或半截 JSON：不是消息，跳过。
      continue
    }
    const message = messageOf(event)
    if (!message) continue
    rows.push({
      line: index + 1,
      role: message.role,
      text: message.text,
      ts: stamp(event.ts ?? event.timestamp ?? event.time ?? ''),
    })
  }
  return { file, size: info.size, mtime: info.mtimeMs, rows }
}

export function firstUser(rows) {
  const row = rows.find(item => item.role === 'user')
  return row ? clip(row.text, 120) : ''
}

// 深度上限防止异常目录树把递归拉爆；文件数上限防止一次列举把上下文淹没。
export async function walkSessions(dir, out = [], depth = 0) {
  if (out.length >= MAX_FILES || depth > MAX_DEPTH) return out
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    // 不存在或无权限：当作空目录。
    return out
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return out
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await walkSessions(full, out, depth + 1)
      continue
    }
    if (!entry.isFile() || !isSessionFile(entry.name)) continue
    out.push(full)
  }
  return out
}
