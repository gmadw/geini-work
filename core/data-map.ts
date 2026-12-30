// F005 第 1 层：数据地图纯函数内核（平台无关、确定性、不碰 IO、不调模型）。
// 数据本身不进上下文；地图只描述文件规模、schema、类型、时间范围与少量有界样例。

import { estimateTokens } from './compact.ts'

export const DATA_MAP_VERSION = 1
export const DATA_MAP_DEFAULTS = Object.freeze({
  maxFiles: 200,
  sampleLines: 20,
  maxFieldSamples: 5,
  maxColumnsShown: 8,
  maxCellChars: 60,
})

export type DataKind = 'csv' | 'tsv' | 'json' | 'jsonl' | 'log' | 'text' | 'binary' | 'unknown'

const TEXT_EXTENSIONS = new Set(['.md', '.txt', '.yaml', '.yml', '.ini', '.toml', '.xml', '.htm', '.html'])
const INT_RE = /^[+-]?\d+$/
const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const BOOL_RE = /^(?:true|false)$/i
const DATE_RE = /^(?:19|20)\d{2}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/
const ISO_TIME_RE = /20\d{2}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?/g
const ERROR_LEVEL_RE = /\b(?:ERROR|ERR|FATAL)\b/i
const WARN_LEVEL_RE = /\b(?:WARN|WARNING)\b/i
const INFO_LEVEL_RE = /\bINFO\b/i

export function detectDataKind(filePath): DataKind {
  const base = String(filePath ?? '').split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return 'unknown'
  const ext = base.slice(dot).toLowerCase()
  if (ext === '.csv') return 'csv'
  if (ext === '.tsv' || ext === '.tab') return 'tsv'
  if (ext === '.json') return 'json'
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl'
  if (ext === '.log') return 'log'
  if (TEXT_EXTENSIONS.has(ext)) return 'text'
  return 'unknown'
}

// 不可打印字符含控制字符（除 \t\n\r）、DEL 与 UTF-8 解码失败产生的 U+FFFD——二进制转 utf8 后 U+FFFD 占比很高。
export function sniffBinary(sampleText): boolean {
  const text = String(sampleText ?? '')
  if (!text) return false
  if (text.includes('\0')) return true
  let nonPrintable = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127 || code === 0xfffd) nonPrintable++
  }
  return nonPrintable / text.length > 0.3
}

export function parseDelimitedLine(line, delimiter = ','): string[] {
  const text = String(line ?? '').replace(/\r$/, '')
  const delim = String(delimiter || ',')
  const fields: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          current += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        current += ch
      }
    } else if (ch === '"' && current === '') {
      inQuotes = true
    } else if (text.startsWith(delim, i)) {
      fields.push(current)
      current = ''
      i += delim.length - 1
    } else {
      current += ch
    }
  }
  fields.push(current)
  return fields
}

export function inferColumnType(values): 'integer' | 'number' | 'boolean' | 'date' | 'string' | 'empty' {
  const list = (Array.isArray(values) ? values : [])
    .map(value => (value === null || value === undefined ? '' : String(value).trim()))
    .filter(Boolean)
  if (list.length === 0) return 'empty'
  if (list.every(value => INT_RE.test(value))) return 'integer'
  if (list.every(value => NUM_RE.test(value))) return 'number'
  if (list.every(value => BOOL_RE.test(value))) return 'boolean'
  if (list.every(value => DATE_RE.test(value))) return 'date'
  return 'string'
}

function clipCell(value, maxChars): string {
  const text = value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()
  const limit = Math.max(1, Math.floor(Number(maxChars) || DATA_MAP_DEFAULTS.maxCellChars))
  if (text.length <= limit) return text
  return limit === 1 ? '…' : `${text.slice(0, limit - 1)}…`
}

