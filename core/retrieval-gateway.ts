// F005 第 2 层：工具结果压缩网关的纯函数内核（平台无关，不调模型、不碰 IO）。
// 预算口径与 estimateTokens 一致（4 字符 ≈ 1 token）；所有策略只压正文，外部不可信边界与
// Bash 退出码属于安全/判定信息，必须原样保留。

import { estimateTokens } from './compact.ts'
import { EXTERNAL_CONTENT_BEGIN, EXTERNAL_CONTENT_END, headTailPreview } from './tool-output.ts'

export const GATEWAY_DEFAULTS = Object.freeze({ minBudgetTokens: 120, maxLineCells: 200 })

const ANSI_RE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g
const READ_LINE_RE = /^(\d+)\t/
const READ_MORE_RE = /\[\.\.\.\s*(\d+)\s+more lines;\s*use offset=(\d+)\s*\.\.\.\]/
const EXIT_LINE_RE = /^\[exit code: -?\d+\]$/
const ERROR_LINE_RE = /error|fail|exception|fatal|panic|✗/i
const TABLE_SEP_RE = /^\s*\|?[\s:|-]+\|?\s*$/

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_RE, '')
}

// 只在真正压短时才改变输出：带行号的 Read 行首编号天然不同，但行里出现编号内容也不能动原文。
export function collapseRepeatedLines(text) {
  const source = String(text ?? '')
  if (/^\d+\t/m.test(source)) return { text: source, removed: 0 }
  const lines = source.split('\n')
  const out = []
  const seen = new Set()
  let prevLine = null
  let repeatCount = 0
  let removed = 0

  const flushRepeat = () => {
    if (repeatCount > 0) out.push(`… 上一行重复 ${repeatCount} 次`)
    repeatCount = 0
  }

  for (const line of lines) {
    if (line.trim() === '') {
      flushRepeat()
      out.push(line)
      prevLine = null
      continue
    }
    if (line === prevLine) {
      repeatCount += 1
      removed += 1
      continue
    }
    flushRepeat()
    if (seen.has(line)) {
      removed += 1
      continue
    }
    seen.add(line)
    out.push(line)
    prevLine = line
  }
  flushRepeat()
  return removed > 0 ? { text: out.join('\n'), removed } : { text: source, removed: 0 }
}

// 兜底硬截断（仅在某策略因极小预算溢出时启用）：保留头 2/3 与尾 1/3，避免头尾信息同时丢失。
function fitToChars(text, maxChars) {
  const limit = Math.max(0, Math.floor(maxChars))
  if (text.length <= limit) return text
  if (limit < 16) return text.slice(0, limit)
  const usable = limit - 3
  const head = Math.floor((usable * 2) / 3)
  const tail = usable - head
  return `${text.slice(0, head)}\n…\n${text.slice(text.length - tail)}`
}

