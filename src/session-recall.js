// 回取被压缩驱逐的消息原文。
// compaction 时 evicted[].content 完整写进了会话文件（core/ledger.js 的 evictionRecord），
// 只是不再占用上下文。这里不建索引：直接扫会话文件按关键词命中，命中即返回片段。
// 会话文件本来就存着全部原文，所以这是只读回看，不引入新的数据面。

import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { sessionsDir } from './config.js'

const MAX_FILES = 40
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_SNIPPET = 400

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
  if (!needle.trim()) throw new Error('query 不能为空：给一个要回取的关键词或短语')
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

// scope=evicted 只找被压缩驱逐的消息（默认）；scope=all 连当前仍在上下文里的消息一起找。
export async function recallSessionText(
  cwd,
  { query, session = '', limit = 8, scope = 'evicted', regex = false, snippet = MAX_SNIPPET } = {},
) {
  const matches = buildMatcher(query, regex)
  const dir = sessionsDir(cwd)
  let names
  try {
    names = (await readdir(dir)).filter(name => name.endsWith('.jsonl')).sort().reverse()
  } catch {
    return { hits: [], scanned: 0, skipped: 0, evicted: 0, truncated: false }
  }
  const wanted = String(session ?? '').trim()
  if (wanted) names = names.filter(name => name.startsWith(wanted) || name === `${wanted}.jsonl`)

  const hits = []
  let scanned = 0
  let skipped = 0
  let evicted = 0
  for (const name of names.slice(0, MAX_FILES)) {
    const file = path.join(dir, name)
    let raw
    try {
      const info = await stat(file)
      if (info.size > MAX_FILE_BYTES) {
        skipped += 1
        continue
      }
      raw = await readFile(file, 'utf8')
    } catch {
      // 归档或并发删除导致读不到：跳过这一份，不让整次回取失败。
      skipped += 1
      continue
    }
    scanned += 1
    const id = name.slice(0, -'.jsonl'.length)
    for (const line of raw.split('\n')) {
      if (!line) continue
      // 绝大多数行不是压缩事件，先用字符串判断挡掉，避免整份 JSON.parse。
      const isCompaction = line.includes('"compaction"')
      if (!isCompaction && (scope !== 'all' || !line.includes('"message"'))) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        // 坏行是历史遗留，跳过即可。
        continue
      }
      if (event?.type === 'ledger' && event.event === 'compaction' && Array.isArray(event.evicted)) {
        for (const item of event.evicted) {
          evicted += 1
          const text = messageText(item?.content)
          if (!text || !matches(text)) continue
          hits.push({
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
        continue
      }
      if (scope === 'all' && event?.type === 'message') {
        const text = messageText(event.message)
        if (!text || !matches(text)) continue
        hits.push({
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
  }

  const truncated = hits.length > limit
  return { hits: hits.slice(0, limit), scanned, skipped, evicted, truncated }
}

export function createRecallTool() {
  return {
    name: 'Recall',
    readOnly: true,
    description:
      'Search this workspace\'s earlier session transcripts for text that is no longer in context. Messages evicted by context compaction are stored in full inside the session files, so details lost in a summary can be recovered by keyword. Use it when a summary is too vague to act on. query is a substring (or a regex with regex: true); scope "evicted" (default) only searches compacted-out messages, "all" also searches messages still in context.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'keyword or phrase to look for' },
        session: { type: 'string', description: 'restrict to one session id or unique prefix' },
        scope: { type: 'string', enum: ['evicted', 'all'], description: 'evicted (default) or all' },
        limit: { type: 'number', description: 'max hits, default 8, max 50' },
        regex: { type: 'boolean', description: 'treat query as a regular expression' },
      },
      required: ['query'],
    },
    async run(input, ctx) {
      const cwd = ctx?.cwd
      if (!cwd) throw new Error('Recall 工具需要工作目录：ctx.cwd 缺失')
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
      })
      const head = `scanned ${result.scanned} session file(s)${result.skipped ? `, skipped ${result.skipped}` : ''}, ${result.evicted} evicted message(s) in scope`
      if (result.hits.length === 0) return `${head}\n(no match for "${input?.query}")`
      const lines = result.hits.map((hit, index) => {
        const where = `${hit.session} ${hit.ts ? hit.ts.slice(0, 19) : ''}`.trim()
        const label = hit.origin === 'evicted' ? `evicted #${hit.index} ${hit.role}/${hit.kind}` : `${hit.role}/${hit.kind}`
        return `${index + 1}. ${where} · ${label} · ~${hit.tokens} tok\n   ${hit.snippet}`
      })
      return [head, '', ...lines, result.truncated ? '… more hits; narrow the query or raise limit' : '']
        .filter(Boolean)
        .join('\n')
    },
  }
}
