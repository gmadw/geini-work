
import { getLanguage } from '/core/i18n.ts'
import { formatToolTimingSegments } from '/core/ledger.ts'
import { initWebI18n, translateWebText } from './i18n.ts'
import { bytes, chip, count, duration, el, money, renderTurns, short, usageText } from './timeline-view.ts'

initWebI18n()
document.documentElement.lang = getLanguage() === 'en' ? 'en' : 'zh-CN'
document.title = translateWebText('geini · 决策账本')

const params = new URLSearchParams(location.search)
const sessionId = params.get('id') ?? ''
const token = params.get('token') ?? ''

const state = { data: null, mode: 'turns', turn: 'all', query: '', onlyErrors: false }

const els: any = {
  title: document.querySelector('#title'),
  sub: document.querySelector('#sub'),
  totals: document.querySelector('#totals'),
  frames: document.querySelector('#frames'),
  turnFilter: document.querySelector('#turn-filter'),
  search: document.querySelector('#search'),
  onlyErrors: document.querySelector('#only-errors'),
  note: document.querySelector('#note'),
  source: document.querySelector('#source'),
  reload: document.querySelector('#reload'),
  exportMd: document.querySelector('#export-md'),
  exportPatch: document.querySelector('#export-patch'),
  exportJson: document.querySelector('#export-json'),
  tabs: [...document.querySelectorAll('.tab')],
}

const ctx = {
  get query() {
    return state.query
  },
  get onlyErrors() {
    return state.onlyErrors
  },
  get turn() {
    return state.turn
  },
  match(text) {
    if (!state.query) return true
    return String(text ?? '').toLowerCase().includes(state.query.toLowerCase())
  },
}

function exportHref(format) {
  const query = new URLSearchParams({ format })
  if (sessionId) query.set('id', sessionId)
  if (token) query.set('token', token)
  return `/api/ledger?${query}`
}

async function request(path) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  const response = await fetch(path, { headers })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error || `${response.status} ${response.statusText}`)
  }
  return response.json()
}

function renderHeader() {
  const data = state.data
  els.title.textContent = `会话 ${data.session}`
  els.title.title = data.session
  els.sub.textContent = `${data.workspace || data.cwd || '未知工作区'} · ${data.model || '模型未知'}`
  els.source.textContent = data.session
  els.exportMd.href = exportHref('md')
  els.exportMd.download = `geini-${data.session}.md`
  els.exportPatch.href = exportHref('patch')
  els.exportPatch.download = `geini-${data.session}.diff`
  els.exportJson.href = exportHref('json')
  els.exportJson.download = `geini-${data.session}.json`

  const totals = data.totals ?? {}
  const peak = Math.max(0, ...(data.turns ?? []).map(turn => turn.injection?.systemTokens ?? 0))
  els.totals.replaceChildren(
    chip('轮次', count(data.turns?.length)),
    chip('模型调用', count(totals.rounds)),
    chip('工具调用', count(totals.tools)),
    chip('token', usageText(totals.usage)),
    ...(peak ? [chip('系统提示峰值', `${count(peak)} tok`)] : []),
    totals.cost ? chip('费用', money(totals.cost), 'cost') : chip('费用', '未配置单价'),
  )
}

function renderTurnFilter() {
  const current = state.turn
  els.turnFilter.replaceChildren(el('option', '', '全部'))
  els.turnFilter.firstChild.value = 'all'
  for (const turn of state.data?.turns ?? []) {
    const option = el('option', '', `第 ${turn.turn} 轮 · ${short(turn.prompt, 24)}`)
    option.value = String(turn.turn)
    els.turnFilter.append(option)
  }
  els.turnFilter.value = [...els.turnFilter.options].some(option => option.value === current) ? current : 'all'
  state.turn = els.turnFilter.value
}

