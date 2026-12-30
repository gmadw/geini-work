// F005 第 5 层：支撑验证器纯函数内核（平台无关、确定性、不调模型）。
// 只核对回答里的“强证据 token”（引号 / 代码 / 路径 / 行号 / 数字）能否在本轮已取证据里找到字面支撑：
// 小模型处理大数据最常见的失败是编造数字与引用，宿主用一个可预测、有界的检查把它们打回去重查；
// 它不判断推理是否正确，也绝不因“没有证据可核对”惩罚回答（纯对话场景没有工具证据）。

export const SUPPORT_DEFAULTS = Object.freeze({
  minCoverage: 0.6,
  maxAnswerChars: 20_000,
  maxChecked: 40,
  strictMinCoverage: 0.8,
})

const NUMBER_UNIT_RE = /[^\d,.]/
const YEAR_RE = /^(?:19|20)\d{2}$/
const ORDINAL_NEXT_RE = /^[.、)）]/
const ORDINAL_PREV_RE = /[\s（(【\[]/
const URL_PREFIX = '://'
const QUOTE_TRIM_RE = /^[`"'「」『』“”]+|[`"'「」『』“”]+$/g

export function normalizeSupportText(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, ' ')
}

function isOrdinalNumber(source, start, raw) {
  const nextChar = source[start + raw.length] ?? ''
  if (!ORDINAL_NEXT_RE.test(nextChar)) return false
  if (start === 0) return true
  const prevChar = source[start - 1]
  return !prevChar || /\s/.test(prevChar) || ORDINAL_PREV_RE.test(prevChar)
}

// 数字只有在“带小数 / 带单位 / 千分位 / 纯数字 ≥3 位且不是年份”时才算强证据：
// 裸的 1 位数、年份（19xx/20xx）满篇都是，检查它们只会制造误报。
function isCheckableNumber(raw) {
  const hasUnit = NUMBER_UNIT_RE.test(raw)
  const hasDecimal = /\.\d+/.test(raw)
  const hasComma = raw.includes(',')
  if (!hasUnit && !hasDecimal && !hasComma) {
    const digits = raw.replace(/\D/g, '')
    if (YEAR_RE.test(digits)) return false
    return digits.length >= 3
  }
  return true
}

// 抽取顺序固定：quote → code → path → line_ref → number，最后按出现位置排序去重并截断到 maxChecked。
// 引号 / 路径 / 数字落在反引号代码片段内部时不重复抽取（代码 token 本身已经覆盖）。
export function extractVerifiableClaims(answer, options: any = {}): { token: string; kind: 'quote' | 'code' | 'path' | 'line_ref' | 'number' }[] {
  const maxChecked = Number.isFinite(Number(options?.maxChecked)) && Number(options.maxChecked) > 0
    ? Math.floor(Number(options.maxChecked))
    : SUPPORT_DEFAULTS.maxChecked
  const source = String(answer ?? '')
  const candidates: { index: number; order: number; token: string; kind: string }[] = []
  const add = (token, kind, index, order) => {
    const clean = String(token ?? '').trim()
    if (clean) candidates.push({ index, order, token: clean, kind })
  }

  const coveredSpans: Array<[number, number]> = []
  const markSpan = (start, length) => coveredSpans.push([start, start + length])
  const insideCovered = (start, end) => coveredSpans.some(([a, b]) => start >= a && end <= b)

  const codeRe = /`([^`\n]{2,120})`/g
  for (const match of source.matchAll(codeRe)) {
    const start = match.index ?? 0
    markSpan(start, match[0].length)
    add(match[1], 'code', start, 1)
  }

  const quoteRes = [/「([^「」\n]{2,120})」/g, /“([^“”\n]{2,120})”/g, /『([^『』\n]{2,120})』/g, /"([^"\n]{2,120})"/g]
  for (const re of quoteRes) {
    for (const match of source.matchAll(re)) {
      const start = match.index ?? 0
      if (insideCovered(start, start + match[0].length)) continue
      markSpan(start, match[0].length)
      add(match[1], 'quote', start, 0)
    }
  }

  const pathRe = /\b[\w.-]+(?:\/[\w.-]+)+\.\w{1,8}\b|\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|json|md|py|csv|tsv|jsonl|txt|log|sql|yaml|yml|toml|sh|css|html)\b/g
  for (const match of source.matchAll(pathRe)) {
    const start = match.index ?? 0
    // URL 里的 host/path 不是文件路径证据，跳过。
    if (source.slice(Math.max(0, start - URL_PREFIX.length), start) === URL_PREFIX) continue
    markSpan(start, match[0].length)
    add(match[0], 'path', start, 2)
  }

  const lineRefRe = /([\w./-]+):(\d+)(?:[-–](\d+))?/g
  for (const match of source.matchAll(lineRefRe)) {
    const start = match.index ?? 0
    const file = match[1]
    // 12:30 之类的时间与纯数字前缀不是行号：文件部分至少要像路径/文件名。
    if (/^\d+$/.test(file) || !/[A-Za-z_./]/.test(file)) continue
    markSpan(start, match[0].length)
    add(match[0], 'line_ref', start, 3)
  }

  const numberRe = /\d[\d,]*(?:\.\d+)?(?:\s?(?:%|ms|s|KB|MB|GB|TB|万|亿|行|条|个|次))?/g
  for (const match of source.matchAll(numberRe)) {
    const start = match.index ?? 0
    const raw = match[0]
    // 代码/引号/路径/行号 span 内的数字已经由那个更强的 token 覆盖（如 file:42 不再拆出 "42 行"）。
    if (insideCovered(start, start + raw.length)) continue
    if (isOrdinalNumber(source, start, raw)) continue
    if (!isCheckableNumber(raw)) continue
    add(raw, 'number', start, 4)
  }

  candidates.sort((a, b) => a.index - b.index || a.order - b.order)
  const seen = new Set<string>()
  const claims: { token: string; kind: string }[] = []
  for (const item of candidates) {
    if (seen.has(item.token)) continue
    seen.add(item.token)
    claims.push({ token: item.token, kind: item.kind })
    if (claims.length >= maxChecked) break
  }
  return claims as any
}

function isClaimSupported(claim: { token: string; kind: string }, normalizedEvidence: string): boolean {
  const token = normalizeSupportText(claim.token)
  if (!token) return true
  if (claim.kind === 'quote' || claim.kind === 'code') {
    const bare = token.replace(QUOTE_TRIM_RE, '')
    if (!bare) return true
    if (normalizedEvidence.includes(bare)) return true
    // 空白差异（换行/多空格）不该把引号或代码片段判成没支撑。
    return normalizedEvidence.replace(/\s+/g, '').includes(bare.replace(/\s+/g, ''))
  }
  if (claim.kind === 'path') {
    const pathToken = token.replace(/\\/g, '/')
    const evidencePath = normalizedEvidence.replace(/\\/g, '/')
    if (evidencePath.includes(pathToken)) return true
    // 证据里写了相对/绝对路径任一形态即可：按 basename 兜底命中。
    const base = pathToken.split('/').filter(Boolean).pop() ?? ''
    return base.length >= 2 && evidencePath.includes(base)
  }
  if (claim.kind === 'line_ref') {
    return normalizedEvidence.includes(token)
  }
  if (claim.kind === 'number') {
    if (normalizedEvidence.includes(token)) return true
    const evidenceCompact = normalizedEvidence.replace(/\s+/g, '')
    const compact = token.replace(/\s+/g, '')
    if (evidenceCompact.includes(compact)) return true
    return evidenceCompact.replace(/,/g, '').includes(compact.replace(/,/g, ''))
  }
  return normalizedEvidence.includes(token)
}

export function checkSupport({ answer, evidence, strict = false, options }: any = {}) {
  const opts = { ...SUPPORT_DEFAULTS, ...(options ?? {}) }
  const evidenceText = Array.isArray(evidence)
    ? evidence.map(item => String(item ?? '')).filter(Boolean).join('\n')
    : String(evidence ?? '')
  const normalizedEvidence = normalizeSupportText(evidenceText)
  const present = normalizedEvidence.trim().length > 0
  const maxAnswerChars = Number(opts.maxAnswerChars) > 0 ? Number(opts.maxAnswerChars) : SUPPORT_DEFAULTS.maxAnswerChars
  const claims = extractVerifiableClaims(String(answer ?? '').slice(0, maxAnswerChars), { maxChecked: opts.maxChecked })
  // standard 档只查引号/代码/路径/行号，忽略裸数字（推算数字与改写表述的误报太多）；strict 档连数字一起查。
  const checkedClaims = strict ? claims : claims.filter(claim => claim.kind !== 'number')

  if (!present) {
    // 没有可核对证据时不惩罚（纯对话回答本来就没有工具证据）：账本按 checked=0 如实记录。
    return { checked: 0, supported: 0, unsupported: [], coverage: 1, sufficient: true, present: false }
  }
  if (checkedClaims.length === 0) {
    return { checked: 0, supported: 0, unsupported: [], coverage: 1, sufficient: true, present: true }
  }

  const unsupported: { token: string; kind: string }[] = []
  let supported = 0
  for (const claim of checkedClaims) {
    if (isClaimSupported(claim, normalizedEvidence)) supported += 1
    else unsupported.push({ token: claim.token, kind: claim.kind })
  }
  const checked = checkedClaims.length
  const coverage = supported / checked
  const threshold = strict ? Number(opts.strictMinCoverage) : Number(opts.minCoverage)
  // 任一强证据 token 找不到支撑都不能放行；覆盖率阈值是第二道闸，为将来按 token 加权留出契约。
  const sufficient = unsupported.length === 0 && coverage >= threshold
  return { checked, supported, unsupported, coverage, sufficient, present: true }
}

export function supportCheckReminder(unsupported, remaining) {
  const items = (Array.isArray(unsupported) ? unsupported : []).slice(0, 8)
  const list = items
    .map(item => `\`${String(item?.token ?? '')}\`(${String(item?.kind ?? 'claim')})`)
    .join('、')
  const left = Math.max(0, Math.floor(Number(remaining) || 0))
  return `[harness] 支撑检查：以下结论在本轮已取证据里找不到支撑：${list}。\n按顺序：① 用 TableQuery/Grep/Read 再检索一次补证据；② 或在回答里删掉/标注为“未验证”。剩余重试次数：${left}。`
}
