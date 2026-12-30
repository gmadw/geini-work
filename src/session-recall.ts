// 回取被压缩驱逐的消息原文。
// compaction 时 evicted[].content 完整写进了会话文件（core/ledger.ts 的 evictionRecord），
// 只是不再占用上下文。会话文件只追加：1 起始行号 L 与驱逐序号在追加过程中不会漂移，
// 因此 `<session>:L<行号>`（live）与 `<session>:L<行号>:e<驱逐项index>`（evicted）是可跨轮复用的稳定句柄。
// 长会话通过旁车字节索引按偏移读取目标行，关键词扫描按块流式读取并在预算耗尽时如实返回 partial。

import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { sessionsDir } from './config.ts'
import { DEFAULT_SCAN_BYTES, sealThresholdBytes } from './session-segments.ts'
import { readSessionLine, scanTranscriptLines } from './session-recall-index.ts'

const MAX_FILES = 40
const MAX_SNIPPET = 400
const MAX_HANDLE_FULL_CHARS = 20_000
const MAX_HANDLES_PER_CALL = 6
const HANDLE_RE = /^([^:/\\\s@]+):L(\d+)(?::e(\d+))?$/
const HANDLE_WITH_OFFSET_RE = /^(.+?)@(\d+)$/
const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/
const RECALL_HANDLE_TIP =
  'Tip: pass a handle value back in the Recall handle parameter (comma-separate several handles; append @offset or pass offset to page) to read the full message.'

function blockText(block) {
  if (!block) return ''
  if (typeof block === 'string') return block
  if (block.type === 'text') return block.text ?? ''
  if (block.type === 'tool_use') return `[tool ${block.name}] ${JSON.stringify(block.input ?? {})}`
  if (block.type === 'tool_result') {
    const body = block.content
    return `[result] ${typeof body === 'string' ? body : JSON.stringify(body ?? '')}`
  }
  return ''
}

export function messageText(message) {
  if (typeof message?.content === 'string') return message.content
  if (!Array.isArray(message?.content)) return ''
  return message.content.map(blockText).filter(Boolean).join('\n')
}

function buildMatcher(query, regex) {
  const needle = String(query ?? '')
  if (!needle.trim()) throw new Error('query 不能为空：给一个要回取的关键词、短语或 handle')
  if (!regex) {
    const lower = needle.toLowerCase()
    return text => text.toLowerCase().includes(lower)
  }
  let pattern
  try {
    pattern = new RegExp(needle, 'i')
  } catch (error) {
    throw new Error(`正则 "${needle}" 无法编译：${error.message}`)
  }
  return text => pattern.test(text)
}

function snippetAround(text, query, regex, width = MAX_SNIPPET) {
  const needle = String(query ?? '')
  let index = regex ? text.search(new RegExp(needle, 'i')) : text.toLowerCase().indexOf(needle.toLowerCase())
  if (index < 0) index = 0
  const start = Math.max(0, index - Math.floor(width / 3))
  const body = text.slice(start, start + width).trim()
  return `${start > 0 ? '…' : ''}${body}${start + width < text.length ? '…' : ''}`
}

export function parseRecallHandle(rawHandle) {
  const value = String(rawHandle ?? '').trim()
  const match = HANDLE_RE.exec(value)
  if (!match || !SAFE_SESSION_ID.test(match[1]) || match[1] === '.' || match[1] === '..') {
    throw new Error(`无效的 Recall handle "${value}"：应形如 <session>:L<行号> 或 <session>:L<行号>:e<驱逐项index>`)
  }
  return {
    sessionId: match[1],
    lineNumber: Number(match[2]),
    evIndex: match[3] === undefined ? null : Number(match[3]),
  }
}

