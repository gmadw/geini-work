// OpenTelemetry Trace（OTLP JSON 模型）组装纯逻辑：不导入 Node 模块、不访问宿主全局对象。
// 隐私原则：span 属性只放工具名、布尔/数值指标、模型名、状态码、用量与费用，
// 绝不导出原始 prompt、模型回复、工具入参或结果正文；需要内容时走离线 trace-export 的显式开关。

function attr(key, value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'boolean') return { key, value: { boolValue: value } }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value)) return { key, value: { intValue: String(value) } }
    return { key, value: { doubleValue: value } }
  }
  return { key, value: { stringValue: String(value).slice(0, 200) } }
}

export function otlpAttributes(pairs) {
  return Object.entries(pairs)
    .map(([key, value]) => attr(key, value))
    .filter(Boolean)
}

function mergeAttributes(base, extra) {
  const byKey = new Map(base.map(item => [item.key, item]))
  for (const item of extra) byKey.set(item.key, item)
  return [...byKey.values()]
}

function toNano(ms) {
  return String(BigInt(Math.max(0, Math.round(ms))) * 1_000_000n)
}

function startMsOf(span) {
  return Number(BigInt(span.startTimeUnixNano) / 1_000_000n)
}

function endFromDuration(span, durationMs, fallbackMs) {
  const startMs = startMsOf(span)
  const endMs = Number.isFinite(durationMs) && durationMs >= 0 ? startMs + durationMs : fallbackMs
  return toNano(endMs)
}

function usageAttrs(usage) {
  if (!usage || typeof usage !== 'object') return {}
  const input = Number(usage.inputTotal ?? usage.input ?? 0)
  const output = Number(usage.output ?? 0)
  return {
    ...(input > 0 ? { 'gen_ai.usage.input_tokens': Math.floor(input) } : {}),
    ...(output > 0 ? { 'gen_ai.usage.output_tokens': Math.floor(output) } : {}),
    ...(Number(usage.cacheRead) > 0 ? { 'geini.usage.cache_read_tokens': Math.floor(Number(usage.cacheRead)) } : {}),
    ...(Number(usage.cacheWrite) > 0 ? { 'geini.usage.cache_write_tokens': Math.floor(Number(usage.cacheWrite)) } : {}),
  }
}

function costAttrs(cost) {
  if (!cost || typeof cost !== 'object') return {}
  const out = {}
  for (const key of ['total', 'input', 'output', 'cacheRead', 'cacheWrite']) {
    const value = Number(cost[key])
    if (Number.isFinite(value)) out[`geini.cost.${key}`] = value
  }
  return out
}

const ABNORMAL_TURN_STATUS = new Set(['error', 'aborted', 'stopped', 'budget_limited'])

