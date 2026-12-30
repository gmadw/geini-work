// 轨迹 JSONL 的确定性格式转换器：同一份导出记录直接喂给 prompt-shadow / memory-eval，不需要手工映射。
import { datasetStats } from './dataset.ts'

function sanitizeScenarioInput(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  return { value: value ?? null }
}

function finalAssistantText(record) {
  const steps = Array.isArray(record?.steps) ? record.steps : []
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const text = String(steps[index]?.assistant ?? '').trim()
    if (text) return text
  }
  return ''
}

// 把一条轨迹记录复现成一个 prompt-shadow case：
// - Router 轮次按记录里的 assistant 步骤重放（tool_use 保留脱敏后的入参），worker 场景由子代理记录或兜底完成文本生成；
// - 非 Router 轮次只重放最终回答文本（prompt-shadow 的 router 场景不执行普通工具）；
// - 期望只放确定成立的断言（输出包含最终回答片段 + 宽松轮次上限），不虚构未记录的验证结论。
export function trajectoryToShadowCases(records) {
  const list = Array.isArray(records) ? records : []
  return list.map(record => {
    const steps = Array.isArray(record?.steps) ? record.steps : []
    const finalText = finalAssistantText(record)
    const router = []
    if (record?.router === true) {
      steps.forEach((step, stepIndex) => {
        const content = []
        if (step?.assistant) content.push({ type: 'text', text: String(step.assistant) })
        ;(step?.toolCalls ?? []).forEach((call, callIndex) => {
          content.push({
            type: 'tool_use',
            id: String(call?.id ?? `shadow-${stepIndex}-${callIndex}`),
            name: String(call?.name ?? 'unknown'),
            input: sanitizeScenarioInput(call?.input),
          })
        })
        if (content.length) router.push({ role: 'assistant', content })
      })
    }
    if (!router.length) {
      router.push({ role: 'assistant', content: [{ type: 'text', text: finalText || '（无输出）' }] })
    }
    const children = Array.isArray(record?.children) ? record.children : []
    const childText = children.length
      ? `子代理完成：${children.map(child => child.id).filter(Boolean).join('、') || 'task'}`
      : '子代理完成'
    const worker = [{ role: 'assistant', content: [{ type: 'text', text: childText }] }]
    const expect: any = { maxToolRounds: 200, maxCycles: 60 }
    const snippet = finalText.split('\n')[0].trim().slice(0, 60)
    if (snippet) expect.outputIncludes = snippet
    const humanSignal = record?.humanSignal
    const variant = humanSignal ? `参考上一轮用户反馈（${humanSignal.label}/${humanSignal.source}）调整做法。` : ''
    return {
      name: `${record?.sessionId ?? 'session'}:${record?.turn ?? '?'} ${String(record?.prompt ?? '').slice(0, 40)}`.trim(),
      prompt: String(record?.prompt ?? '').trim() || '（空提示）',
      router,
      worker,
      variant,
      expect,
      provenance: {
        source: 'geini.dataset',
        format: 'shadow',
        sessionId: record?.sessionId ?? null,
        turn: record?.turn ?? null,
        model: record?.model ?? null,
        mode: record?.mode ?? null,
        router: record?.router === true,
        replay: record?.router === true ? 'router-steps' : 'final-output-only',
        children: children.length,
        outcomeStatus: record?.outcome?.status ?? null,
        gate: record?.outcome?.gate ?? null,
      },
    }
  })
}

// 把轨迹里的 Memory add 工具调用转成 memory-eval fixture（确定性、无外部依赖）。
// 每个条目的查询就是它的原文本（确保可复现且不依赖分词猜测）；同一文本去重避免并列平手。
export function trajectoryToMemoryFixture(records, manifest: any = null, now: string = new Date().toISOString()) {
  const list = Array.isArray(records) ? records : []
  const entries = []
  const queries = []
  const seenTexts = new Set()
  for (const record of list) {
    const steps = Array.isArray(record?.steps) ? record.steps : []
    let callIndex = 0
    for (const step of steps) {
      for (const call of step?.toolCalls ?? []) {
        callIndex += 1
        if (call?.name !== 'Memory' || call?.input?.action !== 'add') continue
        const text = String(call.input.text ?? '').trim()
        if (!text || seenTexts.has(text)) continue
        seenTexts.add(text)
        const id = `traj-${String(record.sessionId ?? 'session').replace(/[^A-Za-z0-9._-]/g, '-')}-${record.turn ?? '?'}-${callIndex}`
        const date = String(record.startedAt ?? '').slice(0, 10) || now.slice(0, 10)
        entries.push({
          id,
          date,
          text,
          tags: [],
          source: 'agent',
          trust: 'unverified-external',
          provenance: { sessionId: record.sessionId ?? null, turn: record.turn ?? null, callId: call.id ?? null },
        })
        queries.push({ query: text, expect: id })
      }
    }
  }
  return {
    ...(manifest ? { manifest } : {}),
    now,
    entries,
    queries,
    stats: datasetStats(list),
  }
}