// 按稳定句柄取单行 JSON 取全文：旁车字节索引只读目标偏移附近的小区间，封存段走 manifest 解压目标段。
// 支持 offset（字符偏移）分页，不依赖再次命中关键词。
export async function readRecallHandle(cwd, handle, { maxChars = MAX_HANDLE_FULL_CHARS, offset = 0, cache = null }: any = {}) {
  const { sessionId, lineNumber, evIndex } = parseRecallHandle(handle)
  const dir = sessionsDir(cwd)
  const file = path.join(dir, `${sessionId}.jsonl`)
  if (path.dirname(path.resolve(file)) !== path.resolve(dir)) throw new Error(`非法会话句柄：${sessionId}`)
  const found = await readSessionLine(file, lineNumber, { cache }).catch(error => {
    throw new Error(`读不到句柄对应的会话文件 ${sessionId}.jsonl：${error.message}`)
  })
  if (!found || !found.line) {
    throw new Error(`handle "${handle}" 的第 ${lineNumber} 行不存在${found?.lineCount ? `（当前共 ${found.lineCount} 行有效内容）` : ''}`)
  }
  let event
  try {
    event = JSON.parse(found.line)
  } catch {
    throw new Error(`handle "${handle}" 对应的第 ${lineNumber} 行已损坏，无法解析`)
  }

  let text = ''
  let label = ''
  if (evIndex !== null) {
    const list = event?.type === 'ledger' && event.event === 'compaction' && Array.isArray(event.evicted) ? event.evicted : null
    const item = list?.find((entry, position) => (entry.index ?? position) === evIndex)
    if (!item) throw new Error(`handle "${handle}" 未找到对应的驱逐消息（压缩事件可能已被改写）`)
    text = messageText(item.content)
    label = `evicted #${item.index ?? evIndex} ${item.role}/${item.kind}`
  } else {
    if (event?.type !== 'message' || !event.message) {
      throw new Error(`handle "${handle}" 对应行不是消息记录（若是压缩事件请使用带 :e 后缀的句柄）`)
    }
    text = messageText(event.message)
    label = `${event.message.role ?? 'unknown'}/message`
  }

  const limit = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.min(Math.floor(Number(maxChars)), MAX_HANDLE_FULL_CHARS) : MAX_HANDLE_FULL_CHARS
  const start = Number.isFinite(Number(offset)) && Number(offset) > 0 ? Math.floor(Number(offset)) : 0
  const end = Math.min(text.length, start + limit)
  const slice = text.slice(start, end)
  const head = `handle ${handle} · ${label} · 共 ${text.length} 字（返回第 ${start + 1}–${end} 字）`
  const more = end < text.length
    ? `\n[... 剩余 ${text.length - end} 字：用 Recall handle="${handle}" offset=${end} 继续读取 ...]`
    : ''
  return `${head}\n${slice || '(empty)'}${more}`
}

// 批量句柄：逗号分隔，最多 6 个；每个句柄可用 `@<offset>` 单独指定分页起点，未写则用调用级 offset。
export function parseHandleList(input, fallbackOffset = 0) {
  const raw = typeof input === 'string' ? input : ''
  return raw
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .slice(0, MAX_HANDLES_PER_CALL)
    .map(item => {
      const withOffset = HANDLE_WITH_OFFSET_RE.exec(item)
      if (withOffset) return { handle: withOffset[1], offset: Number(withOffset[2]) }
      return { handle: item, offset: fallbackOffset }
    })
}

// 命中行：句柄 + 角色/来源标签 + 片段；与 handle 全文行共用一套标签，便于模型对照。
export function formatRecallHit(hit, index) {
  const where = `${hit.session} ${hit.ts ? hit.ts.slice(0, 19) : ''}`.trim()
  const label = hit.origin === 'evicted' ? `evicted #${hit.index} ${hit.role}/${hit.kind}` : `${hit.role}/${hit.kind}`
  return `${index + 1}. ${where} · ${label} · ~${hit.tokens} tok · handle=${hit.handle}\n   ${hit.snippet}`
}

// 提示只在有命中时给一次；没有命中就不引导模型继续传 handle，避免浪费一轮。
export function recallFooter(truncated, hasHits) {
  if (!hasHits) return ''
  return [truncated ? '… more hits; narrow the query or raise limit' : '', RECALL_HANDLE_TIP].filter(Boolean).join('\n')
}

