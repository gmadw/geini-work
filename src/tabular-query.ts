// F005 第 2 层：TableQuery 的 Node 流式适配与工具定义。
// createReadStream + readline 按行扫描：不整文件入内存；普通查询只留分页窗口或排序缓冲（有上限并如实标注），
// 分组聚合走 core 增量聚合器（组桶封顶 maxGroups）。

import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'

import { cleanHeaderNames } from '../core/data-map.ts'
import {
  QUERY_DEFAULTS,
  QUERY_METRICS,
  QUERY_OPS,
  aggregateRows,
  coerceCell,
  compileWhere,
  createGroupAggregator,
  emptyQueryHint,
  parseDelimitedLine,
  renderQueryTable,
} from '../core/tabular-query.ts'
import { resolveWorkingMemory, WORKING_MEMORY_TIERS } from '../core/working-memory.ts'
import { resolveWorkspaceDataReadPath } from './data-survey.ts'

function formatForFile(filePath) {
  const ext = path.extname(String(filePath ?? '')).toLowerCase()
  if (ext === '.csv') return { kind: 'csv', delimiter: ',' }
  if (ext === '.tsv' || ext === '.tab') return { kind: 'tsv', delimiter: '\t' }
  if (ext === '.jsonl' || ext === '.ndjson') return { kind: 'jsonl', delimiter: '' }
  throw new Error(
    `TableQuery 只支持 .csv / .tsv / .jsonl（收到 ${ext || '(无扩展名)'}）：用 DataMap 看结构，用 Grep/Read 看文本，或先转成 CSV。`,
  )
}

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
}

