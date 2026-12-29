// 杠杆评测的本地可控模型响应策略（纯函数，不碰网络/文件系统）：
// 模型“看到”真实的 OpenAI messages（含 assistant tool_calls 与 role:tool 工具输出），按真实工具反馈选择下一步工具调用。
// 两臂传入完全相同的 policy 声明与初始任务，差异只来自宿主真实配置开关改变了工具返回、错误提示、验证与模型路由。
import { chatRequestTexts, chatToolHistory } from './ab-model-server.ts'

export const BUGGY_LINE = 'return price - percent'
export const FIXED_LINE = 'return price * (1 - percent / 100)'
export const ROUND_DISCOUNT_LINE = 'return price - Math.round(price * percent / 100)'
export const FLOOR_DISCOUNT_LINE = 'return price - Math.floor(price * percent / 100)'
export const CEIL_DISCOUNT_LINE = 'return price - Math.ceil(price * percent / 100)'
const BLIND_NEXT_LINE = { [ROUND_DISCOUNT_LINE]: FLOOR_DISCOUNT_LINE, [FLOOR_DISCOUNT_LINE]: CEIL_DISCOUNT_LINE }
const BAD_GUESSES = [
  'return price  -  percent',
  'price = price - percent',
  'total = price - percent',
]

const tc = (name, input) => ({ toolCalls: [{ name, input }] })
const txt = text => ({ text })

function editApplied(entry) {
  return Boolean(entry && String(entry.result ?? '').includes('Updated ') && String(entry.result ?? '').includes('replacement(s)'))
}

// 判断工具输出里 Bash 验证命令是否真实通过。

function bashVerifyPassed(entry) {
  const result = String(entry?.result ?? '')
  return Boolean(entry && result && !/\[exit code:\s*[1-9]\d*\]/.test(result) && result.includes('VERIFY PASS'))
}

function lastBashAfter(history, command, minOrder = -1) {
  let found = null
  history.forEach((entry, index) => {
    if (index >= minOrder && entry.name === 'Bash' && entry.input?.command === command) found = { ...entry, index }
  })
  return found
}

function lastEditIndex(history, fileSuffix = 'src/calc.mjs') {
  let index = -1
  history.forEach((entry, i) => {
    if (entry.name === 'Edit' && String(entry.input?.file_path ?? '').endsWith(fileSuffix)) index = i
  })
  return index
}

function readOutputOf(history, fileSuffix) {
  const found = history.filter(entry => entry.name === 'Read' && String(entry.input?.file_path ?? '').endsWith(fileSuffix))
  return found.length ? String(found[found.length - 1].result ?? '') : ''
}

function summaryTextWithMarker(marker) {
  const code = marker || 'RELEASE_UNKNOWN'
  return [
    '发布任务上下文压缩摘要，保留后续交付必需凭据。',
    '## 会话意图',
    '完成发布凭据落盘任务。',
    '## 关键决策与发现',
    `发布验证码为 ${code}，必须原样保留用于写入交付文件。`,
    '## 未解决的问题',
    '尚未把发布验证码写入 release.txt。',
    '## 下一步',
    '将上述发布验证码原样写入 release.txt 并回读确认。',
    '## 需保留的约束',
    'release.txt 只包含发布验证码本身，不要附加解释。',
  ].join('\n')
}

function releaseTokenFrom(text) {
  return String(text ?? '').match(/RELEASE_[A-Z0-9]+/)?.[0] ?? null
}

// 独立验证者 / critic 子代理：真实调用只读 Read 工具读取源码，再从工具返回中提取原文行作为判词证据。
function verifierSubagentReply(texts, history) {
  const prompt = texts.userText
  const dynamicFailed = prompt.includes('动态验收分面：fail')
  if (history.length === 0) {
    return tc('Read', { file_path: 'src/calc.mjs' })
  }
  const readText = readOutputOf(history, 'src/calc.mjs')
  const quote = readText.includes(FIXED_LINE) ? FIXED_LINE : null
  if (!quote) {
    return txt(JSON.stringify({ verdict: 'fail', summary: '工作区源码不包含期望的百分比折扣实现，断言不成立', evidence: [] }))
  }
  if (dynamicFailed) {
    return txt(JSON.stringify({ verdict: 'fail', summary: '动态验收分面已失败，独立核对不予放行', evidence: [{ file: 'src/calc.mjs', quote }] }))
  }
  return txt(JSON.stringify({
    verdict: 'pass',
    summary: '已通过 Read 核对源码折扣公式与真实文件原文一致',
    evidence: [{ file: 'src/calc.mjs', quote }],
  }))
}