export function cleanHeaderNames(rawNames: string[]): string[] {
  const used = new Map<string, number>()
  return rawNames.map((raw, index) => {
    const base = String(raw ?? '').trim() || `col_${index + 1}`
    const seen = used.get(base) ?? 0
    used.set(base, seen + 1)
    if (seen === 0 && !used.has(`${base}#claimed`)) {
      used.set(`${base}#claimed`, 1)
      return base
    }
    let n = seen + 1
    while (used.has(`${base}_${n}`)) n++
    used.set(`${base}_${n}`, 1)
    return `${base}_${n}`
  })
}

function buildSamples(values, maxFieldSamples, maxCellChars): string[] {
  const seen = new Set<string>()
  const samples: string[] = []
  for (const value of values) {
    const text = value === null || value === undefined ? '' : String(value).trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    samples.push(clipCell(text, maxCellChars))
    if (samples.length >= maxFieldSamples) break
  }
  return samples
}

export function profileDelimited(sampleLines: string[], opts: any = {}) {
  const delimiter = opts?.delimiter ?? ','
  const maxFieldSamples = opts?.maxFieldSamples ?? DATA_MAP_DEFAULTS.maxFieldSamples
  const maxCellChars = opts?.maxCellChars ?? DATA_MAP_DEFAULTS.maxCellChars
  const lines = (Array.isArray(sampleLines) ? sampleLines : [])
    .map(line => String(line ?? '').replace(/\r$/, ''))
    .filter(line => line.trim() !== '')
  if (lines.length === 0) return { columns: [], columnCount: 0, previewRows: [] }

  const headers = cleanHeaderNames(parseDelimitedLine(lines[0], delimiter))
  const rows = lines.slice(1).map(line => parseDelimitedLine(line, delimiter))
  const columns = headers.map((name, index) => {
    const values = rows.map(cells => cells[index])
    const nullable = rows.length === 0 || rows.some(cells => cells.length <= index || String(cells[index] ?? '').trim() === '')
    return {
      name,
      type: inferColumnType(values),
      nullable,
      samples: buildSamples(values, maxFieldSamples, maxCellChars),
    }
  })
  const previewRows = rows.slice(0, 5).map(cells => headers.map((_, i) => clipCell(cells[i] ?? '', maxCellChars)))
  return { columns, columnCount: headers.length, previewRows }
}

function jsonCellText(value): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      // 循环引用等无法 JSON 化的值退回 String() 占位，画像采样不因单个单元格报错。
      return String(value)
    }
  }
  return String(value)
}

export function profileJsonl(sampleLines: string[], opts: any = {}) {
  const maxFieldSamples = opts?.maxFieldSamples ?? DATA_MAP_DEFAULTS.maxFieldSamples
  const maxCellChars = opts?.maxCellChars ?? DATA_MAP_DEFAULTS.maxCellChars
  const objects: Record<string, any>[] = []
  for (const line of Array.isArray(sampleLines) ? sampleLines : []) {
    const text = String(line ?? '').trim()
    if (!text) continue
    try {
      const value = JSON.parse(text)
      if (value && typeof value === 'object' && !Array.isArray(value)) objects.push(value)
    } catch {
      // 画像只关心抽样到的有效 JSON 对象；坏行由 TableQuery 负责精确计数与报错。
    }
  }
  const keys: string[] = []
  const keySet = new Set<string>()
  for (const row of objects) {
    for (const key of Object.keys(row)) {
      if (!keySet.has(key)) {
        keySet.add(key)
        keys.push(key)
      }
    }
  }
  const columns = keys.map(name => {
    const strings = objects.map(row => jsonCellText(row[name]))
    const nonEmpty = strings.filter(value => value.trim() !== '')
    const nullable = objects.some(row => !(name in row) || row[name] === null || row[name] === undefined || String(row[name]).trim() === '')
    return {
      name,
      type: inferColumnType(nonEmpty),
      nullable: nullable || objects.length === 0,
      samples: buildSamples(nonEmpty, maxFieldSamples, maxCellChars),
    }
  })
  const previewRows = objects.slice(0, 5).map(row => keys.map(key => clipCell(jsonCellText(row[key]), maxCellChars)))
  return { columns, columnCount: keys.length, previewRows }
}

