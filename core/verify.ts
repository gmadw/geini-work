// 验证委派的平台无关内核：把“要证明什么”归一化、挑选后端、解析证据、汇总结论。
// 这里不碰 IO：ACP/子智能体的调用、工作区快照与路径检查都在 src/verify.js。

export const MAX_CHECKS = 8
export const VERDICTS = ['pass', 'fail', 'unknown']

const ID_SAFE = /[^A-Za-z0-9._-]+/g

function clip(value, limit) {
  const text = String(value ?? '').trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function stringList(value, limit = 20) {
  if (!Array.isArray(value)) return []
  return value.map(item => clip(item, 200)).filter(Boolean).slice(0, limit)
}

// 检查项只描述“证明什么、怎么证明、期望什么”，不描述“谁来证明”：
// 后端选择由调用方按可用性决定，同一个检查换后端不该改变结论的含义。
export function normalizeVerifyInput(input) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.checks) ? input.checks : []
  const checks = []
  const errors = []

  if (list.length === 0) errors.push('checks 不能为空：每项写清 claim（要证明什么）')
  if (list.length > MAX_CHECKS) errors.push(`一次最多 ${MAX_CHECKS} 个检查：拆成多轮，避免一次并行太多`)

  list.slice(0, MAX_CHECKS).forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`第 ${index + 1} 个检查必须是对象`)
      return
    }
    const claim = clip(raw.claim ?? raw.what, 500)
    if (!claim) {
      errors.push(`第 ${index + 1} 个检查缺少 claim（要证明什么）`)
      return
    }
    const id = clip(raw.id ?? `v${index + 1}`, 40).replace(ID_SAFE, '-').replace(/^[.-]+|[.-]+$/g, '')
      || `v${index + 1}`
    if (checks.some(item => item.id === id)) {
      errors.push(`检查 id "${id}" 重复：id 用来在报告里定位，必须唯一`)
      return
    }
    checks.push({
      id,
      claim,
      how: clip(raw.how, 800),
      expect: clip(raw.expect, 500),
      cwd: clip(raw.cwd, 500),
      files: stringList(raw.files, 20),
    })
  })

  return { checks, errors }
}

// 自动模式优先 ACP：外部 agent 有自己的上下文，能独立取证；
// 没有可用 runner 时才退回 Task 子智能体，两者都没有就明确拒绝而不是假装验证。
export function chooseBackend({ requested = 'auto', runnerNames = [], hasTask = false }: any = {}) {
  const names = Array.isArray(runnerNames) ? runnerNames.filter(Boolean) : []
  if (requested === 'acp') {
    return names.length
      ? { backend: 'acp' }
      : { backend: null, reason: '没有启用的 ACP runner（~/.geini/acp_runners.json）' }
  }
  if (requested === 'task') {
    return hasTask
      ? { backend: 'task' }
      : { backend: null, reason: '当前宿主没有子智能体（spawnSubAgent 不可用）' }
  }
  if (names.length) return { backend: 'acp' }
  if (hasTask) return { backend: 'task' }
  return { backend: null, reason: '既没有启用的 ACP runner，也没有子智能体' }
}

// 互不干扰的检查交给不同 runner：轮转分配，避免所有请求挤在同一个后端上。
export function assignRunners(names, count) {
  const list = Array.isArray(names) ? names.filter(Boolean) : []
  if (list.length === 0 || count <= 0) return []
  return Array.from({ length: count }, (_, index) => list[index % list.length])
}

function normalizeVerdict(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (['pass', 'passed', 'ok', 'true', 'yes'].includes(text)) return 'pass'
  if (['fail', 'failed', 'false', 'no'].includes(text)) return 'fail'
  return 'unknown'
}

// 验证者常把 JSON 包在说明文字或代码围栏里：从每个 “{” 起尝试配对，
// 只有能解析且带 verdict/summary/evidence 的对象才算结果，避免把示例片段当成结论。
function findJsonObject(text) {
  const source = String(text ?? '')
  for (let start = source.indexOf('{'); start !== -1; start = source.indexOf('{', start + 1)) {
    let depth = 0
    let inString = false
    let escaped = false
    for (let index = start; index < source.length; index += 1) {
      const char = source[index]
      if (inString) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') inString = false
        continue
      }
      if (char === '"') inString = true
      else if (char === '{') depth += 1
      else if (char === '}') {
        depth -= 1
        if (depth === 0) {
          const candidate = source.slice(start, index + 1)
          try {
            const parsed = JSON.parse(candidate)
            if (parsed && typeof parsed === 'object'
              && ('verdict' in parsed || 'summary' in parsed || 'evidence' in parsed)) {
              return parsed
            }
          } catch {
            // 候选片段不是完整 JSON，继续找下一个 “{”。
          }
          break
        }
      }
    }
  }
  return null
}

