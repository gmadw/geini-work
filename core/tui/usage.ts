// TUI 页脚指标：与 Web 底栏同一口径——最近一次请求决定上下文占比，
// 会话合计决定输入/输出词元与缓存命中率，费用按会话累计；未知显示「—」。
// 纯函数、不碰 node:*，语言由 t() 按当前界面语言切换。

import { cacheHitRate, compactTokens, defaultCurrencyForLanguage, inputTotalOf } from '../ledger.ts'
import { getLanguage, t } from '../i18n.ts'

const DASH = '—'
const CURRENCY_SIGNS = { CNY: '¥', RMB: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥', HKD: 'HK$' }

function percent(rate) {
  return `${(Number(rate) * 100).toFixed(1)}%`
}

export function formatTuiCost(cost) {
  const total = Number(cost?.total)
  if (!Number.isFinite(total)) return ''
  const currency = String(cost?.currency ?? defaultCurrencyForLanguage(getLanguage())).toUpperCase()
  const sign = CURRENCY_SIGNS[currency]
  const digits = total >= 1 ? 2 : total >= 0.01 ? 3 : 4
  const value = total.toFixed(digits).replace(/(\.\d\d)0+$/, '$1')
  return sign ? `${sign}${value}` : `${value} ${currency}`
}

export function formatTuiUsage(usage: any = {}) {
  const last = usage?.last ?? null
  const totals = usage?.totals ?? null
  const cost = usage?.cost ?? null
  const limit = Number(usage?.maxContextTokens ?? 0) || 0
  const latest = last ? inputTotalOf(last) : 0
  const context = latest > 0 && limit > 0 ? percent(latest / limit) : DASH
  const known = Boolean(totals?.known)
  const input = known ? compactTokens(inputTotalOf(totals)) : DASH
  const output = known ? compactTokens(totals.output) : DASH
  const hit = known ? cacheHitRate(totals) : null
  const cache = hit === null ? DASH : percent(hit)
  const money = formatTuiCost(cost) || DASH
  return [
    t('上下文占比：{value}', { value: context }),
    t('输入词元：{value}', { value: input }),
    t('输出词元：{value}', { value: output }),
    t('缓存命中率：{value}', { value: cache }),
    t('总费用：{value}', { value: money }),
  ].join(' · ')
}