export function profileJsonText(text: string, { maxKeys = 60 }: any = {}) {
  const value = JSON.parse(String(text ?? ''))
  const limit = Math.max(1, Math.floor(Number(maxKeys) || 60))
  if (Array.isArray(value)) {
    const sampleItem = value.find(item => item && typeof item === 'object' && !Array.isArray(item))
    const out: any = { shape: 'array', length: value.length }
    if (sampleItem) out.itemKeys = Object.keys(sampleItem).slice(0, limit)
    return out
  }
  if (value && typeof value === 'object') {
    return { shape: 'object', keys: Object.keys(value).slice(0, limit) }
  }
  return { shape: 'scalar' }
}

export function detectTimeRange(lines: string[]): { start: string; end: string } | null {
  let start: string | null = null
  let end: string | null = null
  for (const line of Array.isArray(lines) ? lines : []) {
    const matches = String(line ?? '').match(ISO_TIME_RE)
    if (!matches) continue
    for (const stamp of matches) {
      if (start === null || stamp < start) start = stamp
      if (end === null || stamp > end) end = stamp
    }
  }
  return start === null || end === null ? null : { start, end }
}

export function countLogLevels(lines: string[]): { error: number; warn: number; info: number } {
  const counts = { error: 0, warn: 0, info: 0 }
  for (const line of Array.isArray(lines) ? lines : []) {
    const text = String(line ?? '')
    if (ERROR_LEVEL_RE.test(text)) counts.error++
    if (WARN_LEVEL_RE.test(text)) counts.warn++
    if (INFO_LEVEL_RE.test(text)) counts.info++
  }
  return counts
}

export function buildDataMapEntry(index: number, file: string, profile: any = {}) {
  const binary = profile?.binary === true
  const kind: DataKind = binary ? 'binary' : (profile?.kind ?? detectDataKind(file))
  const lines = profile?.lines === undefined || profile?.lines === null ? null : Number(profile.lines)
  const entry: Record<string, any> = {
    id: `d${index}`,
    file: String(file ?? ''),
    kind,
    bytes: Number(profile?.bytes) || 0,
    lines,
    rows: profile?.rows !== undefined ? profile.rows : (lines !== null && (kind === 'csv' || kind === 'tsv') ? Math.max(0, lines - 1) : lines),
  }
  if (binary) {
    entry.binary = true
    return entry
  }
  if (Array.isArray(profile?.columns)) {
    entry.columns = profile.columns
    entry.columnCount = Number.isFinite(Number(profile.columnCount)) ? Number(profile.columnCount) : profile.columns.length
    if (Array.isArray(profile.previewRows)) entry.previewRows = profile.previewRows.slice(0, 5)
  }
  if (profile?.timeRange) entry.timeRange = profile.timeRange
  if (profile?.levels) entry.levels = profile.levels
  if (profile?.shape) entry.shape = profile.shape
  if (Array.isArray(profile?.keys)) entry.keys = profile.keys
  if (profile?.length !== undefined) entry.length = profile.length
  if (Array.isArray(profile?.itemKeys)) entry.itemKeys = profile.itemKeys
  if (profile?.linesCapped) entry.linesCapped = true
  if (profile?.note) entry.note = String(profile.note)
  return entry
}

export function formatInt(value): string {
  const n = Math.floor(Number(value) || 0)
  const digits = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return n < 0 ? `-${digits}` : digits
}

export function formatBytes(value): string {
  const n = Math.max(0, Number(value) || 0)
  if (n < 1024) return `${Math.round(n)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = n / 1024
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index++
  }
  return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`
}