// 增量跟踪器：跨多次 flush 保存未闭合的 turn/chat/tool/subagent span，避免中途 flush 把父子配对拆丢。
export function createOtelSpanTracker({ newTraceId, newSpanId }) {
  const openTurns = new Map()
  const openChats = new Map()
  const openTools = new Map()
  const openSubagents = new Map()

  const publicSpan = span => {
    // 去掉只供跟踪器内部关联用的字段，导出结构只保留 OTLP span 标准字段。
    const { model: _model, round: _round, subagentId: _subagentId, kind: _kind, ...clean } = span
    return clean
  }
  const closeSpan = (span, tsMs, durationMs, status, extraAttrs = {}) => ({
    ...publicSpan(span),
    endTimeUnixNano: endFromDuration(span, durationMs, tsMs),
    attributes: mergeAttributes(span.attributes, otlpAttributes(extraAttrs)),
    status,
  })

  const spanBase = (ts, name, parent, attrs) => ({
    traceId: parent?.traceId ?? newTraceId(),
    spanId: newSpanId(),
    ...(parent ? { parentSpanId: parent.spanId } : {}),
    name,
    kind: 1,
    startTimeUnixNano: toNano(ts),
    endTimeUnixNano: '',
    attributes: otlpAttributes(attrs),
    status: { code: 0 },
  })

  return {
    push(events, nowMs) {
      const completed = []
      for (const entry of events ?? []) {
        const event = entry?.event
        const data = entry?.data ?? {}
        const ts = Number.isFinite(Number(entry?.tsMs)) ? Number(entry.tsMs) : nowMs
        const turnKey = String(data.turn ?? 0)

        if (event === 'turn_start') {
          openTurns.set(turnKey, {
            ...spanBase(ts, 'agent.turn', null, {
              turn: Number(turnKey),
              'gen_ai.operation.name': 'invoke_agent',
              'gen_ai.request.model': data.model ?? undefined,
              'gen_ai.provider.name': data.provider ?? undefined,
              'geini.permission.mode': data.mode ?? undefined,
              'geini.unattended': Boolean(data.unattended),
            }),
            model: data.model ?? undefined,
          })
          continue
        }

        if (event === 'model_request') {
          const turn = openTurns.get(turnKey)
          const round = Number(data.round ?? 0)
          openChats.set(`${turnKey}:${round}`, {
            ...spanBase(ts, 'chat', turn, {
              'gen_ai.operation.name': 'chat',
              'gen_ai.request.model': turn?.model ?? data.model ?? undefined,
              'geini.turn': Number(turnKey),
              'geini.round': round,
              'geini.tool_count': Number.isFinite(Number(data.toolCount)) ? Number(data.toolCount) : undefined,
            }),
            round,
          })
          continue
        }

        if (event === 'model_response') {
          const round = Number(data.round ?? 0)
          const key = `${turnKey}:${round}`
          const turn = openTurns.get(turnKey)
          const durationMs = Number(data.durationMs) || 0
          const span = openChats.get(key) ?? {
            ...spanBase(Math.max(0, ts - durationMs), 'chat', turn, {
              'gen_ai.operation.name': 'chat',
              'gen_ai.request.model': turn?.model ?? undefined,
              'geini.turn': Number(turnKey),
              'geini.round': round,
            }),
            round,
          }
          openChats.delete(key)
          completed.push(closeSpan(span, ts, durationMs, { code: 1 }, {
            'geini.duration_ms': durationMs,
            'geini.stop_reason': data.stopReason ?? undefined,
            'geini.tool_calls': Number.isFinite(Number(data.toolCalls)) ? Number(data.toolCalls) : undefined,
            ...usageAttrs(data.usage ?? {}),
            ...costAttrs(data.cost),
          }))
          continue
        }

        if (event === 'tool_call') {
          const turn = openTurns.get(turnKey)
          const span = {
            traceId: turn?.traceId ?? newTraceId(),
            spanId: newSpanId(),
            ...(turn ? { parentSpanId: turn.spanId } : {}),
            name: `execute_tool ${data.name ?? 'unknown'}`,
            kind: 3,
            startTimeUnixNano: toNano(ts),
            endTimeUnixNano: '',
            attributes: otlpAttributes({
              'gen_ai.operation.name': 'execute_tool',
              'gen_ai.tool.name': data.name ?? 'unknown',
              'geini.tool.call_id': data.id ?? undefined,
            }),
            status: { code: 0 },
          }
          openTools.set(`${turnKey}:${data.id ?? data.name}`, span)
          continue
        }

        if (event === 'tool_result') {
          const key = `${turnKey}:${data.id ?? data.name}`
          const span = openTools.get(key)
          if (!span) continue
          openTools.delete(key)
          completed.push(closeSpan(span, ts, Number(data.durationMs), data.ok ? { code: 1 } : { code: 2, message: String(data.blockedBy ?? 'tool failed').slice(0, 60) }, {
            'geini.tool.ok': Boolean(data.ok),
            'geini.tool.blocked_by': data.blockedBy ?? undefined,
            'geini.tool.duration_ms': Number.isFinite(Number(data.durationMs)) ? Number(data.durationMs) : undefined,
            'geini.tool.bytes': Number.isFinite(Number(data.bytes)) ? Number(data.bytes) : undefined,
            ...(data.secretRedacted === true ? { 'geini.tool.secret_redacted': true } : {}),
          }))
          continue
        }

        if (event === 'subagent_start') {
          const turn = openTurns.get(turnKey)
          const id = String(data.runId ?? data.id ?? data.name ?? 'task')
          const kind = data.kind ?? 'task'
          openSubagents.set(`${turnKey}:${id}`, {
            ...spanBase(ts, `subagent ${kind}`, turn, {
              'gen_ai.operation.name': 'invoke_agent',
              'geini.turn': Number(turnKey),
              'geini.subagent.id': data.id ?? id,
              'geini.subagent.run_id': data.runId ?? undefined,
              'geini.subagent.kind': kind,
              'geini.subagent.role': data.role ?? undefined,
              'geini.subagent.background': data.background === true ? true : undefined,
              'gen_ai.request.model': data.model ?? undefined,
            }),
            subagentId: data.id ?? id,
            kind,
          })
          continue
        }

        if (event === 'subagent_end') {
          const id = String(data.runId ?? data.id ?? data.name ?? 'task')
          const key = `${turnKey}:${id}`
          const turn = openTurns.get(turnKey)
          const durationMs = Number(data.durationMs) || 0
          const span = openSubagents.get(key) ?? {
            ...spanBase(Math.max(0, ts - durationMs), `subagent ${data.kind ?? 'task'}`, turn, {
              'gen_ai.operation.name': 'invoke_agent',
              'geini.turn': Number(turnKey),
              'geini.subagent.id': data.id ?? id,
              'geini.subagent.kind': data.kind ?? 'task',
            }),
            subagentId: data.id ?? id,
            kind: data.kind ?? 'task',
          }
          openSubagents.delete(key)
          completed.push(closeSpan(span, ts, durationMs, data.ok === false ? { code: 2, message: String(data.endReason ?? 'subagent failed').slice(0, 60) } : { code: 1 }, {
            'geini.status': data.ok === false ? 'error' : 'ok',
            'geini.end_reason': data.endReason ?? undefined,
            'geini.duration_ms': durationMs,
            'geini.rounds': Number(data.rounds) || undefined,
            ...usageAttrs(data.usage ?? {}),
            ...costAttrs(data.cost),
          }))
          continue
        }

        if (event === 'turn_end') {
          const span = openTurns.get(turnKey)
          if (!span) continue
          openTurns.delete(turnKey)
          const abnormal = ABNORMAL_TURN_STATUS.has(data.status) || ABNORMAL_TURN_STATUS.has(data.endReason)
          completed.push(closeSpan(
            span,
            ts,
            Number(data.durationMs),
            data.status === 'completed'
              ? { code: 1 }
              : abnormal
                ? { code: 2, message: String(data.endReason ?? data.status ?? 'error').slice(0, 60) }
                : { code: 0 },
            {
              ...usageAttrs(data.usage ?? data.mainUsage ?? {}),
              ...costAttrs(data.cost ?? data.mainCost),
              ...(Number.isFinite(Number(data.rounds)) ? { 'geini.turn.rounds': Number(data.rounds) } : {}),
              'geini.turn.end_reason': data.endReason ?? undefined,
              ...(Number(data.advisorCost?.total) > 0 ? { 'geini.advisor.cost_total': Number(data.advisorCost.total) } : {}),
            },
          ))
        }
      }
      return completed
    },

    // 只收口仍打开的 span；flush 默认不会调用它，避免回合中途 flush 把父 span 提前关闭。
    flushOpen(nowMs) {
      const rest = [...openTools.values(), ...openChats.values(), ...openSubagents.values(), ...openTurns.values()].map(span => ({
        ...publicSpan(span),
        endTimeUnixNano: toNano(nowMs),
      }))
      openTools.clear()
      openChats.clear()
      openSubagents.clear()
      openTurns.clear()
      return rest
    },

    openCount() {
      return openTools.size + openChats.size + openSubagents.size + openTurns.size
    },
  }
}

// 一次性纯函数入口：把完整账本事件序列转换为 OTLP spans。
export function ledgerEventsToSpans(events, { newTraceId, newSpanId, nowMs = 0 }: any = {}) {
  const tracker = createOtelSpanTracker({ newTraceId, newSpanId })
  return [...tracker.push(events, nowMs), ...tracker.flushOpen(nowMs)]
}

export function buildOtlpTracesPayload(spans, { serviceName = 'geini-work' }: any = {}) {
  if (!Array.isArray(spans) || spans.length === 0) return null
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: serviceName } }],
        },
        scopeSpans: [
          {
            scope: { name: 'geini-work.ledger' },
            spans,
          },
        ],
      },
    ],
  }
}
