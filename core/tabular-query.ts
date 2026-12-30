// F005 第 2 层：TableQuery 纯函数内核（平台无关、确定性、不碰 IO）。
// 解析行由 data-map 共用；流式扫描在 src/tabular-query.ts，通过增量聚合器边读边算，不把整表读进内存。

import { parseDelimitedLine } from './data-map.ts'
import { EMPTY_RESULT_HINT } from './retrieval-gateway.ts'

export { parseDelimitedLine }

export const QUERY_DEFAULTS = Object.freeze({
  limit: 20,
  maxLimit: 200,
  maxGroups: 200,
  maxCellChars: 60,
})
export const QUERY_OPS = Object.freeze(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'starts', 'ends', 'in', 'regex'])
export const QUERY_METRICS = Object.freeze(['count', 'sum', 'avg', 'min', 'max', 'count_distinct'])

const CELL_NUMBER_RE = /^-?\d+(\.\d+)?$/

export function coerceCell(raw): string | number {
  const text = String(raw ?? '')
  if (text === '') return ''
  return CELL_NUMBER_RE.test(text) ? Number(text) : text
}

function numericValue(value): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : null
}

export function normalizeWhere(where): { field: string; op: string; value: any }[] {
  if (where === undefined || where === null) return []
  if (!Array.isArray(where)) {
    throw new Error('where 必须是数组（形如 [{ field: "status", op: "eq", value: "paid" }]）：请改成数组形式后重试。')
  }
  return where.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`where[${index}] 不是对象：请写成 { field, op, value }。`)
    }
    const field = typeof item.field === 'string' ? item.field.trim() : ''
    if (!field) {
      throw new Error(`where[${index}] 缺少 field（要过滤的列名）：请补上 field 字段。`)
    }
    const op = item.op === undefined || item.op === null || item.op === ''
      ? (Array.isArray(item.value) ? 'in' : 'eq')
      : String(item.op)
    if (!QUERY_OPS.includes(op)) {
      throw new Error(`where[${index}].op="${item.op}" 不是支持的操作符（可用：eq/ne/gt/gte/lt/lte/contains/starts/ends/in/regex）`)
    }
    let value = item.value
    if (op === 'in' && !Array.isArray(value)) value = [value]
    if (op === 'regex') {
      try {
        new RegExp(String(value ?? ''), 'i')
      } catch (error) {
        throw new Error(`where[${index}] 的 regex 正则无效（${String(value ?? '')}）：${error.message}。请修正正则表达式后重试。`)
      }
    }
    return { field, op, value }
  })
}

function compareEq(cell, target): boolean {
  const leftNum = numericValue(cell)
  const rightNum = numericValue(target)
  if (leftNum !== null && rightNum !== null) return leftNum === rightNum
  return String(cell ?? '') === String(target ?? '')
}

export function compileWhere(where): (row: Record<string, any>) => boolean {
  const compiled = normalizeWhere(where).map(cond => {
    if (cond.op !== 'regex') return { cond, regexFn: null }
    const regex = new RegExp(String(cond.value ?? ''), 'i')
    return { cond, regexFn: (row: Record<string, any>) => regex.test(String(row[cond.field] ?? '')) }
  })
  return (row: Record<string, any>) => {
    for (const { cond, regexFn } of compiled) {
      const cell = row[cond.field]
      const value = cond.value
      if (regexFn) {
        if (!regexFn(row)) return false
        continue
      }
      switch (cond.op) {
        case 'eq':
          if (!compareEq(cell, value)) return false
          break
        case 'ne':
          if (compareEq(cell, value)) return false
          break
        case 'gt':
        case 'gte':
        case 'lt':
        case 'lte': {
          const left = numericValue(cell)
          const right = numericValue(value)
          if (left === null || right === null) return false
          if (cond.op === 'gt' && !(left > right)) return false
          if (cond.op === 'gte' && !(left >= right)) return false
          if (cond.op === 'lt' && !(left < right)) return false
          if (cond.op === 'lte' && !(left <= right)) return false
          break
        }
        case 'contains':
          if (!String(cell ?? '').includes(String(value ?? ''))) return false
          break
        case 'starts':
          if (!String(cell ?? '').startsWith(String(value ?? ''))) return false
          break
        case 'ends':
          if (!String(cell ?? '').endsWith(String(value ?? ''))) return false
          break
        case 'in':
          if (!Array.isArray(value) || !value.some(item => compareEq(cell, item))) return false
          break
        default:
          return false
      }
    }
    return true
  }
}