function formatBriefLine(entry, maxColumnsShown = DATA_MAP_DEFAULTS.maxColumnsShown): string {
  const head = `${entry.id} ${clipCell(entry.file, 56)} ${entry.kind}`
  if (entry.binary || entry.kind === 'binary') return `${head} ${formatBytes(entry.bytes)}（二进制，未解析）`
  const linePart = entry.linesCapped
    ? '行数超上限未计'
    : entry.lines !== null && entry.lines !== undefined
      ? `${formatInt(entry.lines)} 行`
      : formatBytes(entry.bytes)
  let out = `${head}  ${linePart}`
  if (Array.isArray(entry.columns) && entry.columns.length > 0) {
    const shown = entry.columns.slice(0, maxColumnsShown).map(col => col.name).join(',')
    const more = (entry.columnCount ?? entry.columns.length) > maxColumnsShown ? '…' : ''
    out += `  cols: ${shown}${more}`
  } else if (entry.shape === 'object' && Array.isArray(entry.keys) && entry.keys.length > 0) {
    out += `  keys: ${entry.keys.slice(0, 8).join(',')}`
  } else if (entry.shape === 'array' && Array.isArray(entry.itemKeys) && entry.itemKeys.length > 0) {
    out += `  item_keys: ${entry.itemKeys.slice(0, 8).join(',')}`
  }
  if (entry.timeRange) out += `  time: ${entry.timeRange.start}..${entry.timeRange.end}`
  if (entry.levels) out += `  ERROR×${formatInt(entry.levels.error)} WARN×${formatInt(entry.levels.warn)}`
  if (entry.note) out += `  (${clipCell(entry.note, 36)})`
  return out
}

function targetDisplayForFooter(map, entry): string {
  if (entry?.path) return String(entry.path)
  const file = String(entry?.file ?? 'data/orders.csv')
  const target = String(map?.target ?? '')
  if (target === '.' || !target || target.endsWith(file)) return file
  return `${target.replace(/\/+$/, '')}/${file}`
}

function fitLinesToBudget(lines: string[], maxTokens: number): string {
  const budget = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Math.floor(Number(maxTokens)) : 450
  let keep = lines.length
  const render = count => lines.slice(0, count).join('\n')
  while (keep > 1 && estimateTokens(render(keep)) > budget) keep--
  let text = render(keep)
  if (estimateTokens(text) > budget) return text.slice(0, Math.max(1, budget * 4))
  return text
}

export function renderDataMap(map: any, { maxTokens = 450, maxColumnsShown = DATA_MAP_DEFAULTS.maxColumnsShown }: any = {}): string {
  const budget = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Math.floor(Number(maxTokens)) : 450
  const entries = Array.isArray(map?.entries) ? map.entries : []
  const totals = map?.totals ?? {}
  const totalFiles = totals.files ?? entries.length
  const bytes = totals.bytes ?? entries.reduce((sum, item) => sum + (Number(item?.bytes) || 0), 0)
  const lines = totals.lines ?? entries.reduce((sum, item) => sum + (Number(item?.lines) || 0), 0)
  const linesPart = totals.linesCapped ? '部分行数超上限未计' : `${formatInt(lines)} 行`
  const filesScannedNote = map?.truncated ? `（filesScanned=${map.filesScanned ?? `${totalFiles}+`}）` : ''
  const header = `[数据地图 ${map?.id ?? 'dm-unknown'} | ${map?.target ?? '.'} · ${totalFiles} 文件${filesScannedNote} · ${formatBytes(bytes)} · ${linesPart}]`
  const firstQueryEntry = entries.find(item => !item.binary && ['csv', 'tsv', 'jsonl'].includes(item.kind)) ?? entries.find(item => !item.binary) ?? entries[0]
  const queryPath = firstQueryEntry ? targetDisplayForFooter(map, firstQueryEntry) : 'data/orders.csv'
  const detailId = firstQueryEntry?.id ?? 'd1'
  const footer = `[取数] 不要整文件 Read：用 TableQuery(file_path="${queryPath}", where=…, group_by=…, aggregate=…)；单文件详情 DataMap(file="${detailId}")`

  const build = keepCount => {
    const linesOut = [header, ...entries.slice(0, keepCount).map(entry => formatBriefLine(entry, maxColumnsShown))]
    const omitted = entries.length - keepCount
    if (omitted > 0) linesOut.push(`… 还有 ${omitted} 个文件（缩小 path/glob 范围，或用 DataMap(file="dN") 查单文件详情）`)
    linesOut.push(footer)
    return linesOut.join('\n')
  }

  if (estimateTokens(build(entries.length)) <= budget) return build(entries.length)

  // 先按最大可容纳条目数二分，再线性修正边界（条目长度不一、省略行位数变化）。
  let lo = 0
  let hi = Math.max(0, entries.length - 1)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (estimateTokens(build(mid)) <= budget) lo = mid
    else hi = mid - 1
  }
  while (lo > 0 && estimateTokens(build(lo)) > budget) lo--
  while (lo < entries.length && estimateTokens(build(lo + 1)) <= budget) lo++

  const text = build(lo)
  if (estimateTokens(text) <= budget) return text

  // 极小预算保底：保住地图 id 与“还有 N 个文件”截断事实，必要时截提示语/字符。
  const minimal = [header, `… 还有 ${Math.max(1, entries.length)} 个文件（预算不足未展开）`].join('\n')
  if (estimateTokens(minimal) <= budget) return minimal
  const headerOnly = header.slice(0, Math.max(1, budget * 4))
  return estimateTokens(headerOnly) <= budget ? headerOnly : headerOnly.slice(0, Math.max(1, budget * 3))
}

