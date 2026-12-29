// 杠杆评测过程指标的纯函数计算：全部来自真实有序账本事件，杜绝硬编码 true / 固定 1 次。
import { isVerificationCommand } from './completion-gate.ts'

// 基础设施/模型 API 故障判定（与“模型正常跑完但任务没做对”严格区分）。
// 不把 handoff 核验失败、测试断言失败、任务验收失败当成基础设施错误。
const INFRA_PATTERNS = [
  /OpenAI-compatible API\s+[45]\d\d\b/i,
  /模型连接中断/i,
  /\bfetch failed\b/i,
  /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE)\b/,
  /socket hang up/i,
  /worker (?:超时|结果不可读|exit [1-9])/i,
]

export function isInfraErrorMessage(text) {
  const value = String(text ?? '')
  if (!value) return false
  return INFRA_PATTERNS.some(pattern => pattern.test(value))
}

const WRITE_NAMES = new Set(['Write', 'Edit', 'NotebookEdit'])

// 从一次运行的全部根账本事件中重建工具执行与验证序列：
// - 根工具：tool_call 提供 name/input，tool_result 提供 ok/blockedBy/preview，按 tool_result 在账本中的位置排序；
// - 子代理 / Route worker：subagent_end 携带每个子代理真实的紧凑 trace（{name, arg, ok, blockedBy, wrote, preview}），
//   连同其内部工具调用一起计入，避免 Route/Best-of-N/严格整改的 token 与工具调用全部漏记为 0；
// - 验证次数：Bash 真验证命令（经 isVerificationCommand 过滤，排除 cat/--help/只读查看）+ Verify 工具的 verification 账本事件。
export function computeExecutionMetrics(ledgerEvents = []) {
  const callsById = new Map()
  const events = Array.isArray(ledgerEvents) ? ledgerEvents : []
  // 第一遍索引 tool_call 的 name/input，供后面的 tool_result 配对。
  events.forEach((event, index) => {
    if (event?.type === 'ledger' && event.event === 'tool_call' && event.id !== undefined) {
      callsById.set(event.id, { name: event.name, input: event.input ?? {}, index })
    }
  })

  const entries = []
  let rootToolResults = 0
  let subagentRuns = 0
  let subagentToolCalls = 0

  events.forEach((event, index) => {
    if (event?.type !== 'ledger') return
    if (event.event === 'tool_result') {
      const call = callsById.get(event.id)
      const name = String(event.name ?? call?.name ?? '')
      const input = call?.input ?? {}
      const ok = event.ok === true
      const blockedBy = event.blockedBy ?? null
      // Verify 的通过/失败以 verification 事件里的 overall 为准，不在这里重复计一次。
      const isBashVerify = name === 'Bash' && isVerificationCommand(String(input.command ?? ''))
      entries.push({
        order: index * 1000,
        source: 'root',
        kind: isBashVerify ? 'verify' : 'tool',
        name,
        arg: String(input.command ?? input.file_path ?? '').slice(0, 160),
        ok,
        blockedBy,
        pass: isBashVerify ? ok && !blockedBy : null,
        wrote: ok && WRITE_NAMES.has(name),
      })
      rootToolResults += 1
      return
    }
    if (event.event === 'verification') {
      entries.push({
        order: index * 1000 + 1,
        source: 'verify-tool',
        kind: 'verify',
        name: 'Verify',
        arg: `overall=${event.overall}`,
        ok: event.overall === 'pass',
        blockedBy: null,
        pass: event.overall === 'pass',
        wrote: false,
      })
      return
    }
    if (event.event === 'subagent_end') {
      subagentRuns += 1
      const trace = Array.isArray(event.trace) ? event.trace : []
      trace.forEach((item, subIndex) => {
        const name = String(item?.name ?? '')
        const arg = String(item?.arg ?? '')
        const ok = item?.ok === true
        const isBashVerify = name === 'Bash' && isVerificationCommand(arg)
        const isVerifyTool = name === 'Verify'
        subagentToolCalls += 1
        entries.push({
          order: index * 1000 + (subIndex + 1) / (trace.length + 1),
          source: event.kind === 'route' ? 'route' : 'task',
          kind: isBashVerify || isVerifyTool ? 'verify' : 'tool',
          name,
          arg: arg.slice(0, 160),
          ok,
          blockedBy: item?.blockedBy ?? null,
          pass: isBashVerify
            ? ok && !item?.blockedBy
            : isVerifyTool
              ? ok && !/overall=fail/i.test(String(item?.preview ?? ''))
              : null,
          wrote: Boolean(item?.wrote) || (ok && WRITE_NAMES.has(name)),
        })
      })
    }
  })

  entries.sort((left, right) => left.order - right.order)
  const verifyRuns = entries
    .filter(entry => entry.kind === 'verify')
    .map(entry => ({ pass: entry.pass === true, kind: entry.name === 'Bash' ? 'bash' : 'verify-tool', arg: entry.arg, order: entry.order }))
  const firstPass = verifyRuns.find(run => run.pass) ?? null
  const toolErrors = entries.filter(entry => entry.kind === 'tool' && (entry.ok !== true || entry.blockedBy !== null)).length
  const reworkAfterVerify = firstPass
    ? entries.some(entry => entry.order > firstPass.order && entry.wrote)
    : false

  return {
    toolCalls: entries.filter(entry => entry.kind !== 'verify' || entry.source !== 'verify-tool').length,
    rootToolCalls: rootToolResults,
    subagentRuns,
    subagentToolCalls,
    toolErrors,
    verifyRuns,
    verifyAttempted: verifyRuns.length > 0,
    verifyAttempts: verifyRuns.length,
    passedFirstVerify: verifyRuns.length > 0 && verifyRuns[0].pass === true,
    verifiedAtLeastOnce: Boolean(firstPass),
    reworkAfterVerify,
  }
}
