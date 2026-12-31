
import { formatToolTimingSegments, inputTotalOf } from '../core/ledger.ts'
import { translateWebText } from './i18n.ts'
import { CURRENCY_SIGNS } from './format.ts'
import { defaultCurrencyForLanguage } from '../core/ledger.ts'
import { getLanguage } from '../core/i18n.ts'

export function el(tag, className?, text?) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

export function count(value) {
  return (Number(value) || 0).toLocaleString('en-US')
}

export function bytes(value) {
  const size = Number(value) || 0
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

export function duration(ms) {
  const value = Number(ms) || 0
  if (value < 1000) return `${Math.round(value)}ms`
  if (value < 60_000) return `${(value / 1000).toFixed(value < 10_000 ? 2 : 1)}s`
  return `${Math.floor(value / 60_000)}m${String(Math.round((value % 60_000) / 1000)).padStart(2, '0')}s`
}

export function money(cost) {
  if (!cost) return ''
  const currency = String(cost.currency || defaultCurrencyForLanguage(getLanguage())).toUpperCase()
  const sign = CURRENCY_SIGNS[currency]
  const value = `${cost.total >= 0.01 ? cost.total.toFixed(4) : cost.total.toFixed(6)}`
  return sign ? `${sign}${value}` : `${value} ${currency}`
}

export function cacheHitRate(usage) {
  if (!usage?.known) return null
  const cacheRead = Number(usage.cacheRead) || 0
  // 与 core/ledger.ts 同口径：总输入直接用 inputTotalOf（含老记录的口径自愈），不在这里另推一套。
  const total = inputTotalOf(usage)
  if (total === 0 && cacheRead === 0) return null
  if (total <= 0 || cacheRead <= 0) return 0
  return Math.min(1, cacheRead / total)
}

export function usageText(usage) {
  if (!usage?.known) return 'token 未提供'
  const cache = usage.cacheRead ? ` · cache ${count(usage.cacheRead)}` : ''
  const write = usage.cacheWrite ? ` · write ${count(usage.cacheWrite)}` : ''
  const rate = cacheHitRate(usage)
  const hit = rate === null ? '' : ` hit ${(rate * 100).toFixed(1)}%`
  return `in ${count(usage.input)} / out ${count(usage.output)}${cache}${write}${hit}`
}

export function short(text, max = 90) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export function chip(label, value, className = '') {
  const node = el('span', `chip ${className}`.trim())
  node.append(document.createTextNode(`${label} `), el('b', '', value))
  return node
}

function injectionBlock(injection) {
  const details = el('details', 'inject')
  const memory = injection.memory ?? {}
  const parts = [`注入 ${injection.sections?.length ?? 0} 段 · ${count(injection.systemTokens)} tok`]
  if (memory.count) parts.push(`memory ${memory.count}`)
  if ((injection.skills ?? []).length) parts.push(`skills ${injection.skills.length}`)
  if ((injection.mcp ?? []).length) parts.push(`mcp ${injection.mcp.length}`)
  details.append(el('summary', '', parts.join(' · ')))

  if ((injection.sections ?? []).length) {
    const table = el('table', 'sec')
    for (const section of injection.sections) {
      const row = el('tr')
      row.append(el('td', '', section.name), el('td', '', `${count(section.tokens)} tok`))
      table.append(row)
    }
    details.append(table)
  }

  if (memory.count) {
    details.append(el('p', 'block-head', `长期记忆 ${memory.count} 条${memory.truncated ? '（已截断）' : ''}`))
    const list = el('ul', 'memlist')
    for (const item of memory.items ?? []) {
      list.append(el('li', '', `#${item.index} ${item.date ? `[${item.date}] ` : ''}${item.text}`))
    }
    details.append(list)
  }

  for (const [label, names] of [['skills', injection.skills], ['mcp', injection.mcp]]) {
    if (!(names ?? []).length) continue
    const line = el('p', 'skillline')
    line.append(el('span', 'tag', label), document.createTextNode(` ${names.join(', ')}`))
    details.append(line)
  }
  return details
}

function toolBlock(item) {
  const call = item.call ?? {}
  const result = item.result
  const ok = result ? result.ok !== false : false
  const details = el('details', 'tool')

  const summary = el('summary')
  summary.append(el('span', `dot ${result ? (ok ? '' : 'err') : 'pending'}`.trim()))
  summary.append(el('span', 'tool-name', call.name ?? '?'))
  summary.append(el('span', 'tool-args', short(JSON.stringify(call.input ?? {}), 140)))
  summary.append(
    el(
      'span',
      'tool-meta',
      result ? `${ok ? 'ok' : '失败'} · ${bytes(result.bytes)} · ${formatToolTimingSegments(result, duration) ?? duration(result.durationMs)}` : '没有结果（任务中断）',
    ),
  )
  details.append(summary)

  const body = el('div', 'tool-body')
  if (call.reason) {
    const why = el('p', 'why')
    why.append(el('b', '', translateWebText('为什么：')), document.createTextNode(call.reason))
    body.append(why)
  }
  body.append(el('pre', 'json', JSON.stringify(call.input ?? {}, null, 2)))
  if (result) {
    body.append(el('pre', `result${ok ? '' : ' err'}`.trim(), result.error || result.preview || translateWebText('（空结果：没有匹配或没有输出）')))
  }
  details.append(body)
  return details
}

function compactBlock(event, ctx) {
  const box = el('div', 'compact')
  const head = el('p', 'compact-head')
  head.append(
    el('b', '', '上下文压缩'),
    document.createTextNode(` ~${count(event.before)} → ~${count(event.after)} tok · 摘要 ${event.removed} 条`),
  )
  box.append(head)
  for (const item of event.evicted ?? []) {
    if (!ctx.match(`${item.preview} ${item.role} ${item.kind}`)) continue
    const details = el('details', 'evicted')
    details.append(
      el('summary', '', `#${item.index + 1} ${item.role} / ${item.kind} · ${count(item.tokens)} tok · ${short(item.preview, 90)}`),
    )
    if (item.content) {
      const content = typeof item.content.content === 'string'
        ? item.content.content
        : (item.content.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
      const body = el('div', 'evicted-body')
      body.textContent = content || short(item.preview, 4000)
      details.append(body)
    }
    box.append(details)
  }
  return box
}

function roundBlock(round, ctx) {
  const tools = (round.tools ?? []).filter(item => {
    if (ctx.onlyErrors && item.result?.ok !== false) return false
    const haystack = `${item.call?.name} ${JSON.stringify(item.call?.input ?? {})} ${item.result?.preview} ${item.result?.error}`
    return ctx.match(haystack)
  })
  if ((ctx.query || ctx.onlyErrors) && tools.length === 0) return null

  const box = el('section', 'round')
  const head = el('div', 'round-head')
  head.append(el('span', 'round-no', `round ${round.round}`))
  const request = round.request ?? {}
  const response = round.response ?? {}
  head.append(
    el(
      'span',
      'round-meta',
      `${request.messages ?? '-'} msgs · ${count(request.messageTokens)} tok · ${request.toolCount ?? 0} tools · ${duration(response.durationMs)} · ${usageText(response.usage)}${response.cost ? ` · ${money(response.cost)}` : ''}`,
    ),
  )
  if (response.stopReason) head.append(el('span', 'tag', response.stopReason))
  box.append(head)

  if (response.said) box.append(el('div', 'said', response.said))
  for (const item of tools) box.append(toolBlock(item))
  for (const orphan of round.orphans ?? []) {
    box.append(el('p', 'why', `孤立结果：${orphan.name} · ${orphan.ok === false ? '失败' : 'ok'}`))
  }
  return box
}

export function turnCard(turn, ctx) {
  const card = el('article', 'turn')
  const head = el('header', 'turn-head')
  const line = el('div', 'turn-line')
  line.append(el('span', 'turn-no', `第 ${turn.turn} 轮`), el('span', 'turn-prompt', short(turn.prompt, 110)))
  const meta = [turn.at ? new Date(turn.at).toLocaleString() : '', turn.mode ? `mode ${turn.mode}` : '', usageText(turn.usage), money(turn.cost)]
    .filter(Boolean)
    .join(' · ')
  line.append(el('span', 'turn-meta', meta))
  head.append(line)
  if (String(turn.prompt ?? '').length > 110) {
    const details = el('details')
    details.append(el('summary', 'turn-sub', '完整请求'), el('p', 'turn-sub turn-prompt', turn.prompt))
    head.append(details)
  }
  card.append(head)

  const body = el('div', 'turn-body')
  if (turn.injection) {
    const block = el('div', 'block')
    block.append(injectionBlock(turn.injection))
    body.append(block)
  }

  for (const round of turn.rounds ?? []) {
    const node = roundBlock(round, ctx)
    if (node) body.append(node)
  }

  for (const event of turn.compactions ?? []) {
    const hit = (event.evicted ?? []).some(item => ctx.match(`${item.preview} ${item.role} ${item.kind}`))
    if ((ctx.query || ctx.onlyErrors) && !hit) continue
    body.append(compactBlock(event, ctx))
  }

  if (turn.end) {
    body.append(
      el(
        'p',
        'turn-end',
        `本轮结束：${turn.end.rounds ?? (turn.rounds ?? []).length} 轮 · ${duration(turn.end.durationMs)} · ${usageText(turn.end.usage)}${turn.end.cost ? ` · ${money(turn.end.cost)}` : ''} · ${turn.end.status ?? ''}`,
      ),
    )
  }

  if ((ctx.query || ctx.onlyErrors) && !body.querySelector('.round, .compact')) return null
  card.append(body)
  return card
}

export function renderTurns(container, turns, ctx) {
  if (turns.length === 0) {
    container.replaceChildren(
      el('div', 'empty', '这个会话还没有账本记录。下一轮对话开始后，注入内容、工具调用和压缩记录会出现在这里。'),
    )
    return 0
  }
  container.replaceChildren()
  let shown = 0
  for (const turn of turns) {
    if (ctx.turn !== 'all' && String(turn.turn) !== ctx.turn) continue
    const card = turnCard(turn, ctx)
    if (!card) continue
    shown++
    container.append(card)
  }
  if (shown === 0) container.append(el('div', 'empty', '没有匹配的记录。'))
  return shown
}