export function renderFileDetail(entry: any, { maxTokens = 450 }: any = {}): string {
  const budget = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Math.floor(Number(maxTokens)) : 450
  const d = DATA_MAP_DEFAULTS
  const head = `${entry?.id ?? 'd?'} ${entry?.file ?? ''}（${entry?.kind ?? 'unknown'}，${formatBytes(entry?.bytes)}，${
    entry?.linesCapped ? '行数超上限未计' : entry?.lines !== null && entry?.lines !== undefined ? `${formatInt(entry.lines)} 行` : '行数未知'
  }）`
  if (entry?.binary || entry?.kind === 'binary') {
    return fitLinesToBudget([head, '二进制文件，不做文本/schema 解析；请按二进制格式处理。'], budget)
  }
  const lines = [head]
  const columns = Array.isArray(entry?.columns) ? entry.columns : []
  if (columns.length > 0) {
    lines.push(`列定义（共 ${entry.columnCount ?? columns.length} 列，列名: 类型/可空/样例）：`)
    for (const col of columns.slice(0, d.maxColumnsShown)) {
      const samples = (Array.isArray(col.samples) ? col.samples : []).slice(0, d.maxFieldSamples).map(s => clipCell(s, d.maxCellChars)).join(' | ')
      lines.push(`- ${col.name}: ${col.type}，${col.nullable ? '可空' : '非空'}，样例: ${samples || '无'}`)
    }
    if (columns.length > d.maxColumnsShown || (entry.columnCount ?? columns.length) > d.maxColumnsShown) {
      lines.push(`… 其余 ${(entry.columnCount ?? columns.length) - d.maxColumnsShown} 列省略；需要精确列名可用 TableQuery(columns=[…]) 试查`)
    }
  }
  if (entry.shape) {
    const shapeKeys = entry.keys ?? entry.itemKeys
    lines.push(`JSON 结构: ${entry.shape}${entry.length !== undefined ? `（长度 ${entry.length}）` : ''}${Array.isArray(shapeKeys) ? `，键: ${shapeKeys.join(',')}` : ''}`)
  }
  if (entry.timeRange) lines.push(`时间范围: ${entry.timeRange.start} ~ ${entry.timeRange.end}`)
  if (entry.levels) lines.push(`日志级别计数（抽样行）: ERROR×${entry.levels.error} WARN×${entry.levels.warn} INFO×${entry.levels.info}`)
  if (entry.note) lines.push(`备注: ${entry.note}`)
  if (Array.isArray(entry.previewRows) && entry.previewRows.length > 0) {
    lines.push('样例行（前 5 行）：')
    for (const row of entry.previewRows.slice(0, 5)) {
      lines.push(`- ${(Array.isArray(row) ? row : [row]).map(cell => clipCell(cell, d.maxCellChars)).join(' | ').slice(0, 240)}`)
    }
  }
  return fitLinesToBudget(lines, budget)
}