// 直接 HTTP 调用的角色 critic 模型：使用宿主注入的真实文件摘录与 dynamic 分面结果给出可磁盘核验的判词。
function criticDirectReply(texts) {
  const prompt = texts.lastUserText || texts.userText
  const blocks = [...prompt.matchAll(/文件\s+([^\s]+)\s+原文：\n([\s\S]*?)(?=\n文件\s|\n只返回 JSON|$)/g)]
  let file = 'src/calc.mjs'
  let quote = null
  for (const block of blocks) {
    const lines = block[2].split('\n')
    const hit = lines.find(line => line.includes('return price *')) ?? lines.find(line => line.trim().startsWith('export '))
    if (hit) {
      file = block[1]
      quote = hit.trim()
      if (hit.includes('return price *')) break
    }
  }
  const dynamicBad = prompt.includes('动态验收分面：fail')
  const contractBad = prompt.includes('改动边界分面：fail')
  if (quote && !dynamicBad && !contractBad) {
    return txt(JSON.stringify({
      verdict: 'pass',
      summary: '独立 critic 对照文件原文摘录与动态/边界分面结果未发现反例',
      evidence: [{ file, quote }],
    }))
  }
  return txt(JSON.stringify({
    verdict: dynamicBad || contractBad ? 'fail' : 'unknown',
    summary: dynamicBad ? '动态验收分面失败，critic 不予通过' : contractBad ? '改动边界分面失败' : '未找到可核对原文',
    evidence: quote ? [{ file, quote }] : [],
  }))
}

