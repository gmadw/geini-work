import { highlight, languageFromLabel } from './highlight.ts'
import { copyText } from './clipboard.ts'
import { renderMermaid } from './mermaid.ts'
import { isMermaidSource } from '../core/mermaid/index.ts'
import { getLanguage } from '../core/i18n.ts'
import { defaultCurrencyForLanguage } from '../core/ledger.ts'

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*)/

// 流式期间每来一个 chunk 都会整块重画，超大代码块不能每次都重新切 token。
const MAX_HIGHLIGHT_CHARS = 64 * 1024
const MAX_HIGHLIGHT_TOKENS = 12000

const clip = text => (text.length > 120 ? `${text.slice(0, 119)}…` : text)

function inline(text) {
  const nodes = []
  for (const part of text.split(INLINE)) {
    if (!part) continue
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      const code = document.createElement('code')
      code.textContent = part.slice(1, -1)
      nodes.push(code)
    } else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      const strong = document.createElement('strong')
      strong.textContent = part.slice(2, -2)
      nodes.push(strong)
    } else {
      nodes.push(document.createTextNode(part))
    }
  }
  return nodes
}

export function splitRow(line) {
  let text = String(line ?? '').trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
  const cells = []
  let cell = ''
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (char === '\\' && text[i + 1] === '|') {
      cell += '|'
      i += 1
      continue
    }
    if (char === '|') {
      cells.push(cell.trim())
      cell = ''
      continue
    }
    cell += char
  }
  cells.push(cell.trim())
  return cells
}

const DELIMITER_CELL = /^:?-+:?$/

export function parseTable(lines) {
  if (!Array.isArray(lines) || lines.length < 2) return null
  const header = splitRow(lines[0])
  const delimiter = splitRow(lines[1])
  if (header.length !== delimiter.length || header.length === 0) return null
  if (!delimiter.every(cell => DELIMITER_CELL.test(cell))) return null
  const align = delimiter.map(cell => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return ''
  })
  const rows = lines.slice(2).map(line => {
    const cells = splitRow(line).slice(0, header.length)
    while (cells.length < header.length) cells.push('')
    return cells
  })
  return { align, header, rows }
}

const isTableRow = line => Boolean(line) && line.includes('|') && Boolean(line.trim())

function renderTable({ align, header, rows }) {
  const wrap = document.createElement('div')
  wrap.className = 'table-scroll'
  const table = document.createElement('table')

  const cell = (tag, text, column) => {
    const node = document.createElement(tag)
    node.append(...inline(text))
    if (align[column]) node.style.textAlign = align[column]
    return node
  }

  const head = document.createElement('thead')
  const headerRow = document.createElement('tr')
  header.forEach((text, column) => headerRow.append(cell('th', text, column)))
  head.append(headerRow)
  table.append(head)

  if (rows.length) {
    const body = document.createElement('tbody')
    for (const row of rows) {
      const tr = document.createElement('tr')
      row.forEach((text, column) => tr.append(cell('td', text, column)))
      body.append(tr)
    }
    table.append(body)
  }

  wrap.append(table)
  return wrap
}

// 纯函数：把围栏里的原文切成 token；认不出语言或块太大时返回 null，调用方退回纯文本。
export function fenceTokens(source, info) {
  const language = languageFromLabel(info)
  if (!language || source.length > MAX_HIGHLIGHT_CHARS) return null
  const tokens = highlight(source, language)
  if (tokens.length > MAX_HIGHLIGHT_TOKENS) return null
  return { language, tokens }
}

// 代码块右上角的复制按钮：流式重画会整块替换，按钮每次重建，残留的定时器无害。
function copyButton(text) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'block-action code-copy'
  button.textContent = '复制'
  button.title = '复制代码'
  button.setAttribute('aria-label', '复制代码')
  button.addEventListener('click', async () => {
    const ok = await copyText(text)
    button.textContent = ok ? '已复制' : '复制失败'
    button.classList.toggle('is-done', ok)
    setTimeout(() => {
      button.textContent = '复制'
      button.classList.remove('is-done')
    }, 1400)
  })
  return button
}

function codeBlock(source, info) {
  const label = String(info ?? '').trim().split(/\s+/)[0]
  const wrap = document.createElement('div')
  wrap.className = 'code-block'
  if (label) wrap.setAttribute('data-lang', label.toLowerCase())

  const head = document.createElement('div')
  head.className = 'block-head code-head'
  const name = document.createElement('span')
  name.className = 'code-lang'
  name.textContent = label.toLowerCase()
  head.append(name, copyButton(source))

  const pre = document.createElement('pre')
  const node = document.createElement('code')
  const tokens = fenceTokens(source, label)
  if (tokens) {
    for (const token of tokens.tokens) {
      if (token.type === 'plain') {
        node.append(document.createTextNode(token.text))
        continue
      }
      const span = document.createElement('span')
      span.className = `tok-${token.type}`
      span.textContent = token.text
      node.append(span)
    }
  } else {
    node.textContent = source
  }
  pre.append(node)
  wrap.append(head, pre)
  return wrap
}

