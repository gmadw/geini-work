// accept --eval 的可选对照回放：用候选关联的失败 episode 与观察到的失败信号，对比 baseline 与 patched。
// 完全离线确定性：跑 skill-review + 结构/信号覆盖检查，不调用真实模型，也不改线上技能。
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readLedgerEvents } from './ledger.ts'
import { groupTurns } from '../core/ledger.ts'
import { projectStateDir } from './config.ts'
import { reviewSkillDir } from './skill-review.ts'

const REQUIRED_SECTIONS = ['## 触发场景', '## 前置条件', '## 输入约束', '## 修正后的步骤', '## 常见坑', '## 自检命令']

function parseTargets(candidate) {
  const targets = []
  for (const line of candidate?.patch?.pitfalls ?? []) {
    const text = String(line ?? '')
    if (!text.startsWith('常见失败信号：')) continue
    const raw = text.slice('常见失败信号：'.length).replace(/\s*×\d+\s*$/, '').trim()
    if (raw && !targets.includes(raw)) targets.push(raw)
  }
  return targets
}

async function reviewBody(name, body) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'geini-skill-eval-'))
  try {
    await writeFile(path.join(dir, 'SKILL.md'), body, 'utf8')
    return await reviewSkillDir(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
  }
}

async function episodeOutcome(cwd, episodeRefs) {
  const failed = []
  for (const ref of episodeRefs) {
    const [session, turnText] = String(ref).split('#')
    const wantedTurn = Number(turnText)
    if (!session) continue
    try {
      const events = await readLedgerEvents(path.join(projectStateDir(cwd), 'sessions', `${session}.jsonl`))
      const turn = groupTurns(events).find(item => !Number.isFinite(wantedTurn) || item.turn === wantedTurn)
      if (!turn) continue
      if (turn.status !== 'completed' || turn.gate === 'unverified' || ['stalled', 'error'].includes(turn.endReason)) {
        failed.push({ session, turn: turn.turn, endReason: turn.endReason ?? null, gate: turn.gate ?? null })
      }
    } catch {
      // 会话已清理或损坏时仍按候选自带证据统计，不让 eval 因历史缺失而崩。
    }
  }
  return failed
}

function covered(body, target) {
  const text = String(body ?? '').toLowerCase()
  const needle = String(target ?? '').toLowerCase().trim()
  if (!needle) return true
  if (text.includes(needle)) return true
  const token = needle.split(/[^a-z0-9_\u4e00-\u9fa5]+/i).filter(Boolean).sort((a, b) => b.length - a.length)[0] ?? ''
  return token.length >= 3 && text.includes(token)
}

export async function evaluateSkillPatchReplay({ cwd, candidate, skill, body }: any) {
  const baselineBody = String(body ?? '')
  const patchedBody = String(candidate?.body ?? '')
  const targets = parseTargets(candidate)
  if (!targets.length) {
    if (/stalled|timeout|unverified|error/i.test(JSON.stringify(candidate?.patch ?? {}))) targets.push('stalled')
  }
  const episodeRefs = [...(candidate?.evidence?.turns ?? []), ...(candidate?.evidence?.sessions ?? []).map(id => String(id))]
  const failedEpisodes = await episodeOutcome(cwd, episodeRefs)
  const evaluate = text => {
    const addressed = targets.filter(target => covered(text, target))
    return { addressed: addressed.length, total: targets.length, missing: targets.filter(target => !addressed.includes(target)) }
  }
  const baseline = evaluate(baselineBody)
  const patched = evaluate(patchedBody)
  const baselineReview = await reviewBody(candidate?.name ?? skill?.name ?? 'skill', baselineBody)
  const patchedReview = await reviewBody(candidate?.name ?? skill?.name ?? 'skill', patchedBody)
  const regressions = []
  const sectionMissing = REQUIRED_SECTIONS.filter(section => !patchedBody.includes(section))
  for (const section of sectionMissing) regressions.push(`缺少补丁章节：${section}`)
  const name = String(candidate?.name ?? skill?.name ?? '')
  if (name && !new RegExp(`^name:\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(patchedBody)) {
    regressions.push('frontmatter 丢失技能名')
  }
  if (!patchedBody.startsWith('---\n')) regressions.push('缺少 frontmatter')
  if (patchedReview.verdict === 'block' && baselineReview.verdict !== 'block') regressions.push('补丁触发 skill-review block')
  const fixed = targets.filter(target => covered(patchedBody, target) && !covered(baselineBody, target))
  const verdict = regressions.length ? 'regressed' : (patched.addressed > baseline.addressed || fixed.length ? 'improved' : 'no-change')
  return {
    episodes: failedEpisodes.length || episodeRefs.length,
    failedEpisodes,
    targets,
    baseline: { ...baseline, review: baselineReview.verdict },
    patched: { ...patched, review: patchedReview.verdict },
    fixed,
    regressions,
    verdict,
  }
}
