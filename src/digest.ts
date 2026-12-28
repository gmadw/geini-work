// 大文件消化：切块 → 并行只读子代理 → 结构化 reduce。
// 主上下文一个字节都不读原文：子代理各自用 Read(offset, limit) 取自己的行范围，
// 父代理只拿结论、证据行号与冲突标记。

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  CHUNK_DEFAULTS,
  chunkManifest,
  manifestBrief,
  manifestJson,
  planChunks,
  selectChunks,
} from '../core/chunks.ts'
import { parseChunkReport, reduceReports, renderDigest } from '../core/digest-reduce.ts'

export const DIGEST_LIMITS = { maxChunks: 32, parallel: 4 }

export async function planFileChunks(
  file,
  { chunkTokens = CHUNK_DEFAULTS.chunkTokens, maxLines = CHUNK_DEFAULTS.maxLines } = {},
) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    throw new Error(`读不到 ${file}：${error.message}`)
  }
  if (raw.includes('\u0000')) throw new Error(`${file} 看起来是二进制文件：digest 只处理文本`)
  const lines = raw.split(/\r?\n/)
  // 末尾换行会多出一个空行，别让它单独成块。
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  return {
    chunks: planChunks(lines, { chunkTokens, maxLines }),
    totalLines: lines.length,
    totalChars: raw.length,
    lines,
  }
}

// 与 core/verify.ts 同口径：容忍模型数行号差一两行，但必须在所负责块附近找到 quote 原文，防止编造引用。
function verifyReportEvidence(reports: any[], selectedChunks: any[], lines: string[]) {
  const byId = new Map(selectedChunks.map(chunk => [chunk.id, chunk]))
  const collapse = value => String(value ?? '').replace(/\s+/g, ' ').trim()
  let dropped = 0
  for (const report of reports) {
    for (const finding of report?.findings || []) {
      const evidence = Array.isArray(finding.evidence) ? finding.evidence : []
      const kept = evidence.filter(item => {
        const line = Number(item?.line)
        if (!Number.isInteger(line) || line < 1 || line > lines.length) {
          dropped += 1
          return false
        }
        const chunk = byId.get(item.chunkId)
        if (chunk && (line < chunk.startLine || line > chunk.endLine)) {
          dropped += 1
          return false
        }
        const quote = collapse(item.quote)
        const windowText = collapse(lines.slice(Math.max(0, line - 3), Math.min(lines.length, line + 2)).join('\n'))
        const ok = quote.length > 0 && windowText.includes(quote)
        if (!ok) dropped += 1
        return ok
      })
      finding.evidence = kept
    }
  }
  return dropped
}

function chunkPrompt({ file, chunk, total, question }) {
  const span = chunk.endLine - chunk.startLine + 1
  return [
    '你在处理一个超大文件的一个分块，只有只读工具可用。',
    `文件：${file}`,
    `你的范围：第 ${chunk.startLine}–${chunk.endLine} 行（分块 ${chunk.id}，全文共 ${total} 块）。`,
    `用 Read 读这个范围：Read(file_path="${file}", offset=${chunk.startLine}, limit=${span})。不要读范围之外的内容。`,
    question
      ? `要回答的问题：${question}`
      : '没有指定问题：汇总这一块里值得跨块汇总的事实（结构、关键结论、数值、约束、异常）。',
    '只依据你这一块的内容下结论。需要别的分块才能判断的，写进 needs，不要猜。',
    'confidence 如实给：没有直接证据就写低值，不要一律写 1。',
    '最后只输出一个 JSON 对象，不要别的文字：',
    '{"findings":[{"claim":"一句话结论","confidence":0.0,"evidence":[{"line":1,"quote":"原文片段"}],"needs":["c12"]}],"notes":""}',
    'evidence 的 line 必须是真实行号；没有证据就把 evidence 留空数组。',
  ].join('\n')
}

async function mapChunks(chunks, { spawn, parallel, file, question, total }) {
  const results = new Array(chunks.length)
  let cursor = 0
  const worker = async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= chunks.length) return
      const chunk = chunks[index]
      try {
        const text = await spawn({
          description: `digest ${chunk.id}`,
          prompt: chunkPrompt({ file, chunk, total, question }),
          readOnlyOnly: true,
        })
        results[index] = { id: chunk.id, text: String(text ?? ''), error: '' }
      } catch (error) {
        // 一块失败不能拖垮其余块：失败原因进 coverage，reduce 会如实列出来。
        results[index] = { id: chunk.id, text: '', error: error?.message ?? String(error) }
      }
    }
  }
  const lanes = Math.max(1, Math.min(parallel, chunks.length))
  await Promise.all(Array.from({ length: lanes }, worker))
  return results
}

function refuseText({ file, planned, selected, maxChunks, manifest }) {
  return [
    `[digest] ${file} 切出 ${planned} 块，选中 ${selected} 块，超过上限 ${maxChunks}：没有启动任何子代理。`,
    '先缩小范围再试：only（分块 id，如 ["c3","c7"]）或 ranges（如 [{ "start": 1, "end": 400 }]）。',
    '外部检索可以直接吃这份清单：',
    manifestBrief(manifest),
  ].join('\n')
}