export function compressReadResult(text, budgetChars) {
  const source = String(text ?? '')
  const limit = Math.max(32, Math.floor(Number(budgetChars) || 0))
  const lines = source.split('\n')
  let maxLineNo = 0
  for (const line of lines) {
    const m = READ_LINE_RE.exec(line)
    if (m) maxLineNo = Math.max(maxLineNo, Number(m[1]))
  }
  const more = READ_MORE_RE.exec(source)
  const totalLines = more
    ? Math.max(maxLineNo, Number(more[2]) - 1 + Number(more[1]))
    : (maxLineNo || lines.length)

  // 只取头部连续编号行：中段被旧截断标记跳过时，尾部行号不属于连续区间，不能拼进来误导模型。
  const headLines = []
  for (const line of lines) {
    const m = READ_LINE_RE.exec(line)
    if (m) headLines.push({ num: Number(m[1]), text: line })
    else if (headLines.length > 0) break
  }
  if (headLines.length === 0) {
    return { text: fitToChars(headTailPreview(source, limit).text, limit), keptLines: 0, totalLines, nextOffset: null }
  }

  const firstNum = headLines[0].num
  const footerFor = lastNum => {
    const nextOffset = lastNum < totalLines ? lastNum + 1 : null
    return nextOffset !== null
      ? `\n\n[... 已显示第 ${firstNum}–${lastNum} 行（共 ${totalLines} 行）；继续用同一 file_path 的 Read(offset=${nextOffset}, limit=…) ...]`
      : `\n\n[... 已显示第 ${firstNum}–${lastNum} 行（共 ${totalLines} 行）...]`
  }

  const kept = []
  let lastNum = firstNum - 1
  let used = 0
  for (const item of headLines) {
    const nextUsed = used + (kept.length ? 1 : 0) + item.text.length
    // 预留尾注空间（按候选末行号精确计算），保证正文与尾注合起来不超预算。
    const tailReserve = footerFor(item.num).length
    if (nextUsed + tailReserve > limit) break
    kept.push(item.text)
    used = nextUsed
    lastNum = item.num
  }

  let body = kept.join('\n')
  let footer = kept.length ? footerFor(lastNum) : ''
  if (kept.length === 0) {
    // 单行就超预算（如压缩后的 minified 代码）：截断该行但仍给完整尾注与续读 offset。
    lastNum = headLines[0].num
    footer = footerFor(lastNum)
    body = headLines[0].text.slice(0, Math.max(0, limit - footer.length))
  }
  let result = `${body}${footer}`
  if (result.length > limit) {
    const fLen = footer.length
    body = body.slice(0, Math.max(0, limit - fLen))
    result = `${body}${footer}`
  }
  result = fitToChars(result, limit)
  const nextOffset = kept.length > 0 ? (lastNum < totalLines ? lastNum + 1 : null) : (headLines[0].num < totalLines ? headLines[0].num + 1 : null)
  return { text: result, keptLines: kept.length, totalLines, nextOffset }
}

export function compressSearchResult(name, text, budgetChars) {
  const source = String(text ?? '')
  const limit = Math.max(32, Math.floor(Number(budgetChars) || 0))
  const maxCell = GATEWAY_DEFAULTS.maxLineCells
  const lines = source.split('\n').filter(line => line.trim() !== '')
  const total = lines.length
  const clipped = lines.map(line => (line.length > maxCell ? `${line.slice(0, maxCell - 1)}…` : line))
  const footerFor = remaining =>
    `\n\n[... 还有 ${remaining} 条未显示；缩小 pattern / head_limit / output_mode="files_with_matches" ...]`

  const keptLines = []
  let used = 0
  for (const line of clipped) {
    const nextUsed = used + (keptLines.length ? 1 : 0) + line.length
    // 尾注最长约 100 字符，130 预留足够覆盖位数增长。
    if (nextUsed + 130 > limit) break
    keptLines.push(line)
    used = nextUsed
  }
  let body = keptLines.join('\n')
  let footer = keptLines.length < total ? footerFor(total - keptLines.length) : ''
  if (resultTooLong(body, footer, limit)) {
    body = body.slice(0, Math.max(0, limit - footer.length))
  }
  return {
    text: fitToChars(`${body}${footer}`, limit),
    kept: keptLines.length,
    total,
  }
}

function resultTooLong(body, footer, limit) {
  return body.length + footer.length > limit
}

