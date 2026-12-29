// 确定性 JSON 查询与聚合（JSONPath-lite + jq 风格管道），纯函数无 IO。
// 语法示例：
//   users[0].name          users[*].name        users[1:3]        users[-1]
//   users[?(@.age>=18)].name      ["a.b"].c      $.items[?(@.ok==true)]
// 管道：query 中用 | 串接阶段，或直接传 operation，例如：
//   items | sum(price)      users | length()     data.keys() 也支持 keys()

const FN_NAMES = new Set(['length', 'keys', 'values', 'type', 'sum', 'avg', 'min', 'max', 'unique', 'sort', 'reverse', 'first', 'last', 'flatten', 'pick'])
const MAX_INPUT_CHARS = 2_000_000

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function parseJsonInput(inputText) {
  if (typeof inputText !== 'string') throw new Error('input 必须是 JSON 文本字符串')
  if (!inputText.trim()) throw new Error('input 为空，请提供合法 JSON 文本或 file_path')
  if (inputText.length > MAX_INPUT_CHARS) throw new Error(`JSON 文本过大（${inputText.length} 字符，上限 ${MAX_INPUT_CHARS}），请缩小范围`)
  try {
    return JSON.parse(inputText)
  } catch (err) {
    const msg = err?.message ?? String(err)
    const posMatch = /position\s+(\d+)/i.exec(msg)
    const pos = posMatch ? Number(posMatch[1]) : 0
    const start = Math.max(0, pos - 40)
    const snippet = inputText.slice(start, Math.min(inputText.length, pos + 40))
    const line = inputText.slice(0, pos).split('\n').length
    throw new Error(`JSON 解析失败：${msg}（约第 ${line} 行附近：${JSON.stringify(snippet)}）。请先用 Read 查看原始文本确认结构。`)
  }
}

function splitPipeline(query) {
  const parts = []
  let cur = ''
  let depth = 0
  let quote = ''
  for (let i = 0; i < query.length; i++) {
    const ch = query[i]
    if (quote) {
      cur += ch
      if (ch === '\\') { cur += query[i + 1] ?? ''; i++ }
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === '[' || ch === '(') depth++
    else if (ch === ']' || ch === ')') depth--
    if (ch === '|' && depth === 0) { parts.push(cur.trim()); cur = '' }
    else cur += ch
  }
  parts.push(cur.trim())
  return parts.filter((part, idx) => part !== '' || parts.length === 1 && idx === 0)
}

function findBracketEnd(text, openIndex) {
  let quote = ''
  let depth = 0
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  throw new Error(`缺少闭合中括号 "]"（位置 ${openIndex + 1}）`)
}

