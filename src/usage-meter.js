
// 状态栏几个数字的来源：最近一次请求的用量决定上下文占比，
// 会话里全部 model_response 的合计决定输入 / 输出词元、缓存命中率与总费用。
// 合计按会话缓存：切换会话时才重扫一遍会话文件，之后只靠 onUsage 增量累加。
import { addCost, addUsage, sumCost } from '../core/ledger.js'
import { readLedgerEvents } from './ledger.js'

export function createUsageMeter() {
  let sessionId = null
  let totals = null
  let last = null
  // 总费用与「这次请求里工具结果占多少」都不在 usage 里，单独跟着会话走。
  let cost = null
  let toolResultTokens = null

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
    for (const entry of entries) {
      if (entry?.event === 'model_request' && entry.toolResultTokens !== undefined) {
        tools = Number(entry.toolResultTokens) || 0
        continue
      }
      if (!['model_response', 'advisor_response', 'subagent_end'].includes(entry?.event) || !entry.usage) continue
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
  }

  return {
    // 会话换了才重读账本；同一个会话反复请求 /api/state 不该每次都扫整份文件。
    async sync(id, file) {
      if (sessionId !== id) await seed(id, file)
      return { sessionId: id, last, totals, cost, toolResultTokens }
    },
    // 只累加当前被观察的那个会话：别的会话的轮次等切过去时从账本重读，混进来会互相污染。
    note(id, usage, extra = {}) {
      if (sessionId !== id || !usage) return null
      totals = addUsage(totals, usage)
      last = usage
      if (extra.cost) cost = addCost(cost, extra.cost)
      if (extra.toolResultTokens !== undefined) toolResultTokens = Number(extra.toolResultTokens) || 0
      return { sessionId: id, last, totals, cost, toolResultTokens }
    },
  }
}