export function matchesWhere(row: Record<string, any>, where): boolean {
  return compileWhere(where)(row)
}

function compareValues(a, b): number {
  const left = numericValue(a)
  const right = numericValue(b)
  if (left !== null && right !== null && left !== right) return left < right ? -1 : 1
  const sa = a === null || a === undefined ? '' : String(a)
  const sb = b === null || b === undefined ? '' : String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

function sortRowsStable(rows: Record<string, any>[], sort): Record<string, any>[] {
  if (!sort || (typeof sort === 'object' && !String(sort.field ?? '').trim())) return rows
  const field = typeof sort === 'string' ? sort : String(sort.field).trim()
  const desc = typeof sort === 'object' && String(sort.order ?? '').toLowerCase() === 'desc'
  const decorated = rows.map((row, index) => ({ row, index }))
  decorated.sort((a, b) => {
    const cmp = compareValues(a.row[field], b.row[field])
    if (cmp !== 0) return desc ? -cmp : cmp
    return a.index - b.index
  })
  return decorated.map(item => item.row)
}

function normalizeGroupBy(groupBy): string[] {
  if (groupBy === undefined || groupBy === null || groupBy === '') return []
  const list = Array.isArray(groupBy) ? groupBy : [groupBy]
  return list.map(item => {
    const name = String(item ?? '').trim()
    if (!name) throw new Error('group_by 里不能有空字段名：请给出非空列名或省略 group_by。')
    return name
  })
}

function metricLabel(metric): string {
  return String(metric.as ?? '').trim() || `${metric.op}_${metric.field ?? 'rows'}`
}

function validateMetrics(metrics) {
  if (metrics === undefined || metrics === null) return []
  if (!Array.isArray(metrics)) throw new Error('aggregate 必须是数组：[{ op, field?, as? }]。')
  return metrics.map((metric, index) => {
    const op = String(metric?.op ?? '')
    if (!QUERY_METRICS.includes(op)) {
      throw new Error(`aggregate[${index}].op="${metric?.op}" 不是支持的统计指标（可用：count/sum/avg/min/max/count_distinct）。`)
    }
    const field = metric?.field !== undefined && metric?.field !== null && String(metric.field).trim() !== ''
      ? String(metric.field).trim()
      : null
    if (op !== 'count' && !field) {
      throw new Error(`aggregate[${index}] 的 ${op} 需要 field 指定列名（只有 count 可以不填 field 计行数）。`)
    }
    return { op, field, as: metricLabel(metric) }
  })
}

function createMetricAcc(metric) {
  if (metric.op === 'count') return { kind: 'count', value: 0 }
  if (metric.op === 'count_distinct') return { kind: 'distinct', seen: new Set<string>() }
  return { kind: 'num', count: 0, sum: 0, min: Infinity, max: -Infinity }
}

function addMetricValue(acc, row, metric) {
  const cell = metric.field === null ? undefined : row[metric.field]
  if (acc.kind === 'count') {
    if (metric.field === null || (cell !== undefined && cell !== null && String(cell).trim() !== '')) acc.value++
    return
  }
  if (acc.kind === 'distinct') {
    if (cell !== undefined && cell !== null && String(cell) !== '') acc.seen.add(String(cell))
    return
  }
  const num = numericValue(cell)
  if (num === null) return
  acc.count++
  acc.sum += num
  if (num < acc.min) acc.min = num
  if (num > acc.max) acc.max = num
}

function finishMetricAcc(acc, metric) {
  if (acc.kind === 'count') return acc.value
  if (acc.kind === 'distinct') return acc.seen.size
  if (acc.count === 0) return null
  if (metric.op === 'sum') return Math.round(acc.sum * 1e10) / 1e10
  if (metric.op === 'avg') return Math.round((acc.sum / acc.count) * 1e10) / 1e10
  return metric.op === 'min' ? acc.min : acc.max
}

// 增量分组聚合器：组桶数量硬封顶 maxGroups（超出的新组计入 totalGroups 并标记 truncated，不再占内存），
// 纯函数 aggregateRows 与 Node 流式扫描共用这一份逻辑。
export function createGroupAggregator({ groupBy, metrics, maxGroups = QUERY_DEFAULTS.maxGroups }: any = {}) {
  const gb = normalizeGroupBy(groupBy)
  const ms = validateMetrics(metrics)
  const groupCap = Math.max(1, Math.floor(Number(maxGroups) || QUERY_DEFAULTS.maxGroups))
  const buckets = new Map<string, any>()
  let matched = 0
  let totalGroups = 0

  return {
    groupBy: gb,
    metrics: ms,
    outputColumns: [...gb, ...ms.map(metric => metric.as)],
    add(row: Record<string, any>) {
      matched++
      const keyObj = gb.map(field => (row[field] === undefined || row[field] === null ? '' : row[field]))
      const groupKey = JSON.stringify(keyObj)
      let bucket = buckets.get(groupKey)
      if (!bucket) {
        totalGroups++
        if (buckets.size >= groupCap) return
        bucket = { sortKey: groupKey, keyObj, accs: ms.map(createMetricAcc) }
        buckets.set(groupKey, bucket)
      }
      ms.forEach((metric, index) => addMetricValue(bucket.accs[index], row, metric))
    },
    finish({ columns, sort, limit, offset }: any = {}) {
      const sortedBuckets = [...buckets.values()].sort((a, b) => {
        for (let i = 0; i < a.keyObj.length; i++) {
          const cmp = compareValues(a.keyObj[i], b.keyObj[i])
          if (cmp !== 0) return cmp
        }
        return a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0
      })
      let outRows = sortedBuckets.map(bucket => {
        const row: Record<string, any> = {}
        gb.forEach((field, i) => { row[field] = bucket.keyObj[i] })
        ms.forEach((metric, i) => { row[metric.as] = finishMetricAcc(bucket.accs[i], metric) })
        return row
      })
      if (sort && String(sort.field ?? '').trim()) outRows = sortRowsStable(outRows, sort)
      const start = Math.max(0, Math.floor(Number(offset) || 0))
      const paged = limit === undefined || limit === null
        ? outRows.slice(start)
        : outRows.slice(start, start + Math.max(0, Math.floor(Number(limit) || 0)))
      const projectedColumns = Array.isArray(columns) && columns.length > 0 ? columns.map(String) : [...gb, ...ms.map(metric => metric.as)]
      const projected = columns && columns.length > 0
        ? paged.map(row => Object.fromEntries(projectedColumns.map(col => [col, row[col]])))
        : paged
      const truncated = totalGroups > buckets.size || start + projected.length < outRows.length
      return {
        columns: projectedColumns,
        rows: projected,
        matched,
        availableTotal: outRows.length,
        returned: projected.length,
        groups: totalGroups,
        groupsReturned: outRows.length,
        truncated,
        offset: start,
      }
    },
  }
}

export function aggregateRows(rows: Record<string, any>[], { groupBy, metrics, columns, sort, limit, offset, maxGroups }: any = {}) {
  const list = Array.isArray(rows) ? rows : []
  const gb = normalizeGroupBy(groupBy)
  const ms = validateMetrics(metrics)
  if (gb.length === 0 && ms.length === 0) {
    const sorted = sortRowsStable(list, sort)
    const start = Math.max(0, Math.floor(Number(offset) || 0))
    const paged = limit === undefined || limit === null
      ? sorted.slice(start)
      : sorted.slice(start, start + Math.max(0, Math.floor(Number(limit) || 0)))
    const cols = Array.isArray(columns) && columns.length > 0 ? columns.map(String) : Object.keys(list[0] ?? {})
    const projected = cols.length
      ? paged.map(row => Object.fromEntries(cols.map(col => [col, row[col]])))
      : paged
    return {
      columns: cols,
      rows: projected,
      matched: list.length,
      availableTotal: sorted.length,
      returned: projected.length,
      groups: 0,
      truncated: start + projected.length < sorted.length,
      offset: start,
    }
  }
  const aggregator = createGroupAggregator({ groupBy: gb, metrics: ms, maxGroups })
  for (const row of list) aggregator.add(row)
  return aggregator.finish({ columns, sort, limit, offset })
}

function clipTableCell(value, maxCellChars): string {
  const raw = value === null || value === undefined
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value)
  const clean = raw.replace(/[\r\n]+/g, ' ').trim()
  const limit = Math.max(1, Math.floor(Number(maxCellChars) || QUERY_DEFAULTS.maxCellChars))
  const clipped = clean.length > limit ? `${clean.slice(0, Math.max(1, limit - 1))}…` : clean
  return clipped.replace(/\|/g, '\\|')
}

