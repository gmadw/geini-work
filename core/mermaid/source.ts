// mermaid 源文本的前处理与图类型识别：去掉注释、指令、样式行，留下各解析器真正要读的语句。

const SKIP = /^(accTitle|accDescr|classDef|style|linkStyle|click|cssClass|updateElementStyle|updateRelStyle|updateLayoutConfig)\b/i
const DIRECTIVE = /^(config|init|theme|securityLevel|themeVariables|themeCSS|fontFamily)\b/i

export const TYPE_ALIASES = {
  graph: 'flowchart',
  flowchart: 'flowchart',
  sequencediagram: 'sequence',
  statediagram: 'state',
  'statediagram-v2': 'state',
  classdiagram: 'class',
  erdiagram: 'er',
  mindmap: 'mindmap',
  gantt: 'gantt',
  pie: 'pie',
  quadrantchart: 'quadrant',
  radar: 'radar',
  'radar-beta': 'radar',
  xychart: 'xy',
  'xychart-beta': 'xy',
  timeline: 'timeline',
  gitgraph: 'gitgraph',
  journey: 'journey',
  kanban: 'kanban',
  sankey: 'sankey',
  'sankey-beta': 'sankey',
  venn: 'venn',
  'venn-beta': 'venn',
  requirementdiagram: 'requirement',
  c4context: 'c4',
  c4container: 'c4',
  c4component: 'c4',
  c4dynamic: 'c4',
  c4deployment: 'c4',
  architecture: 'architecture',
  'architecture-beta': 'architecture',
  packet: 'packet',
  'packet-beta': 'packet',
  usecase: 'usecase',
  'usecase-beta': 'usecase',
}

export function prepare(source) {
  const raw = String(source ?? '').replace(/\r\n?/g, '\n').split('\n')
  const lines = []
  let front = false
  for (const line of raw) {
    const text = line.trim()
    if (!front && text === '---' && lines.length === 0) {
      front = true
      continue
    }
    if (front) {
      if (text === '---') front = false
      continue
    }
    if (!text) continue
    if (text.startsWith('%%')) continue
    if (SKIP.test(text) || DIRECTIVE.test(text)) continue
    // 保留缩进：看板用缩进区分列和卡片，解析器自己 trim。
    lines.push(line.replace(/\s+$/, ''))
  }
  return lines
}

export function detectType(lines, info) {
  const label = String(info ?? '').trim().toLowerCase().split(/\s+/)[0]
  if (label === 'mindmap') return 'mindmap'
  const first = String(lines[0] ?? '').trim()
  const token = first.split(/\s+/)[0].toLowerCase()
  if (TYPE_ALIASES[token]) return TYPE_ALIASES[token]
  if (label === 'mermaid' || label === '') {
    // 有些图把 title 写在第一行，往后找第一条能认出来的关键字。
    for (const line of lines.slice(1, 4)) {
      const head = line.trim().split(/\s+/)[0].toLowerCase()
      if (TYPE_ALIASES[head]) return TYPE_ALIASES[head]
    }
  }
  return null
}

export function stripTitle(lines) {
  let title = ''
  const rest = []
  for (const line of lines) {
    const match = /^title\s+(.+)$/i.exec(line)
    if (match) {
      title = match[1].trim()
      continue
    }
    rest.push(line)
  }
  return { title, lines: rest }
}

// `a, b` / `a["x"]` 这类并列节点：只在 & 和换行处拆，引号里的逗号不拆。
export function splitList(text) {
  const parts = []
  let current = ''
  let quote = ''
  for (const char of String(text ?? '')) {
    if (quote) {
      if (char === quote) quote = ''
      current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === '&') {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

export function splitQuoted(text, separator = ',') {
  return splitList(text.replace(new RegExp(`\\${separator}`, 'g'), '&'))
}