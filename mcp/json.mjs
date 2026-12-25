// JSON / JSONL / CSV 处理：format / query / to-csv / from-csv。
// 纯计算、无 IO，模型改配置或看数据时不必自己拼 jq / python -c。

import { startServer, defineTool, text } from './_lib/server.mjs'
import { APP_VERSION } from '../src/version.ts'
import { requireString, optionalString, optionalInt, optionalBool } from './_lib/args.mjs'

const MAX_INPUT = 2_000_000

function parseJson(raw, label = 'json') {
  const value = requireString({ raw }, 'raw', { max: MAX_INPUT })
  try {
    return JSON.parse(value)
  } catch (error) {
    throw new Error(`${label} 解析失败：${error.message}`)
  }
}

// 支持 a.b[0].c、a["key with space"]、items[*].name 这类路径，够用且不需要引入依赖。
function tokenizePath(pathText) {
  const tokens = []
  let index = 0
  while (index < pathText.length) {
    const char = pathText[index]
    if (char === '.') {
      index++
      continue
    }
    if (char === '[') {
      const close = pathText.indexOf(']', index)
      if (close === -1) throw new Error(`路径 "${pathText}" 的方括号没有闭合`)
      const inner = pathText.slice(index + 1, close).trim()
      if (inner === '*') tokens.push({ wildcard: true })
      else if (/^-?\d+$/.test(inner)) tokens.push({ index: Number(inner) })
      else tokens.push({ key: inner.replace(/^["']|["']$/g, '') })
      index = close + 1
      continue
    }
    let end = index
    while (end < pathText.length && pathText[end] !== '.' && pathText[end] !== '[') end++
    const key = pathText.slice(index, end)
    if (key !== '') tokens.push(key === '*' ? { wildcard: true } : { key })
    index = end
  }
  return tokens
}

function queryPath(value, tokens) {
  let current = [value]
  for (const token of tokens) {
    const next = []
    for (const node of current) {
      if (node === null || node === undefined) continue
      if (token.wildcard) {
        if (Array.isArray(node)) next.push(...node)
        else if (typeof node === 'object') next.push(...Object.values(node))
        continue
      }
      if (token.index !== undefined) {
        if (Array.isArray(node) && token.index >= 0 && token.index < node.length) next.push(node[token.index])
        continue
      }
      if (typeof node === 'object' && !Array.isArray(node) && Object.hasOwn(node, token.key)) {
        next.push(node[token.key])
      }
    }
    current = next
  }
  return current
}

function csvEscape(value, delimiter) {
  const raw = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (raw.includes(delimiter) || raw.includes('"') || /[\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`
  }
  return raw
}

// 支持引号包裹、转义双引号、CRLF；不处理注释与多行类型推断。
function parseCsv(raw, delimiter) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]
    if (quoted) {
      if (char === '"') {
        if (raw[index + 1] === '"') {
          field += '"'
          index++
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === delimiter) {
      row.push(field)
      field = ''
      continue
    }
    if (char === '\r') continue
    if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      continue
    }
    field += char
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

const tools = [
  defineTool({
    name: 'format',
    description: '校验并美化 JSON。解析失败时给出具体原因，便于定位是哪个文件写坏了。',
    inputSchema: {
      type: 'object',
      properties: {
        json: { type: 'string', description: 'JSON 文本' },
        indent: { type: 'integer', description: '缩进空格数，默认 2；0 表示压缩成一行' },
        sortKeys: { type: 'boolean', description: '按 key 排序，便于比较两份配置' },
      },
      required: ['json'],
    },
    run: async args => {
      const value = parseJson(args?.json)
      const indent = optionalInt(args, 'indent', 2, { min: 0, max: 8 })
      const sortKeys = optionalBool(args, 'sortKeys')
      const ordered = sortKeys ? sortDeep(value) : value
      return text(JSON.stringify(ordered, null, indent))
    },
  }),

  defineTool({
    name: 'query',
    description: '按路径取 JSON 里的值。路径语法：a.b[0].c、a["带空格的键"]、items[*].name（* 展开数组或对象）。返回 JSON 数组。',
    inputSchema: {
      type: 'object',
      properties: {
        json: { type: 'string', description: 'JSON 文本' },
        path: { type: 'string', description: '查询路径，留空表示取根' },
      },
      required: ['json'],
    },
    run: async args => {
      const value = parseJson(args?.json)
      const pathText = optionalString(args, 'path').trim()
      const tokens = pathText ? tokenizePath(pathText) : []
      const found = queryPath(value, tokens)
      return text(JSON.stringify(found.length === 1 ? found[0] : found, null, 2))
    },
  }),

  defineTool({
    name: 'to-csv',
    description: '把对象数组转成 CSV（自动取所有 key 的并集作表头）。',
    inputSchema: {
      type: 'object',
      properties: {
        json: { type: 'string', description: 'JSON 数组文本' },
        delimiter: { type: 'string', description: '分隔符，默认逗号' },
      },
      required: ['json'],
    },
    run: async args => {
      const value = parseJson(args?.json)
      if (!Array.isArray(value)) throw new Error('to-csv 需要 JSON 数组')
      const delimiter = optionalString(args, 'delimiter', ',').slice(0, 1) || ','
      const keys = [...new Set(value.flatMap(row => (row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : [])))]
      if (keys.length === 0) throw new Error('数组里没有对象，无法推断表头')
      const lines = [keys.map(key => csvEscape(key, delimiter)).join(delimiter)]
      for (const row of value) {
        lines.push(keys.map(key => csvEscape(row?.[key], delimiter)).join(delimiter))
      }
      return text(lines.join('\n'))
    },
  }),

  defineTool({
    name: 'from-csv',
    description: '把 CSV 解析成对象数组（首行作表头）。数值与布尔会尽量还原成对应类型。',
    inputSchema: {
      type: 'object',
      properties: {
        csv: { type: 'string', description: 'CSV 文本' },
        delimiter: { type: 'string', description: '分隔符，默认逗号' },
        raw: { type: 'boolean', description: '不要类型推断，全部保留字符串' },
      },
      required: ['csv'],
    },
    run: async args => {
      const raw = requireString({ csv: args?.csv }, 'csv', { max: MAX_INPUT })
      const delimiter = optionalString(args, 'delimiter', ',').slice(0, 1) || ','
      const keepRaw = optionalBool(args, 'raw')
      const rows = parseCsv(raw, delimiter)
      if (rows.length === 0) return text('[]')
      const header = rows[0]
      const body = rows.slice(1).map(row => {
        const record = {}
        header.forEach((key, index) => {
          const cell = row[index] ?? ''
          record[key] = keepRaw ? cell : coerce(cell)
        })
        return record
      })
      return text(JSON.stringify(body, null, 2))
    },
  }),

  defineTool({
    name: 'jsonl',
    description: '把 JSON Lines 转成 JSON 数组（或反向），用于处理日志与导出文件。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'JSONL 文本（每行一个 JSON）' },
        reverse: { type: 'boolean', description: 'true 表示把 JSON 数组拆成 JSONL' },
      },
      required: ['text'],
    },
    run: async args => {
      const raw = requireString({ text: args?.text }, 'text', { max: MAX_INPUT })
      if (optionalBool(args, 'reverse')) {
        const value = parseJson(raw)
        if (!Array.isArray(value)) throw new Error('reverse 模式需要 JSON 数组')
        return text(value.map(item => JSON.stringify(item)).join('\n'))
      }
      const rows = raw
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .map((line, index) => {
          try {
            return JSON.parse(line)
          } catch (error) {
            throw new Error(`第 ${index + 1} 行不是合法 JSON：${error.message}`)
          }
        })
      return text(JSON.stringify(rows, null, 2))
    },
  }),
]

function coerce(cell) {
  if (cell === '') return ''
  if (cell === 'true') return true
  if (cell === 'false') return false
  if (cell === 'null') return null
  if (/^-?\d+(\.\d+)?$/.test(cell)) {
    const num = Number(cell)
    if (Number.isFinite(num) && String(num) === cell.replace(/^\+/, '')) return num
  }
  return cell
}

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortDeep(value[key])]))
  }
  return value
}

startServer({ name: 'geini-json', version: APP_VERSION || '0.0.0', tools })
