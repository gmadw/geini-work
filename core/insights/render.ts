// 报告渲染：CLI/REPL 文本与可提交的 Markdown。
// 输入只有计数、工具名、命令动词、相对路径与归一化签名，不含用户原文。

function group(value) {
  const text = String(Math.round(Number(value) || 0))
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function percent(value) {
  return `${(Number(value || 0) * 100).toFixed(1)}%`
}

function shortTokens(value) {
  const number = Number(value) || 0
  return number >= 1000 ? `${(number / 1000).toFixed(1)}k` : String(Math.round(number))
}

function dateOf(ts) {
  return typeof ts === 'string' && ts ? ts.slice(0, 10) : '?'
}

function sampleLine(report) {
  const { sample } = report
  const span = sample.firstTs ? `（${dateOf(sample.firstTs)} ~ ${dateOf(sample.lastTs)}）` : ''
  const skipped = sample.skippedFiles ? ` · 跳过 ${sample.skippedFiles} 个超大文件` : ''
  const ledgerless = sample.ledgerlessSessions ? ` · ${sample.ledgerlessSessions} 个会话无账本` : ''
  return `样本：${sample.sessions} 个会话 / ${group(sample.turns)} 轮 / ${group(sample.calls)} 次工具调用${span}${skipped}${ledgerless}`
}

function efficiencyLine(report) {
  const { efficiency } = report
  const parts = [
    `轮/回合 ${efficiency.roundsPerTurn.mean}（p50 ${efficiency.roundsPerTurn.p50} / p90 ${efficiency.roundsPerTurn.p90}）`,
    `tokens/回合 ${shortTokens(efficiency.tokensPerTurn.mean)}`,
  ]
  const cache = efficiency.cache
  if (cache?.inputTotal > 0) {
    parts.push(
      `缓存命中 ${percent(cache.hitRate ?? 0)}（读 ${shortTokens(cache.cacheRead)} / 写 ${shortTokens(cache.cacheWrite)}）`,
    )
  }
  if (efficiency.costPerTurn && report.sample.turns) {
    parts.push(`成本/回合 ${efficiency.costPerTurn.currency} ${(efficiency.costPerTurn.total / report.sample.turns).toFixed(4)}`)
  }
  parts.push(`压缩 ${efficiency.compactions.count} 次`)
  return `效率：${parts.join(' · ')}`
}

function outcomeLine(report) {
  const reasons = report.efficiency.endReasons
  const total = report.sample.turns || 1
  const order = ['completed', 'stalled', 'round_cap', 'budget', 'error', 'aborted', 'unknown_stopped', 'unknown']
  const parts = order
    .filter(key => reasons[key])
    .map(key => (key === 'completed' ? `${key} ${percent(reasons[key] / total)}` : `${key} ${reasons[key]}`))
  return `结局：${parts.join(' · ') || '无记录'}`
}

function failureLine(report) {
  const { failure } = report
  const parts = []
  const worst = failure.tools.filter(tool => tool.errors > 0).slice(0, 3)
  for (const tool of worst) parts.push(`${tool.name} 错误率 ${percent(tool.errorRate)}（${tool.errors}/${tool.calls}）`)
  if (failure.denials.total) parts.push(`拒绝/拦截 ${failure.denials.total}`)
  if (failure.duplicates.calls) parts.push(`重复调用 ${failure.duplicates.calls}`)
  if (failure.editWithoutRead.count) parts.push(`Edit 未先 Read ${failure.editWithoutRead.count}`)
  return `失败：${parts.join(' · ') || '无'}`
}

function habitLine(report) {
  const { habits, failure } = report
  const parts = []
  if (habits.files[0]) parts.push(`文件 ${habits.files[0].path} ×${habits.files[0].total}`)
  const verb = habits.verbs[0]
  if (verb) {
    const stat = failure.bashVerbs.find(item => item.verb === verb.verb)
    parts.push(`动词 ${verb.verb} ×${verb.count}${stat ? `（失败率 ${percent(stat.errorRate)}）` : ''}`)
  }
  const skill = habits.skills.used[0]
  if (skill) parts.push(`技能 ${skill.name} 用 ${skill.calls} 次 / 启用 ${habits.skills.enabled.length} 个`)
  if (habits.mcp.unused.length) parts.push(`MCP 启用未用 ${habits.mcp.unused.length} 个`)
  return `习惯：${parts.join(' · ') || '无'}`
}

const ARROW = { better: '▼变好', worse: '▲变差', flat: '持平', unknown: '样本不足' }

function trendLine(report) {
  const { trend } = report
  const rows = trend.rows.filter(row => row.direction !== 'unknown' && row.recent !== null && row.prior !== null)
  const parts = rows.slice(0, 4).map(row => `${row.label} ${row.prior} → ${row.recent} ${ARROW[row.direction]}`)
  return `趋势（近 ${trend.days} 天 vs 前 ${trend.days} 天）：${parts.join(' · ') || '样本不足'}`
}

function lessonLines(lessons, effects) {
  if (!lessons.length) return []
  const byId = new Map(effects.map(effect => [effect.id, effect]))
  const lines = [`经验（${lessons.length} 条，按证据强度）：`]
  lessons.forEach((lesson, index) => {
    const effect: any = byId.get(lesson.id)
    const verdict = effect
      ? effect.verdict === 'unknown'
        ? '效果 unknown（样本不足）'
        : `效果 ${effect.before.value} → ${effect.after.value}（${effect.verdict}）`
      : ''
    lines.push(
      `  ${index + 1}. [${lesson.id}] ${lesson.rule} — ${lesson.evidence.occurrences} 次 / ${lesson.evidence.sessionCount} 会话 · 置信 ${lesson.confidence}${verdict ? ` · ${verdict}` : ''}`,
    )
  })
  return lines
}

export function renderInsightsText(report, { lessons = [], effects = [], pending = 0 }: any = {}) {
  const lines = [
    sampleLine(report),
    efficiencyLine(report),
    outcomeLine(report),
    failureLine(report),
    habitLine(report),
    trendLine(report),
    ...lessonLines(lessons, effects),
  ]
  if (pending) lines.push(`待审候选 ${pending} 条：geini memory review`)
  return `${lines.join('\n')}\n`
}

function table(head, rows) {
  if (rows.length === 0) return '（无）\n'
  return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n') + '\n'
}

export function renderInsightsMarkdown(report, { lessons = [], effects = [], candidates = [] }: any = {}) {
  const { sample, efficiency, failure, habits, trend } = report
  const byId = new Map(effects.map(effect => [effect.id, effect]))
  const out = [
    '# Insights（自动生成）',
    '',
    `> 由 \`node scripts/insights-report.ts\` 生成于 ${report.generatedAt || '未知时间'}。`,
    '> 只含计数、工具名、命令动词、相对路径与归一化错误签名；不含 prompt、助手原文、绝对路径与凭据。',
    '',
    '## 样本',
    '',
    `- 会话 ${sample.sessions} 个（无账本 ${sample.ledgerlessSessions} 个，跳过 ${sample.skippedFiles} 个超大文件）`,
    `- 回合 ${group(sample.turns)} 轮 / 工具调用 ${group(sample.calls)} 次`,
    `- 时间跨度 ${dateOf(sample.firstTs)} ~ ${dateOf(sample.lastTs)}`,
    '',
    '## 效率',
    '',
    `- 轮/回合：mean ${efficiency.roundsPerTurn.mean} / p50 ${efficiency.roundsPerTurn.p50} / p90 ${efficiency.roundsPerTurn.p90}`,
    `- tokens/回合：mean ${efficiency.tokensPerTurn.mean} / p50 ${efficiency.tokensPerTurn.p50} / p90 ${efficiency.tokensPerTurn.p90}`,
    efficiency.cache?.inputTotal > 0
      ? `- 缓存命中：${percent(efficiency.cache.hitRate ?? 0)}（读 ${group(efficiency.cache.cacheRead)} / 写 ${group(efficiency.cache.cacheWrite)} / 总输入 ${group(efficiency.cache.inputTotal)}）`
      : '- 缓存命中：无 usage 记录',
    `- 压缩：${efficiency.compactions.count} 次，涉及 ${efficiency.compactions.turns} 轮，驱逐 ${efficiency.compactions.evictedMessages} 条消息`,
    '',
    '## 结局分布',
    '',
    table(['endReason', '回合数'], Object.entries(efficiency.endReasons).map(([key, count]) => [key, String(count)])),
    '## 失败 Top',
    '',
    table(
      ['工具', '调用', '错误', '错误率', '拒绝', 'hook 拦截', '入参错误'],
      failure.tools.slice(0, 10).map(tool => [
        tool.name, String(tool.calls), String(tool.errors), percent(tool.errorRate), String(tool.denied), String(tool.hookBlocked), String(tool.inputErrors),
      ]),
    ),
    '### 错误签名',
    '',
    table(
      ['签名', '类别', '次数', '会话数'],
      failure.signatures.slice(0, 10).map(item => [item.sig.replace(/\|/g, '\\|'), item.cls, String(item.count), String(item.sessions)]),
    ),
    `- 拒绝/拦截 ${failure.denials.total} 次；重复调用 ${failure.duplicates.calls} 次（${failure.duplicates.turns} 轮）；Edit 未先 Read ${failure.editWithoutRead.count} 次`,
    '',
    '## 习惯',
    '',
    table(['文件', '读', '写', '改', '合计'], habits.files.map(file => [file.path, String(file.reads), String(file.writes), String(file.edits), String(file.total)])),
    `- 命令动词：${habits.verbs.map(item => `${item.verb} ×${item.count}`).join('、') || '无'}`,
    `- 技能：启用 ${habits.skills.enabled.length} 个，实际使用 ${habits.skills.used.map(item => `${item.name} ×${item.calls}`).join('、') || '无'}`,
    `- MCP：启用 ${habits.mcp.enabled.length} 个，未使用 ${habits.mcp.unused.join('、') || '无'}`,
    '',
    '## 趋势',
    '',
    `近 ${trend.days} 天（${trend.recent.from} ~ ${trend.recent.to}，${trend.recent.turns} 轮）对比前 ${trend.days} 天（${trend.prior.from} ~ ${trend.prior.to}，${trend.prior.turns} 轮）：`,
    '',
    table(
      ['指标', 'recent', 'prior', 'delta', '方向'],
      trend.rows.map(row => [row.label, String(row.recent ?? '-'), String(row.prior ?? '-'), String(row.delta ?? '-'), ARROW[row.direction]]),
    ),
    '## 经验',
    '',
    table(
      ['id', '规则', '次数', '会话', '置信', '效果'],
      lessons.map(lesson => {
        const effect: any = byId.get(lesson.id)
        const verdict = effect ? (effect.verdict === 'unknown' ? 'unknown' : `${effect.before.value} → ${effect.after.value}（${effect.verdict}）`) : '-'
        return [lesson.id, lesson.rule.replace(/\|/g, '\\|'), String(lesson.evidence.occurrences), String(lesson.evidence.sessionCount), String(lesson.confidence), verdict]
      }),
    ),
    '## 待审候选',
    '',
    table(['id', '规则', '置信'], candidates.map(item => [item.id, item.rule.replace(/\|/g, '\\|'), String(item.confidence)])),
    '## 工作记忆协议账本事件（F005）',
    '',
    table(
      ['事件', '核心字段', '触发'],
      [
        ['`data_map`', '`files, bytes, lines, tokens, handle, cached, truncated`', 'DataMap 工具 / survey'],
        ['`table_query`', '`file, matched, returned, scannedRows, complete, stoppedAtBytes`', 'TableQuery 工具'],
        ['`gateway_compress`', '`round, tool, strategy, handle, beforeTokens, afterTokens, budgetHit`', '工具结果超过单次/单轮预算被压缩时'],
        ['`gateway_output_fetch`', '`handle, offset, chars, totalChars`', 'OutputFetch 按句柄分页'],
        ['`state_card_update`', '`round, reason, tokens`', '状态卡变化（user_input / round / fact）'],
        ['`compaction`（`mode: "state-card"`）', '`mode, before, after, removed, summarized: 0, stateCardTokens, checkpoint, evicted`', '状态卡折叠更早历史（不调摘要模型）'],
        ['`support_check`', '`round, action, retry, depth, checked, supported, coverage, unsupported(≤8), sufficient`', '完成闸门通过后的支撑核验'],
        ['`digest_followup`', '`requested, mapped, skipped`', 'Digest 按 unresolved.needs 补读未映射分块'],
        ['`working_memory_probe`', '`provider, model, toolCalling, windowTier, tier, supportVerifier, actionSet, cached`', 'auto 模式本地端点工具能力探测'],
        ['`acp_permission`', '`action, name, runner, kind, source, digest, reason, command`', 'ACP 权限桥每次裁决（read-only / builtin-guard / workspace-boundary / 交互授权 / 无人值守白名单 / user-cwd-scope）'],
        ['`schema_precheck_warn`', '`name, mode, totalErrors, fields（Agent 主链另带 round）`', '`schemaMode: "warn"` 预检未通过但放行工具执行时（每次调用只记一条）'],
        ['`tool_result`（分段与结构化旁路字段）', '`wallDurationMs, execDurationMs, approvalWaitMs, hookDurationMs`（兼容字段 `durationMs`、`approvalMs`；可选 `structuredContent`）', '工具结果记录：四段互不重叠耗时供 why/Markdown/Web 瀑布展示；`structuredContent` 仅成功且脱敏时附带'],
      ],
    ),
    '复现：`node scripts/insights-report.ts --out docs/insights.md`',
    '',
  ]
  return out.join('\n')
}

export function renderCandidateList(state) {
  const pending = (state?.candidates ?? []).filter(item => item.status === 'pending')
  if (pending.length === 0) return '(no pending candidates)\n'
  const lines = [`待审候选 ${pending.length} 条（接受才会写进 memory.md）：`]
  pending.forEach((item, index) => {
    lines.push(`  ${index + 1}. [${item.id}] ${item.rule}`)
    if (item.kind === 'memory') {
      lines.push('     来源：热层里已有的记忆（与某条待审候选冲突；拒绝它会把它从 memory.md 移除）')
      return
    }
    lines.push(`     证据：${item.evidence.occurrences} 次 / ${item.evidence.sessionCount} 会话 · 置信 ${item.confidence}`)
  })
  lines.push('接受：geini memory review --accept <id>   拒绝：geini memory review --reject <id>')
  lines.push('乐观锁（可选，防并发改判）：geini memory review --accept <id> --expect <id>:<revision>（revision 见 --json 输出的 candidates[].revision）')
  return `${lines.join('\n')}\n`
}