async function listSessionFilesByMtime(dir, wanted) {
  let names
  try {
    names = (await readdir(dir)).filter(name => name.endsWith('.jsonl'))
  } catch {
    return []
  }
  if (wanted) names = names.filter(name => name.startsWith(wanted) || name === `${wanted}.jsonl`)
  const entries = []
  for (const name of names) {
    try {
      const info = await stat(path.join(dir, name))
      entries.push({ name, mtimeMs: info.mtimeMs })
    } catch {
      // 并发删除/归档的会话跳过，不让整次检索失败。
    }
  }
  entries.sort((left, right) => right.mtimeMs - left.mtimeMs || right.name.localeCompare(left.name))
  return entries.slice(0, MAX_FILES).map(item => item.name)
}

// scope=evicted 只找被压缩驱逐的消息（默认）；scope=all 连当前仍在上下文里的消息一起找。
// 流式扫描（块读 + 残行拼接）不再跳过 >8MiB 的大文件；超出 maxBytes 扫描预算时返回 partial 而不是伪装无匹配。
export async function recallSessionText(
  cwd,
  { query, session = '', limit = 8, scope = 'evicted', regex = false, snippet = MAX_SNIPPET, maxBytes = DEFAULT_SCAN_BYTES }: any = {},
) {
  const matches = buildMatcher(query, regex)
  const dir = sessionsDir(cwd)
  const wanted = String(session ?? '').trim()
  const names = await listSessionFilesByMtime(dir, wanted)
  const budget = Number(maxBytes) > 0 ? Math.floor(Number(maxBytes)) : DEFAULT_SCAN_BYTES
  const scanState = { scannedBytes: 0, partial: false, scannedSegments: 0 }
  const hits = []
  let scanned = 0
  let skipped = 0
  let evicted = 0
  const handleLine = (id, scopeName) => (lineNumber, line) => {
    if (!line) return
    const isCompaction = line.includes('"compaction"')
    if (!isCompaction && (scopeName !== 'all' || !line.includes('"message"'))) return
    let event
    try {
      event = JSON.parse(line)
    } catch {
      // 坏行是历史遗留，跳过即可。
      return
    }
    if (event?.type === 'ledger' && event.event === 'compaction' && Array.isArray(event.evicted)) {
      for (let evPos = 0; evPos < event.evicted.length; evPos += 1) {
        const item = event.evicted[evPos]
        evicted += 1
        const text = messageText(item?.content)
        if (!text || !matches(text)) continue
        const itemIndex = item.index ?? evPos
        hits.push({
          handle: `${id}:L${lineNumber}:e${itemIndex}`,
          line: lineNumber,
          session: id,
          ts: event.ts ?? '',
          origin: 'evicted',
          index: item.index,
          role: item.role,
          kind: item.kind,
          tokens: item.tokens,
          snippet: snippetAround(text, query, regex, snippet),
        })
      }
      return
    }
    if (scopeName === 'all' && event?.type === 'message') {
      const text = messageText(event.message)
      if (!text || !matches(text)) return
      hits.push({
        handle: `${id}:L${lineNumber}`,
        line: lineNumber,
        session: id,
        ts: event.ts ?? '',
        origin: 'live',
        index: -1,
        role: event.message?.role ?? 'unknown',
        kind: 'message',
        tokens: Math.ceil(text.length / 4),
        snippet: snippetAround(text, query, regex, snippet),
      })
    }
  }
  for (const name of names) {
    if (scanState.partial) break
    const id = name.slice(0, -'.jsonl'.length)
    scanned += 1
    try {
      await scanTranscriptLines(path.join(dir, name), handleLine(id, scope), { budgetBytes: budget, state: scanState })
    } catch {
      scanned -= 1
      skipped += 1
    }
  }
  const truncated = hits.length > limit
  return {
    hits: hits.slice(0, limit),
    scanned,
    skipped,
    evicted,
    truncated,
    partial: scanState.partial,
    scannedBytes: scanState.scannedBytes,
    scannedSegments: scanState.scannedSegments,
    budgetBytes: budget,
  }
}

function positiveInt(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : fallback
}

