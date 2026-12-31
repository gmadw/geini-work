// 中间栏底部的状态栏：上下文占比（悬停看拆分）、输入 / 输出词元、缓存命中率、总费用。
// 数字全部来自服务端账本的合计；还没有 usage 时显示「—」，绝不把未知画成 0。
import { cacheHitRate, compactTokens, contextBreakdown, inputTotalOf } from '/core/ledger.ts'
import { formatCost } from './format.ts'

const $ = selector => document.querySelector(selector)
const DASH = '—'

const percent = rate => `${(rate * 100).toFixed(1)}%`

export function createStatusBar() {
  const cells = {
    context: $('#status-context'),
    input: $('#status-input'),
    output: $('#status-output'),
    cache: $('#status-cache'),
    cost: $('#status-cost'),
    advisor: $('#status-advisor'),
  }
  const tip = $('#status-tip')
  const contextCell = $('#status-context-cell')
  const advisorCell = $('#status-advisor-cell')
  let usage: any = {}
  let advisorTimer = null
  let advisorHideTimer = null
  let advisorStartedAt = 0
  let advisorTimeoutMs = 0

  function write(cell, value, title) {
    if (!cell) return
    cell.textContent = value
    // 标题跟着一起清：否则「还没有请求」的旧提示会留在已经有数的格子上。
    if (title) cell.parentElement.title = title
    else cell.parentElement.removeAttribute('title')
  }

  // 悬停展开的四行：按最近一次请求的用量，把上下文窗口拆开给人看。
  function writeTip(last, limit) {
    if (!tip) return
    const rows = contextBreakdown({ last, maxContextTokens: limit, toolResultTokens: usage.toolResultTokens })
    if (contextCell) {
      if (rows.length > 0) contextCell.dataset.tip = '1'
      else delete contextCell.dataset.tip
    }
    tip.replaceChildren(...rows.map(({ label, tokens, share }) => {
      const row = document.createElement('span')
      row.className = 'status-tip-row'
      const name = document.createElement('span')
      name.className = 'status-tip-label'
      name.textContent = String(label)
      const value = document.createElement('span')
      value.className = 'status-tip-value'
      const count = document.createElement('span')
      count.className = 'status-tip-count'
      // 没量过就画「—」：老账本没记工具结果，写成 0 会像「一个工具都没调」。
      count.textContent = tokens === null ? DASH : compactTokens(tokens)
      const rate = document.createElement('span')
      rate.className = 'status-tip-rate'
      rate.textContent = share === null ? '' : percent(share)
      value.append(count, rate)
      row.append(name, value)
      return row
    }))
  }

  function renderAdvisor() {
    if (!advisorCell || !cells.advisor) return
    const elapsed = Math.max(0, Math.round((Date.now() - advisorStartedAt) / 1000))
    advisorCell.classList.remove('hidden')
    cells.advisor.textContent = `咨询中 · ${elapsed}s`
    const minutes = Math.max(1, Math.round((advisorTimeoutMs || 120000) / 60000))
    advisorCell.title = `顾问咨询中；最长 ${minutes} 分钟，插话可中断`
  }

  function clearAdvisorTimer() {
    if (advisorTimer) clearInterval(advisorTimer)
    advisorTimer = null
    if (advisorHideTimer) clearTimeout(advisorHideTimer)
    advisorHideTimer = null
  }

  function setAdvisor(event: any = {}) {
    if (!advisorCell || !cells.advisor) return
    clearAdvisorTimer()
    if (event.phase === 'start') {
      advisorStartedAt = Number(event.startedAt) || Date.now()
      advisorTimeoutMs = Number(event.timeoutMs) || 120000
      renderAdvisor()
      advisorTimer = setInterval(renderAdvisor, 1000)
      return
    }
    if (event.phase === 'end') {
      advisorCell.classList.remove('hidden')
      cells.advisor.textContent = event.outcome === 'timed_out' ? '已超时' : '已返回'
      advisorCell.title = event.outcome === 'timed_out'
        ? '顾问超过上限没有返回；主模型会按自己的判断继续'
        : '顾问本轮已返回'
      advisorHideTimer = setTimeout(() => {
        advisorCell.classList.add('hidden')
        cells.advisor.textContent = DASH
      }, 2200)
    }
  }

  function render() {
    const { last = null, totals = null, maxContextTokens = 0, cost = null, advisorUsage = null, advisorCost = null } = usage
    const limit = Number(maxContextTokens) || 0
    const advisorMoney = formatCost(advisorCost)
    const advisorNote = advisorMoney ? `；其中顾问 ${advisorMoney}` : ''
    const advisorTokens = Number(advisorUsage?.total) > 0 ? `（含顾问 ${compactTokens(advisorUsage.total)}）` : ''
    // 上下文占比只看最近一次请求：合计里含历史轮次，拿它算会把窗口算爆。
    // 有拆分面板就不再挂原生 title：两套提示同时弹会很吵。
    const latest = last ? inputTotalOf(last) : 0
    if (latest > 0 && limit > 0) {
      write(cells.context, percent(latest / limit), null)
    } else {
      write(cells.context, DASH, '还没有请求：跑一轮就能看到上下文占比')
    }
    writeTip(last, limit)

    // 费用不依赖 usage：一次调用都没记录的老会话也可能算出了钱。
    const money = formatCost(cost)
    write(cells.cost, money || DASH, money ? `本会话累计费用（按配置单价估算${advisorNote}）` : '没配单价：只统计 token，不算钱')

    if (!totals?.known) {
      const note = '这个会话还没有用量记录'
      write(cells.input, DASH, note)
      write(cells.output, DASH, note)
      write(cells.cache, DASH, note)
      return
    }

    const inputTotal = inputTotalOf(totals)
    write(cells.input, compactTokens(inputTotal), `本会话累计输入 ${compactTokens(inputTotal)}（其中缓存读取 ${compactTokens(totals.cacheRead)}）${advisorTokens}`)
    write(cells.output, compactTokens(totals.output), `本会话累计输出 ${compactTokens(totals.output)}${advisorTokens}`)
    const hit = cacheHitRate(totals)
    if (hit === null) {
      write(cells.cache, DASH, '这一轮没有报告缓存用量')
    } else {
      write(cells.cache, percent(hit), `缓存读取 ${compactTokens(totals.cacheRead)} / 总输入 ${compactTokens(inputTotal)}`)
    }
  }

  return {
    paint(next) {
      usage = next ?? {}
      render()
    },
    setAdvisor,
    // 换了模型或改了上下文长度：占比要按新上限重算，其余数字不变。
    setLimit(limit) {
      if (usage.maxContextTokens === limit) return
      usage = { ...usage, maxContextTokens: limit }
      render()
    },
    // 切换界面语言：未写明币种的费用按新语言的默认币种重画。
    repaint() {
      render()
    },
  }
}
