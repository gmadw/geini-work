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
  }
  return { symbols, lines: lines.length }
}
