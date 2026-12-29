// 全 Agent 树共享的模型调用计量器（纯内存、平台无关）：root → ctx → Task 子代理 / Route worker / 角色模型客户端
// 传递同一个引用，在每次真实模型响应到达处记一次，避免只 patch root client 漏掉子代理、wrap-up、摘要与 critic。
import { addCost, addUsage, normalizeUsage } from './ledger.ts'

export const USAGE_TRACKER_ROLES = Object.freeze(['main', 'advisor', 'summarizer', 'verifier', 'other'])
// 桶语义：main 计所有 Agent 主循环（含 Route worker / Task 子代理自身的推理轮次）与预算 wrap-up；
// summarizer 计摘要调用（dedicated=true 为专用摘要模型，false 为主模型回退摘要）；
// verifier 计专用 critic / 验证模型直调（dedicated=true）；advisor 计顾问模型调用。子代理调用同时计入总 usage。

function emptyRole() {
  return { calls: 0, dedicatedCalls: 0, inputTokens: 0, outputTokens: 0, tokensTotal: 0, cacheReadTokens: 0, cost: null }
}

function isNormalizedUsage(value) {
  return Boolean(value && typeof value === 'object' && Number.isFinite(Number(value.input)) && Number.isFinite(Number(value.output)) && value.prompt_tokens === undefined && value.input_tokens === undefined)
}

function accumulateRole(target, usage, cost, dedicated) {
  target.calls += 1
  if (dedicated) target.dedicatedCalls += 1
  target.inputTokens += Number(usage?.input ?? 0)
  target.outputTokens += Number(usage?.output ?? 0)
  target.tokensTotal += Number(usage?.total ?? 0)
  target.cacheReadTokens += Number(usage?.cacheRead ?? 0)
  if (cost && typeof cost === 'object') target.cost = addCost(target.cost, cost)
}

export function createUsageTracker() {
  const byRole = Object.fromEntries(USAGE_TRACKER_ROLES.map(role => [role, emptyRole()]))
  let calls = 0
  let usage = null
  let cost = null
  let pricedCalls = 0

  return {
    // 每条模型响应只记一次：dedicated 表示是否走专门配置的角色模型（而非主模型回退）。
    record({ role = 'main', dedicated = false, usage: rawUsage = null, cost: rawCost = undefined, inputIncludesCache = false } = {}) {
      const bucket = USAGE_TRACKER_ROLES.includes(role) ? role : 'other'
      const normalized = isNormalizedUsage(rawUsage) ? rawUsage : normalizeUsage(rawUsage ?? {}, { inputIncludesCache })
      calls += 1
      usage = usage ? addUsage(usage, normalized) : { ...normalized }
      if (rawCost && typeof rawCost === 'object' && Number.isFinite(Number(rawCost.total))) {
        cost = addCost(cost, rawCost)
        pricedCalls += 1
      }
      accumulateRole(byRole[bucket], normalized, rawCost, Boolean(dedicated))
    },
    snapshot() {
      const total = usage ?? {}
      const roleCopy = {}
      for (const [key, value] of Object.entries(byRole)) {
        roleCopy[key] = {
          ...value,
          cost: value.cost ? { ...value.cost } : null,
          costTotal: value.cost?.total ?? null,
        }
      }
      return {
        calls,
        usage: total ? { ...total } : {},
        cost: cost ? { ...cost } : null,
        pricedCalls,
        costTotal: cost?.total ?? null,
        tokensTotal: Number(total.total ?? 0),
        inputTokens: Number(total.input ?? 0),
        outputTokens: Number(total.output ?? 0),
        inputTokensAll: Number(total.inputTotal ?? total.input ?? 0),
        cacheRead: Number(total.cacheRead ?? 0),
        byRole: roleCopy,
      }
    },
  }
}