export async function runTableQuery({
  cwd = '.',
  file = null,
  file_path = null,
  where = null,
  groupBy = undefined,
  group_by = undefined,
  metrics = undefined,
  aggregate = undefined,
  sort = null,
  limit = undefined,
  offset = undefined,
  columns = null,
  maxRows = 50_000,
  maxGroups = QUERY_DEFAULTS.maxGroups,
  maxChars = 12000,
  scanBytes = 64 * 1024 * 1024,
  queryRowLimit = WORKING_MEMORY_TIERS.standard.queryRowLimit,
  subDirs = [],
  readRoots = null,
  logLedger = null,
}: any = {}) {
  const targetInput = file ?? file_path
  if (!targetInput || !String(targetInput).trim()) {
    throw new Error('TableQuery 需要 file_path 指定 .csv / .tsv / .jsonl 文件路径：请补上 file_path 后重试。')
  }
  const format = formatForFile(targetInput)
  // where / aggregate 在打开文件前先校验（非法 op、缺 field、坏正则立即报错，不白扫半张表）。
  const predicate = compileWhere(where)
  const effGroupBy = groupBy !== undefined ? groupBy : group_by
  const effMetrics = metrics !== undefined ? metrics : aggregate
  const isAggregate = (effGroupBy !== undefined && effGroupBy !== null && effGroupBy !== '')
    || (Array.isArray(effMetrics) && effMetrics.length > 0)
  const aggregator = isAggregate
    ? createGroupAggregator({ groupBy: effGroupBy, metrics: effMetrics, maxGroups })
    : null

  const { full, cwdAbs } = await resolveWorkspaceDataReadPath(cwd, subDirs, readRoots, String(targetInput), 'TableQuery')
  let fileInfo
  try {
    fileInfo = await stat(full)
  } catch {
    throw new Error(`TableQuery 找不到文件 "${targetInput}"（解析为 ${full}）：先用 DataMap 核对文件路径。`)
  }
  if (!fileInfo.isFile()) {
    throw new Error(`TableQuery 目标不是普通文件（${full}）：请传入具体的 .csv / .tsv / .jsonl 文件路径。`)
  }
  const totalBytes = fileInfo.size
  const byteBudget = Number.isFinite(Number(scanBytes)) && Number(scanBytes) > 0 ? Number(scanBytes) : 64 * 1024 * 1024
  const effOffset = positiveInt(offset, 0)
  const baseRowLimit = Number(queryRowLimit) > 0 ? Math.floor(Number(queryRowLimit)) : QUERY_DEFAULTS.limit
  const effLimit = Math.min(
    limit !== undefined && limit !== null && limit !== '' ? positiveInt(limit, baseRowLimit) : baseRowLimit,
    QUERY_DEFAULTS.maxLimit,
  )
  const hasSort = Boolean(sort && (typeof sort === 'string' ? sort.trim() : String(sort.field ?? '').trim()))
  const bufferCap = Math.max(1, Math.min(500_000, positiveInt(maxRows, 50_000)))
  const windowCap = Math.max(effOffset + effLimit, 1)

  const stream = createReadStream(full, { encoding: 'utf8', highWaterMark: 64 * 1024 })
  const rl = createInterface({ input: stream, crlfDelay: Infinity })

  let headers: string[] = []
  let headerRead = false
  let lineNumber = 0
  let scannedBytes = 0
  let scannedRows = 0
  let matched = 0
  let complete = true
  let stoppedAtBytes = null
  let badRows = 0
  const badLineNumbers: number[] = []
  const plainRows: Record<string, any>[] = []
  const seenKeys = new Set<string>()
  let sortCapped = false

  try {
    for await (const rawLine of rl) {
      const line = String(rawLine)
      const lineBytes = Buffer.byteLength(line, 'utf8') + 1
      lineNumber++
      if (scannedBytes >= byteBudget) {
        complete = false
        stoppedAtBytes = Math.min(totalBytes, Math.max(1, scannedBytes))
        rl.close()
        break
      }
      scannedBytes += lineBytes

      if (format.kind !== 'jsonl' && !headerRead) {
        headerRead = true
        headers = cleanHeaderNames(parseDelimitedLine(line, format.delimiter))
        continue
      }

      let row: Record<string, any>
      if (format.kind === 'jsonl') {
        if (line.trim() === '') continue
        scannedRows++
        try {
          const parsed = JSON.parse(line)
          row = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed }
        } catch {
          // 单行坏 JSON 不中断整表扫描：全部坏行计入 badRows，前 3 个行号写进脚注供核对。
          badRows++
          if (badLineNumbers.length < 3) badLineNumbers.push(lineNumber)
          continue
        }
      } else {
        scannedRows++
        const cells = parseDelimitedLine(line, format.delimiter)
        row = {}
        for (let i = 0; i < headers.length; i++) row[headers[i]] = coerceCell(cells[i] ?? '')
      }

      if (format.kind === 'jsonl' && seenKeys.size < 64) {
        for (const key of Object.keys(row)) {
          seenKeys.add(key)
          if (seenKeys.size >= 64) break
        }
      }

      if (!predicate(row)) continue
      const matchIndex = matched
      matched++
      if (aggregator) {
        aggregator.add(row)
      } else if (hasSort) {
        if (plainRows.length < bufferCap) plainRows.push(row)
        else sortCapped = true
      } else if (matchIndex >= effOffset && plainRows.length < windowCap) {
        plainRows.push(row)
      }
    }
  } catch (error) {
    if (complete !== false) throw error
  } finally {
    stream.destroy()
  }

  if (complete) stoppedAtBytes = null
  const notes: string[] = []
  if (sortCapped) notes.push(`排序仅基于前 ${bufferCap} 条命中行（共命中 ${matched} 条），全量排序请先用 where 缩小范围`)
  if (!isAggregate && effLimit === 0 && matched > 0) notes.push('limit=0 未返回数据行')

  let result
  if (aggregator) {
    result = aggregator.finish({ columns, sort, limit: effLimit, offset: effOffset })
  } else if (hasSort) {
    const page = aggregateRows(plainRows, { columns, sort, limit: effLimit, offset: effOffset })
    result = {
      ...page,
      matched,
      availableTotal: matched,
      truncated: sortCapped || page.truncated || effOffset + page.returned < matched || complete === false,
    }
  } else {
    const fallbackCols = headers.length ? headers : [...seenKeys]
    const chosenCols = Array.isArray(columns) && columns.length ? columns : fallbackCols
    const projected = aggregateRows(plainRows, { columns: chosenCols, limit: plainRows.length })
    result = {
      columns: projected.columns.length ? projected.columns : chosenCols,
      rows: projected.rows,
      matched,
      availableTotal: matched,
      returned: projected.rows.length,
      groups: 0,
      truncated: effOffset + projected.rows.length < matched || complete === false,
      offset: effOffset,
    }
  }
  result.complete = complete
  result.stoppedAtBytes = stoppedAtBytes
  result.totalBytes = totalBytes
  result.scannedRows = scannedRows
  result.badRows = badRows
  result.badLineNumbers = badLineNumbers
  if (notes.length) result.notes = notes

  let text = renderQueryTable(result, { maxChars })
  if (matched === 0) text += `\n${emptyQueryHint()}`

  if (typeof logLedger === 'function') {
    await logLedger('table_query', {
      file: full,
      matched: result.matched,
      returned: result.returned,
      scannedRows,
      complete,
      stoppedAtBytes,
    })
  }

  return { ...result, text, file: full, cwd: cwdAbs }
}

