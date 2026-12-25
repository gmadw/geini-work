// "模型可见 ⟺ 已记录"：请求里出现的每一段文本，都必须能从会话事件重建。
// 提示词是唯一一处"多了一段没人发现"的地方：system 是在组装时拼出来的，
// 一旦某个来源绕过了分段（直接往 system 里追加字符串），事后翻账本只会看到
// 一份"看起来都对"的分段清单。所以这里按四类问题判定：
//   1. system 必须逐字节等于分段拼接，多出的字节会被定位到具体位置；
//   2. 每个进入请求的分段，都必须在注入账本（ledger injection）里有同名记录；
//   3. 账本记了的分段，这一次请求里必须真的存在（防止账本比请求更"乐观"）；
//   4. 请求消息必须能在会话里找到同一条（防止注入的消息没落盘）。
// 纯函数：不读文件、不写日志，CLI / Web / 测试共用同一条规则。

export function joinParts(parts = []) {
  return (parts ?? []).map(part => part?.content ?? '').join('\n\n')
}

function messageKey(message) {
  if (!message || typeof message !== 'object') return ''
  const content = typeof message.content === 'string' ? message.content : message.content ?? null
  return JSON.stringify([message.role ?? '', content])
}

// 报"哪里开始不一样"，而不是只报"不一样"：位置和两侧片段足够定位到具体来源。
export function firstDivergence(actual = '', expected = '') {
  const limit = Math.min(actual.length, expected.length)
  let index = 0
  while (index < limit && actual[index] === expected[index]) index += 1
  if (index === limit && actual.length === expected.length) return null
  return {
    index,
    actual: actual.slice(index, index + 40),
    expected: expected.slice(index, index + 40),
  }
}

function sameContextMessage(message, contextMessage) {
  if (!contextMessage || !message) return false
  if (message === contextMessage) return true
  // 媒体预处理会重建消息对象，所以内容相同也算同一条。
  return message.role === contextMessage.role &&
    String(message.content ?? '') === String(contextMessage.content ?? '')
}

export function auditRequestProvenance({
  system = '',
  systemParts = [],
  runtimeParts = [],
  messages = [],
  contextMessage = null,
  recordedSections = null,
  sessionMessages = null,
}: any = {}) {
  const problems = []

  const expectedSystem = joinParts(systemParts)
  if (system !== expectedSystem) {
    const diff = firstDivergence(system, expectedSystem)
    problems.push({
      code: 'system-drift',
      detail: diff
        ? `system 与分段拼接不一致（第 ${diff.index} 个字符起）：请求里是 ${JSON.stringify(diff.actual)}，分段是 ${JSON.stringify(diff.expected)}`
        : 'system 与分段拼接不一致',
    })
  }

  if (Array.isArray(recordedSections)) {
    const recorded = recordedSections.map(section => section?.name).filter(Boolean)
    const declared = [...systemParts, ...runtimeParts].map(part => part?.name).filter(Boolean)
    for (const name of declared) {
      if (!recorded.includes(name)) {
        problems.push({ code: 'unrecorded-section', detail: `分段 "${name}" 进入了请求，但注入账本里没有它` })
      }
    }
    for (const name of recorded) {
      if (!declared.includes(name)) {
        problems.push({ code: 'phantom-section', detail: `注入账本记了分段 "${name}"，但这次请求里没有它` })
      }
    }
  }

  if (contextMessage) {
    const expectedContext = joinParts(runtimeParts)
    if (String(contextMessage.content ?? '') !== expectedContext) {
      const diff = firstDivergence(String(contextMessage.content ?? ''), expectedContext)
      problems.push({
        code: 'context-drift',
        detail: diff
          ? `上下文消息与 runtime 分段拼接不一致（第 ${diff.index} 个字符起）：上下文是 ${JSON.stringify(diff.actual)}，分段是 ${JSON.stringify(diff.expected)}`
          : '上下文消息与 runtime 分段拼接不一致',
      })
    }
  }

  if (Array.isArray(sessionMessages)) {
    const logged = new Set(sessionMessages.map(messageKey))
    for (const message of messages ?? []) {
      if (sameContextMessage(message, contextMessage)) continue
      const key = messageKey(message)
      if (key && !logged.has(key)) {
        problems.push({
          code: 'unrecorded-message',
          detail: `请求里的 ${message?.role ?? '未知角色'} 消息在会话事件里找不到同一条`,
        })
      }
    }
  }

  return { ok: problems.length === 0, problems }
}