export function renderProse(text) {
  const fragment = document.createDocumentFragment()
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  let paragraph = []
  let list = null
  let code = null

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    const p = document.createElement('p')
    p.append(...inline(paragraph.join('\n')))
    fragment.append(p)
    paragraph = []
  }
  const flushList = () => {
    if (list) fragment.append(list)
    list = null
  }
  const flushCode = () => {
    if (!code) return
    const source = code.lines.join('\n')
    const diagram = isMermaidSource(code.info, source) ? renderMermaid(source, code.info) : null
    fragment.append(diagram ?? codeBlock(source, code.info))
    code = null
  }
  const flushAll = () => {
    flushParagraph()
    flushList()
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (code) {
      if (line.trimStart().startsWith('```')) flushCode()
      else code.lines.push(line)
      continue
    }
    const fence = /^\s*```(.*)$/.exec(line)
    if (fence) {
      flushAll()
      code = { info: fence[1].trim(), lines: [] }
      continue
    }
    if (!line.trim()) {
      flushAll()
      continue
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) {
      flushAll()
      const level = Math.min(heading[1].length + 1, 4)
      const node = document.createElement(`h${level}`)
      node.append(...inline(heading[2]))
      fragment.append(node)
      continue
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || numbered) {
      flushParagraph()
      const tag = bullet ? 'ul' : 'ol'
      if (!list || list.tagName.toLowerCase() !== tag) {
        flushList()
        list = document.createElement(tag)
      }
      const li = document.createElement('li')
      li.append(...inline((bullet ?? numbered)[1]))
      list.append(li)
      continue
    }
    if (line.includes('|')) {
      const block = [line, lines[index + 1] ?? '']
      let end = index + 2
      while (end < lines.length && isTableRow(lines[end])) {
        block.push(lines[end])
        end += 1
      }
      const table = parseTable(block)
      if (table) {
        flushAll()
        fragment.append(renderTable(table))
        index = end - 1
        continue
      }
    }
    paragraph.push(line)
  }
  flushCode()
  flushAll()
  return fragment
}

export function toolLabel(input) {
  if (!input || typeof input !== 'object') return ''
  // 派发计划的输入是任务数组：把 id 和目标并排写出来，比留空有用得多。
  if (Array.isArray(input.tasks)) {
    const list = input.tasks.filter(task => task && typeof task === 'object').slice(0, 3)
    const parts = list.map(task => {
      const goal = String(task.goal ?? '').replace(/\s+/g, ' ').trim()
      const id = String(task.id ?? '').trim()
      return id && goal ? `${id} · ${goal}` : goal || id
    }).filter(Boolean)
    const more = input.tasks.length - list.length
    if (parts.length) return clip(`${parts.join(' ／ ')}${more > 0 ? ` ／ +${more}` : ''}`)
  }
  const value = input.command ?? input.file_path ?? input.pattern ?? input.description ?? input.name ?? input.query ?? input.url ?? input.rev ?? input.project
  if (!value) return ''
  return clip(String(value).replace(/\s+/g, ' ').trim())
}

const DAY = 86_400_000

function sameDay(left, right) {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
}

export function relativeTime(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now())
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const diff = now.getTime() - date.getTime()
  if (diff < 60_000) return '刚刚'
  if (sameDay(now, date)) return timeOfDay(date)
  if (diff < 2 * DAY) return '昨天'
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} 天`
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}

export function groupLabel(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now())
  if (Number.isNaN(date.getTime())) return '更早'
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const time = date.getTime()
  if (time >= startOfToday) return '今天'
  if (time >= startOfToday - DAY) return '昨天'
  if (time >= startOfToday - 6 * DAY) return '本周'
  return '更早'
}

export function timeOfDay(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now())
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

// 回答末尾那一行的数字：速率保留一位小数（够快时取整），费用按量级给 2–4 位小数，
// 太小的一律显示成 0 会让人以为没花钱。
export function formatRate(rate) {
  const value = Number(rate)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} tok/s`
}

export const CURRENCY_SIGNS = { CNY: '¥', RMB: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥', HKD: 'HK$' }
// 没写币种时随界面语言：中文按人民币显示，英文按美元显示。
export const DEFAULT_CURRENCY = 'CNY'

export function formatCost(cost) {
  const total = Number(cost?.total)
  if (!Number.isFinite(total)) return ''
  const currency = String(cost?.currency ?? defaultCurrencyForLanguage(getLanguage())).toUpperCase()
  const sign = CURRENCY_SIGNS[currency]
  const digits = total >= 1 ? 2 : total >= 0.01 ? 3 : 4
  // 只收掉末尾多余的 0，至少留两位：$0.500 → $0.50，$0.0123 → $0.012。
  const value = total.toFixed(digits).replace(/(\.\d\d)0+$/, '$1')
  return sign ? `${sign}${value}` : `${value} ${currency}`
}

// 时间戳：今天只给时分，更早的补上月-日——这一行不需要完整日期。
export function stampTime(value) {
  const date = value instanceof Date ? value : new Date(value ?? '')
  if (Number.isNaN(date.getTime())) return ''
  const time = timeOfDay(date)
  if (!time) return ''
  if (sameDay(new Date(), date)) return time
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${month}-${day} ${time}`
}
