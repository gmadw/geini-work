// ACP 提问与权限选项的纯映射：协议只回 optionId / kind，转换逻辑不碰 IO。

export function acpQuestionOptions(question) {
  const options = Array.isArray(question?.options) ? question.options : []
  const mapped = options.map(option => ({
    optionId: `opt_${option.index}`,
    name: option.recommended ? `${option.label}（推荐）` : option.label,
    kind: 'allow_once',
  }))
  // 协议没有自由文本通道，所以这里不提供「其他」输入，只给一个明确的退出项。
  mapped.push({ optionId: 'cancel', name: '取消', kind: 'reject_once' })
  return mapped
}

// 只有明确选中某个选项才算答案；选中取消、超时（result 为 null）、客户端报错都按已取消收尾，
// 绝不替用户选推荐项。
export function acpQuestionAnswer(question, result) {
  const outcome = result?.outcome
  if (!outcome || outcome.outcome !== 'selected') return { kind: 'cancelled' }
  const matched = /^opt_(\d+)$/.exec(String(outcome.optionId ?? ''))
  if (!matched) return { kind: 'cancelled' }
  const options = Array.isArray(question?.options) ? question.options : []
  const option = options.find(item => item.index === Number(matched[1]))
  return option ? { kind: 'option', index: option.index } : { kind: 'cancelled' }
}
