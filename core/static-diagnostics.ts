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

function regexCanStart(text, index) {
  const previous = text.slice(0, index).match(/(\S)\s*$/)?.[1] ?? ''
  if (!previous || '([{=:;,!&|?+-*%^~<>'.includes(previous)) return true
  const keyword = text.slice(0, index).match(/([A-Za-z]+)\s*$/)?.[1]
  return ['return', 'case', 'throw', 'typeof', 'delete', 'void', 'yield', 'await'].includes(keyword)
}

export function bracketDiagnostics(text) {
  const pairs = { ')': '(', ']': '[', '}': '{' }
  const stack = []
  let quote = null
  let escaped = false
  let lineComment = false
  let blockComment = false
  let regex = false
  let regexClass = false
  const issues = []
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const next = text[index + 1]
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
      if (char === quote) quote = null
      continue
    }
    if (regex) {
      if (escaped) { escaped = false; continue }
      if (char === '\\') { escaped = true; continue }
      if (char === '[') regexClass = true
      else if (char === ']') regexClass = false
      else if (char === '/' && !regexClass) regex = false
      continue
    }
    if (char === '/' && next === '/') { lineComment = true; index += 1; continue }
    if (char === '/' && next === '*') { blockComment = true; index += 1; continue }
    if (char === '/' && regexCanStart(text, index)) { regex = true; regexClass = false; escaped = false; continue }
    if (char === '"' || char === "'" || char === '`') { quote = char; continue }
    if ('([{'.includes(char)) stack.push({ char, index })
    else if (pairs[char]) {
      const open = stack.pop()
      if (!open || open.char !== pairs[char]) {
        issues.push({ key: `bracket:unexpected:${char}`, line: lineAt(text, index), message: `括号不配对：多余的 ${char}` })
        if (open) stack.push(open)
      }
    }
  }
  for (const open of stack.slice(-3)) {
    issues.push({ key: `bracket:unclosed:${open.char}`, line: lineAt(text, open.index), message: `括号不配对：${open.char} 未闭合` })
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