function normalizeEvidence(value) {
  if (!Array.isArray(value)) return []
  const evidence = []
  for (const item of value.slice(0, 5)) {
    if (typeof item === 'string') {
      const quote = clip(item, 300)
      if (quote) evidence.push({ quote })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const entry = {
      file: clip(item.file ?? item.path, 200),
      line: Number.isInteger(Number(item.line)) && Number(item.line) > 0 ? Number(item.line) : null,
      quote: clip(item.quote ?? item.text, 300),
      command: clip(item.command, 200),
      output: clip(item.output, 300),
      note: clip(item.note, 200),
    }
    if (entry.file || entry.quote || entry.command || entry.output || entry.note) evidence.push(entry)
  }
  return evidence
}

export function parseVerdict(text) {
  const raw = String(text ?? '').trim()
  const parsed = findJsonObject(raw)
  if (!parsed) {
    return {
      verdict: 'unknown',
      summary: clip(raw, 400) || '验证者没有返回可解析的 JSON',
      evidence: [],
      commands: [],
      changedFiles: [],
      parsed: false,
      note: '结果不是约定的 JSON：无法确认结论',
    }
  }

  let verdict = normalizeVerdict(parsed.verdict)
  const evidence = normalizeEvidence(parsed.evidence)
  const summary = clip(parsed.summary ?? parsed.reason, 400)
  const commands = stringList(parsed.commands, 5)
  const changedFiles = stringList(parsed.changedFiles, 20)
  let note = clip(parsed.note, 200)

  // “通过”必须有证据：只有结论没有原文，和模型自说自话没有区别。
  if (verdict === 'pass' && evidence.length === 0) {
    verdict = 'unknown'
    note = note ? `${note}；没有证据的 pass 不算通过` : '没有证据的 pass 不算通过'
  }

  return { verdict, summary, evidence, commands, changedFiles, parsed: true, note }
}

export function aggregateVerdicts(results) {
  const list = Array.isArray(results) ? results : []
  if (list.length === 0) return 'unknown'
  if (list.some(result => result?.verdict === 'fail')) return 'fail'
  if (list.some(result => result?.verdict !== 'pass')) return 'unknown'
  return 'pass'
}

function normalizeQuoteText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

// 核对 pass 证据里的 file/quote 是否能在真实磁盘文件里找到（纯函数，文件内容由调用方预读传入）。
// fileContents: Map<string, string|null>，key 为证据里的 file 原串，null 表示文件不存在、不可读或越界。
// 通过条件：至少一条带 quote 的文件证据在磁盘命中，且所有声明了 file 的证据项都不能失真。
// 忽略 line 微小偏差（模型数行号常差一两行），但必须能在该文件内容里找到 quote 原文。
export function assessEvidenceAuthenticity(evidence, fileContents) {
  const list = Array.isArray(evidence) ? evidence : []
  const fileEntries = list.filter(entry => entry && typeof entry.file === 'string' && entry.file)
  let verifiedCount = 0
  let mismatchCount = 0
  for (const entry of fileEntries) {
    const content = fileContents instanceof Map ? fileContents.get(entry.file) : fileContents?.[entry.file]
    const quote = normalizeQuoteText(entry.quote)
    if (typeof content !== 'string' || !quote || !normalizeQuoteText(content).includes(quote)) {
      mismatchCount += 1
    } else {
      verifiedCount += 1
    }
  }
  if (verifiedCount > 0 && mismatchCount === 0) return { ok: true, verifiedCount, reason: '' }
  const reason = fileEntries.length === 0
    ? 'pass 缺少可在工作区磁盘核对的文件原文证据（file + quote），证据不足降为 unknown'
    : mismatchCount > 0
      ? `pass 有 ${mismatchCount} 条文件证据在磁盘上核对失败（文件不存在、越界或 quote 与原文不符），降为 unknown`
      : 'pass 没有带非空原文引用且核对通过的文件证据，降为 unknown'
  return { ok: false, verifiedCount, reason }
}

// 用 git status 的前后差异判断“验证期间现场被改过没有”。
// 只比文本集合，不解释状态字母：任何新增/消失的行都算变化。
export function diffStatus(before, after) {
  const split = value => new Set(
    String(value ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean),
  )
  const first = split(before)
  const second = split(after)
  const added = [...second].filter(line => !first.has(line))
  const removed = [...first].filter(line => !second.has(line))
  return { changed: added.length > 0 || removed.length > 0, added: added.slice(0, 20), removed: removed.slice(0, 20) }
}

export function verifierPrompt(check, { cwd = '.', canRun = false }: any = {}) {
  const lines = [
    '你是独立验证者。只做核实，不修改任何文件，不安装依赖。',
    canRun ? '' : '不要执行命令、不要运行测试；只读文件与代码。',
    '',
    `要证明：${check.claim}`,
  ].filter(line => line !== '')
  if (check.how) lines.push(`建议方法：${check.how}`)
  if (check.expect) lines.push(`期望结果：${check.expect}`)
  if (check.files?.length) lines.push(`先看这些文件：${check.files.join(', ')}`)
  lines.push(`工作目录：${cwd}`)
  lines.push('')
  lines.push('只返回一个 JSON 对象（不要 markdown 代码围栏，不要额外文字）：')
  lines.push('{"verdict":"pass|fail|unknown","summary":"一句话结论","evidence":[{"file":"相对路径","line":12,"quote":"原文片段"}],"commands":[],"changedFiles":[]}')
  lines.push('规则：pass 必须至少有一条证据；没有证据给 unknown；证据必须是文件原文或命令输出，不能是推测；不要因为“看起来合理”就给 pass。')
  return lines.join('\n')
}

function formatEvidence(entry) {
  const where = [entry.file, entry.line].filter(Boolean).join(':')
  const body = entry.quote || entry.output || entry.command || entry.note || ''
  return `${where ? `${where} ` : ''}${body}`.trim()
}

export function renderVerifyReport({ overall, backend, results, durationMs = 0 }) {
  const list = Array.isArray(results) ? results : []
  const counts = { pass: 0, fail: 0, unknown: 0 }
  for (const result of list) counts[result.verdict] = (counts[result.verdict] ?? 0) + 1
  const seconds = Math.max(0, Math.round(durationMs / 100) / 10)
  const lines = [
    `Verify：${overall}（${list.length} 项：${counts.pass} pass / ${counts.fail} fail / ${counts.unknown} unknown；backend ${backend}；${seconds}s）`,
  ]

  for (const result of list) {
    lines.push(`- [${result.id}] ${result.verdict}${result.agent ? ` @${result.agent}` : ''} — ${result.claim}`)
    if (result.summary) lines.push(`  ${result.summary}`)
    if (result.note) lines.push(`  ! ${result.note}`)
    for (const entry of (result.evidence ?? []).slice(0, 3)) {
      lines.push(`  证据：${formatEvidence(entry)}`)
    }
  }

  // 机器可读的明细放在最后：模型要引用具体文件与行号时不用再解析上面的自然语言。
  lines.push('')
  lines.push(`DETAIL ${JSON.stringify({
    overall,
    backend,
    checks: list.map(result => ({
      id: result.id,
      verdict: result.verdict,
      agent: result.agent ?? null,
      summary: result.summary ?? '',
      note: result.note ?? '',
      evidence: (result.evidence ?? []).slice(0, 3),
    })),
  })}`)
  return lines.join('\n')
}

// 有上限的并发映射：结果按输入顺序返回，单个任务失败由 worker 自己兜住，
// 这里不因为一个检查失败就取消其它检查。
export async function mapLimit(items, limit, worker) {
  const list = Array.isArray(items) ? items : []
  if (list.length === 0) return []
  const size = Math.max(1, Math.min(Number(limit) || 1, list.length))
  const results = new Array(list.length)
  let cursor = 0
  const runners = Array.from({ length: size }, async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= list.length) return
      results[index] = await worker(list[index], index)
    }
  })
  await Promise.all(runners)
  return results
}
