// 账本 → OTLP/JSON 导出适配：只读账本事件，零依赖、零副作用，不改变 Agent 主路径。
// 输出结构对齐 OTel OTLP/JSON（resourceSpans → scopeSpans → spans），可直接投递给 OTel Collector 的 JSON 接收端。

import { groupTurns } from './ledger.ts'

const SCOPE = { name: 'geini.ledger', version: '1' }
const STATUS = { unset: 0, ok: 1, error: 2 }

function hashHex(text, length) {
  let left = 0x811c9dc5
  let right = 0x9e3779b9
  const value = String(text ?? '')
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    left = Math.imul(left ^ code, 0x01000193) >>> 0
    right = Math.imul(right ^ (code + index + 1), 0x85ebca6b) >>> 0
  }
  let out = ''
  while (out.length < length) {
    left = Math.imul(left ^ (right >>> 13), 0x01000193) >>> 0
    right = Math.imul(right ^ (left >>> 11), 0x85ebca6b) >>> 0
    out += left.toString(16).padStart(8, '0') + right.toString(16).padStart(8, '0')
  }
  return out.slice(0, length)
}

function toMs(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Date.parse(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : fallback
}

function toUnixNano(ms) {
  const value = Math.max(0, Math.round(Number(ms) || 0))
  return (BigInt(value) * 1_000_000n).toString()
}

function attributeValue(value) {
  if (typeof value === 'boolean') return { boolValue: value }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value }
  }
  return { stringValue: String(value ?? '') }
}

function attributesOf(record = {}) {
  const attributes = []
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined || value === null) continue
    attributes.push({ key, value: attributeValue(value) })
  }
  return attributes
}

function statusOf(code, message = '') {
  return message ? { code, message } : { code }
}

