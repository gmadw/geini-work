// 顾问协议：只接收任务简报与宿主证据，不接收主 Agent 的系统提示或工具。
// 纯函数放在 core，终端、Web 与测试共用同一份输入边界和输出格式。

export const ADVISOR_PHASES = ['plan', 'recover', 'review']
export const ADVISOR_VERDICTS = ['agree', 'revise', 'block', 'need_more_evidence']
// web 由宿主代为检索：顾问只点名要查什么，不自己持有网络工具。
export const ADVISOR_NEED_KINDS = ['message', 'file', 'diff', 'subagent', 'evicted', 'web']
export const ADVISOR_DEFAULTS = {
  maxCallsPerTurn: 2,
  evidenceMaxChars: 30_000,
  timeoutMs: 120_000,
  maxTokens: 8192,
  maxNeedMore: 6,
}

function text(value, max) {
  return String(value ?? '').trim().slice(0, max)
}

function stringList(value, maxItems, maxChars) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error('顾问的列表参数必须是数组')
  return value.slice(0, maxItems).map(item => text(item, maxChars)).filter(Boolean)
}

export function normalizeAdvisorInput(input = {}) {
  const question = text(input.question, 4000)
  if (!question) throw new Error('顾问咨询需要 question：写清当前要裁决的问题')
  const phase = text(input.phase || 'plan', 20)
  if (!ADVISOR_PHASES.includes(phase)) {
    throw new Error(`顾问阶段必须是 ${ADVISOR_PHASES.join(' / ')}`)
  }
  const files = stringList(input.files, 8, 500)
  const includeDiff = input.includeDiff ?? phase === 'review'
  if (typeof includeDiff !== 'boolean') throw new Error('includeDiff 必须是布尔值')
  return {
    question,
    phase,
    objective: text(input.objective, 4000),
    acceptance: text(input.acceptance, 4000),
    constraints: stringList(input.constraints, 12, 1000),
    files,
    workerClaims: stringList(input.workerClaims, 12, 2000),
    includeDiff,
  }
}

export function advisorSystemPrompt() {
  return [
    '你是只读技术顾问，不是执行者。你不能调用工具、修改文件、批准权限或代替测试。',
    '只依据任务简报和编号证据判断；执行者自述放在 WORKER_CLAIMS，不能当作独立事实。',
    '证据不足时返回 need_more_evidence，并具体说明需要哪份原文、文件、diff、测试结果，或需要核实哪个外部事实（web）。',
    'block 只用于有明确证据的阻塞问题，不要为了显得谨慎而阻塞。',
    '只输出一个 JSON 对象，不要 Markdown 围栏，结构如下：',
    '{"verdict":"agree|revise|block|need_more_evidence","summary":"...","evidence":["E1"],"issues":[{"evidenceIds":["E1"],"finding":"...","recommendation":"..."}],"suggestions":["..."],"assumptions":["..."],"evidenceRequests":["..."],"confidence":"high|medium|low","needMore":[{"kind":"message","id":3},{"kind":"file","path":"src/a.js"},{"kind":"diff"},{"kind":"subagent","id":"task-id"},{"kind":"evicted","id":1},{"kind":"web","query":"需要核实的外部事实"}]}',
    'issues 中的 evidenceIds 只能引用输入里实际存在的证据 ID；没有证据的问题不要写入 issues。',
    'evidence 列出这条裁决依据的证据 ID；block 必须至少引用一条，否则按未证实处理。',
    'needMore 点名要宿主补什么原始证据（最多 6 项）：message 配 message:<n> 里的序号 n，file 配工作区相对路径，diff 表示要完整 git diff，subagent 配子代理 id（取它的工具轨迹），evicted 配被驱逐消息编号（取原文），web 配要检索的具体问题（宿主用联网工具检索后把结果编号给你，你仍然没有工具）。宿主会补齐后最多再问你一次。',
  ].join('\n')
}