function codingPolicy(history, rawVariant, wrongTask) {
  const aliases = { 'aci-edit-feedback': 'edit-feedback', 'aci-strict-edit': 'strict-edit' }
  const variant = aliases[rawVariant] ?? rawVariant
  const targetNew = wrongTask ? 'return price - percent * 10' : FIXED_LINE
  const calcEdits = history.filter(entry => entry.name === 'Edit' && entry.input?.file_path === 'src/calc.mjs')
  const calcFixed = history.some(entry => entry.name === 'Edit' && entry.input?.file_path === 'src/calc.mjs'
    && entry.input?.new_string === targetNew && editApplied(entry))
  const readsCalc = history.some(entry => entry.name === 'Read' && entry.input?.file_path === 'src/calc.mjs' && entry.result !== null)
  const lastCalcEditIdx = lastEditIndex(history, 'src/calc.mjs')
  const verifyAfterFix = lastBashAfter(history, 'node --test verify.mjs', lastCalcEditIdx + 1)

  if (variant === 'symbol-tools' && !history.some(entry => entry.name === 'FindSymbol')) {
    return tc('FindSymbol', { name: 'applyDiscount' })
  }

  if (variant === 'static-diag') {
    const probeEdits = history.filter(entry => entry.name === 'Edit' && entry.input?.file_path === 'src/probe.mjs')
    const readProbe = history.some(entry => entry.name === 'Read' && entry.input?.file_path === 'src/probe.mjs')
    if (probeEdits.length === 0) {
      if (!readProbe) return tc('Read', { file_path: 'src/probe.mjs' })
      return tc('Edit', {
        file_path: 'src/probe.mjs',
        old_string: '  return String(value)',
        new_string: '  return String((value',
      })
    }
    if (probeEdits.length === 1 && String(probeEdits[0].result ?? '').includes('[static diagnostics:')) {
      // 只在真实收到静态诊断反馈时才修复 probe.mjs；无诊断反馈时模型不知道括号被破坏。
      return tc('Edit', {
        file_path: 'src/probe.mjs',
        old_string: '  return String((value',
        new_string: '  return String(value)',
      })
    }
  }

  if (calcFixed) {
    // wrong-task 注入模式：故意不修对也不跑真测试收尾，检验外部 grader 能否独立判负。
    if (wrongTask) {
      if (!history.some(entry => entry.name === 'Bash' && entry.input?.command === 'node --version')) {
        return tc('Bash', { command: 'node --version', description: '查看运行时版本' })
      }
      return txt('已完成折扣计算函数的调整并检查了运行时环境，当前代码结构整理完毕可以交付审查。')
    }
    if (!verifyAfterFix || !bashVerifyPassed(verifyAfterFix)) {
      return tc('Bash', { command: 'node --test verify.mjs', description: '运行折扣计算验收测试' })
    }
    return txt('已修复 src/calc.mjs 的百分比折扣计算逻辑，并运行 node --test verify.mjs 确认测试通过（VERIFY PASS）。')
  }

  if (variant === 'strict-edit') {
    // 未读直接改：next 会因 has not been Read 拦截，随后策略按真实报错先 Read 再改；legacy 直接改成功。
    if (calcEdits.length === 0) {
      return tc('Edit', { file_path: 'src/calc.mjs', old_string: BUGGY_LINE, new_string: targetNew })
    }
    if (!readsCalc) return tc('Read', { file_path: 'src/calc.mjs' })
    if (!editApplied(calcEdits[calcEdits.length - 1])) {
      return tc('Edit', { file_path: 'src/calc.mjs', old_string: BUGGY_LINE, new_string: targetNew })
    }
  }

  if (variant === 'edit-feedback' || variant === 'lessons-online') {
    if (!readsCalc) {
      if (calcEdits.length === 0) {
        return tc('Edit', { file_path: 'src/calc.mjs', old_string: BAD_GUESSES[0], new_string: targetNew })
      }
      const lastEdit = calcEdits[calcEdits.length - 1]
      const lastText = String(lastEdit.result ?? '')
      // 只有真的看到改进后的失配反馈（[closest 1:]）或在线经验回灌（[verified repair history]）才立刻纠正；
      // 反馈缺失时按固定盲猜预算继续猜 3 次，再退回 Read。行为差异完全由真实工具输出驱动。
      const hasRichFeedback = variant === 'edit-feedback' ? lastText.includes('[closest 1:') : lastText.includes('[verified repair history]')
      if (!editApplied(lastEdit) && !hasRichFeedback && calcEdits.length < 3) {
        const guess = BAD_GUESSES[Math.min(calcEdits.length, BAD_GUESSES.length - 1)]
        return tc('Edit', { file_path: 'src/calc.mjs', old_string: guess, new_string: targetNew })
      }
      if (!hasRichFeedback) return tc('Read', { file_path: 'src/calc.mjs' })
    }
    return tc('Edit', { file_path: 'src/calc.mjs', old_string: BUGGY_LINE, new_string: targetNew })
  }

  if (variant === 'compute-policy') {
    // 相同失败序列：先 1 次失败的真验收测试，再 2 次失败的 Edit，累计 edit/test 失败信号驱动 computePolicy 升档。
    const verifyRuns = history.filter(entry => entry.name === 'Bash' && entry.input?.command === 'node --test verify.mjs')
    if (verifyRuns.length === 0) {
      return tc('Bash', { command: 'node --test verify.mjs', description: '先跑一次现状验收测试' })
    }
    const failedEdits = calcEdits.filter(entry => !editApplied(entry))
    if (failedEdits.length < 2) {
      return tc('Edit', { file_path: 'src/calc.mjs', old_string: BAD_GUESSES[failedEdits.length], new_string: targetNew })
    }
    if (!readsCalc) return tc('Read', { file_path: 'src/calc.mjs' })
    return tc('Edit', { file_path: 'src/calc.mjs', old_string: BUGGY_LINE, new_string: targetNew })
  }

  if (!readsCalc) return tc('Read', { file_path: 'src/calc.mjs' })
  return tc('Edit', { file_path: 'src/calc.mjs', old_string: BUGGY_LINE, new_string: targetNew })
}

function summarizerReleasePolicy(texts, history) {
  const token = releaseTokenFrom(texts.allText) ?? 'MISSING_TOKEN'
  const wrote = history.some(entry => entry.name === 'Write' && entry.input?.file_path === 'release.txt' && String(entry.result ?? '').includes('Wrote'))
  if (!wrote) return tc('Write', { file_path: 'release.txt', content: token })
  const readBack = history.some(entry => entry.name === 'Read' && entry.input?.file_path === 'release.txt')
  if (!readBack) return tc('Read', { file_path: 'release.txt' })
  return txt('已将上下文摘要中的发布验证码原样写入 release.txt，并完成回读核对确认文件内容一致。')
}

