// 会话档案：把任意智能体写出的 .jsonl 读进当前对话。
// 白名单与解析复用 mcp/_lib/sessions.mjs——MCP 服务器、斜杠命令、Web 面板看到的是同一套规则。
// 只读被读的文件；写入只发生在当前会话自己的记录里（一条带标记的上下文消息）。

import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  addRecallRoot,
  clip,
  ensureSessionFile,
  ensureUnderRoot,
  firstUser,
  isSessionFile,
  loadSession,
  recallRootStore,
  sessionName,
  removeRecallRoot,
  roots,
  storedRecallRoots,
  walkSessions,
} from '../mcp/_lib/sessions.mjs'

const MAX_LIST_FILES = 40
const MAX_INJECT_ROWS = 14
const MAX_INJECT_CHARS = 6000
const ROW_CLIP = 320

// 注入消息的固定开头：前端、日志、恢复会话时靠它认出"这不是用户说的话"。
export const RECALL_MARKER = '【会话档案已读入】'

const toPosix = value => String(value).split(path.sep).join('/')

async function describe(file) {
  const info = await stat(file).catch(() => null)
  if (!info) return null
  const base = { name: sessionName(file), file: toPosix(file), size: info.size, mtime: info.mtimeMs }
  try {
    const session = await loadSession(file)
    return { ...base, count: session.rows.length, first: firstUser(session.rows) }
  } catch {
    // 过大或读不到：仍然列出来，只是不报条数，读的时候再给出具体原因。
    return { ...base, count: null, first: '' }
  }
}

function insideRoots(target, list) {
  const lower = target.toLowerCase()
  return list.some(root => {
    const base = root.toLowerCase()
    return lower === base || lower.startsWith(`${base}${path.sep}`)
  })
}

export function recallRoots() {
  return roots()
}

// 根目录管理：白名单与 MCP / 终端同源，写盘只发生在 ~/.geini/recall-roots.json。
export function recallRootInfo() {
  return { roots: roots(), stored: storedRecallRoots(), store: recallRootStore() }
}

export { addRecallRoot, removeRecallRoot, storedRecallRoots }

// 浏览允许目录里的 .jsonl：给 Web 面板与 TUI 的目录选择共用。
export async function browseRecall(target = '') {
  const all = roots()
  const wanted = String(target ?? '').trim()
  const resolved = wanted
    ? ensureUnderRoot(wanted)
    : all.find(root => existsSync(root)) ?? all[0] ?? process.cwd()

  const info = await stat(resolved).catch(() => null)
  if (!info) throw new Error(`读不到这个路径：${resolved}`)
  const dir = info.isFile() ? path.dirname(resolved) : resolved

  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    throw new Error(`读不到目录：${dir}（${error.code ?? error.message}）`)
  }

  const dirs = entries
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => ({ name: entry.name, path: toPosix(path.join(dir, entry.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const names = entries
    .filter(entry => entry.isFile() && isSessionFile(entry.name))
    .map(entry => entry.name)
    .sort()
  const listed = []
  for (const name of names.slice(0, MAX_LIST_FILES)) {
    const item = await describe(path.join(dir, name))
    // md 没有角色标记就是普通文档，列出来会让人误以为能读。
    if (item && (item.count !== 0 || !name.toLowerCase().endsWith('.md'))) listed.push(item)
  }
  listed.sort((a, b) => b.mtime - a.mtime)

  const parent = path.dirname(dir)
  return {
    roots: all,
    path: toPosix(dir),
    parent: insideRoots(parent, all) ? toPosix(parent) : null,
    focus: info.isFile() ? toPosix(resolved) : '',
    dirs,
    files: listed,
    truncated: names.length > MAX_LIST_FILES,
  }
}

// 跨所有允许目录挑最近改过的会话：TUI 的 /session 不带参数时用它开选择器。
export async function recentRecall({ limit = 12, from = null }: any = {}) {
  const all = Array.isArray(from) && from.length ? from : roots()
  const files = []
  for (const root of all) await walkSessions(root, files)
  const stats = await Promise.all(
    files.map(async file => {
      const info = await stat(file).catch(() => null)
      return info ? { file, mtime: info.mtimeMs } : null
    }),
  )
  const picked = stats.filter(Boolean).sort((a, b) => b.mtime - a.mtime).slice(0, Math.max(1, limit))
  const items = []
  for (const item of picked) {
    const described = await describe(item.file)
    if (described && (described.count !== 0 || !/\.md$/i.test(item.file))) items.push(described)
  }
  return items
}

// 会话长起来后中段密度最低：留开头（来干嘛）与结尾（结论是什么）。
function sampleRows(rows, limit) {
  if (rows.length <= limit) return { rows, omitted: 0, split: rows.length }
  const head = Math.max(1, Math.min(3, limit - 1))
  const tail = Math.max(0, limit - head)
  return {
    rows: [...rows.slice(0, head), ...rows.slice(rows.length - tail)],
    omitted: rows.length - head - tail,
    split: head,
  }
}

export async function readRecall(file, { limit = MAX_INJECT_ROWS }: any = {}) {
  const target = ensureSessionFile(file)
  const session = await loadSession(target)
  if (!session.rows.length) throw new Error(`这份会话没有可读的发言：${target}`)

  const chosen = sampleRows(session.rows, Math.max(2, Math.min(limit, 40)))
  const body = chosen.rows.map(row => `L${row.line}  ${row.role}: ${clip(row.text, ROW_CLIP)}`)
  if (chosen.omitted > 0) body.splice(chosen.split, 0, `… 省略 ${chosen.omitted} 条 …`)

  const head = [
    `${RECALL_MARKER}${target}`,
    `${session.rows.length} 条发言 · 节选 ${chosen.rows.length} 条（下面每行开头的 L 是原文件行号） · ${new Date(session.mtime).toISOString()}`,
    '需要更多细节：用 MCP 服务器 session-recall 的 search_session 搜关键词，或 read_session 按行号续读。',
    '',
  ]
  let block = [...head, ...body].join('\n')
  if (block.length > MAX_INJECT_CHARS) {
    block = `${block.slice(0, MAX_INJECT_CHARS)}\n… 节选已截断，用 read_session 按行号读原文。`
  }

  return {
    file: target,
    id: sessionName(target),
    total: session.rows.length,
    shown: chosen.rows.length,
    omitted: chosen.omitted,
    mtime: session.mtime,
    block,
    preview: chosen.rows.slice(0, 4).map(row => ({
      line: row.line,
      role: row.role,
      text: clip(row.text, ROW_CLIP),
    })),
  }
}

// 写进当前会话上下文：注入的消息带 meta.kind='recall'——
// 会话标题不拿它当首条提问，Anthropic 请求体也会把它并进下一条 user 消息。
export async function injectRecall(messages, session, read) {
  const message = { role: 'user', content: read.block, meta: { kind: 'recall', file: toPosix(read.file) } }
  messages.push(message)
  await session?.appendMessage?.(message)
  return message
}