export function compressLog(text, budgetChars) {
  const source = String(text ?? '')
  const limit = Math.max(64, Math.floor(Number(budgetChars) || 0))
  const lines = source.split('\n')
  let exitLine = ''
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() === '') continue
    if (EXIT_LINE_RE.test(lines[i].trim())) {
      exitLine = lines[i].trim()
      lines.splice(i, 1)
    }
    break
  }

  // 错误行去重后最多 12 行、每行 240 字符，并且整段不超过预算的 45%，避免 12 条长堆栈吃光小档预算。
  const errorBudget = Math.floor(limit * 0.45)
  const errPicked = []
  const seenErr = new Set()
  let errChars = 0
  for (const line of lines) {
    if (!ERROR_LINE_RE.test(line)) continue
    const clipped = line.length > 240 ? `${line.slice(0, 239)}…` : line
    if (seenErr.has(clipped)) continue
    if (errPicked.length >= 12 || errChars + clipped.length + 1 + (errPicked.length ? 20 : 0) > errorBudget) break
    seenErr.add(clipped)
    errPicked.push(clipped)
    errChars += clipped.length + 1
  }
  const keptErrorLines = errPicked.length
  const errorSection = errPicked.length ? `--- 错误/异常行（优先保留）---\n${errPicked.join('\n')}` : ''
  const body = lines.join('\n')
  const previewBudget = limit - (errorSection ? errorSection.length + 1 : 0) - (exitLine ? exitLine.length + 1 : 0)
  let bodyOut = ''
  if (body) {
    if (body.length <= Math.max(0, previewBudget)) bodyOut = body
    else if (previewBudget >= 128) bodyOut = headTailPreview(body, previewBudget).text
    else bodyOut = fitToChars(body, Math.max(0, previewBudget))
  }
  let result = [errorSection, bodyOut, exitLine].filter(Boolean).join('\n')
  if (result.length > limit && exitLine && result.endsWith(exitLine)) {
    const headPart = result.slice(0, result.length - exitLine.length).replace(/\n$/, '')
    result = `${fitToChars(headPart, Math.max(0, limit - exitLine.length - 1))}\n${exitLine}`
  }
  return { text: fitToChars(result, limit), keptErrorLines }
}

export function compressTableOutput(text, budgetChars) {
  const source = String(text ?? '')
  const limit = Math.max(64, Math.floor(Number(budgetChars) || 0))
  const lines = source.split('\n')
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  if (!lines.length) return { text: '' }

  // markdown 表格必须同时保留表头行与分隔行，否则剩下的 |...| 行会变成普通段落。
  const headerCount = lines.length > 1 && TABLE_SEP_RE.test(lines[1]) && lines[1].includes('-') ? 2 : 1
  const header = lines.slice(0, headerCount)
  const dataRows = lines.slice(headerCount).filter(line => line.trim() !== '')
  const footerFor = kept =>
    `\n\n[... 还有 ${dataRows.length - kept} 行未显示（共 ${dataRows.length} 行，已显示 ${kept} 行）；缩小 where / limit 后重查 ...]`

  let headerText = header.join('\n')
  if (headerText.length + 130 > limit) headerText = fitToChars(headerText, Math.max(0, limit - 130))
  let used = 0
  let kept = 0
  const picked = []
  for (const row of dataRows) {
    const nextUsed = used + (picked.length ? 1 : 0) + row.length
    if (headerText.length + nextUsed + 130 > limit) break
    picked.push(row)
    used = nextUsed
    kept += 1
  }
  let body = headerText + (picked.length ? `\n${picked.join('\n')}` : '')
  const footer = kept < dataRows.length ? footerFor(kept) : ''
  if (resultTooLong(body, footer, limit)) body = body.slice(0, Math.max(0, limit - footer.length))
  return { text: fitToChars(`${body}${footer}`, limit) }
}

function compressInner(name, text, budgetChars) {
  if (name === 'Read') return { ...compressReadResult(text, budgetChars), strategy: 'read' }
  if (name === 'Grep' || name === 'Glob' || name === 'Query') {
    return { text: compressSearchResult(name, text, budgetChars).text, strategy: 'search' }
  }
  if (name === 'Bash') return { text: compressLog(text, budgetChars).text, strategy: 'log' }
  if (name === 'TableQuery' || name === 'DataMap') {
    return { text: compressTableOutput(text, budgetChars).text, strategy: 'table' }
  }
  const collapsed = collapseRepeatedLines(text)
  if (collapsed.removed > 0) {
    const within = collapsed.text.length <= budgetChars
    const out = within ? collapsed.text : headTailPreview(collapsed.text, budgetChars).text
    return { text: fitToChars(out, budgetChars), strategy: 'dedupe' }
  }
  return { text: fitToChars(headTailPreview(text, budgetChars).text, budgetChars), strategy: 'generic' }
}