export async function runDigest({
  file,
  question = '',
  chunkTokens = CHUNK_DEFAULTS.chunkTokens,
  maxLines = CHUNK_DEFAULTS.maxLines,
  parallel = DIGEST_LIMITS.parallel,
  maxChunks = DIGEST_LIMITS.maxChunks,
  only = null,
  ranges = null,
  manifestOnly = false,
  spawn = null,
  logLedger = null,
}) {
  const plan = await planFileChunks(file, { chunkTokens, maxLines })
  const manifest = chunkManifest({
    file,
    chunks: plan.chunks,
    chunkTokens,
    maxLines,
    totalLines: plan.totalLines,
    totalChars: plan.totalChars,
  })
  if (manifestOnly) {
    return { status: 'ok', manifestOnly: true, manifest, selected: [], text: manifestJson(manifest) }
  }

  const { selected, missing } = selectChunks(plan.chunks, { only, ranges })
  if (missing.length > 0) {
    throw new Error(`only 里的分块不存在：${missing.join(', ')}（全文共 ${plan.chunks.length} 块，id 是 c1..c${plan.chunks.length}）`)
  }
  if (selected.length === 0) {
    throw new Error('没有选中任何分块：给 only（分块 id）或 ranges（行号范围），或都不给以覆盖全文')
  }
  if (selected.length > maxChunks) {
    return {
      status: 'refused',
      manifest,
      selected,
      text: refuseText({ file, planned: plan.chunks.length, selected: selected.length, maxChunks, manifest }),
    }
  }
  if (typeof spawn !== 'function') throw new Error('Digest 需要可用的子代理（spawn 缺失）')

  await logLedger?.('digest_start', {
    file,
    planned: plan.chunks.length,
    mapped: selected.length,
    chunkTokens,
    question: question ? question.slice(0, 200) : '',
  })
  const mapped = await mapChunks(selected, { spawn, parallel, file, question, total: plan.chunks.length })
  const reports = mapped.map(item =>
    item.error
      ? { id: item.id, ok: false, error: item.error, findings: [], notes: '' }
      : { id: item.id, ...parseChunkReport(item.text) },
  )
  const unverifiedEvidence = verifyReportEvidence(reports, selected, plan.lines)
  const result = reduceReports(reports, { chunks: selected })
  const baseText = renderDigest(result, { file, question })
  const evidenceNote = unverifiedEvidence > 0
    ? `\n\n（另有 ${unverifiedEvidence} 条证据未通过核对（行号越界或与原文不符），已剔除并相应降权。）`
    : ''
  await logLedger?.('digest_end', {
    file,
    mapped: reports.length,
    ok: result.coverage.ok.length,
    failed: result.coverage.failed.length,
    findings: result.findings.length,
    conflicts: result.conflicts.length,
    unresolved: result.unresolved.length,
  })
  return {
    // cli.ts 契约：失败块或超限拒绝都算没消化完（status !== 'ok' 时退出码置 1），部分成功也不能报 ok。
    status: result.coverage.failed.length > 0 ? (result.coverage.ok.length > 0 ? 'partial' : 'failed') : 'ok',
    manifest,
    selected,
    result,
    unverifiedEvidence,
    text: baseText + evidenceNote,
  }
}

export function createDigestTool() {
  return {
    name: 'Digest',
    // 不写工作区，子代理也被收窄到只读工具：没有可放行的写操作，所以算只读工具。
    readOnly: true,
    description:
      '消化一份大到读不进上下文的文件：切成块，派只读子代理并行读各自的行范围，再把结论按证据与置信度合并。'
      + '主上下文不读原文。文件太大或只想看结构时用 manifest_only 拿分块清单（外部检索可以据此选块），'
      + '再用 only / ranges 只对选中的块做 map。子代理不能再派 Digest。',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '要消化的文件（绝对或相对路径）' },
        question: { type: 'string', description: '要回答的问题；留空则汇总值得跨块汇总的事实' },
        chunk_tokens: { type: 'number', description: '每块 token 预算，默认 2500' },
        parallel: { type: 'number', description: '并发子代理数，默认 4' },
        max_chunks: { type: 'number', description: '本次最多 map 多少块，默认 32；超出只给清单' },
        only: { type: 'array', items: { type: 'string' }, description: '只 map 这些分块 id（如 ["c3","c7"]）' },
        ranges: {
          type: 'array',
          items: {
            type: 'object',
            properties: { start: { type: 'number' }, end: { type: 'number' } },
            required: ['start', 'end'],
          },
          description: '只 map 与这些行号范围相交的分块',
        },
        manifest_only: { type: 'boolean', description: '只返回分块清单，不启动子代理' },
      },
      required: ['file_path'],
    },
    async run(input, ctx) {
      const target = String(input?.file_path ?? '').trim()
      if (!target) throw new Error('Digest 需要 file_path')
      const file = path.resolve(ctx?.cwd ?? process.cwd(), target)
      const outcome = await runDigest({
        file,
        question: String(input?.question ?? '').trim(),
        chunkTokens: Number(input?.chunk_tokens) > 0 ? Number(input.chunk_tokens) : CHUNK_DEFAULTS.chunkTokens,
        parallel: Number(input?.parallel) > 0 ? Number(input.parallel) : DIGEST_LIMITS.parallel,
        maxChunks: Number(input?.max_chunks) > 0 ? Number(input.max_chunks) : DIGEST_LIMITS.maxChunks,
        only: Array.isArray(input?.only) ? input.only : null,
        ranges: Array.isArray(input?.ranges) ? input.ranges : null,
        manifestOnly: input?.manifest_only === true,
        spawn: ctx?.spawnSubAgent,
        logLedger: ctx?.logLedger,
      })
      // 清单进上下文要紧凑：完整分块表可能上万行，外部检索用 CLI --manifest --out 取。
      if (outcome.manifestOnly) return manifestBrief(outcome.manifest)
      // 全部块失败属于工具失败，不能当作成功正文喂回模型。
      if (outcome.status === 'failed') throw new Error(outcome.text)
      return outcome.text
    },
  }
}
