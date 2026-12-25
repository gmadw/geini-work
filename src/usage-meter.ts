
// 状态栏几个数字的来源：最近一次请求的用量决定上下文占比，
// 会话里全部 model_response 的合计决定输入 / 输出词元、缓存命中率与总费用。
// 合计按会话缓存：切换会话时才重扫一遍会话文件，之后只靠 onUsage 增量累加。
import { addCost, addUsage, sumCost } from '../core/ledger.ts'
import { readLedgerEvents } from './ledger.ts'

export function createUsageMeter() {
  let sessionId = null
  let totals = null
  let last = null
  // 总费用与「这次请求里工具结果占多少」都不在 usage 里，单独跟着会话走。
  let cost = null
  let toolResultTokens = null
  // 顾问单独一路：合计仍然包含它（预算与账本口径不变），展示层可以拆开说清楚。
  let advisorUsage = null
  let advisorCost = null
  let advisorMs = 0

  async function seed(id, file) {
    let entries = []
    try {
      entries = await readLedgerEvents(file)
    } catch {
      // 刚开的新会话还没有文件：按「未知」起步，第一轮跑完就有数了。
    }
    let sum = null
    let latest = null
    const costs = []
    let tools = null
    let advisor = null
    let advisorSpend = null
    let advisorDuration = 0
    for (const entry of entries) {
      if (entry?.event === 'model_request' && entry.toolResultTokens !== undefined) {
        tools = Number(entry.toolResultTokens) || 0
        continue
      }
      if (entry?.event === 'advisor_response') {
        if (entry.usage) {
          advisor = addUsage(advisor, entry.usage)
          // 会话合计仍含顾问（预算口径不变），只是不拿它当“最近一次请求”的上下文占比。
          sum = addUsage(sum, entry.usage)
        }
        if (entry.cost) {
          advisorSpend = addCost(advisorSpend, entry.cost)
          // 会话总费用仍含顾问；这里直接收进 costs，下一行会跳过非 model_response。
          costs.push(entry.cost)
        }
        advisorDuration += Number(entry.durationMs) || 0
      }
      if (!['model_response', 'subagent_end'].includes(entry?.event) || !entry.usage) continue
      sum = addUsage(sum, entry.usage)
      latest = entry.usage
      // 老会话可能没记费用：没记就是不知道，不写成 0。
      if (entry.cost) costs.push(entry.cost)
    }
    sessionId = id
    totals = sum
    last = latest
    cost = costs.length > 0 ? sumCost(costs) : null
    toolResultTokens = tools
    advisorUsage = advisor
    advisorCost = advisorSpend
    advisorMs = advisorDuration
  }

  return {
    // 会话换了才重读账本；同一个会话反复请求 /api/state 不该每次都扫整份文件。
    async sync(id, file) {
      if (sessionId !== id) await seed(id, file)
      return { sessionId: id, last, totals, cost, toolResultTokens, advisorUsage, advisorCost, advisorMs }
    },
    // 只累加当前被观察的那个会话：别的会话的轮次等切过去时从账本重读，混进来会互相污染。
    note(id, usage, extra: any = {}) {
      if (sessionId !== id || !usage) return null
      totals = addUsage(totals, usage)
      // 顾问的用量也进会话合计，但它不是主模型“最近一次请求”：上下文占比只跟主模型走。
      if (extra.advisor !== true) last = usage
      if (extra.cost) cost = addCost(cost, extra.cost)
      if (extra.toolResultTokens !== undefined) toolResultTokens = Number(extra.toolResultTokens) || 0
      if (extra.advisor === true) {
        advisorUsage = addUsage(advisorUsage, usage)
        if (extra.cost) advisorCost = addCost(advisorCost, extra.cost)
        advisorMs += Number(extra.durationMs) || 0
      }
      return { sessionId: id, last, totals, cost, toolResultTokens, advisorUsage, advisorCost, advisorMs }
    },
  }
}
