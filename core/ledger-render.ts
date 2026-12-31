
// 账本的三种呈现：why（解释一次任务）、replay（逐帧回看）、markdown / patch（评审材料）。
// 纯字符串拼装，不读文件、不碰 node:*。

import { patchFromToolCall } from './diff.ts'
import { messageText, preview, sessionTotals, cacheHitRate, formatCacheHit, inputTotalOf, formatToolTimingSegments, defaultCurrencyForLanguage } from './ledger.ts'
import { getLanguage } from './i18n.ts'

const RULE = '─'.repeat(58)

export function formatCount(value) {
  const number = Number(value) || 0
  return number.toLocaleString('en-US')
}

export function formatDuration(ms) {
  const value = Number(ms) || 0
  if (value < 1000) return `${Math.round(value)}ms`
  if (value < 60_000) return `${(value / 1000).toFixed(value < 10_000 ? 2 : 1)}s`
  const minutes = Math.floor(value / 60_000)
  const seconds = Math.round((value % 60_000) / 1000)
  return `${minutes}m${String(seconds).padStart(2, '0')}s`
}

const COST_SIGNS = { CNY: '¥', RMB: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥', HKD: 'HK$' }

export function formatCost(cost) {
  if (!cost) return ''
  // 没写币种按人民币：与 core/ledger.ts 的计价默认值保持一致。
  const currency = String(cost.currency || defaultCurrencyForLanguage(getLanguage())).toUpperCase()
  const symbol = COST_SIGNS[currency]
  const amount = cost.total >= 0.01 ? cost.total.toFixed(4) : cost.total.toFixed(6)
  return symbol ? `${symbol}${amount}` : `${amount} ${currency}`
}

function usageText(usage) {
  if (!usage?.known) return 'usage 未提供'
  const cached = usage.cacheRead ? ` · cache ${formatCount(usage.cacheRead)}` : ''
  const written = usage.cacheWrite ? ` · write ${formatCount(usage.cacheWrite)}` : ''
  return `in ${formatCount(inputTotalOf(usage))} / out ${formatCount(usage.output)}${cached}${written}${formatCacheHit(cacheHitRate(usage))}`
}

function money(cost) {
  const text = formatCost(cost)
  return text ? ` · ${text}` : ''
}

function short(value, max = 72) {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function pushLines(target, indent, text) {
  for (const line of String(text ?? '').split('\n')) target.push(`${indent}${line}`)
}

function toolArgs(input) {
  const json = JSON.stringify(input ?? {})
  return json.length > 220 ? `${json.slice(0, 219)}…` : json
}

function injectionLines(injection) {
  if (!injection) return ['injected （未记录）']
  const lines = [
    `injected ${injection.sections?.length ?? 0} sections · ${formatCount(injection.systemTokens ?? 0)} tok`,
  ]
  for (const section of injection.sections ?? []) {
    lines.push(`         ${String(section.name).padEnd(38)} ${formatCount(section.tokens).padStart(8)} tok`)
  }
  const memory = injection.memory ?? {}
  if (memory.count) {
    lines.push(`         memory ${memory.count} entries · ${formatCount(memory.tokens ?? 0)} tok${memory.truncated ? ' · 已截断' : ''}`)
    for (const item of (memory.items ?? []).slice(0, 6)) {
      lines.push(`           #${item.index} ${item.date ? `[${item.date}] ` : ''}${short(item.text, 90)}`)
    }
    if ((memory.items ?? []).length > 6) lines.push(`           … 另外 ${memory.items.length - 6} 条`)
  }
  const lessons = injection.lessons ?? {}
  if ((lessons.ids ?? []).length) {
    lines.push(`         lessons ${lessons.ids.length} injected  ${lessons.ids.join(', ')}`)
  }
  if ((injection.skills ?? []).length) lines.push(`         skills ${injection.skills.length} enabled  ${injection.skills.join(', ')}`)
  if ((injection.mcp ?? []).length) lines.push(`         mcp    ${injection.mcp.length} enabled  ${injection.mcp.join(', ')}`)
  return lines
}

function compactionLines(turn, full) {
  const lines = []
  for (const event of turn.compactions) {
    lines.push(
      `compaction ~${formatCount(event.before)} → ~${formatCount(event.after)} tok · ${event.removed} messages summarized`,
    )
    for (const item of event.evicted ?? []) {
      lines.push(`  - #${item.index + 1} ${item.role} ${item.kind} ${formatCount(item.tokens)} tok  ${short(item.preview, 100)}`)
      if (full && item.content) pushLines(lines, '      ', preview(messageText(item.content), 4000) || '[无文本]')
    }
  }
  return lines
}

// 守卫命中：拦了什么、因为哪条规则。deny 是终态，ask 之后可能被放行，所以两条都要能查。
function guardLines(turn) {
  const lines = []
  for (const event of turn.guards ?? []) {
    if (event.event === 'acp_permission') {
      lines.push(
        `acp    ${event.action} · ${event.runner ?? '?'} [${event.kind ?? '?'}] ${event.command ?? ''}`.trimEnd()
          + `  ← 来源 ${event.source ?? '?'} · 摘要 ${short(event.reason ?? '', 100)}`,
      )
      continue
    }
    const target = event.command ? `  ${event.command}` : ''
    lines.push(`guard  ${event.action} · ${event.name ?? '?'}${target}  ← ${short(event.reason, 160)}`)
  }
  return lines
}

export function renderWhy(turns = [], { session = '', workspace = '', full = false }: any = {}) {
  const totals = sessionTotals(turns)
  const lines = [
    `session ${session || '(unknown)'}`,
    `workspace ${workspace || '(unknown)'}`,
    `turns ${turns.length} · rounds ${totals.rounds} · tools ${totals.tools} · ${usageText(totals.usage)}${money(totals.cost)}`,
  ]

  for (const turn of turns) {
    const start = turn.start ?? {}
    lines.push('', RULE, `turn ${turn.turn}  ${start.at ?? start.ts ?? ''}`)
    lines.push(`prompt   ${full ? String(start.prompt ?? '') : short(start.prompt, 100)}`)
    if (start.mode || start.model) {
      lines.push(`started  mode ${start.mode ?? '-'} · ${start.model ?? '-'}${start.provider ? ` (${start.provider})` : ''}`)
    }
    // 没有沙箱也是一种需要能查的事实：别让"这次运行其实没有任何隔离"只存在于启动提示里。
    if (start.sandbox) {
      const sandbox = start.sandbox
      const state = sandbox.mode === 'off' ? 'off' : (sandbox.available ? 'on' : 'unavailable')
      lines.push(`sandbox  mode=${sandbox.mode} · ${state}${sandbox.backend && sandbox.backend !== 'none' ? ` · ${sandbox.backend}` : ''} · network=${sandbox.network}`)
    }
    lines.push(...injectionLines(turn.injection))

    for (const round of turn.roundList) {
      const request = round.request ?? {}
      const response = round.response ?? {}
      lines.push(
        `round ${round.round}  msgs ${request.messages ?? '-'} · ${formatCount(request.messageTokens ?? 0)} tok · ${request.toolCount ?? 0} tools · ${formatDuration(response.durationMs ?? 0)} · ${usageText(response.usage)}${money(response.cost)}`,
      )
      const said = String(round.response?.said ?? '')
      if (said) lines.push(`  said   ${short(said, 120)}`)
      for (const item of round.calls) {
        const call = item.call ?? {}
        const result = item.result
        lines.push(`  → ${call.name}  ${toolArgs(call.input)}`)
        if (call.reason) lines.push(`    因为  ${short(call.reason, 120)}`)
        if (!result) {
          lines.push('    （没有结果：任务在工具返回前中断）')
          continue
        }
        const meta = `${result.ok === false ? 'error' : 'ok'} · ${formatCount(result.bytes ?? 0)} B · ${formatToolTimingSegments(result, formatDuration) ?? formatDuration(result.durationMs ?? 0)}`
        lines.push(`    ${meta}`)
        const body = result.error || result.preview
        if (body) lines.push(`    ${preview(body, full ? 800 : 160)}`)
        if (result.ok !== false && !result.bytes) lines.push('    note   空结果（没有匹配或没有输出）')
      }
      for (const orphan of round.orphans ?? []) {
        lines.push(`  ← ${orphan.name}  ${orphan.ok === false ? 'error' : 'ok'} · ${formatCount(orphan.bytes ?? 0)} B（结果找不到对应调用）`)
      }
    }

    lines.push(...guardLines(turn))
    lines.push(...compactionLines(turn, full))
    const end = turn.end
    if (end) {
      lines.push(
        `turn end  ${end.rounds ?? turn.roundList.length} rounds · ${formatDuration(end.durationMs ?? 0)} · ${usageText(turn.usage)}${money(turn.cost)} · ${end.status ?? ''}`.trimEnd(),
      )
    }
  }
  return `${lines.join('\n').trimEnd()}\n`
}

function fence(text, lang = '') {
  return `~~~${lang}\n${String(text ?? '').replace(/\n+$/, '')}\n~~~`
}

export function renderMarkdown(turns = [], { session = '', workspace = '', model = '', cwd = '' }: any = {}) {
  const totals = sessionTotals(turns)
  const lines = [
    `# geini work 决策账本 ${session}`,
    '',
    `- 工作区：\`${workspace || cwd || '(unknown)'}\``,
    `- 模型：${model || turns[0]?.start?.model || '(unknown)'}`,
    `- 轮次：${turns.length} · 模型调用：${totals.rounds} · 工具调用：${totals.tools}`,
    `- Token：${usageText(totals.usage)}`,
    totals.cost ? `- 费用：${formatCost(totals.cost)}（按配置单价估算）` : '- 费用：未配置单价，只统计 token',
    '',
  ]

  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index]
    const start = turn.start ?? {}
    // 逐轮换 Agent 的旧会话可能把多轮都记成 turn=1：报告标题保持单调递增，不改原始 turn 字段。
    const previousNumber = index > 0 ? Number(turns[index - 1].turn) || 0 : 0
    const titleTurn = (Number(turn.turn) || 0) > previousNumber ? turn.turn : index + 1
    lines.push(`## 第 ${titleTurn} 轮 — ${short(start.prompt, 60) || '(无 prompt)'}`, '')
    lines.push('**用户请求**', '', String(start.prompt ?? ''), '')

    const injection = turn.injection
    if (injection) {
      lines.push('**注入上下文**', '', '| 段落 | token |', '| --- | ---: |')
      for (const section of injection.sections ?? []) {
        lines.push(`| ${section.name} | ${formatCount(section.tokens)} |`)
      }
      const memory = injection.memory ?? {}
      if (memory.count) {
        lines.push('', `长期记忆 ${memory.count} 条${memory.truncated ? '（已截断）' : ''}：`, '')
        for (const item of memory.items ?? []) {
          lines.push(`- #${item.index} ${item.date ? `[${item.date}] ` : ''}${item.text}`)
        }
      }
      if ((injection.lessons?.ids ?? []).length) lines.push('', `数据派生经验：${injection.lessons.ids.join(', ')}`)
      if ((injection.skills ?? []).length) lines.push('', `技能：${injection.skills.join(', ')}`)
      if ((injection.mcp ?? []).length) lines.push('', `MCP：${injection.mcp.join(', ')}`)
      lines.push('')
    }

    for (const round of turn.roundList) {
      const request = round.request ?? {}
      const response = round.response ?? {}
      lines.push(`### 第 ${round.round} 轮模型调用`, '')
      lines.push(
        `- 请求：${request.messages ?? '-'} 条对话消息 · 对话估算 ${formatCount(request.messageTokens ?? 0)} token（系统提示约 ${formatCount(request.systemTokens ?? 0)} token 另计） · ${request.toolCount ?? 0} 个工具`,
      )
      if (round.response) {
        lines.push(
          `- 响应：stop=${response.stopReason ?? '-'} · ${usageText(response.usage)} · ${formatDuration(response.durationMs ?? 0)}${money(response.cost)}`,
        )
      } else {
        lines.push('- 响应：未返回（请求失败、中止或未完成，详见本轮结束状态）')
      }
      if (round.response?.said) lines.push('', `assistant：${short(round.response.said, 300)}`)
      lines.push('')

      for (const item of round.calls) {
        const call = item.call ?? {}
        const result = item.result
        lines.push(`#### \`${call.name}\``, '')
        if (call.reason) lines.push(`为什么：${short(call.reason, 300)}`, '')
        lines.push(fence(JSON.stringify(call.input ?? {}, null, 2), 'json'), '')
        if (!result) {
          lines.push('> 没有结果：任务在工具返回前中断。', '')
          continue
        }
        const timing = formatToolTimingSegments(result, formatDuration) ?? (result.approvalMs > 1000
          ? `执行 ${formatDuration(result.durationMs ?? 0)}（授权/前置等待 ${formatDuration(result.approvalMs)}）`
          : formatDuration(result.durationMs ?? 0))
        lines.push(
          `结果：${result.ok === false ? '**失败**' : '成功'} · ${formatCount(result.bytes ?? 0)} 字节 · ${timing}`,
          '',
        )
        const body = result.error || result.preview
        if (body) lines.push(`> ${String(body).replace(/\n/g, '\n> ')}`, '')
      }
    }

    for (const event of turn.compactions) {
      lines.push(`### 上下文压缩`, '')
      lines.push(
        `~${formatCount(event.before)} → ~${formatCount(event.after)} token，摘要 ${event.removed} 条消息：`,
        '',
      )
      for (const item of event.evicted ?? []) {
        lines.push(`- #${item.index + 1} ${item.role} / ${item.kind} · ${formatCount(item.tokens)} token · ${short(item.preview, 120)}`)
      }
      lines.push('')
    }

    if (turn.end) {
      const statusLabel = turn.end.status && turn.end.status !== 'completed' ? `状态=${turn.end.status} · ` : ''
      lines.push(
        `**本轮结束**：${turn.end.rounds ?? turn.roundList.length} 轮 · ${statusLabel}${formatDuration(turn.end.durationMs ?? 0)} · ${usageText(turn.usage)}${money(turn.cost)}`,
        '',
      )
      if (turn.end.error) lines.push(`> 失败原因：${short(turn.end.error, 500)}`, '')
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

function frameLine(index, event, text) {
  return `#${String(index + 1).padStart(4, '0')}  ${String(event).padEnd(15)} ${text}`.trimEnd()
}

export function renderReplay(entries = [], { turn = null, full = false }: any = {}) {
  const lines = []
  let shown = 0
  entries.forEach((entry, index) => {
    if (!entry || entry.type !== 'ledger') return
    if (turn !== null && entry.turn !== turn) return
    shown++
    switch (entry.event) {
      case 'turn_start':
        lines.push(frameLine(index, 'turn_start', `turn ${entry.turn} · ${entry.mode ?? '-'} · ${entry.model ?? '-'}`))
        pushLines(lines, '      ', short(entry.prompt, full ? 100_000 : 200))
        break
      case 'injection':
        lines.push(
          frameLine(index, 'injection', `${entry.sections?.length ?? 0} sections · ${formatCount(entry.systemTokens ?? 0)} tok`),
        )
        for (const section of entry.sections ?? []) lines.push(`        ${section.name}  ${formatCount(section.tokens)} tok`)
        for (const item of entry.memory?.items ?? []) lines.push(`        memory #${item.index} ${short(item.text, 120)}`)
        if ((entry.lessons?.ids ?? []).length) lines.push(`        lessons ${entry.lessons.ids.join(', ')}`)
        if ((entry.skills ?? []).length) lines.push(`        skills ${entry.skills.join(', ')}`)
        if ((entry.mcp ?? []).length) lines.push(`        mcp ${entry.mcp.join(', ')}`)
        break
      case 'model_request':
        lines.push(
          frameLine(
            index,
            'model_request',
            `round ${entry.round} · ${entry.messages} msgs · ${formatCount(entry.messageTokens ?? 0)} tok · ${entry.toolCount ?? 0} tools`,
          ),
        )
        if (full && (entry.tools ?? []).length) lines.push(`        tools ${entry.tools.join(', ')}`)
        break
      case 'model_response':
        lines.push(
          frameLine(
            index,
            'model_response',
            `stop=${entry.stopReason ?? '-'} · ${usageText(entry.usage)} · ${formatDuration(entry.durationMs ?? 0)}${money(entry.cost)}`,
          ),
        )
        break
      case 'tool_call':
        lines.push(frameLine(index, 'tool_call', `${entry.name} ${short(JSON.stringify(entry.input ?? {}), full ? 100_000 : 300)}`))
        if (entry.reason) lines.push(`        because ${short(entry.reason, 200)}`)
        break
      case 'tool_result':
        lines.push(
          frameLine(
            index,
            'tool_result',
            `${entry.name} ${entry.ok === false ? 'error' : 'ok'} · ${formatCount(entry.bytes ?? 0)} B · ${formatDuration(entry.durationMs ?? 0)}`,
          ),
        )
        if (entry.preview) lines.push(`        ${preview(entry.preview, full ? 4000 : 200)}`)
        break
      case 'subagent_start':
        lines.push(frameLine(index, 'subagent_start', `${entry.kind ?? 'task'} ${entry.id ?? ''} · ${entry.mode ?? '-'}`))
        break
      case 'subagent_end': {
        lines.push(frameLine(
          index,
          'subagent_end',
          `${entry.kind ?? 'task'} ${entry.id ?? ''} · ${entry.endReason ?? (entry.ok ? 'ok' : 'error')} · ${entry.rounds ?? '-'} rounds · ${usageText(entry.usage)}${money(entry.cost)}`,
        ))
        if (full) {
          for (const item of entry.trace ?? []) {
            lines.push(`        round ${item.round ?? '-'} ${item.name ?? ''} ${item.arg ?? ''} → ${item.ok === false ? 'error' : item.ok === true ? 'ok' : 'pending'}`)
            if (item.preview) lines.push(`          ${preview(item.preview, 4000)}`)
          }
        }
        break
      }
      case 'compaction':
        lines.push(
          frameLine(
            index,
            'compaction',
            `~${formatCount(entry.before)} → ~${formatCount(entry.after)} · ${entry.removed} summarized`,
          ),
        )
        for (const item of entry.evicted ?? []) {
          lines.push(`        evicted #${item.index + 1} ${item.role}/${item.kind} ${formatCount(item.tokens)} tok`)
          if (full && item.content) pushLines(lines, '          ', preview(messageText(item.content), 4000) || '[无文本]')
        }
        break
      case 'turn_end':
        lines.push(
          frameLine(
            index,
            'turn_end',
            `${entry.rounds} rounds · ${formatDuration(entry.durationMs ?? 0)} · ${usageText(entry.usage)}${money(entry.cost)} · ${entry.status}` +
              (entry.budget ? ` · budget ${entry.budget.wall} ${entry.budget.used}/${entry.budget.limit}` : ''),
          ),
        )
        break
      case 'budget_wrap_up':
        lines.push(
          frameLine(
            index,
            'budget_wrap_up',
            `${entry.wall} ${entry.used}/${entry.limit} · ${entry.openTodos} open todos · ${formatDuration(entry.durationMs ?? 0)}`,
          ),
        )
        break
      default:
        lines.push(frameLine(index, entry.event, ''))
    }
  })
  if (shown === 0) return '（这个会话还没有账本记录）\n'
  return `${lines.join('\n').trimEnd()}\n`
}

export function renderPatch(turns = []) {
  const patches = []
  for (const turn of turns) {
    for (const round of turn.roundList) {
      for (const item of round.calls) {
        const patch = patchFromToolCall({
          name: item.call?.name,
          input: item.call?.input,
          ok: item.result ? item.result.ok !== false : false,
        })
        if (patch) patches.push(patch.trimEnd())
      }
    }
  }
  return patches.length ? `${patches.join('\n\n')}\n` : '（这次会话没有可导出的文件改动）\n'
}