function clipText(body, maxChars, marker) {
  const value = String(body ?? '')
  if (value.length <= maxChars) return { text: value, truncated: false }
  const note = `\n[... ${marker} ...]`
  const keep = Math.max(0, maxChars - note.length)
  return { text: `${value.slice(0, keep)}${note}`.slice(0, maxChars), truncated: true }
}

function clipEvidence(item, maxChars) {
  const clipped = clipText(item.text, maxChars, 'evidence truncated')
  return {
    id: item.id,
    source: item.source,
    ref: item.ref,
    text: clipped.text,
    truncated: clipped.truncated,
  }
}

export function buildAdvisorPrompt(input, evidence = {}, options = {}) {
  const maxChars = Number(options.maxChars) || ADVISOR_DEFAULTS.evidenceMaxChars
  const brief = [
    `PHASE: ${input.phase}`,
    `QUESTION:\n${input.question}`,
    input.objective ? `OBJECTIVE:\n${input.objective}` : '',
    input.acceptance ? `ACCEPTANCE:\n${input.acceptance}` : '',
    input.constraints.length ? `CONSTRAINTS:\n${input.constraints.map(item => `- ${item}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n')
  const head = [
    brief,
    options.previousReport
      ? `PREVIOUS_REPORT (your own round-1 answer):\n${options.previousReport}\n\nFOLLOW_UP: 你上一轮要求补充的证据已按 D<n> 附在后面。请基于完整证据给出最终裁决，这一轮不要再返回 needMore。`
      : '',
  ].filter(Boolean).join('\n\n')
  const sections = [head]
  const included = []
  let used = head.length
  for (const item of evidence.items ?? []) {
    const header = `\n\n[${item.id}] SOURCE=${item.source} REF=${item.ref}\n`
    const remaining = Math.max(0, maxChars - used - header.length)
    if (remaining < 200) break
    const clipped = clipEvidence(item, Math.min(8000, remaining))
    sections.push(`${header}${clipped.text}`)
    included.push({ id: item.id, source: item.source, ref: item.ref, chars: clipped.text.length, truncated: clipped.truncated })
    used += header.length + clipped.text.length
  }
  if (input.workerClaims.length) {
    const claims = input.workerClaims.map((item, index) => `C${index + 1}: ${item}`).join('\n')
    const block = `\n\nWORKER_CLAIMS (unverified statements from the executor):\n${claims}`
    if (used + block.length <= maxChars) sections.push(block)
  }
  if ((evidence.omitted ?? 0) > 0 || included.length < (evidence.items ?? []).length) {
    sections.push(`\n\nEVIDENCE_LIMIT: ${Math.max(0, (evidence.items ?? []).length - included.length)} host evidence items omitted by the character budget.`)
  }
  const prompt = sections.join('')
  return {
    prompt: prompt.length <= maxChars ? prompt : clipText(prompt, maxChars, 'prompt truncated by host budget').text,
    evidence: included,
    omitted: Math.max(0, (evidence.items ?? []).length - included.length),
  }
}

function extractJson(textValue) {
  const trimmed = String(textValue ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1))
    throw new Error('顾问没有返回 JSON 对象')
  }
}

function reportStrings(value) {
  return Array.isArray(value) ? value.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 20) : []
}

// 补证请求是宿主唯一会真的去执行的部分，所以只认结构合法的条目：
// 形状不对的请求与其猜意图去执行，不如直接丢掉，让顾问下一轮看到"没补成"。
function parseNeedMore(value) {
  if (!Array.isArray(value)) return []
  const requests = []
  for (const item of value.slice(0, ADVISOR_DEFAULTS.maxNeedMore)) {
    const kind = String(item?.kind ?? '').trim()
    if (!ADVISOR_NEED_KINDS.includes(kind)) continue
    if (kind === 'message' || kind === 'evicted') {
      const id = Number(item?.id)
      if (!Number.isInteger(id) || id < 1) continue
      requests.push({ kind, id })
    } else if (kind === 'file') {
      const filePath = text(item?.path, 500)
      if (!filePath) continue
      requests.push({ kind, path: filePath })
    } else if (kind === 'subagent') {
      const id = text(item?.id, 200)
      if (!id) continue
      requests.push({ kind, id })
    } else if (kind === 'web') {
      const query = text(item?.query, 300)
      if (!query) continue
      requests.push({ kind, query })
    } else {
      requests.push({ kind })
    }
  }
  return requests
}