export function createRecallTool() {
  return {
    name: 'Recall',
    readOnly: true,
    description:
      `Search earlier session transcripts in this workspace, or fetch full original text by a stable handle. Messages evicted by context compaction remain verbatim in session files; long sessions are sealed into compressed segments transparently and handles are read via a byte-offset sidecar index without loading the whole file. Two ways to call: (1) query = substring (or regex with regex: true) -> returns up to 8 snippets, each tagged with a stable handle like session:L42:e3; scope "evicted" (default) or "all". Keyword scan is streaming and budgeted (default ${Math.round(DEFAULT_SCAN_BYTES / (1024 * 1024))} MiB / configurable max_bytes); when the budget runs out the result says partial=true with scannedBytes and a hint to narrow session/query instead of pretending there is no match. (2) handle = one handle or comma-separated handles (max 6) from an earlier result -> returns full message text directly; use offset (or handle@offset per item) to page very long messages. Prefer fetching by handle once a hit looks relevant instead of guessing more keywords (sealed sessions over ${Math.round(sealThresholdBytes() / (1024 * 1024))} MiB are compacted automatically).`,
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'keyword or phrase to look for (omit when passing handle)' },
        handle: { type: 'string', description: 'stable handle from a previous Recall hit, or several separated by commas (max 6), optionally with @offset, to read full original text' },
        offset: { type: 'number', description: 'character offset for paging a long handle result (default 0)' },
        session: { type: 'string', description: 'restrict search to one session id or unique prefix' },
        scope: { type: 'string', enum: ['evicted', 'all'], description: 'evicted (default) or all (search mode only)' },
        limit: { type: 'number', description: 'max hits, default 8, max 50' },
        regex: { type: 'boolean', description: 'treat query as a regular expression' },
        max_bytes: { type: 'number', description: 'streaming scan budget in bytes (default 64 MiB); when exceeded returns partial=true' },
      },
      required: [],
    },
    async run(input, ctx) {
      const cwd = ctx?.cwd
      if (!cwd) throw new Error('Recall 工具需要工作目录：ctx.cwd 缺失')
      const handleInput = input?.handle
      if (typeof handleInput === 'string' && handleInput.trim()) {
        const defaultOffset = positiveInt(input?.offset, 0)
        const items = parseHandleList(handleInput, defaultOffset)
        const cache = new Map()
        const blocks = []
        for (const { handle, offset } of items) {
          try {
            blocks.push(await readRecallHandle(cwd, handle, { offset, cache }))
          } catch (error) {
            blocks.push(`[handle error] ${error.message}`)
          }
        }
        return blocks.join('\n\n')
      }
      const limit = Number.isInteger(Number(input?.limit))
        ? Math.min(Math.max(Number(input.limit), 1), 50)
        : 8
      const scope = input?.scope === 'all' ? 'all' : 'evicted'
      const result = await recallSessionText(cwd, {
        query: input?.query,
        session: input?.session,
        limit,
        scope,
        regex: input?.regex === true,
        maxBytes: input?.max_bytes,
      })
      const partial = result.partial
        ? `, partial scan (budget ${result.budgetBytes} bytes, scanned ${result.scannedBytes} bytes / ${result.scannedSegments} sealed segment(s))`
        : ''
      const head = `scanned ${result.scanned} session file(s)${result.skipped ? `, skipped ${result.skipped}` : ''}, ${result.evicted} evicted message(s) in scope${partial}`
      if (result.hits.length === 0) {
        const hint = result.partial
          ? `\n(no match in the scanned prefix; scan stopped at the budget, so this is NOT proof the text is absent — narrow with session/scope/regex or raise max_bytes)`
          : ''
        return `${head}\n(no match for "${input?.query}")${hint}`
      }
      const lines = result.hits.map((hit, index) => formatRecallHit(hit, index))
      const footer = recallFooter(result.truncated, true)
      const partialHint = result.partial ? '\n… scan budget reached; results may be incomplete — narrow session or raise max_bytes' : ''
      return [head, '', ...lines, footer, partialHint].filter(Boolean).join('\n')
    },
  }
}
