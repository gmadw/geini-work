
// 提示词影子评测：同一批 case 用两版提示各跑一遍，比的是可观察的结果，不是读提示词猜效果。
// 典型用法：给 Router 加一条纪律（比如"调查满 6 轮就派发"），跑同样的 case，看派发数、
// 未验证结论数、工具轮次有没有按预期变化；变好了才把这条纪律留在提示里。
// 纯逻辑：运行由宿主做，这里只负责评分与报告。

const CHECKS = {
  dispatched: (outcome, want) => (outcome.dispatched === want ? '' : `派发 ${outcome.dispatched} 个，期望 ${want} 个`),
  failed: (outcome, want) => (outcome.failed === want ? '' : `失败 ${outcome.failed} 个，期望 ${want} 个`),
  unverified: (outcome, want) => (outcome.unverified === want ? '' : `未验证 ${outcome.unverified} 个，期望 ${want} 个`),
  maxToolRounds: (outcome, want) =>
    outcome.toolRounds <= want ? '' : `工具轮次 ${outcome.toolRounds}，超过上限 ${want}`,
  maxCycles: (outcome, want) => (outcome.cycles <= want ? '' : `闭环跑了 ${outcome.cycles} 轮，超过上限 ${want}`),
  outputIncludes: (outcome, want) => (String(outcome.output ?? '').includes(want) ? '' : `输出里没有「${want}」`),
  outputExcludes: (outcome, want) =>
    String(outcome.output ?? '').includes(want) ? `输出里不该出现「${want}」` : '',
}

export function gradeOutcome(outcome, expect = {}) {
  const failures = []
  for (const [key, want] of Object.entries(expect ?? {})) {
    const check = CHECKS[key]
    // 拼错的期望键必须当场报错：静默忽略会让一个 case 永远"通过"。
    if (!check) failures.push(`未知的期望项 "${key}"（可用 ${Object.keys(CHECKS).join('、')}）`)
    else {
      const failure = check(outcome ?? {}, want)
      if (failure) failures.push(failure)
    }
  }
  return { pass: failures.length === 0, failures }
}

export function outcomeLine(outcome) {
  const { dispatched = 0, failed = 0, unverified = 0, toolRounds = 0, cycles = 0 } = outcome ?? {}
  return `派发 ${dispatched} / 失败 ${failed} / 未验证 ${unverified} / 工具轮次 ${toolRounds} / 闭环 ${cycles} 轮`
}

// 只比较"会影响判断"的字段：输出文本随措辞变化，不参与逐字对比。
export function sameBehavior(left, right) {
  const fields = ['dispatched', 'failed', 'unverified', 'toolRounds', 'cycles']
  return fields.every(field => Number(left?.[field] ?? 0) === Number(right?.[field] ?? 0))
}

function cell(grade) {
  if (!grade) return '-'
  return grade.pass ? 'pass' : `fail：${grade.failures.join('；')}`
}

export function renderShadowReport(rows) {
  const lines = [
    '# 提示词影子评测',
    '',
    '| case | 基线 | 变体 | 行为 |',
    '| --- | --- | --- | --- |',
  ]
  for (const row of rows ?? []) {
    const same = sameBehavior(row.baseline?.outcome, row.variant?.outcome) ? '一致' : '有差异'
    lines.push(`| ${row.name} | ${cell(row.baseline?.grade)} | ${cell(row.variant?.grade)} | ${same} |`)
  }
  const failing = (rows ?? []).filter(row => row.variant?.grade && !row.variant.grade.pass)
  lines.push('', failing.length ? `变体未通过 ${failing.length} 个 case：${failing.map(row => row.name).join('、')}` : '全部 case 通过')
  return `${lines.join('\n')}\n`
}
