// 输出侧凭据脱敏与自定义正则防护（纯函数、平台无关）：
// 1. redactOutputSecrets：高置信密钥表 + KEY=value 赋值 + URL 凭据参数 + 宿主真实密钥值；
// 2. regexSafetyProblem：编译期拒绝嵌套量词等高危 ReDoS 结构；
// 3. scanPolicyPattern：分块限长扫描，块间重叠防跨块漏检，超预算如实标 truncated。

import { redactToolSecrets } from './tool-output.ts'

// URL 查询参数里的凭据：?token=longvalue / &api_key=… 这类最容易随"调试链接"外泄。
const URL_CREDENTIAL_RE = /([?&](?:token|api[_-]?key|secret|password|passwd|auth|signature|sig|x-amz-signature)=)([A-Za-z0-9._~%+-]{16,})/gi

export const POLICY_REGEX_LIMITS = Object.freeze({
  maxPatternChars: 500,
  chunkChars: 16_384,
  overlapChars: 256,
  maxScanChars: 512 * 1024,
})

// 输出侧凭据替换：高置信密钥表 + KEY=value 赋值 + URL 凭据参数 + 宿主真实密钥值。
export function redactOutputSecrets(text, secrets = []) {
  const source = String(text ?? '')
  let value = redactToolSecrets(source, secrets)
  value = value.replace(URL_CREDENTIAL_RE, (_full, prefix) => `${prefix}<redacted>`)
  return { text: value, changed: value !== source }
}

// 编译期静态分析：拒绝会导致灾难性回溯（ReDoS）的高危结构（嵌套量词，如 (a+)+ / (?:\w*)* / (a{1,})+）。
// 不依赖运行环境，纯字符扫描；语法错误仍交给 new RegExp 报错。
export function regexSafetyProblem(source) {
  const pattern = String(source ?? '')
  const stack: Array<{ quantified: boolean }> = []
  let i = 0
  let lastGroupInnerQuantifier = false
  let lastWasQuantifier = false
  const markQuantifier = () => {
    const frame = stack[stack.length - 1]
    if (frame) frame.quantified = true
  }
  const skipClass = start => {
    let j = start + 1
    if (pattern[j] === '^') j += 1
    if (pattern[j] === ']') j += 1
    while (j < pattern.length && pattern[j] !== ']') {
      if (pattern[j] === '\\') j += 1
      j += 1
    }
    return Math.min(pattern.length, j + 1)
  }
  while (i < pattern.length) {
    const ch = pattern[i]
    if (ch === '\\') {
      i += 2
      lastGroupInnerQuantifier = false
      lastWasQuantifier = false
      continue
    }
    if (ch === '[') {
      i = skipClass(i)
      lastGroupInnerQuantifier = false
      lastWasQuantifier = false
      continue
    }
    if (ch === '(') {
      i += 1
      if (pattern[i] === '?') {
        i += 1
        if (pattern[i] === '<' && (pattern[i + 1] === '=' || pattern[i + 1] === '!')) i += 2
        else if (pattern[i] === ':' || pattern[i] === '=' || pattern[i] === '!') i += 1
        else if (pattern[i] === '<') {
          while (i < pattern.length && pattern[i] !== '>') i += 1
          i += 1
        }
      }
      stack.push({ quantified: false })
      lastGroupInnerQuantifier = false
      lastWasQuantifier = false
      continue
    }
    if (ch === ')') {
      const frame = stack.pop()
      i += 1
      lastGroupInnerQuantifier = Boolean(frame?.quantified)
      lastWasQuantifier = false
      continue
    }
    if (ch === '*' || ch === '+' || ch === '?') {
      if (lastWasQuantifier) {
        // 连续量词本来就是非法正则，交给 RegExp 报语法错误。
        i += 1
        continue
      }
      if (lastGroupInnerQuantifier) return '量词嵌套（内层已重复的表达式又加了量词，例如 (a+)+），外部输入可触发灾难性回溯（ReDoS）'
      markQuantifier()
      i += 1
      if (pattern[i] === '?') i += 1
      lastGroupInnerQuantifier = false
      lastWasQuantifier = true
      continue
    }
    if (ch === '{') {
      const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i))
      if (match) {
        if (lastWasQuantifier) {
          i += match[0].length
          continue
        }
        if (lastGroupInnerQuantifier) return '量词嵌套（内层已重复的表达式又加了量词，例如 (a+){2,}），外部输入可触发灾难性回溯（ReDoS）'
        markQuantifier()
        i += match[0].length
        if (pattern[i] === '?') i += 1
        lastGroupInnerQuantifier = false
        lastWasQuantifier = true
        continue
      }
    }
    // 普通字符与锚点/分支都重置"前一个原子"的状态。
    i += 1
    lastGroupInnerQuantifier = false
    lastWasQuantifier = false
  }
  return null
}

function globalPattern(pattern) {
  if (!(pattern instanceof RegExp)) return null
  if (pattern.global) return pattern
  return new RegExp(pattern.source, `${pattern.flags}g`)
}

// 分块扫描正则：窗口 chunkChars、相邻窗口重叠 overlapChars，避免跨块匹配漏检；
// 输入超过 maxScanChars 时只扫前缀并如实标 truncated，防止超长外部文本把事件循环拖死。
export function scanPolicyPattern(pattern, content, limits: any = {}) {
  const text = String(content ?? '')
  const chunkChars = Math.max(64, Number(limits.chunkChars) || POLICY_REGEX_LIMITS.chunkChars)
  const overlap = Math.min(chunkChars - 1, Math.max(0, Number(limits.overlapChars ?? POLICY_REGEX_LIMITS.overlapChars)))
  const maxScan = Math.max(chunkChars, Number(limits.maxScanChars) || POLICY_REGEX_LIMITS.maxScanChars)
  const limit = Math.min(text.length, maxScan)
  const regex = globalPattern(pattern)
  if (!regex || !limit) return { matches: [], truncated: text.length > maxScan }
  const step = chunkChars - overlap
  const matches: Array<{ index: number; end: number; match: string }> = []
  let acceptedStart = 0
  for (let start = 0; start < limit; start += step) {
    const end = Math.min(text.length, limit, start + chunkChars)
    const window = text.slice(start, end)
    regex.lastIndex = 0
    let found
    let guard = 0
    while ((found = regex.exec(window)) !== null) {
      guard += 1
      if (guard > 10_000) break
      const length = found[0].length
      const absoluteStart = start + found.index
      if (length > 0 && absoluteStart >= acceptedStart) {
        matches.push({ index: absoluteStart, end: absoluteStart + length, match: found[0] })
        acceptedStart = absoluteStart + 1
      }
      regex.lastIndex = length === 0 ? found.index + 1 : found.index + length
    }
    if (end >= text.length || end >= maxScan) break
  }
  return { matches, truncated: text.length > maxScan }
}
