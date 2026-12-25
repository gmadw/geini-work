// 跨轮无进展熔断：连续几轮结束时既没动工具、回复又几乎一样，说明会话在原地打转。
// 轮内的 stagnantBatches 只看单轮，跨轮要靠这里的两个计数器。

export const BREAKER_REMIND_AT = 2
export const BREAKER_PAUSE_AT = 3

// 指纹刻意对数字不敏感：「等了 80 分钟」与「等了 81 分钟」是同一句话，
// 换个时长、换个端口号不该被当成新进展。标点与空白同样不参与比较。
export function fingerprintText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/[^\p{L}\p{N}#]+/gu, ' ')
    .trim()
}

export function createBreakerState() {
  return { reply: '', prompt: '', streak: 0, paused: false }
}

// 只统计"模型自己收尾且整轮一个工具都没调"的轮：那是它在声称事情做完了。
// 被宿主掐断（轮次上限、预算、停滞硬停）或用户打断的轮不算，否则会把正常终止记成空转。
export function nextBreakerState(previous, { reply = '', prompt = '', usedTools = false }: any = {}) {
  const state = { ...createBreakerState(), ...(previous ?? {}) }
  const replyKey = fingerprintText(reply)
  const promptKey = fingerprintText(prompt)
  if (usedTools || !replyKey) {
    return { ...state, reply: replyKey, prompt: promptKey, streak: 0, paused: false }
  }
  const streak = state.reply && state.reply === replyKey ? (state.streak ?? 0) + 1 : 1
  return { ...state, reply: replyKey, prompt: promptKey, streak, paused: streak >= BREAKER_PAUSE_AT }
}

export function breakerAction(state) {
  if (state?.paused) return 'pause'
  if ((state?.streak ?? 0) >= BREAKER_REMIND_AT) return 'remind'
  return 'ok'
}

export function breakerReminder(streak = BREAKER_REMIND_AT) {
  return [
    `[harness] 这是连续第 ${streak} 轮以几乎相同的回复收尾，而且整轮没有调用任何工具。`,
    '继续这样说下去不会产生新进展：要么换一个能改变现状的动作（读文件、跑验证、改代码、写待办），',
    '要么明确说明为什么当前状态已经无法再推进、还差什么、需要谁来决定。',
  ].join('')
}

export function breakerPauseNotice() {
  return `[breaker] 连续 ${BREAKER_PAUSE_AT} 轮以相同回复收尾且没有调用任何工具，会话被标记为暂停：`
    + '无人值守的相同指令续跑会被拒绝；新指令或一次真正的动作可以继续。'
}

export function breakerRefusal() {
  return '会话因连续无进展已暂停（整轮未调用工具且回复与上一轮相同），这次续跑的指令与暂停时完全相同。'
    + '先给出不同的指令，或拿出改变现状的证据，再继续。'
}
