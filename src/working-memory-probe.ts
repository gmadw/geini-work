// F005 auto 模式的本地/内网工具调用探测（宿主 IO 层，纯逻辑选档在 core/working-memory.ts）。
// 只在 workingMemoryMode='auto' 且 baseUrl 为本地/内网地址时执行；云端官方 API 一律返回 null 不发请求。
// 结果按 provider+baseUrl+model 缓存 Promise（并发首次调用也只发一次探测），超时/5xx/网络错误归为 supported=null。

import { probeToolCalling } from '../core/tool-probe.ts'
import { isLocalWorkingMemoryEndpoint } from '../core/working-memory.ts'

const probeCache = new Map<string, Promise<{ supported: boolean | null; reason: string }>>()

export function clearWorkingMemoryProbeCache() {
  probeCache.clear()
}

function normalizeProbeResult(result: any) {
  const supported = result?.supported === true ? true : result?.supported === false ? false : null
  return { supported, reason: String(result?.reason ?? '') }
}

export async function probeAutoToolCalling(config: any, { timeoutMs = 5000, probeImpl = null }: any = {}) {
  if (!config || config.workingMemoryMode !== 'auto' || !isLocalWorkingMemoryEndpoint(config.baseUrl)) return null
  const key = `${config.provider ?? ''}|${config.baseUrl}|${config.model ?? ''}`
  const existing = probeCache.get(key)
  if (existing) return { ...(await existing), cached: true }

  const cfg = {
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
  }
  const budgetMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 5000
  const runProbe = typeof probeImpl === 'function'
    ? Promise.resolve().then(() => probeImpl(cfg, { timeoutMs: budgetMs }))
    : probeToolCalling(cfg, { timeoutMs: budgetMs })
  // 探测只是选档旁路：注入实现抛错或底层异常也按“未知”回退纯窗口选档，绝不能拖垮会话启动。
  const task = runProbe.then(normalizeProbeResult, error => ({
    supported: null,
    reason: `工具探测异常：${error?.message ?? String(error)}`,
  }))
  probeCache.set(key, task)
  return { ...(await task), cached: false }
}
