// AI生成
const CODE_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'])
const IMPORT_PATTERN = /(?:\bimport\s*(?:[^'";]*?\sfrom\s*)?|\bexport\s+[^'";]*?\sfrom\s*|\brequire\s*\()\s*['"](\.[^'"]+)['"]/g

function extensionOf(file) {
  const match = String(file).match(/\.[^./\\]+$/)
  return match?.[0]?.toLowerCase() ?? ''
}

function lineAt(text, offset) {
  return text.slice(0, Math.max(0, offset)).split('\n').length
}

function jsonDiagnostic(text, file) {
  try {
    JSON.parse(text)
    return []
  } catch (error) {
    const position = Number(error.message.match(/position\s+(\d+)/i)?.[1])
    const line = Number.isInteger(position) ? lineAt(text, position) : null
    return [{ key: `json:${error.message}`, line, message: `JSON 无法解析：${error.message}` }]
  }
}

// 基于上一个有效 token 区分正则与除法：控制流右括号（if (...) 等）后可接正则语句，普通 ) ] 与标识符/数字后则是除号。
const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with', 'switch', 'catch'])
const REGEX_PREFIX_KEYWORDS = new Set(['return', 'case', 'throw', 'typeof', 'delete', 'void', 'yield', 'await', 'in', 'of', 'instanceof', 'new', 'else', 'do'])
const REGEX_PREFIX_PUNCTS = new Set([
  '(', '[', '{', '=', ':', ';', ',', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~', '<', '>',
  '&&', '||', '??', '==', '===', '!=', '!==', '<=', '>=', '=>', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '<<', '>>', '>>>', '**', '**=', '<<=', '>>=', '...',
])
const WORD_TOKEN = /[A-Za-z_$][\w$]*/y
const NUMBER_TOKEN = /\d[\w.]*/y
const REGEX_FLAGS = /[dgimsuvy]*/y
const OP_TOKEN = /(?:===|!==|>>>|<<=|>>=|&&=|\|\|=|\?\?=|\*\*=|=>|==|!=|<=|>=|&&|\|\||\?\?|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<|>>|\*\*|\.\.\.)/y

function matchSticky(regex, text, index) {
  regex.lastIndex = index
  const found = regex.exec(text)
  return found && found.index === index ? found[0] : null
}

function regexCanStart(lastToken) {
  if (!lastToken || lastToken === 'control)') return true
  if (REGEX_PREFIX_KEYWORDS.has(lastToken)) return true
  return REGEX_PREFIX_PUNCTS.has(lastToken)
}

export function bracketDiagnostics(text) {
  const source = String(text ?? '')
  const pairs = { ')': '(', ']': '[', '}': '{' }
  const stack = []
  let quote = null
  let escaped = false
  let lineComment = false
  let blockComment = false
  let regex = false
  let regexClass = false
  let lastToken = ''
  const issues = []
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    const next = source[index + 1]
    if (lineComment) {
      if (char === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (char === '*' && next === '/') { blockComment = false; index += 1 }
      continue
    }
    if (quote) {
      if (escaped) { escaped = false; continue }
      if (char === '\\') { escaped = true; continue }
      if (char === quote) { lastToken = quote === '`' ? 'template' : 'string'; quote = null; continue }
      // 残缺普通字符串按换行恢复（模板字符串允许跨行），避免把后续代码括号吞进字符串。
      if (char === '\n' && quote !== '`') { quote = null; lastToken = 'string' }
      continue
    }
    if (regex) {
      if (escaped) { escaped = false; continue }
      if (char === '\\') { escaped = true; continue }
      if (char === '\n') { regex = false; regexClass = false; lastToken = 'regex'; continue }
      if (char === '[') regexClass = true
      else if (char === ']') regexClass = false
      else if (char === '/' && !regexClass) {
        regex = false
        lastToken = 'regex'
        const flags = matchSticky(REGEX_FLAGS, source, index + 1)
        if (flags) index += flags.length
      }
      continue
    }
    if (/\s/.test(char)) continue
    if (char === '/' && next === '/') { lineComment = true; index += 1; continue }
    if (char === '/' && next === '*') { blockComment = true; index += 1; continue }
    if (char === '/' && regexCanStart(lastToken)) { regex = true; regexClass = false; escaped = false; continue }
    if (char === '"' || char === "'" || char === '`') { quote = char; escaped = false; continue }
    const word = matchSticky(WORD_TOKEN, source, index)
    if (word) { lastToken = word; index += word.length - 1; continue }
    const num = matchSticky(NUMBER_TOKEN, source, index)
    if (num) { lastToken = 'number'; index += num.length - 1; continue }
    if ('([{'.includes(char)) {
      stack.push({ char, index, control: char === '(' && CONTROL_PAREN_KEYWORDS.has(lastToken) })
      lastToken = char
      continue
    }
    if (pairs[char]) {
      const open = stack.pop()
      if (!open || open.char !== pairs[char]) {
        issues.push({ key: `bracket:unexpected:${char}`, line: lineAt(source, index), message: `括号不配对：多余的 ${char}` })
        if (open) stack.push(open)
      }
      lastToken = char === ')' && open?.control ? 'control)' : char
      continue
    }
    const token = matchSticky(OP_TOKEN, source, index) || char
    if (token === '++' || token === '--') {
      lastToken = ['number', 'string', 'template', 'regex', 'value', ')', ']', 'control)'].includes(lastToken) ? 'value' : token
    } else {
      lastToken = token
    }
    index += token.length - 1
  }
  for (const open of stack.slice(-3)) {
    issues.push({ key: `bracket:unclosed:${open.char}`, line: lineAt(source, open.index), message: `括号不配对：${open.char} 未闭合` })
  }
  return issues
}

export function relativeImportSpecifiers(text) {
  return [...text.matchAll(IMPORT_PATTERN)].map(match => ({ specifier: match[1], line: lineAt(text, match.index) }))
}

export function staticTextDiagnostics({ file, text, importExists = null }) {
  const extension = extensionOf(file)
  if (extension === '.json') return jsonDiagnostic(text, file)
  if (!CODE_EXTENSIONS.has(extension)) return []
  const issues = bracketDiagnostics(text)
  if (typeof importExists === 'function') {
    for (const item of relativeImportSpecifiers(text)) {
      const status = importExists(item.specifier)
      if (status === true) continue
      issues.push({
        key: `import:${item.specifier}:${status}`,
        line: item.line,
        message: status === 'extension'
          ? `相对导入 ${item.specifier} 缺少项目要求的 .ts / .mts 扩展名`
          : `相对导入 ${item.specifier} 找不到目标文件`,
      })
    }
  }
  return issues
}

export function newDiagnostics(before, after) {
  const existing = new Map()
  for (const item of before) existing.set(item.key, (existing.get(item.key) ?? 0) + 1)
  return after.filter(item => {
    const count = existing.get(item.key) ?? 0
    if (count <= 0) return true
    existing.set(item.key, count - 1)
    return false
  })
}

export function formatDiagnostics(file, issues) {
  if (!issues.length) return ''
  const lines = issues.slice(0, 8).map(issue => `- ${issue.line ? `line ${issue.line}: ` : ''}${issue.message}`)
  return `\n\n[static diagnostics: ${file}]\n${lines.join('\n')}${issues.length > 8 ? `\n- 另有 ${issues.length - 8} 项，请先修复以上问题后重查。` : ''}`
}