function frameRows(turn) {
  const rows = []
  const push = (kind, text, payload, cls = '') => rows.push({ kind, text, payload, cls })
  push('turn_start', `turn ${turn.turn} · ${turn.mode ?? '-'} · ${turn.model ?? '-'}`, { prompt: turn.prompt })
  if (turn.injection) {
    push('injection', `${turn.injection.sections?.length ?? 0} sections · ${count(turn.injection.systemTokens)} tok`, turn.injection)
  }
  for (const round of turn.rounds ?? []) {
    const request = round.request ?? {}
    const response = round.response ?? {}
    push(
      'model_request',
      `round ${round.round} · ${request.messages ?? '-'} msgs · ${count(request.messageTokens)} tok · ${request.toolCount ?? 0} tools`,
      request,
    )
    push(
      'model_response',
      `stop=${response.stopReason ?? '-'} · ${usageText(response.usage)} · ${duration(response.durationMs)}`,
      response,
    )
    for (const item of round.tools ?? []) {
      push('tool_call', `${item.call?.name} ${short(JSON.stringify(item.call?.input ?? {}), 160)}`, item.call)
      if (item.result) {
        push(
          'tool_result',
          `${item.call?.name} ${item.result.ok === false ? 'error' : 'ok'} · ${bytes(item.result.bytes)} · ${formatToolTimingSegments(item.result, duration) ?? duration(item.result.durationMs)}`,
          item.result,
          item.result.ok === false ? 'err' : '',
        )
      }
    }
  }
  for (const event of turn.compactions ?? []) {
    push('compaction', `~${count(event.before)} → ~${count(event.after)} · ${event.removed} summarized`, event)
  }
  if (turn.end) {
    push('turn_end', `${turn.end.rounds} rounds · ${duration(turn.end.durationMs)} · ${usageText(turn.end.usage)}`, turn.end)
  }
  return rows
}

function renderFrames() {
  const turns = (state.data?.turns ?? []).filter(turn => state.turn === 'all' || String(turn.turn) === state.turn)
  if (turns.length === 0) {
    els.frames.replaceChildren(el('div', 'empty', '没有可回放的帧。'))
    return
  }
  const box = el('article', 'turn')
  let index = 0
  for (const turn of turns) {
    for (const row of frameRows(turn)) {
      const haystack = `${row.kind} ${row.text} ${JSON.stringify(row.payload ?? {})}`
      if (state.onlyErrors && row.cls !== 'err') continue
      if (!ctx.match(haystack)) continue
      index++
      const line = el('div', 'frame')
      line.append(
        el('span', 'frame-no', `#${String(index).padStart(4, '0')}`),
        el('span', `frame-kind ${row.cls}`.trim(), row.kind),
        el('span', 'frame-text', row.text),
      )
      const details = el('details', 'frame-detail')
      details.append(el('summary', '', '详情'), el('pre', 'json', JSON.stringify(row.payload ?? {}, null, 2)))
      line.append(details)
      box.append(line)
    }
  }
  if (index === 0) box.append(el('div', 'empty', '没有匹配的帧。'))
  els.frames.replaceChildren(box)
  els.note.textContent = `${index} 帧`
}

function render() {
  if (!state.data) return
  if (state.mode === 'frames') {
    renderFrames()
    return
  }
  const turns = state.data.turns ?? []
  const shown = renderTurns(els.frames, turns, ctx)
  els.note.textContent = `${shown}/${turns.length} 轮`
}

async function load() {
  els.frames.replaceChildren(el('div', 'empty', '读取账本…'))
  try {
    const query = new URLSearchParams({ format: 'json', full: '1' })
    if (sessionId) query.set('id', sessionId)
    state.data = await request(`/api/ledger?${query}`)
    renderHeader()
    renderTurnFilter()
    render()
  } catch (error) {
    els.title.textContent = '读取失败'
    els.sub.textContent = error.message
    els.frames.replaceChildren(el('div', 'empty', `读取账本失败：${error.message}`))
  }
}

els.tabs.forEach(tab => {
  tab.addEventListener('click', () => {
    state.mode = tab.dataset.mode === 'frames' ? 'frames' : 'turns'
    for (const item of els.tabs) {
      const on = item === tab
      item.classList.toggle('is-on', on)
      item.setAttribute('aria-selected', String(on))
    }
    render()
  })
})

els.turnFilter.addEventListener('change', () => {
  state.turn = els.turnFilter.value
  render()
})

let searchTimer = null
els.search.addEventListener('input', () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    state.query = els.search.value.trim()
    render()
  }, 120)
})

els.onlyErrors.addEventListener('change', () => {
  state.onlyErrors = els.onlyErrors.checked
  render()
})

els.reload.addEventListener('click', load)

load()