function preview(value, max = 160) {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function usageAttributes(usage: any = {}) {
  if (!usage || typeof usage !== 'object') return {}
  const record = {}
  if (usage.input !== undefined) record['gen_ai.usage.input_tokens'] = Number(usage.input) || 0
  if (usage.output !== undefined) record['gen_ai.usage.output_tokens'] = Number(usage.output) || 0
  if (usage.total !== undefined) record['geini.usage.total_tokens'] = Number(usage.total) || 0
  if (usage.cacheRead !== undefined) record['geini.usage.cache_read_tokens'] = Number(usage.cacheRead) || 0
  if (usage.cacheWrite !== undefined) record['geini.usage.cache_write_tokens'] = Number(usage.cacheWrite) || 0
  return record
}

function costAttributes(cost) {
  if (!cost || typeof cost !== 'object') return {}
  const record = {}
  for (const key of ['total', 'input', 'output', 'cacheRead', 'cacheWrite']) {
    if (cost[key] !== undefined && Number.isFinite(Number(cost[key]))) record[`geini.cost.${key}`] = Number(cost[key])
  }
  return record
}

// 账本是纯 JSONL 文本行（或已解析的 ledger 事件）→ OTLP/JSON。
// 默认只导出元数据（模型、轮次、工具名、耗时、状态、用量与成本）；prompt、回复与工具入参/结果预览
// 仅在显式 includeContent: true 时导出，避免离线分享 trace 时顺带泄露用户内容。
export function buildTraceExport(
  entries = [],
  { session = '', workspace = '', serviceName = 'geini', traceId = null, now = 0, includeContent = false } = {},
) {
  const turns = groupTurns(entries)
  const resolvedTraceId = /^[0-9a-f]{32}$/i.test(String(traceId ?? ''))
    ? String(traceId).toLowerCase()
    : hashHex(`${session || 'geini'}|${workspace || ''}`, 32)
  const spans = []

  for (const turn of turns) {
    const turnStart = turn.start ?? turn.events[0] ?? null
    const turnEnd = turn.end ?? turn.events[turn.events.length - 1] ?? turnStart
    const startMs = toMs(turnStart?.ts, toMs(turnEnd?.ts, now))
    const endMs = Math.max(startMs, toMs(turnEnd?.ts, startMs))
    const turnSpanId = hashHex(`${resolvedTraceId}|turn|${turn.turn}`, 16)
    const endStatus = turn.end?.status
    const endReason = turn.end?.endReason ?? null
    // aborted / stopped 也是非正常结束，不能按 OK 导出；只有 completed 才算成功。
    const abnormalStatus = new Set(['error', 'aborted', 'stopped', 'budget_limited'])
    const failed = abnormalStatus.has(endStatus) || abnormalStatus.has(endReason)
    const turnAttrs = {
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.request.model': turn.start?.model ?? '',
      'geini.session': session,
      'geini.workspace': workspace,
      'geini.turn': turn.turn,
      ...(includeContent ? { 'geini.prompt': preview(turn.start?.prompt ?? '', 300) } : {}),
      'geini.status': endStatus ?? 'interrupted',
      'geini.end_reason': endReason ?? '',
      'geini.rounds': turn.roundList.length,
      'geini.tools': turn.tools,
      ...usageAttributes(turn.usage),
      ...costAttributes(turn.cost),
    }
    spans.push({
      traceId: resolvedTraceId,
      spanId: turnSpanId,
      name: 'invoke_agent',
      kind: 1,
      startTimeUnixNano: toUnixNano(startMs),
      endTimeUnixNano: toUnixNano(endMs),
      attributes: attributesOf(turnAttrs),
      status: !turn.end
        ? statusOf(STATUS.unset)
        : failed
          ? statusOf(STATUS.error, String(endReason ?? endStatus ?? ''))
          : statusOf(STATUS.ok),
    })

    for (const round of turn.roundList) {
      const response = round.response ?? null
      const request = round.request ?? null
      const durationMs = Number(response?.durationMs) || 0
      const roundEndMs = toMs(response?.ts, toMs(request?.ts, endMs))
      const roundStartMs = request?.ts ? toMs(request.ts, roundEndMs) : Math.max(startMs, roundEndMs - durationMs)
      const roundSpanId = hashHex(`${resolvedTraceId}|turn|${turn.turn}|round|${round.round}`, 16)
      const attrs = {
        'gen_ai.operation.name': 'chat',
        'gen_ai.request.model': turn.start?.model ?? '',
        'geini.turn': turn.turn,
        'geini.round': round.round,
        'geini.duration_ms': durationMs,
        'geini.stop_reason': response?.stopReason ?? '',
        'geini.tool_calls': response?.toolCalls ?? round.calls.length,
        ...(includeContent ? { 'geini.response': preview(response?.said ?? '', 300) } : {}),
        ...usageAttributes(response?.usage ?? {}),
        ...costAttributes(response?.cost),
      }
      spans.push({
        traceId: resolvedTraceId,
        spanId: roundSpanId,
        parentSpanId: turnSpanId,
        name: 'chat',
        kind: 1,
        startTimeUnixNano: toUnixNano(roundStartMs),
        endTimeUnixNano: toUnixNano(Math.max(roundStartMs, roundEndMs)),
        attributes: attributesOf(attrs),
        status: response ? statusOf(STATUS.ok) : statusOf(STATUS.unset),
      })

      for (const item of round.calls) {
        const call = item.call ?? {}
        const result = item.result ?? null
        const toolDuration = Number(result?.durationMs) || 0
        const toolEndMs = toMs(result?.ts, toMs(call.ts, roundEndMs))
        const toolStartMs = result?.durationMs ? Math.max(roundStartMs, toolEndMs - toolDuration) : toMs(call.ts, toolEndMs)
        const toolSpanId = hashHex(`${resolvedTraceId}|turn|${turn.turn}|round|${round.round}|tool|${call.id ?? ''}`, 16)
        const ok = result ? result.ok !== false : false
        const toolAttrs = {
          'gen_ai.operation.name': 'execute_tool',
          'geini.turn': turn.turn,
          'geini.round': round.round,
          'gen_ai.tool.name': call.name ?? '',
          'gen_ai.tool.call.id': call.id ?? '',
          'geini.tool.ok': ok,
          'geini.tool.duration_ms': toolDuration,
          'geini.tool.blocked_by': result?.blockedBy ?? '',
          ...(includeContent ? {
            'geini.tool.input': preview(JSON.stringify(call.input ?? {}), 300),
            'geini.tool.result': preview(result?.preview ?? '', 300),
          } : {}),
        }
        spans.push({
          traceId: resolvedTraceId,
          spanId: toolSpanId,
          parentSpanId: roundSpanId,
          name: `execute_tool ${call.name ?? 'unknown'}`,
          kind: 1,
          startTimeUnixNano: toUnixNano(toolStartMs),
          endTimeUnixNano: toUnixNano(Math.max(toolStartMs, toolEndMs)),
          attributes: attributesOf(toolAttrs),
          status: !result
            ? statusOf(STATUS.error, 'missing tool_result')
            : ok
              ? statusOf(STATUS.ok)
              : statusOf(STATUS.error, result.error ?? result.blockedBy ?? 'tool failed'),
        })
      }
    }

    for (const sub of turn.subagents ?? []) {
      const subDuration = Number(sub.durationMs) || 0
      const subEndMs = toMs(sub.ts, endMs)
      const subStartMs = Math.max(startMs, subEndMs - subDuration)
      const spanId = hashHex(`${resolvedTraceId}|turn|${turn.turn}|subagent|${sub.id ?? ''}`, 16)
      spans.push({
        traceId: resolvedTraceId,
        spanId,
        parentSpanId: turnSpanId,
        name: `subagent ${sub.kind ?? 'task'}`,
        kind: 1,
        startTimeUnixNano: toUnixNano(subStartMs),
        endTimeUnixNano: toUnixNano(Math.max(subStartMs, subEndMs)),
        attributes: attributesOf({
          'gen_ai.operation.name': 'invoke_agent',
          'geini.turn': turn.turn,
          'geini.subagent.id': sub.id ?? '',
          'geini.subagent.kind': sub.kind ?? '',
          'geini.status': sub.ok === false ? 'error' : 'ok',
          'geini.end_reason': sub.endReason ?? '',
          'geini.rounds': sub.rounds ?? 0,
          ...usageAttributes(sub.usage ?? {}),
          ...costAttributes(sub.cost),
        }),
        status: sub.ok === false ? statusOf(STATUS.error, sub.endReason ?? 'subagent failed') : statusOf(STATUS.ok),
      })
    }
  }

  return {
    resourceSpans: [
      {
        resource: {
          attributes: attributesOf({
            'service.name': serviceName,
            'geini.session': session,
            'geini.workspace': workspace,
          }),
        },
        scopeSpans: [{ scope: SCOPE, spans }],
      },
    ],
  }
}