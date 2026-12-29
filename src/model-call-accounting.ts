// 单次真实模型响应的统一计量与角色账本记录：
// - 更新沿 Agent 树共享的 usageTracker（天然覆盖子代理、Route worker、wrap-up、摘要、critic）；
// - 直接 createMessage 的角色模型调用（摘要/专用 critic/advisor）原本没有任何 usage 账本事件，补写 role_model_response；
//   刻意不叫 model_response，避免 core/ledger.ts groupTurns 把工具中途的摘要响应当成新一轮主响应覆盖 round.response。
import { estimateCost, normalizeUsage, resolvePricing } from '../core/ledger.ts'

function textOf(response) {
  return (response?.content ?? [])
    .filter(block => block?.type === 'text')
    .map(block => block.text)
    .join('\n')
    .slice(0, 200)
}

export function accountModelResponse(host, response, options: any = {}) {
  const config = host?.config ?? host?.ctx?.config ?? {}
  const role = options.role ?? 'main'
  const usage = options.usage ?? normalizeUsage(response?.usage ?? {}, { inputIncludesCache: config?.usageInputIncludesCache, baseUrl: config?.baseUrl })
  const pricing = resolvePricing(config, options.pricingModel ?? config?.model ?? '', process.env)
  const cost = options.cost !== undefined ? options.cost : estimateCost(usage, pricing)
  const tracker = host?.usageTracker ?? host?.ctx?.usageTracker ?? null
  tracker?.record?.({ role, dedicated: options.dedicated === true, usage, cost, inputIncludesCache: config?.usageInputIncludesCache === true })

  const logOption = options.log
  const shouldLog = logOption !== undefined ? Boolean(logOption) : role !== 'main'
  if (shouldLog) {
    const log = typeof host?.logLedger === 'function' ? host.logLedger.bind(host) : host?.ctx?.logLedger
    if (typeof log === 'function') {
      void log('role_model_response', {
        role,
        dedicated: options.dedicated === true,
        model: options.modelLabel ?? (role === 'summarizer' ? config?.summarizerModel : role === 'verifier' ? config?.verifierModel : null) ?? config?.model ?? null,
        usage,
        cost: cost ?? null,
        preview: textOf(response),
      })
    }
  }
  return { usage, cost: cost ?? null }
}
