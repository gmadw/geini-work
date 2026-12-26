// 技能草稿的纯模板：把一次"复杂且验证通过"的会话轨迹压成 SKILL.md 草稿，不调用任何模型。
// 它只复述"这次做了什么、跑过什么验证"，不保证适用于别的上下文——所以永远是草稿，必须人工改写与 accept。

function fnv(text) {
  let hash = 2166136261
  for (const char of String(text ?? '')) {
    hash ^= char.codePointAt(0)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).padStart(7, '0').slice(0, 6)
}

function oneLine(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function frontmatterName(goal) {
  const raw = String(goal ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
  const base = raw.slice(0, 24).replace(/[.\-\s]+$/g, '')
  return base || `task-${fnv(goal)}`
}

function quoteYaml(text) {
  return `"${String(text ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim()}"`
}

export function draftSkillId(goal) {
  return `skill-${fnv(String(goal ?? '').replace(/\s+/g, ' ').trim().toLowerCase())}`
}

// input.tools：会话里按顺序发生的工具调用（target 用工作区相对路径，verb 只留命令名）；
// input.verifications：通过了的验证类 Bash 命令；goal 已由调用方脱敏并截断。
export function draftSkillFromTurn(input: any = {}) {
  const goal = oneLine(input.goal, 400)
  const tools = Array.isArray(input.tools) ? input.tools.slice(0, 60) : []
  const verifications = Array.isArray(input.verifications) ? input.verifications.filter(Boolean).slice(0, 5) : []
  const name = frontmatterName(goal)
  const title = oneLine(goal, 60) || name
  const description = `当任务类似「${oneLine(goal, 80)}」时使用：按本次已验证的步骤执行，并复跑同一组验证。`

  const stepLines = []
  for (const tool of tools) {
    if (!tool || tool.ok === false) continue
    if (stepLines.length >= 12) break
    const target = tool.target ? ` \`${oneLine(tool.target, 80)}\`` : ''
    const verb = tool.verb ? `（${oneLine(tool.verb, 24)}）` : ''
    stepLines.push(`- ${tool.name}${target}${verb}`)
  }
  if (stepLines.length === 0) stepLines.push('- （轨迹里没有可摘录的成功工具调用；请手写步骤）')

  const verifyLines = verifications.length
    ? verifications.map(command => `- \`${oneLine(command, 120).replace(/`/g, "'")}\`（本次会话里通过）`)
    : ['- （会话日志没有记录专门的验证命令；采纳前请补上可复跑的验证步骤）']

  const evidenceLines = []
  if (input.sessionId) evidenceLines.push(`- 来源：会话 \`${input.sessionId}\`${input.turn ? ` 第 ${input.turn} 轮` : ''}${input.endedAt ? `（${String(input.endedAt).slice(0, 10)}）` : ''}`)
  evidenceLines.push(`- 轨迹规模：${Number(input.rounds) || 0} 轮 / ${Number(input.calls) || 0} 次工具调用${input.errors ? ` / ${input.errors} 次失败` : ''}，完成闸门 verified`)
  evidenceLines.push('- 这是自动草稿，只复述本次轨迹；采纳前请改写为脱离本次上下文的可复用步骤。')

  const body = [
    '---',
    `name: ${name}`,
    `description: ${quoteYaml(description)}`,
    '---',
    `# ${title}`,
    '',
    '## 何时使用',
    '',
    goal,
    '',
    '## 步骤',
    '',
    ...stepLines,
    '',
    '## 验证',
    '',
    ...verifyLines,
    '',
    '## 注意',
    '',
    ...evidenceLines,
    '',
  ].join('\n')

  return {
    id: draftSkillId(goal),
    kind: 'new',
    name,
    title,
    description,
    body,
    evidence: {
      occurrences: 1,
      sessions: input.sessionId ? [String(input.sessionId)] : [],
      turns: input.sessionId && input.turn ? [`${input.sessionId}#${input.turn}`] : [],
      rounds: Number(input.rounds) || 0,
      calls: Number(input.calls) || 0,
      uses: 0,
      failed: 0,
      firstTs: typeof input.endedAt === 'string' ? input.endedAt : '',
      lastTs: typeof input.endedAt === 'string' ? input.endedAt : '',
    },
  }
}

// 已安装技能在多次使用后失败偏多：在原文后追加一段"复盘提示"，等人工 accept 才覆盖（并备份旧版）。
export function draftSkillImprovement({ name, body, usage }: any = {}) {
  const uses = Number(usage?.uses) || 0
  const failed = Number(usage?.failed) || 0
  const stalled = Number(usage?.stalled) || 0
  const error = Number(usage?.error) || 0
  const unverified = Number(usage?.unverified) || 0
  const signatures = Array.isArray(usage?.errorSigs) ? usage.errorSigs.slice(0, 3) : []
  const lines = [
    '',
    '## 复盘提示（自动草稿，待审核）',
    '',
    `- 依据：该技能被载入 ${uses} 次，其中 ${failed} 次回合没有正常完成（stalled ${stalled} / error ${error} / unverified ${unverified}）。`,
  ]
  for (const item of signatures) {
    if (!item?.sig) continue
    lines.push(`- 常见失败信号：\`${oneLine(item.sig, 100).replace(/`/g, "'")}\` ×${Number(item.count) || 1}`)
  }
  lines.push('- 建议：在「何时使用」收紧触发条件，在「步骤」补上前置检查，在「验证」补上可复跑命令；不适用的条目直接删掉。')
  lines.push('')
  const base = String(body ?? '').replace(/\s+$/, '')
  return {
    id: `skill-improve-${fnv(String(name ?? ''))}`,
    kind: 'improve',
    name: String(name ?? ''),
    title: String(name ?? ''),
    description: oneLine(usage?.description ?? '', 160),
    body: `${base}\n${lines.join('\n')}`,
    evidence: {
      occurrences: uses,
      sessions: Array.isArray(usage?.sessions) ? usage.sessions.slice(0, 5) : [],
      turns: [],
      rounds: 0,
      calls: 0,
      uses,
      failed,
      firstTs: typeof usage?.firstTs === 'string' ? usage.firstTs : '',
      lastTs: typeof usage?.lastTs === 'string' ? usage.lastTs : '',
    },
  }
}

export function renderSkillCandidateList(state) {
  const pending = (state?.candidates ?? []).filter(item => item.status === 'pending')
  if (pending.length === 0) return '(no pending skill candidates)\n'
  const lines = [`待审技能候选 ${pending.length} 条（accept 时先过 skill-review 再安装，永不自动生效）：`]
  pending.forEach((item, index) => {
    const kind = item.kind === 'improve' ? '改进已安装技能' : '新建技能'
    lines.push(`  ${index + 1}. [${item.id}] （${kind}）${item.name} — ${oneLine(item.description, 100)}`)
    if (item.kind === 'improve') {
      lines.push(`     证据：载入 ${item.evidence.uses} 次 / 失败 ${item.evidence.failed} 次（accept 会覆盖原文件并备份 .bak）`)
    } else {
      lines.push(`     证据：${item.evidence.rounds} 轮 / ${item.evidence.calls} 次工具调用 · 来源 ${item.evidence.sessions.join(', ') || '未知'}`)
    }
  })
  lines.push('查看草稿：geini skill review --json')
  lines.push('接受：geini skill review --accept <id>   拒绝：geini skill review --reject <id>')
  return `${lines.join('\n')}\n`
}