function parseFilter(inner) {
  const body = inner.replace(/^\?\(\s*/, '').replace(/\s*\)$/, '')
  const m = /^\s*@?([a-zA-Z0-9_$.\[\]"'\s-]+?)\s*(==|!=|<=|>=|<|>)\s*([\s\S]+?)\s*$/.exec(body)
  if (!m) throw new Error(`无法解析过滤条件 "${inner}"，正确形式如 [?(@.age>=18)] 或 [?(@.status=="active")]`)
  const pathKeys = m[1].trim().replace(/^\./, '').split(/[.\[\]]/).map(k => k.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
  if (!pathKeys.length) throw new Error(`过滤路径为空：${inner}`)
  const rhsRaw = m[3].trim()
  let rhs
  if (rhsRaw.startsWith("'") && rhsRaw.endsWith("'")) rhs = rhsRaw.slice(1, -1)
  else {
    try { rhs = JSON.parse(rhsRaw) } catch { throw new Error(`过滤条件的比较值必须是合法 JSON 字面量（数字/双引号字符串/true/false/null），收到：${rhsRaw}`) }
  }
  return { kind: 'filter', pathKeys, op: m[2], rhs }
}

function parseSelectors(stage) {
  let s = stage.trim()
  if (!s || s === '$' || s === '.') return []
  if (s.startsWith('$')) s = s.slice(1)
  const sels = []
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === '.') { i++; continue }
    if (ch === '[') {
      const end = findBracketEnd(s, i)
      const inner = s.slice(i + 1, end).trim()
      i = end + 1
      if (!inner) throw new Error('空下标 [] 不合法，要取全部元素请用 [*]')
      if (inner === '*') sels.push({ kind: 'wildcard' })
      else if (inner.startsWith('?')) sels.push(parseFilter(inner))
      else if (inner.startsWith('"') || inner.startsWith("'")) {
        const key = inner.startsWith("'") ? inner.slice(1, -1) : (() => { try { return JSON.parse(inner) } catch { throw new Error(`下标字符串未闭合或转义错误：[${inner}]`) } })()
        sels.push({ kind: 'key', key: String(key) })
      } else if (inner.includes(':')) {
        const [a, b, extra] = inner.split(':')
        if (extra !== undefined) throw new Error(`不支持步长切片 "[${inner}]"，只支持 [start:end]`)
        const parseIdx = t => { const v = t.trim(); if (!v) return undefined; if (!/^-?\d+$/.test(v)) throw new Error(`切片索引必须是整数：${v}`); return Number(v) }
        sels.push({ kind: 'slice', start: parseIdx(a), end: parseIdx(b ?? '') })
      } else if (/^-?\d+$/.test(inner)) {
        sels.push({ kind: 'index', index: Number(inner) })
      } else {
        throw new Error(`不支持的下标 "[${inner}]"（支持 [0]、[-1]、[start:end]、[*]、["key"]、[?(@.k>=v)]）`)
      }
      continue
    }
    const m = /^[^.[\]]+/.exec(s.slice(i))
    sels.push({ kind: 'key', key: m[0].trim() })
    i += m[0].length
  }
  return sels
}

function getSubPath(value, keys) {
  let cur = value
  for (const key of keys) {
    if (cur === null || cur === undefined) return undefined
    if (typeof cur !== 'object') return undefined
    cur = cur[key]
  }
  return cur
}

function compareFilter(left, op, right) {
  if (op === '==') return left === right
  if (op === '!=') return left !== right
  if (typeof left !== 'number' || typeof right !== 'number') return false
  if (op === '<') return left < right
  if (op === '<=') return left <= right
  if (op === '>') return left > right
  if (op === '>=') return left >= right
  return false
}

function applySelector(value, sel) {
  if (sel.kind === 'wildcard') {
    if (Array.isArray(value)) return value.slice()
    if (isObj(value)) return Object.values(value)
    throw new Error(`[*] 只能用于数组或对象，当前是 ${typeof value}`)
  }
  if (sel.kind === 'index') {
    if (!Array.isArray(value)) throw new Error(`下标 [${sel.index}] 只能用于数组，当前是 ${value === null ? 'null' : typeof value}（是否先选中了某个字段？）`)
    const real = sel.index < 0 ? value.length + sel.index : sel.index
    if (real < 0 || real >= value.length) throw new Error(`数组下标 [${sel.index}] 越界：当前数组长度为 ${value.length}`)
    return value[real]
  }
  if (sel.kind === 'slice') {
    if (!Array.isArray(value)) throw new Error(`切片 [start:end] 只能用于数组，当前不是数组`)
    return value.slice(sel.start, sel.end)
  }
  if (sel.kind === 'filter') {
    if (!Array.isArray(value)) throw new Error(`过滤 [?(@...)] 只能用于数组，当前不是数组`)
    return value.filter(item => compareFilter(getSubPath(item, sel.pathKeys), sel.op, sel.rhs))
  }
  if (sel.kind === 'key') {
    // 对数组做字段选择自动逐元素取值（users[*].name 与 users.name 都可用）。
    if (Array.isArray(value)) {
      const out = []
      for (const item of value) {
        if (isObj(item) && sel.key in item && item[sel.key] !== undefined) out.push(item[sel.key])
      }
      return out
    }
    if (isObj(value)) {
      if (!(sel.key in value)) throw new Error(`对象中不存在字段 "${sel.key}"（可用字段：${Object.keys(value).slice(0, 20).join(', ') || '(空对象)'}）`)
      return value[sel.key]
    }
    throw new Error(`不能在 ${value === null ? 'null' : typeof value} 上取字段 "${sel.key}"`)
  }
  return value
}

function numbersFrom(value, field) {
  let arr = value
  if (isObj(value) && field && Array.isArray(value[field])) arr = value[field]
  if (!Array.isArray(arr)) throw new Error('数值聚合要求当前值是数字数组')
  const nums = arr.map(item => {
    if (field && isObj(item)) return item[field]
    return item
  })
  for (const n of nums) {
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`聚合遇到非数字元素：${JSON.stringify(n)}`)
  }
  return nums
}

