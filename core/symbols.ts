// AI生成
export const MAX_SYMBOLS_PER_FILE = 2000
const MAX_SIGNATURE = 200

const FAMILIES = {
  js: {
    maxIndent: 2,
    skip: ['//', '*', '/*'],
    isExported: line => /^export\b/.test(line) || /^module\.exports\b/.test(line),
    rules: [
      [/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 'function'],
      [/^(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
      [/^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/, 'interface'],
      [/^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)/, 'type'],
      [/^(?:export\s+)?(?:declare\s+)?enum\s+([A-Za-z_$][\w$]*)/, 'enum'],
      [/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/, 'const', 0],
    ],
  },
  py: {
    maxIndent: 4,
    skip: ['#'],
    rules: [
      [/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'function'],
      [/^class\s+([A-Za-z_]\w*)/, 'class'],
    ],
  },
  go: {
    maxIndent: 0,
    skip: ['//'],
    isExported: (line, name) => /^[A-Z]/.test(name),
    rules: [
      [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, 'function'],
      [/^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/, 'type'],
      [/^(?:var|const)\s+([A-Za-z_]\w*)/, 'const'],
    ],
  },
  rs: {
    maxIndent: 0,
    skip: ['//'],
    rules: [
      [/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, 'function'],
      [/^(?:pub\s+)?(?:struct|enum|trait|mod)\s+([A-Za-z_]\w*)/, 'type'],
      [/^impl(?:<[^>]*>)?\s+(?:[\w:]+\s+for\s+)?([A-Za-z_][\w:]*)/, 'impl'],
    ],
  },
  jvm: {
    maxIndent: 2,
    skip: ['//', '*', '/*'],
    rules: [
      [/^(?:[\w@]+\s+)*?(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/, 'class'],
      [/^(?:[\w@]+\s+)*?object\s+([A-Za-z_]\w*)/, 'object'],
    ],
  },
  rb: {
    maxIndent: 4,
    skip: ['#'],
    rules: [
      [/^def\s+([A-Za-z_]\w*[?!=]?)/, 'function'],
      [/^(?:class|module)\s+([A-Za-z_]\w*)/, 'class'],
    ],
  },
  php: {
    maxIndent: 4,
    skip: ['//', '#', '*'],
    rules: [
      [/^(?:[\w]+\s+)*?function\s+([A-Za-z_]\w*)/, 'function'],
      [/^(?:[\w]+\s+)*?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/, 'class'],
    ],
  },
  sh: {
    maxIndent: 0,
    skip: ['#'],
    rules: [[/^([A-Za-z_]\w*)\s*\(\)\s*\{?/, 'function']],
  },
  md: {
    maxIndent: 3,
    skip: [],
    rules: [[/^(#{1,6})\s+(.+)$/, 'heading']],
  },
}

const EXT_FAMILY = new Map(
  Object.entries({
    '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'js', '.ts': 'js', '.tsx': 'js',
    '.mts': 'js', '.cts': 'js', '.vue': 'js', '.svelte': 'js',
    '.py': 'py', '.pyi': 'py', '.go': 'go', '.rs': 'rs',
    '.java': 'jvm', '.kt': 'jvm', '.kts': 'jvm', '.cs': 'jvm', '.scala': 'jvm',
    '.swift': 'jvm', '.c': 'jvm', '.h': 'jvm', '.cpp': 'jvm', '.cc': 'jvm', '.hpp': 'jvm',
    '.rb': 'rb', '.php': 'php', '.sh': 'sh', '.bash': 'sh', '.md': 'md', '.markdown': 'md',
  }),
)

export const SUPPORTED_EXTENSIONS = [...EXT_FAMILY.keys()]

export function familyOf(file) {
  const extension = String(file).match(/\.[^./\\]+$/)?.[0]?.toLowerCase()
  return EXT_FAMILY.get(extension) ?? null
}

export function toPosix(value) {
  return String(value).replace(/\\/g, '/')
}

// JS/TS 方法声明：类方法（含 private/static/async/get 等修饰符与 TS 返回类型）和对象字面量简写方法。
// 分组 1 是前缀（分隔符 + 修饰符），分组 2 是方法名，避免从行内后续内容倒推名称位置。
const JS_METHOD_PATTERN = /((?:^|[{};,\s])\s*(?:(?:public|private|protected|static|async|abstract|override|get|set)\s+)*(?:\*\s*)?)([A-Za-z_$][\w$]*)(?:<[^(){}]*>)?\s*\((?:[^()]|\([^()]*\))*\)\s*(?::\s*[^={};]+?)?\s*\{/g
const JS_NON_METHOD_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function', 'else', 'do', 'try', 'finally', 'return'])

function extractJsMethods(raw, lineNumber) {
  const found = []
  JS_METHOD_PATTERN.lastIndex = 0
  let match = JS_METHOD_PATTERN.exec(raw)
  while (match) {
    const name = match[2]
    const nameOffset = match.index + match[1].length
    // `function foo() {` / `async function foo()` 已由顶层 function 规则提取，不能重复算作 method。
    const looksLikeFunction = /\bfunction\s*\*?\s*$/.test(raw.slice(0, nameOffset))
    if (!JS_NON_METHOD_NAMES.has(name) && !looksLikeFunction) {
      found.push({
        name,
        kind: 'method',
        line: lineNumber,
        sig: raw.slice(nameOffset, nameOffset + MAX_SIGNATURE).trim(),
        exported: false,
      })
    }
    match = JS_METHOD_PATTERN.exec(raw)
  }
  return found
}

export function extractSymbols(body, family) {
  const spec = FAMILIES[family]
  if (!spec) return { symbols: [], lines: 0 }
  const symbols = []
  const lines = String(body ?? '').split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    if (symbols.length >= MAX_SYMBOLS_PER_FILE) break
    const raw = lines[index]
    if (raw.length > 400) continue
    const indent = raw.length - raw.trimStart().length
    const line = raw.trim()
    if (!line || spec.skip.some(prefix => line.startsWith(prefix))) continue
    for (const [pattern, kind, maxIndent] of spec.rules) {
      if (indent > (maxIndent ?? spec.maxIndent)) continue
      const match = line.match(pattern)
      if (!match) continue
      const name = kind === 'heading' ? match[2].trim() : match[1]
      symbols.push({
        name,
        kind,
        line: index + 1,
        sig: line.slice(0, MAX_SIGNATURE),
        exported: spec.isExported ? spec.isExported(line, name) : indent === 0,
      })
      break
    }
    if (family === 'js') {
      for (const method of extractJsMethods(raw, index + 1)) {
        if (symbols.length >= MAX_SYMBOLS_PER_FILE) break
        symbols.push(method)
      }
    }
  }
  return { symbols, lines: lines.length }
}