export function compressToolOutput({ name, text, budgetTokens, minBudgetTokens }: any = {}) {
  const source = String(text ?? '')
  const minBudget = Number.isFinite(Number(minBudgetTokens)) && Number(minBudgetTokens) > 0
    ? Number(minBudgetTokens)
    : GATEWAY_DEFAULTS.minBudgetTokens
  const budget = Number.isFinite(Number(budgetTokens)) && Number(budgetTokens) > 0 ? Number(budgetTokens) : minBudget
  const beforeChars = source.length
  const beforeTokens = estimateTokens(source)
  if (beforeTokens <= budget) {
    return {
      text: source,
      strategy: 'passthrough',
      beforeChars,
      afterChars: beforeChars,
      beforeTokens,
      afterTokens: beforeTokens,
      truncated: false,
    }
  }

  const effectiveBudget = Math.max(minBudget, budget)
  const budgetChars = effectiveBudget * 4
  const clean = stripAnsi(source)
  const wrapped = clean.startsWith(EXTERNAL_CONTENT_BEGIN) && clean.endsWith(EXTERNAL_CONTENT_END)
  let textOut
  let strategy
  if (wrapped) {
    // 外部内容边界不可被截掉：剥壳压正文再原样包壳，壳开销计入预算。
    const inner = clean
      .slice(EXTERNAL_CONTENT_BEGIN.length, clean.length - EXTERNAL_CONTENT_END.length)
      .replace(/^\n/, '')
      .replace(/\n$/, '')
    const wrapperChars = EXTERNAL_CONTENT_BEGIN.length + EXTERNAL_CONTENT_END.length + 2
    const innerOut = compressInner(name, inner, Math.max(64, budgetChars - wrapperChars))
    textOut = `${EXTERNAL_CONTENT_BEGIN}\n${innerOut.text}\n${EXTERNAL_CONTENT_END}`
    strategy = innerOut.strategy
  } else {
    const out = compressInner(name, clean, budgetChars)
    textOut = out.text
    strategy = out.strategy
  }
  textOut = fitToChars(textOut, budgetChars)
  return {
    text: textOut,
    strategy,
    beforeChars,
    afterChars: textOut.length,
    beforeTokens,
    afterTokens: estimateTokens(textOut),
    truncated: textOut !== source,
  }
}

export function outputHandleFooter(handle, totalChars, budgetTokens) {
  return `[... 输出共 ${totalChars} 字符，已压缩到 ~${budgetTokens} tokens；全文句柄 ${handle}：OutputFetch(handle="${handle}", offset=0) 分页读 ...]`
}

export const EMPTY_RESULT_HINT =
  '[0 命中 · 按顺序处理，不要自由发挥：① 放宽条件（去掉一个过滤项 / 改用 contains / 缩短关键词）② 用 DataMap 核对字段名与取值 ③ 换工具（TableQuery / Grep / Read）④ 仍无结果就停止检索并报告缺口（说明试过哪些条件、缺什么）]'

const EMPTY_HINT_TOOLS = new Set(['Grep', 'Glob', 'TableQuery', 'DataMap'])

export function emptyResultHint(name) {
  return EMPTY_HINT_TOOLS.has(name) ? EMPTY_RESULT_HINT : ''
}

export function isEmptySearchText(name, text) {
  if (!EMPTY_HINT_TOOLS.has(name)) return false
  const value = String(text ?? '')
  return /^No matches for |^No files matched /.test(value) || (name === 'TableQuery' && /\bmatched=0\b/.test(value))
}
