// 会话检索：直接读各智能体的 .jsonl，列会话、按关键词搜片段、按行号读原文。
// 只读白名单目录（默认 ~/.geini/projects、workbuddy，SESSION_RECALL_ROOTS 可追加），
// 不写入、不碰长期记忆，也不给模型任意读本地文件的能力。

import { startServer, defineTool, text } from './_lib/server.mjs'
import { APP_VERSION } from '../src/version.ts'
import { optionalBool, optionalInt, optionalString, requireString } from './_lib/args.mjs'
import {
  MAX_MESSAGE_CHARS,
  clip,
  ensureSessionFile,
  ensureUnderRoot,
  firstUser,
  loadSession,
  messageOf,
  readSessionText,
  roots,
  walkSessions,
} from './_lib/sessions.mjs'

const MAX_SNIPPET = 400

const tools = [
  defineTool({
    name: 'list_sessions',
    description:
      '列出可读的会话文件（.jsonl 与带角色标记的 .md），按修改时间倒序。返回路径、时间、消息条数与首条用户提问，用来挑一个文件再搜。可传 root 缩小范围，query 过滤路径或首条提问。',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: '某个允许的根目录（先不传看默认范围），如 C:/Users/Administrator/.geini/projects' },
        query: { type: 'string', description: '按路径或首条用户提问过滤，不区分大小写' },
        limit: { type: 'integer', description: '最多返回多少条，默认 30，最大 100' },
      },
    },
    run: async args => {
      const limit = optionalInt(args, 'limit', 30, { min: 1, max: 100 })
      const root = optionalString(args, 'root').trim()
      const dirs = root ? [ensureUnderRoot(root)] : roots()
      const files = []
      for (const dir of dirs) await walkSessions(dir, files)

      const list = []
      for (const file of files) {
        try {
          const session = await loadSession(file)
          // md 没有角色标记就是普通文档，不算会话。
          if (/\.md$/i.test(file) && !session.rows.length) continue
          list.push({ file, mtime: session.mtime, size: session.size, count: session.rows.length, first: firstUser(session.rows) })
        } catch {
          // 单个文件读失败（权限/损坏/过大）不拖垮整次列举。
          continue
        }
      }

      const needle = optionalString(args, 'query').trim().toLowerCase()
      const filtered = needle
        ? list.filter(item => item.file.toLowerCase().includes(needle) || item.first.toLowerCase().includes(needle))
        : list
      filtered.sort((a, b) => b.mtime - a.mtime)
      const shown = filtered.slice(0, limit)

      if (shown.length === 0) {
        return text(`没有匹配的会话。允许的根目录：\n${dirs.map(dir => `  - ${dir}`).join('\n')}`)
      }
      const lines = [
        `sessions: ${filtered.length} matched (showing ${shown.length})`,
        '',
        ...shown.map(item =>
          [
            item.file,
            `  ${new Date(item.mtime).toISOString()}  ${(item.size / 1024).toFixed(1)} KB  ${item.count} msgs`,
            item.first ? `  first: ${item.first}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      ]
      return text(lines.join('\n'))
    },
  }),

  defineTool({
    name: 'search_session',
    description:
      '在一个会话文件里按关键词或正则搜原文，返回 行号 + 角色 + 命中片段。scope=messages 只搜用户/助手发言（默认），scope=all 连工具调用、工具结果与事件行一起搜。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '会话文件绝对路径（先用 list_sessions 找）' },
        query: { type: 'string', description: '关键词；regex=true 时按正则解释' },
        regex: { type: 'boolean', description: '把 query 当正则（默认按字面匹配，不区分大小写）' },
        scope: { type: 'string', enum: ['messages', 'all'], description: 'messages=只搜发言（默认）；all=连工具输出一起搜' },
        limit: { type: 'integer', description: '命中条数上限，默认 10，最大 50' },
      },
      required: ['path', 'query'],
    },
    run: async args => {
      const file = ensureSessionFile(requireString(args, 'path'))
      const query = requireString(args, 'query', { max: 2000 }).trim()
      const limit = optionalInt(args, 'limit', 10, { min: 1, max: 50 })
      const scope = optionalString(args, 'scope') === 'all' ? 'all' : 'messages'

      let matcher
      if (optionalBool(args, 'regex')) {
        let pattern
        try {
          pattern = new RegExp(query, 'i')
        } catch (error) {
          throw new Error(`正则无法编译：${error.message}`)
        }
        matcher = value => pattern.test(value)
      } else {
        const needle = query.toLowerCase()
        matcher = value => value.toLowerCase().includes(needle)
      }

      // md 会话没有 JSON 行可解析：角色与正文由共享解析器给出，这里按行号搜它产出的发言。
      if (/\.md$/i.test(file)) {
        const session = await loadSession(file)
        const hits = []
        for (const row of session.rows) {
          if (hits.length >= limit) break
          if (!matcher(row.text)) continue
          hits.push({ line: row.line, label: row.role, text: row.text })
        }
        if (!hits.length) return text(`No match for "${query}" in ${file} (scope=${scope})`)
        const rendered = hits.map(hit => `L${hit.line}  ${hit.label.padEnd(11)} ${clip(hit.text, MAX_SNIPPET)}`)
        return text([`${hits.length} hit(s) in ${file} (scope=${scope}):`, '', ...rendered].join('\n'))
      }

      const raw = await readSessionText(file).catch(error => {
        throw new Error(`读不到文件 ${file}：${error.message}`)
      })
      const lines = raw.split('\n')
      const hits = []
      for (let index = 0; index < lines.length; index += 1) {
        if (hits.length >= limit) break
        const line = lines[index]
        if (!line.trim()) continue
        let event = null
        try {
          event = JSON.parse(line)
        } catch {
          // 坏行在 scope=all 时仍然按原始文本搜。
        }

        const message = messageOf(event)
        if (scope === 'messages') {
          if (!message || !matcher(message.text)) continue
          hits.push({ line: index + 1, label: message.role, text: message.text })
          continue
        }

        const body = message ? message.text : clip(line, MAX_MESSAGE_CHARS * 4)
        if (!matcher(body)) continue
        const label = message ? message.role : `[${event?.type ?? 'raw'}${event?.event ? `/${event.event}` : ''}]`
        hits.push({ line: index + 1, label, text: body })
      }

      if (hits.length === 0) return text(`No match for "${query}" in ${file} (scope=${scope})`)
      const rendered = hits.map(hit => `L${hit.line}  ${hit.label.padEnd(11)} ${clip(hit.text, MAX_SNIPPET)}`)
      return text([`${hits.length} hit(s) in ${file} (scope=${scope}):`, '', ...rendered].join('\n'))
    },
  }),

  defineTool({
    name: 'read_session',
    description:
      '按行号区间读会话原文（只返回用户/助手发言，工具输出已剔除）。不给 from 时从第一行开始；给 to 之前先用 search_session 定位，避免一次读太多。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '会话文件绝对路径' },
        from: { type: 'integer', description: '起始行号（含），默认 1' },
        to: { type: 'integer', description: '结束行号（含），默认读到文件末尾' },
        limit: { type: 'integer', description: '最多返回多少条发言，默认 40，最大 100' },
      },
      required: ['path'],
    },
    run: async args => {
      const file = ensureSessionFile(requireString(args, 'path'))
      const limit = optionalInt(args, 'limit', 40, { min: 1, max: 100 })
      const from = optionalInt(args, 'from', 1, { min: 1 })
      const to = Math.max(optionalInt(args, 'to', Number.MAX_SAFE_INTEGER, { min: from }), from)

      const session = await loadSession(file)
      const rows = session.rows.filter(row => row.line >= from && row.line <= to).slice(0, limit)
      if (rows.length === 0) {
        const range = `${session.rows[0]?.line ?? 0}–${session.rows.at(-1)?.line ?? 0}`
        return text(`L${from}–L${to} 没有可读的发言。文件共 ${session.rows.length} 条消息，行号范围 ${range}`)
      }
      const head = [
        `${file}`,
        `${new Date(session.mtime).toISOString()}  ${session.rows.length} msgs  L${rows[0].line}–L${rows.at(-1).line}${
          rows.length >= limit ? ` (limit ${limit})` : ''
        }`,
        '',
      ]
      const body = rows.map(row => `L${row.line}  ${row.role}${row.ts ? `  ${row.ts}` : ''}\n  ${clip(row.text, MAX_MESSAGE_CHARS)}`)
      return text([...head, ...body].join('\n'))
    },
  }),
]

startServer({ name: 'session-recall', version: APP_VERSION || '0.0.0', tools })