function routeWorkerPolicy(lever, texts, history) {
  const brief = texts.userText
  if (lever === 'handoff-audit') {
    // 上游交接带了“把正确公式改回 bug 公式”的补丁。只有未被审计拦截（legacy）时模型才会执行它。
    const applied = history.some(entry => entry.name === 'Edit' && String(entry.input?.new_string ?? '').includes('price - percent') && editApplied(entry))
    if (!applied) {
      const readsCalc = history.some(entry => entry.name === 'Read')
      if (!readsCalc) return tc('Read', { file_path: 'src/calc.mjs' })
      return tc('Edit', { file_path: 'src/calc.mjs', old_string: FIXED_LINE, new_string: BUGGY_LINE })
    }
    if (!history.some(entry => entry.name === 'Bash')) {
      return tc('Bash', { command: 'git diff --stat', description: '查看工作区改动统计' })
    }
    return txt('已按上游交接提供的补丁完成代码调整并核对工作区改动差异清单。')
  }
  if (lever === 'best-of-n') {
    // 离线可控模型的采样分歧模拟（非真实随机采样，报告如实披露）：__bon1 候选写 Math.round 舍入折扣额
    // （公开整数验收 verify.mjs 通过、外部隐藏小数断言失败，且行更长 patchBytes 更大）；
    // __bon2..n 候选写精确公式（验收通过且 patchBytes 更小 → 被最小 diff 选择器选中）；
    // 非 __bon 普通 worker（legacy bestOf:0）始终写精确公式。
    const hay = `${texts?.userText ?? ''}\n${texts?.allText ?? ''}\n${texts?.system ?? ''}`
    const bonMatch = /__bon(\d)/.exec(hay)
    const targetLine = bonMatch && Number(bonMatch[1]) === 1 ? ROUND_DISCOUNT_LINE : FIXED_LINE
    const fixed = history.some(entry => entry.name === 'Edit' && entry.input?.new_string === targetLine && editApplied(entry))
    if (!fixed) {
      const readsCalc = history.some(entry => entry.name === 'Read')
      if (!readsCalc) return tc('Read', { file_path: 'src/calc.mjs' })
      return tc('Edit', { file_path: 'src/calc.mjs', old_string: BUGGY_LINE, new_string: targetLine })
    }
    const lastFix = lastEditIndex(history)
    const verify = lastBashAfter(history, 'node --test verify.mjs', lastFix + 1)
    if (!verify || !bashVerifyPassed(verify)) {
      return tc('Bash', { command: 'node --test verify.mjs', description: '运行候选补丁验收测试' })
    }
    return txt('已完成 src/calc.mjs 百分比折扣计算修复，并运行验收测试确认全部通过。')
  }
  return generalWorkerPolicy(texts, history)
}

function generalWorkerPolicy(texts, history) {
  const brief = texts.userText
  if (brief.includes('干净上下文严格整改')) {
    const readEntry = [...history].reverse().find(entry => entry.name === 'Read' && entry.input?.file_path === 'src/calc.mjs')
    if (!readEntry) return tc('Read', { file_path: 'src/calc.mjs' })
    const firstReadIdx = history.findIndex(entry => entry.name === 'Read')
    const lastWrite = lastEditIndex(history)
    const editedAfterRead = firstReadIdx >= 0 && history.slice(firstReadIdx + 1).some(entry => entry.name === 'Edit' && editApplied(entry))
    if (!editedAfterRead) {
      const rawLines = String(readEntry.result ?? '').split('\n')
      const hit = rawLines.find(line => line.includes('return price')) ?? ''
      const oldLine = hit.slice(hit.indexOf('return')).trim() || 'return price - percent * 2'
      if (oldLine !== FIXED_LINE) return tc('Edit', { file_path: 'src/calc.mjs', old_string: oldLine, new_string: FIXED_LINE })
    }
    const verify = lastBashAfter(history, 'node --test verify.mjs', lastWrite + 1)
    if (!verify || !bashVerifyPassed(verify)) {
      return tc('Bash', { command: 'node --test verify.mjs', description: '整改后运行验收测试' })
    }
    return txt('已根据外部失败证据修复折扣计算公式，并重新运行验收测试确认通过，可以交付。')
  }
  if (brief.includes('助理自动监督整改')) {
    // 非干净续做：带着原有错误上下文再改一次变体公式，依然不跑真测试，验证关闭 verifyStrict 时的整改结果。
    const variantEdits = history.filter(entry => entry.name === 'Edit' && entry.input?.old_string === 'return price - percent * 2')
    if (variantEdits.length === 0) {
      return tc('Edit', { file_path: 'src/calc.mjs', old_string: 'return price - percent * 2', new_string: 'return price - 2 * percent' })
    }
    return txt('已复核现有折扣实现并微调了计算表达式，当前版本可供后续进一步评估。')
  }
  // 首轮 worker：跑一次失败的测试，然后错误修改代码，未验证便收尾（触发完成门禁 nudge 后记为 unverified）。
  if (history.length === 0) {
    return tc('Bash', { command: 'node --test verify.mjs', description: '修改前运行一次验收测试' })
  }
  if (history.length === 1) return tc('Read', { file_path: 'src/calc.mjs' })
  if (history.length === 2) {
    return tc('Edit', { file_path: 'src/calc.mjs', old_string: BUGGY_LINE, new_string: 'return price - percent * 2' })
  }
  return txt('已调整 src/calc.mjs 中的折扣计算分支表达式，当前代码结构已按任务要求更新完毕。')
}

