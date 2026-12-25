
// 静默轮判定：系统事件唤醒的一轮可以"什么都不说"，但这句话必须由宿主判定，不能让模型自述。
// 与 Bunny 的口径一致：只有系统事件唤醒、没消费用户输入、没有可见文本、正常结束，才算静默。
// 用户唤醒的轮次永远不算静默——那会变成"用户问了你却不答"。
// 纯函数，不读环境：wakeReason / consumedUserInput 由宿主在构造与运行时给出。

// 系统事件唤醒：cron 任务、定时提醒、任务回报、后台完成。
export const SYSTEM_WAKE_REASONS = Object.freeze(['cron', 'reminder', 'task_report', 'background'])

export function isSystemWake(reason) {
  return SYSTEM_WAKE_REASONS.includes(String(reason ?? '').trim())
}

export function classifyTurn({
  wakeReason = null,
  consumedUserInput = false,
  visibleText = '',
  status = 'stopped',
}: any = {}) {
  // 没正常结束的轮次不叫静默：那是失败或被打断，宿主必须照常报出来。
  if (status !== 'completed') return { silent: false, reason: 'unfinished' }
  if (!isSystemWake(wakeReason)) return { silent: false, reason: 'user_wake' }
  if (consumedUserInput === true) return { silent: false, reason: 'user_input' }
  if (String(visibleText ?? '').trim()) return { silent: false, reason: 'visible_text' }
  return { silent: true, reason: 'nothing_to_report' }
}
