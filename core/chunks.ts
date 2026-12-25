// 确定性分块：只算行号与预算，不碰 IO（读文件在 Node 适配层）。
// 不做 overlap：检索场景下重叠没有可测量的收益，只会让同一段内容被两个子代理各读一遍，
// reduce 再把它当成两份独立证据，置信度凭空翻倍。

import { estimateTokens } from './compact.ts'

export const CHUNK_DEFAULTS = { chunkTokens: 2500, maxLines: 1500 }
export const MANIFEST_VERSION = 1

function makeChunk(index, lines, start, end) {
  const body = lines.slice(start, end + 1).join('\n')
  return {
    id: `c${index + 1}`,
    index,
    startLine: start + 1,
    endLine: end + 1,
    chars: body.length,
    tokens: estimateTokens(body),
  }
}

export function planChunks(
  lines,
  { chunkTokens = CHUNK_DEFAULTS.chunkTokens, maxLines = CHUNK_DEFAULTS.maxLines } = {},
) {
  const list = Array.isArray(lines) ? lines : []
  // 与 estimateTokens 同口径：4 字符 ≈ 1 token。
  const budgetChars = Math.max(1, chunkTokens) * 4
  const chunks = []
  let start = 0
  let chars = 0
  for (let index = 0; index < list.length; index += 1) {
    const size = String(list[index] ?? '').length + 1
    // 单行超预算也必须自成一块：拆不开的行只能整行交给子代理，由它自己判断。
    if (index > start && (chars + size > budgetChars || index - start >= maxLines)) {
      chunks.push(makeChunk(chunks.length, list, start, index - 1))
      start = index
      chars = 0
    }
    chars += size
  }
  if (list.length > 0) chunks.push(makeChunk(chunks.length, list, start, list.length - 1))
  return chunks
}

export function chunkManifest({ file, chunks, chunkTokens, maxLines, totalLines, totalChars }) {
  return {
    version: MANIFEST_VERSION,
    file,
    chunkTokens,
    maxLines,
    totalLines,
    totalChars,
    chunks: (chunks ?? []).map(chunk => ({
      id: chunk.id,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      chars: chunk.chars,
      tokens: chunk.tokens,
    })),
  }
}

// only 选分块 id，ranges 选与行号范围相交的分块；两个都不给就是全文。
export function selectChunks(chunks, { only = null, ranges = null }: any = {}) {
  const list = Array.isArray(chunks) ? chunks : []
  if (!only && !ranges) return { selected: list, missing: [] }
  const byId = new Map(list.map(chunk => [chunk.id, chunk]))
  const picked = new Set()
  const missing = []
  for (const raw of only ?? []) {
    const id = String(raw ?? '').trim()
    if (byId.has(id)) picked.add(id)
    else missing.push(id)
  }
  for (const range of ranges ?? []) {
    const start = Number(range?.start)
    const end = Number(range?.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    for (const chunk of list) {
      if (chunk.startLine <= end && chunk.endLine >= start) picked.add(chunk.id)
    }
  }
  return { selected: list.filter(chunk => picked.has(chunk.id)), missing }
}

export function manifestJson(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

// 给人看、也给外部检索看的紧凑清单：完整分块表可能上万行，不能整张塞进上下文。
export function manifestBrief(manifest, { limit = 200 }: any = {}) {
  const rows = (manifest?.chunks ?? []).map(chunk => `${chunk.id}:${chunk.startLine}-${chunk.endLine}`)
  const shown = rows.slice(0, limit)
  return `${JSON.stringify(
    {
      version: manifest?.version ?? MANIFEST_VERSION,
      file: manifest?.file ?? '',
      chunkTokens: manifest?.chunkTokens,
      maxLines: manifest?.maxLines,
      totalLines: manifest?.totalLines,
      totalChars: manifest?.totalChars,
      chunkCount: rows.length,
      ranges: shown,
      truncated: rows.length > limit,
      ...(rows.length > limit
        ? { hint: `还有 ${rows.length - limit} 块；完整清单用 geini digest <file> --manifest --out <file>` }
        : {}),
    },
    null,
    2,
  )}\n`
}
