// 工具调用的两个决策点：pre-execute 决定"要不要跑"，post-execute 决定"结果长什么样"。
// 纯函数：主循环负责 IO 与执行，这里只把多方结论合成一个可解释、可测试的决定。
// 顺序即语义——deny 必须在 ask 之前，ask 必须在放行之前，且 deny 是终态。
// 来源顺序固定为 policy（pre_tool 规则）→ guard（内置安全守卫）→ hook（外部钩子）→ network。

export const PRE_ACTIONS = ['allow', 'ask', 'deny']

function firstDenial(policy, guard, hook) {
  if (policy?.blocked) return { action: 'deny', source: 'policy', reason: policy.reason ?? '' }
  if (guard?.blocked) return { action: 'deny', source: 'guard', reason: guard.reason ?? '' }
  if (hook?.blocked) return { action: 'deny', source: 'hook', reason: hook.reason ?? hook.blockReason ?? '' }
  return null
}

function firstAsk(policy, guard, hook) {
  if (policy?.ask) return { action: 'ask', source: 'policy', reason: policy.askReason ?? '' }
  if (guard?.ask) return { action: 'ask', source: 'guard', reason: guard.askReason ?? '' }
  if (hook?.ask) return { action: 'ask', source: 'hook', reason: hook.askReason ?? '' }
  return null
}

export function mergePreDecisions({ policy = null, guard = null, hook = null, network = null }: any = {}) {
  const denied = firstDenial(policy, guard, hook)
  if (denied) return denied
  const asked = firstAsk(policy, guard, hook)
  if (asked) return asked
  // 沙箱断网 + 命令看起来要联网：不是拒绝，是把"要不要放它出网"交给人。
  if (network) return { action: 'ask', source: 'network', reason: `命令可能需要联网：${network}` }
  return { action: 'allow', source: null, reason: '' }
}

// post-execute：阻断优先于替换，替换优先于原样接受。
// 返回新对象而不是就地改：调用方要拿原结果落账，否则日志记的和模型看到的会是两份。
export function applyPostDecision(result, decision = null) {
  if (!decision) return result
  if (decision.blocked) {
    return {
      ...result,
      is_error: true,
      content: `Blocked by hook: ${decision.reason || 'post-execute 拒绝了这次结果'}`,
    }
  }
  if (typeof decision.replace === 'string') return { ...result, content: decision.replace }
  return result
}