export function renderQueryTable(result: any, { maxChars = 12000, maxCellChars = QUERY_DEFAULTS.maxCellChars }: any = {}): string {
  const budget = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.floor(Number(maxChars)) : 12000
  const cols = Array.isArray(result?.columns) ? result.columns.map(String) : []
  const rows = Array.isArray(result?.rows) ? result.rows : []
  const matched = Number(result?.matched) || 0
  const offset = Math.max(0, Math.floor(Number(result?.offset) || 0))
  const extraNotes: string[] = []
  if (Array.isArray(result?.notes)) extraNotes.push(...result.notes.filter(Boolean).map(String))
  if (Number(result?.badRows) > 0) {
    const lines = Array.isArray(result?.badLineNumbers) ? result.badLineNumbers.slice(0, 3).join(', ') : ''
    extraNotes.push(`JSONL 解析失败跳过 badRows=${result.badRows}${lines ? `（前 3 个坏行在第 ${lines} 行）` : ''}`)
  }
  if (result?.groups > result?.groupsReturned) {
    extraNotes.push(`分组共 ${result.groups} 组，仅保留前 ${result.groupsReturned} 组`)
  }

  const headerLine = cols.length ? `| ${cols.map(col => clipTableCell(col, maxCellChars)).join(' | ')} |` : '(无列)'
  const sepLine = cols.length ? `| ${cols.map(() => '---').join(' | ')} |` : ''
  const rowLines = rows.map(row => `| ${cols.map(col => clipTableCell(row?.[col], maxCellChars)).join(' | ')} |`)

  const build = keep => {
    const available = Number.isFinite(Number(result?.availableTotal)) ? Number(result.availableTotal) : matched
    const remaining = Math.max(0, available - offset - keep)
    const foot = [
      `[table-query] matched=${matched} returned=${keep}`,
      remaining > 0 ? `… 还有 ${remaining} 条` : '',
      result?.complete === false
        ? `[scan stopped at ${Number(result.stoppedAtBytes) || 0} bytes of ${Number(result.totalBytes) || 0}; complete=false]`
        : '',
      ...extraNotes,
    ].filter(Boolean).join('  ')
    const head = sepLine ? [headerLine, sepLine] : [headerLine]
    return [...head, ...rowLines.slice(0, keep), '', foot].join('\n')
  }

  const full = build(rows.length)
  if (full.length <= budget) return full
  let lo = 0
  let hi = Math.max(0, rows.length - 1)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (build(mid).length <= budget) lo = mid
    else hi = mid - 1
  }
  while (lo > 0 && build(lo).length > budget) lo--
  const text = build(lo)
  return text.length <= budget ? text : text.slice(0, budget)
}

export function emptyQueryHint(): string {
  return EMPTY_RESULT_HINT
}
