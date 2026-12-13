// 完成闸门：模型可以宣布"做完了"，但宿主必须先看到验证证据。
// 只拦"改过文件、改完之后一次验证都没跑"的收尾；纯问答与只读调研不在此列。

export const COMPLETION_GATE_NUDGE = [
  '[harness] 本轮改过文件，但改完之后没有跑过任何验证（Verify / 测试 / lint / 构建）就准备收尾。',
  '先跑一次能证明改动有效的验证；如果这个改动确实不需要验证，就在最终回复里写明理由。',
  '宿主会把"已验证 / 未验证"记进账本，所以理由要写给之后接手的人看。',
].join('')

// writes / lastWriteSeq 都由宿主从工具结果按执行顺序统计，不读模型自述。
// 第一轮只提醒（nudge），第二轮仍无证据就接受但记账（unverified）——闸门不能把任务锁死。
export function gateCompletion({ writes = 0, lastWriteSeq = 0, lastVerifySeq = 0, nudged = false } = {}) {
  if (writes <= 0) return { action: 'accept', verified: null }
  if (lastVerifySeq >= lastWriteSeq) return { action: 'accept', verified: true }
  return nudged ? { action: 'unverified', verified: false } : { action: 'nudge', verified: false }
}