function parseArgsList(rawText) {
  const text = String(rawText ?? '').trim()
  if (!text) return []
  try { return JSON.parse(`[${text}]`) } catch { return text.split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')) }
}

export function applyJsonFunction(value, name, args = []) {
  const trimmedName = String(name).trim()
  const rawArgsMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\((.*)\)$/.exec(trimmedName)
  const fn = rawArgsMatch ? rawArgsMatch[1] : trimmedName.replace(/\(.*$/, '')
  const parsedArgs = rawArgsMatch ? parseArgsList(rawArgsMatch[2]) : (Array.isArray(args) ? args : [args])

  if (!FN_NAMES.has(fn)) throw new Error(`未知查询函数 "${fn}"（支持：${[...FN_NAMES].join(', ')}）`)
  switch (fn) {
    case 'length':
      if (typeof value === 'string' || Array.isArray(value)) return value.length
      if (isObj(value)) return Object.keys(value).length
      throw new Error(`length 不支持 ${typeof value} 类型`)
    case 'keys': if (!isObj(value) && !Array.isArray(value)) throw new Error('keys 需要对象或数组'); return Object.keys(value)
    case 'values': if (!isObj(value) && !Array.isArray(value)) throw new Error('values 需要对象或数组'); return Object.values(value)
    case 'type': return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
    case 'sum': { const nums = numbersFrom(value, parsedArgs[0]); return Number(nums.reduce((a, b) => a + b, 0).toPrecision(14)) }
    case 'avg': { const nums = numbersFrom(value, parsedArgs[0]); return nums.length ? Number((nums.reduce((a, b) => a + b, 0) / nums.length).toPrecision(14)) : null }
    case 'min': { const nums = numbersFrom(value, parsedArgs[0]); return nums.length ? Math.min(...nums) : null }
    case 'max': { const nums = numbersFrom(value, parsedArgs[0]); return nums.length ? Math.max(...nums) : null }
    case 'unique': {
      if (!Array.isArray(value)) throw new Error('unique 需要数组')
      const seen = new Set()
      const out = []
      for (const item of value) { const k = JSON.stringify(item); if (!seen.has(k)) { seen.add(k); out.push(item) } }
      return out
    }
    case 'sort': {
      if (!Array.isArray(value)) throw new Error('sort 需要数组')
      const desc = parsedArgs[0] === 'desc' || parsedArgs[0] === -1
      const out = value.slice().sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'en')))
      return desc ? out.reverse() : out
    }
    case 'reverse': if (!Array.isArray(value) && typeof value !== 'string') throw new Error('reverse 需要数组或字符串'); return typeof value === 'string' ? [...value].reverse().join('') : value.slice().reverse()
    case 'first': if (!Array.isArray(value)) throw new Error('first 需要数组'); return value[0]
    case 'last': if (!Array.isArray(value)) throw new Error('last 需要数组'); return value[value.length - 1]
    case 'flatten': if (!Array.isArray(value)) throw new Error('flatten 需要数组'); return value.flat(1)
    case 'pick': {
      const keys = Array.isArray(parsedArgs[0]) ? parsedArgs[0].map(String) : parsedArgs.map(String)
      if (!keys.length) throw new Error('pick 需要至少一个字段名参数，例如 pick(name,age)')
      const one = obj => { if (!isObj(obj)) throw new Error('pick 只能用于对象或对象数组'); const o = {}; for (const k of keys) if (k in obj) o[k] = obj[k]; return o }
      return Array.isArray(value) ? value.map(one) : one(value)
    }
  }
  return value
}

function runStage(value, stage) {
  const trimmed = stage.trim()
  if (!trimmed || trimmed === '$' || trimmed === '.') return value
  const fnMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\(([^)]*)\)$/.exec(trimmed)
  if (fnMatch && FN_NAMES.has(fnMatch[1])) {
    const argsText = fnMatch[2].trim()
    return applyJsonFunction(value, fnMatch[1], parseArgsList(argsText))
  }
  let cur = value
  for (const sel of parseSelectors(trimmed)) cur = applySelector(cur, sel)
  return cur
}

export function queryJsonText(inputText, { query = '', operation = '', args = [], raw = false, maxOutputChars = 20000 } = {}) {
  let value = parseJsonInput(inputText)
  const stages = splitPipeline(String(query ?? '').trim())
  for (const stage of stages) value = runStage(value, stage)
  if (operation) {
    const opName = String(operation).trim()
    if (!FN_NAMES.has(opName)) throw new Error(`未知 operation "${opName}"（支持：${[...FN_NAMES].join(', ')}）`)
    value = applyJsonFunction(value, opName, Array.isArray(args) ? args : [args])
  }
  if (raw && typeof value === 'string') return value
  if (value === undefined) return '(no match) 查询结果为 undefined（没有命中内容；检查字段名、数组下标或过滤条件）'
  let out = JSON.stringify(value, null, 2)
  if (out === undefined) out = String(value)
  const cap = Number.isInteger(maxOutputChars) && maxOutputChars >= 100 ? maxOutputChars : 20000
  if (out.length > cap) return `${out.slice(0, cap)}\n...[输出已截断：共 ${out.length} 字符，仅显示前 ${cap}；请加字段/过滤/切片缩小范围]`
  return out
}