export function createTableQueryTool() {
  return {
    name: 'TableQuery',
    readOnly: true,
    description:
      '确定性查询/聚合 CSV/TSV/JSONL（流式，不把数据读进上下文）：where 过滤、group_by 分组、aggregate 统计（count/sum/avg/min/max/count_distinct）、sort、limit/offset、columns。只返回命中行或统计表。' +
      '大 JSON 用 JsonQuery 按路径取，SQLite 用 DbQuery / DbSchema。',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '要查询的 .csv / .tsv / .tab / .jsonl / .ndjson 文件路径' },
        where: {
          type: 'array',
          description: '过滤条件数组（多项之间为 AND）；value 为数组时 op 可省略自动按 in 处理',
          items: {
            type: 'object',
            properties: {
              field: { type: 'string', description: '列名' },
              op: { type: 'string', enum: [...QUERY_OPS], description: '比较操作符（默认 eq；value 是数组时默认 in）' },
              value: { description: '比较值（字符串、数字、布尔或数组）' },
            },
            required: ['field'],
          },
        },
        group_by: {
          description: '分组列名或列名数组（如 "city" 或 ["city", "status"]）',
        },
        aggregate: {
          type: 'array',
          description: '聚合统计项数组；count 不填 field 时统计行数',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: [...QUERY_METRICS], description: '统计指标' },
              field: { type: 'string', description: '参与统计的列名（count 计行数时可省略）' },
              as: { type: 'string', description: '输出列别名（默认 <op>_<field>）' },
            },
            required: ['op'],
          },
        },
        sort: {
          type: 'object',
          properties: {
            field: { type: 'string', description: '排序列名' },
            order: { type: 'string', enum: ['asc', 'desc'], description: '排序方向（默认 asc）' },
          },
          required: ['field'],
        },
        limit: { type: 'number', description: `最多返回行数（默认按工作记忆档位，最大 ${QUERY_DEFAULTS.maxLimit}）` },
        offset: { type: 'number', description: '跳过的行数（从 0 开始，用于翻页）' },
        columns: { type: 'array', items: { type: 'string' }, description: '只返回这些列（可选）' },
      },
      required: ['file_path'],
    },
    async run(input: any = {}, ctx: any = {}) {
      const knobs = ctx?.workingMemoryKnobs ?? resolveWorkingMemory(ctx?.config).knobs ?? WORKING_MEMORY_TIERS.standard
      const result = await runTableQuery({
        cwd: ctx?.cwd ?? '.',
        file: input?.file_path,
        where: input?.where,
        groupBy: input?.group_by,
        metrics: input?.aggregate,
        sort: input?.sort,
        limit: input?.limit,
        offset: input?.offset,
        columns: input?.columns,
        queryRowLimit: knobs.queryRowLimit,
        subDirs: ctx?.subDirs ?? [],
        readRoots: ctx?.readRoots ?? ctx?.workspaceBoundary?.readRoots ?? null,
        logLedger: ctx?.logLedger ?? null,
      })
      return result.text
    },
  }
}
