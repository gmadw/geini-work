// 符号提取的纯逻辑：语言规则表 + 行首声明扫描。不读文件、不写缓存，便于单独验证。
// 精度优先：只收声明（函数 / 类 / 接口 / 类型 / 常量 / 标题），不收方法体内部。

import path from 'node:path'

export const MAX_SYMBOLS_PER_FILE = 2000
const MAX_SIGNATURE = 200

// 每个语言家族一组「行首声明」正则。maxIndent 用来把函数体里的局部声明挡在外面：
// 缩进超过阈值的 const/let 不收，否则一个文件能刷出上百条噪音。
// 规则第三项可以单独覆盖 maxIndent（JS 的变量声明只收顶层）。
const FAMILIES = {
  js: {
    maxIndent: 2,
    skip: ['//', '*', '/*'],
    // JS 只有带 export 的才算对外可见；顶层但没 export 的 const 不该出现在 repo-map 的导出名里。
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
    // Go 靠首字母大小写决定可见性。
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
    '.py': 'py', '.pyi': 'py',
    '.go': 'go',
    '.rs': 'rs',
    '.java': 'jvm', '.kt': 'jvm', '.kts': 'jvm', '.cs': 'jvm', '.scala': 'jvm',
    '.swift': 'jvm', '.c': 'jvm', '.h': 'jvm', '.cpp': 'jvm', '.cc': 'jvm', '.hpp': 'jvm',
    '.rb': 'rb',
    '.php': 'php',
    '.sh': 'sh', '.bash': 'sh',
    '.md': 'md', '.markdown': 'md',
  }),
)

export const SUPPORTED_EXTENSIONS = [...EXT_FAMILY.keys()]

export function familyOf(file) {
  return EXT_FAMILY.get(path.extname(String(file)).toLowerCase()) ?? null
}

// 缓存键与输出统一用正斜杠：Windows 的 path.relative 给反斜杠，模型读起来像转义符，
// 前缀过滤也会因为分隔符不一致而漏匹配。
export function toPosix(value) {
  return String(value).replace(/\\/g, '/')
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
      // 标题用整行做名字，声明用捕获到的标识符。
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
  }
  return { symbols, lines: lines.length }
}