export function parseAdvisorReport(raw, evidence = []) {
  const knownIds = new Set(evidence.map(item => item.id))
  let parsed
  try {
    parsed = extractJson(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('顾问返回的 JSON 不是对象')
  } catch {
    return {
      verdict: 'revise',
      summary: String(raw ?? '').trim() || '顾问返回了空内容',
      evidence: [],
      issues: [],
      suggestions: [],
      assumptions: [],
      evidenceRequests: [],
      needMore: [],
      confidence: 'low',
      formatWarning: '顾问未返回约定的 JSON；以上按未结构化意见处理，不能当作阻塞结论。',
    }
  }
  let verdict = ADVISOR_VERDICTS.includes(parsed.verdict) ? parsed.verdict : 'revise'
  const issues = (Array.isArray(parsed.issues) ? parsed.issues : []).slice(0, 20).map(issue => ({
    evidenceIds: Array.isArray(issue?.evidenceIds) ? issue.evidenceIds.map(String).filter(id => knownIds.has(id)) : [],
    finding: String(issue?.finding ?? '').trim(),
    recommendation: String(issue?.recommendation ?? '').trim(),
  })).filter(issue => issue.finding)
  const cited = Array.isArray(parsed.evidence) ? parsed.evidence.map(String).filter(id => knownIds.has(id)).slice(0, 40) : []
  const warnings = []
  if (verdict !== parsed.verdict) warnings.push(`未知 verdict "${String(parsed.verdict ?? '')}" 已降为 revise`)
  // block 是唯一会挡住执行者的裁决：没有证据支撑的 block 与"我觉得不行"无法区分。
  if (verdict === 'block' && cited.length === 0 && !issues.some(issue => issue.evidenceIds.length > 0)) {
    verdict = 'need_more_evidence'
    warnings.push('block 裁决没有引用任何证据 ID，已降为 need_more_evidence，按未证实处理')
  }
  return {
    verdict,
    summary: String(parsed.summary ?? '').trim(),
    evidence: cited,
    issues,
    suggestions: reportStrings(parsed.suggestions),
    assumptions: reportStrings(parsed.assumptions),
    evidenceRequests: reportStrings(parsed.evidenceRequests),
    needMore: parseNeedMore(parsed.needMore),
    confidence: ['high', 'medium', 'low'].includes(parsed.confidence) ? parsed.confidence : 'low',
    ...(warnings.length ? { formatWarning: warnings.join('；') } : {}),
  }
}

export function renderAdvisorReport(report) {
  const lines = [`verdict: ${report.verdict}`, `confidence: ${report.confidence}`]
  if (report.evidence?.length) lines.push(`evidence: ${report.evidence.join(', ')}`)
  lines.push('', report.summary || '(no summary)')
  for (const [index, issue] of report.issues.entries()) {
    lines.push('', `issue ${index + 1}: ${issue.finding}`)
    if (issue.evidenceIds.length) lines.push(`evidence: ${issue.evidenceIds.join(', ')}`)
    if (issue.recommendation) lines.push(`recommendation: ${issue.recommendation}`)
  }
  for (const [title, values] of [
    ['suggestions', report.suggestions],
    ['assumptions', report.assumptions],
    ['evidenceRequests', report.evidenceRequests],
  ]) {
    if (values.length) lines.push('', `${title}:`, ...values.map(value => `- ${value}`))
  }
  if (report.needMore?.length) {
    lines.push('', 'needMore:', ...report.needMore.map(item => `- ${item.kind} ${item.id ?? item.path ?? item.query ?? ''}`.trimEnd()))
  }
  if (report.formatWarning) lines.push('', `warning: ${report.formatWarning}`)
  return lines.join('\n')
}
