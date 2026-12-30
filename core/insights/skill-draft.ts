// 技能草稿的纯模板：把一次"复杂且验证通过"的会话轨迹压成 SKILL.md 草稿，不调用任何模型。
// 它只复述"这次做了什么、跑过什么验证"，不保证适用于别的上下文——所以永远是草稿，必须人工改写与 accept。
import { sha256Hex } from '../sha256.ts'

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
    proposedSha256: sha256Hex(body),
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

function stripMarkdownSection(text, headingPattern) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let skipping = false
  for (const line of lines) {
    if (headingPattern.test(line)) {
      skipping = true
      continue
    }
    if (skipping && /^##\s+/.test(line)) skipping = false
    if (!skipping) out.push(line)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '')
}

// 已安装技能多次使用后失败偏多：生成参数化技能补丁（替换旧步骤，不往末尾追加提示）。
// 仍保留旧「复盘提示」小节与原文前言以满足既有审核格式；baseSha256/proposedSha256 供版本库做乐观锁。
export function draftSkillImprovement({ name, body, usage }: any = {}) {
  const skillName = String(name ?? '')
  const original = String(body ?? '')
  const uses = Number(usage?.uses) || 0
  const failed = Number(usage?.failed) || 0
  const stalled = Number(usage?.stalled) || 0
  const error = Number(usage?.error) || 0
  const unverified = Number(usage?.unverified) || 0
  const signatures = Array.isArray(usage?.errorSigs) ? usage.errorSigs.slice(0, 5) : []
  const sessions = Array.isArray(usage?.sessions) ? usage.sessions.filter(Boolean).slice(0, 5) : []
  const turns = Array.isArray(usage?.turns) ? usage.turns.filter(Boolean).slice(0, 10) : []
  const selfCheckCommands = (Array.isArray(usage?.selfCheckCommands) ? usage.selfCheckCommands : [])
    .map(item => oneLine(item, 140)).filter(Boolean).slice(0, 5)
  const episodes = Array.isArray(usage?.episodes) && usage.episodes.length
    ? usage.episodes.slice(0, 8).map(item => typeof item === 'string' ? { ref: item } : {
        session: item?.session ?? null,
        turn: item?.turn ?? null,
        outcome: item?.outcome ?? null,
      })
    : sessions.length
      ? sessions.map(session => ({ session, turns }))
      : []
  const sigTexts = signatures.filter(item => item?.sig).map(item => `${item.sig} ×${Number(item.count) || 1}`)
  const description = oneLine(usage?.description ?? '', 180)
  const patch = {
    trigger: `任务落在技能「${skillName}」的职责范围${description ? `（${description}）` : ''}，并出现失败/停滞/未验证信号时触发。`,
    preconditions: [
      '确认工作区可写、依赖与相关命令可用，再进入原步骤',
      ...(signatures.length ? [`先检查历史高频失败前置条件：${sigTexts.slice(0, 3).map(text => text.replace(/\s*×\d+$/, '')).join('；')}`] : []),
    ],
    inputConstraints: [
      '输入需包含明确任务目标与可执行范围，缺失目标或路径时先澄清而不是猜测',
      '要求提供或可推导出可复跑的自检命令；未通过自检不得宣称完成',
    ],
    fixSteps: signatures.length
      ? [
          ...signatures.filter(item => item?.sig).map(item => `遇到 \`${oneLine(item.sig, 100).replace(/`/g, "'")}\` 时先定位并修复对应输入/环境或前置条件，再继续后续步骤`),
          '重跑自检命令确认通过；若再次失败，记录新的失败信号再决定是否继续',
        ]
      : ['先核对输入与环境前置条件，再按原流程执行', '结束后运行自检命令确认结果；未验证时明确标注未验证'],
    pitfalls: [
      ...sigTexts.map(text => `常见失败信号：${text}`),
      ...(stalled || error || unverified
        ? [`历史结局分布：未完成 ${failed} 次（stalled ${stalled} / error ${error} / unverified ${unverified}）`]
        : []),
      '不要只在文末追加复盘文字而不改步骤；按修正后的步骤执行并复跑自检',
    ],
    selfCheckCommands,
    episodes,
  }
  const base = stripMarkdownSection(stripMarkdownSection(original, /^\s*##\s*步骤\s*$/), /^\s*##\s*复盘提示/)
  const bodyLines = [
    base,
    '',
    '## 触发场景',
    '',
    `- ${patch.trigger}`,
    '',
    '## 前置条件',
    '',
    ...patch.preconditions.map(item => `- ${item}`),
    '',
    '## 输入约束',
    '',
    ...patch.inputConstraints.map(item => `- ${item}`),
    '',
    '## 修正后的步骤（替换旧步骤）',
    '',
    ...patch.fixSteps.map((item, index) => `${index + 1}. ${item}`),
    '',
    '## 常见坑',
    '',
    ...patch.pitfalls.map(item => `- ${item}`),
    '',
    '## 自检命令',
    '',
    ...(selfCheckCommands.length ? selfCheckCommands.map(command => `- \`${command.replace(/`/g, "'")}\``) : ['- （尚未记录到自检命令；采纳前请补充可复跑命令）']),
    '',
    '## 证据 episodes',
    '',
    ...(episodes.length
      ? episodes.map(episode => `- ${episode.ref ?? `session ${episode.session ?? '?'}${episode.turn ? ` 第 ${[episode.turn].flat().join(',')} 轮` : ''}${episode.outcome ? `（${episode.outcome}）` : ''}`}`)
      : ['- （无会话证据）']),
    '',
    '## 复盘提示（自动草稿，待审核）',
    '',
    `- 依据：该技能被载入 ${uses} 次，其中 ${failed} 次回合没有正常完成（stalled ${stalled} / error ${error} / unverified ${unverified}）。`,
  ]
  for (const item of signatures) {
    if (!item?.sig) continue
    bodyLines.push(`- 常见失败信号：\`${oneLine(item.sig, 100).replace(/`/g, "'")}\` ×${Number(item.count) || 1}`)
  }
  bodyLines.push('')
  const nextBody = bodyLines.join('\n')
  return {
    id: `skill-improve-${fnv(String(name ?? ''))}`,
    kind: 'improve',
    name: skillName,
    title: skillName,
    description: oneLine(usage?.description ?? '', 160),
    body: nextBody,
    baseSha256: sha256Hex(original),
    proposedSha256: sha256Hex(nextBody),
    patch,
    evidence: {
      occurrences: uses,
      sessions,
      turns,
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