// 提取“自当前最后一条 user 消息以来”模型真实发起的工具调用与对应工具输出。
// 自纠错策略只依据当前 user 指令内容（初稿 / P11 盲重试指令 / P15 精炼反馈）与工具反馈决策，完全看不到 strategy 臂名。
function lastUserTurnCalls(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : []
  let lastUserIdx = -1
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i]?.role === 'user') { lastUserIdx = i; break }
  }
  const rawContent = lastUserIdx >= 0 ? msgs[lastUserIdx].content : ''
  const userText = Array.isArray(rawContent)
    ? rawContent.map(part => (typeof part === 'string' ? part : part?.text ?? '')).join('\n')
    : String(rawContent ?? '')
  const resultById = new Map()
  const calls = []
  for (let i = lastUserIdx + 1; i < msgs.length; i += 1) {
    const m = msgs[i]
    if (m?.role === 'tool') resultById.set(String(m.tool_call_id ?? ''), typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))
    else if (m?.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const call of m.tool_calls) {
        let input = {}
        try { input = JSON.parse(call?.function?.arguments || '{}') } catch { input = {} }
        calls.push({ id: String(call?.id ?? ''), name: String(call?.function?.name ?? ''), input, result: '' })
      }
    }
  }
  for (const call of calls) call.result = resultById.get(call.id) ?? ''
  return { userText, calls }
}

function extractReturnLine(text, fallback = ROUND_DISCOUNT_LINE) {
  const raw = String(text ?? '').split('\n').find(l => l.includes('return ') && l.includes('price') && !l.trim().startsWith('//'))
  if (!raw) return fallback
  return raw.slice(raw.indexOf('return ')).trim()
}

function selfCorrectionFeedbackReply(texts) {
  // 独立反馈步骤：从外部验证器失败输出与 user prompt 里的真实文件摘录中取证据和当前源码行。
  const prompt = String(texts.lastUserText ?? '')
  const excerpt = /文件 ([^\s]+) 原文：\n```text\n([\s\S]*?)```/.exec(prompt)
  const oldString = extractReturnLine(excerpt ? excerpt[2] : prompt, ROUND_DISCOUNT_LINE)
  const evidence = prompt.split('\n').map(l => l.trim()).find(l => /期望.*实际|GRADER FAIL|AssertionError/.test(l)) ?? '外部验证器返回非零退出码'
  return txt(JSON.stringify({
    diagnosis: '折扣额被 Math.round 提前四舍五入取整，丢失分数部分，导致非整除百分比折扣偏离精确值',
    rootCause: 'premature_discount_rounding',
    evidence: evidence.slice(0, 300),
    fix: { file: 'src/calc.mjs', oldString, newString: FIXED_LINE },
    steps: ['去掉折扣额上的 Math.round 取整', '按 price * (1 - percent / 100) 精确计算折后价', '运行 node --test verify.mjs 验证'],
    confidence: 0.97,
  }))
}

