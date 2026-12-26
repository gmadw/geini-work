// `geini skill review` 命令层：只做参数分派与文本输出，队列/审核/整固逻辑分别在
// skill-candidates.ts 与 skill-insights.ts（拆开是为了不形成模块依赖环）。

import { renderSkillCandidateList } from '../core/insights/skill-draft.ts'
import { loadSkillCandidates, reviewSkillCandidates } from './skill-candidates.ts'

function one(value) {
  return value === undefined || value === null || value === '' ? [] : [String(value)]
}

export async function runSkillReviewCommand(opts: any = {}) {
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const write = chunk => process.stdout.write(chunk)
  const maxSessions = Number(opts.sessions) > 0 ? Number(opts.sessions) : 60

  if (opts.usage) {
    const { loadDigests } = await import('./insights.ts')
    const { measureSkillUsage, renderSkillUsage } = await import('../core/insights/skill-usage.ts')
    const { digests } = await loadDigests({ cwd, maxSessions })
    const rows = measureSkillUsage(digests)
    write(opts.json ? `${JSON.stringify(rows, null, 2)}\n` : renderSkillUsage(rows))
    return 0
  }

  if (opts.propose) {
    const { consolidateSkills } = await import('./skill-insights.ts')
    const result = await consolidateSkills({ cwd, maxSessions })
    if (opts.json) {
      write(`${JSON.stringify(result, null, 2)}\n`)
      return 0
    }
    write(
      `已扫描 ${result.sessions} 个会话：评估 ${result.evaluated} 轮复杂且已验证的回合，生成技能草稿 ${result.drafts} 条` +
        `（新增 ${result.added}，更新 ${result.updated}，抑制 ${result.suppressed}，待审 ${result.pending}；不会自动安装）\n`,
    )
    return 0
  }

  const accept = one(opts.accept)
  const reject = one(opts.reject)
  const reopen = one(opts.reopen)
  if (accept.length === 0 && reject.length === 0 && reopen.length === 0) {
    const state = await loadSkillCandidates(cwd)
    write(opts.json ? `${JSON.stringify(state, null, 2)}\n` : renderSkillCandidateList(state))
    return 0
  }

  const result = await reviewSkillCandidates(cwd, {
    accept,
    reject,
    reopen,
    note: opts.note ?? '',
    target: opts.global ? 'user' : 'project',
  })
  const lines = []
  for (const item of result.installed) {
    const verdict = item.review?.verdict === 'warn' ? `，安全审查有 ${item.review.findings.length} 条提醒` : ''
    if (item.kind === 'improve') {
      lines.push(`已更新技能：${item.name} → ${item.file}（旧版备份 ${item.backup}${verdict}）`)
    } else {
      lines.push(`已安装技能：${item.name} → ${item.dir}${verdict}`)
    }
  }
  if (result.rejected.length) lines.push(`已拒绝并停止再提：${result.rejected.join(', ')}`)
  if (result.reopened.length) lines.push(`已重新入队：${result.reopened.join(', ')}`)
  for (const item of result.skipped) {
    if (item.reason === 'blocked') {
      const blocks = (item.review?.findings ?? []).filter(finding => finding.level === 'block')
      const evidence = blocks.slice(0, 3).map(finding => `${finding.file}:${finding.line} ${finding.message}`).join('；')
      lines.push(`跳过 ${item.id}：安全审查拦下 ${blocks.length} 处高风险（${evidence}）；候选仍待审，改写后再 accept`)
      continue
    }
    if (item.reason === 'exists' || item.reason === 'missing-skill') {
      lines.push(`跳过 ${item.id}：${item.detail}`)
      continue
    }
    lines.push(`跳过 ${item.id}：${item.reason}${item.detail ? `（${item.detail}）` : ''}`)
  }
  lines.push(`待审技能候选还剩 ${result.pending} 条`)
  write(`${lines.join('\n')}\n`)
  return 0
}