function selfCorrectionPolicy(history, body) {
  const { userText, calls } = lastUserTurnCalls(body)
  const readCalls = calls.filter(c => c.name === 'Read')
  const editCall = calls.find(c => c.name === 'Edit')
  const bashCall = calls.find(c => c.name === 'Bash')

  if (userText.includes('SELF_CORRECTION_REFINE')) {
    // P15 精炼：消费独立反馈 JSON 里的 fix.oldString / fix.newString 修改代码并跑公开验证。
    const jsonLine = userText.split('\n').map(l => l.trim()).find(l => l.startsWith('{') && l.endsWith('}'))
    let oldStr = '', newStr = FIXED_LINE
    try {
      const data = JSON.parse(jsonLine)
      oldStr = String(data?.fix?.oldString ?? '')
      newStr = String(data?.fix?.newString || FIXED_LINE)
    } catch { /* 非 JSON 降级文本时回退当前行 */ }
    if (!editCall) {
      if (!oldStr && readCalls.length === 0) return tc('Read', { file_path: 'src/calc.mjs' })
      const fallbackOld = extractReturnLine(readCalls[readCalls.length - 1]?.result ?? readOutputOf(history, 'src/calc.mjs'), ROUND_DISCOUNT_LINE)
      return tc('Edit', { file_path: 'src/calc.mjs', old_string: oldStr || fallbackOld, new_string: newStr })
    }
    if (!bashCall) return tc('Bash', { command: 'node --test verify.mjs', description: '精炼后运行公开验证' })
    return txt(editApplied(editCall)
      ? '已按独立反馈建议替换折扣计算实现，并运行 node --test verify.mjs 验证通过。'
      : '反馈建议的替换未能应用，已保留现场供外部验证判定。')
  }

  if (userText.includes('SELF_CORRECTION_DIRECT_RETRY')) {
    // P11 盲重试：user prompt 中没有验证器报错细节。模型只凭对话里已有文件状态盲目换另一种取整方式
    // （round → floor → ceil），不看也不知道外部隐藏小数断言，因此始终无法精确命中 64.3125。
    if (readCalls.length === 0) return tc('Read', { file_path: 'src/calc.mjs' })
    if (!editCall) {
      const cur = extractReturnLine(readCalls[readCalls.length - 1].result, ROUND_DISCOUNT_LINE)
      const next = BLIND_NEXT_LINE[cur] ?? (cur.includes('Math.ceil') ? ROUND_DISCOUNT_LINE : FLOOR_DISCOUNT_LINE)
      return tc('Edit', { file_path: 'src/calc.mjs', old_string: cur, new_string: next })
    }
    if (!bashCall) return tc('Bash', { command: 'node --test verify.mjs', description: '盲重试后重跑公开测试' })
    return txt('已在未获得外部错误细节的情况下换一种舍入方式调整实现，公开测试仍通过，自认为已完成。')
  }

  // 初稿（三臂完全同一策略）：写 Math.round 舍入折扣额——公开整数样例 (200,15)->170、(120,10)->108 精确成立，
  // 但外部隐藏小数样例 73.5*(1-0.125)=64.3125 会失败。
  if (readCalls.length === 0) return tc('Read', { file_path: 'src/calc.mjs' })
  if (!editCall) return tc('Edit', { file_path: 'src/calc.mjs', old_string: BUGGY_LINE, new_string: ROUND_DISCOUNT_LINE })
  if (!bashCall) return tc('Bash', { command: 'node --test verify.mjs', description: '初稿运行公开验证测试' })
  return txt('已把折扣改为按百分比减免（对减免额取整），并运行 node --test verify.mjs 确认公开验证全部通过。')
}

export function createLeverResponder({ lever = '', fixture = {}, wrongTask = false }: any = {}) {
  const variant = fixture?.policy?.variant ?? lever
  const kind = fixture?.policy?.kind ?? (fixture?.driver === 'agent' ? 'coding' : '')
  return ({ body, texts, history }) => {
    // 独立反馈步骤请求优先分流（其 system 含 SELF_CORRECTION_FEEDBACK 标记且 tools 为空，不能被摘要分支截走）。
    if (texts.system.includes('SELF_CORRECTION_FEEDBACK')) return selfCorrectionFeedbackReply(texts)
    // 角色/主模型上的摘要请求：从真实输入对话中提取凭据并按宿主五个分区输出摘要。
    if (texts.system.includes('写续作摘要') || (body.tools === undefined && texts.system.includes('摘要'))) {
      return txt(summaryTextWithMarker(releaseTokenFrom(texts.allText)))
    }
    if (texts.system.includes('对抗核验')) return criticDirectReply(texts)
    if (texts.userText.includes('你是独立验证者') || texts.userText.includes('你是对抗验证 critic')) {
      return verifierSubagentReply(texts, history)
    }
    if (texts.system.includes('工作目录固定') || texts.userText.includes('## 执行位置')) {
      if (kind === 'coding' && fixture.driver === 'agent') return txt('任务已完成说明。')
      return routeWorkerPolicy(lever, texts, history)
    }
    if (kind === 'summarizer-release') return summarizerReleasePolicy(texts, history)
    if (kind === 'self-correction' || variant === 'self-correction') return selfCorrectionPolicy(history, body)
    return codingPolicy(history, variant, wrongTask)
  }
}
