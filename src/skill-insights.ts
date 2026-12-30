// 离线整固技能：不调用模型，把"复杂且验证通过"的历史回合压成技能草稿，把失败偏多的已安装技能压成改进草稿。
// 只写候选队列（skill-candidates.json），不碰 skills/ 目录；安装必须走 geini skill review --accept。

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { projectStateDir } from './config.ts'
import { loadDigests } from './insights.ts'
import { readLedgerEvents } from './ledger.ts'
import { groupTurns } from '../core/ledger.ts'
import { redactSecrets } from '../core/insights/guards.ts'
import { draftSkillFromTurn, draftSkillImprovement } from '../core/insights/skill-draft.ts'
import { measureSkillUsage } from '../core/insights/skill-usage.ts'
import { sha256Hex } from '../core/sha256.ts'
import { proposeSkillCandidates } from './skill-candidates.ts'
import { loadSkills } from './skills.ts'

const MAX_NEW_DRAFTS = 10
const MIN_ROUNDS = 6
const MIN_CALLS = 8
const IMPROVE_MIN_USES = 3
const IMPROVE_MIN_FAILED = 2
const VERIFY_HINT = /\b(verify|test|typecheck|tsc|gate|arch|specifiers|check|lint)\b/i

function cleanGoal(prompt) {
  const text = redactSecrets(String(prompt ?? '').replace(/\s+/g, ' ').trim())
  return text.slice(0, 400)
}

function relTarget(filePath, cwd) {
  if (typeof filePath !== 'string' || !filePath) return ''
  const rel = path.relative(cwd, filePath).split(path.sep).join('/')
  return rel && !rel.startsWith('..') ? rel : path.basename(filePath)
}

// digest 的 calls 只有统计字段；草稿要的是"按顺序做过的步骤"，所以回原账本按回合号取一遍。
function stepsFromLedger(turn, cwd) {
  const tools = []
  const verifications = []
  for (const round of turn.roundList) {
    for (const item of round.calls) {
      const call = item.call ?? {}
      const result = item.result ?? null
      const ok = result ? result.ok !== false : true
      const name = String(call.name ?? '')
      const input = call.input ?? {}
      const target = relTarget(input.file_path ?? input.path, cwd)
      const verb = name === 'Bash' ? String(input.command ?? '').trim().split(/\s+/)[0] ?? '' : ''
      tools.push({ name, target, verb: path.basename(verb || '').slice(0, 24), ok })
      if (ok && name === 'Bash') {
        const command = redactSecrets(String(input.command ?? '').replace(/\s+/g, ' ').trim())
        if (command && command.length <= 200 && VERIFY_HINT.test(command)) verifications.push(command)
      }
    }
  }
  return { tools, verifications: [...new Set(verifications)].slice(0, 5) }
}

async function ledgerTurnsFor(sessionFile, cache) {
  if (!cache.has(sessionFile)) {
    let turns = null
    try {
      const events = await readLedgerEvents(sessionFile)
      turns = groupTurns(events)
    } catch {
      // 会话文件读不到或账本损坏：该会话不产技能草稿，但不该拖垮整次整固。
      turns = null
    }
    cache.set(sessionFile, turns)
  }
  return cache.get(sessionFile)
}

function qualifies(turn) {
  if (turn.status !== 'completed' || turn.endReason !== 'completed' || turn.gate !== 'verified') return false
  if ((turn.rounds ?? 0) < MIN_ROUNDS || (turn.calls?.length ?? 0) < MIN_CALLS) return false
  return (turn.calls ?? []).some(call => call.ok && (call.name === 'Write' || call.name === 'Edit'))
}

export async function consolidateSkills({ cwd = process.cwd(), maxSessions = 60, now = Date.now() }: any = {}) {
  const { digests, stats } = await loadDigests({ cwd, maxSessions })
  const drafts = []

  // 1) 改进候选：已安装技能被反复载入却频繁失败 → 生成参数化技能补丁（带内容哈希乐观锁）。
  const installed = await loadSkills({ cwd })
  const skillBodies = new Map()
  const skillHashes = {}
  for (const [name, skill] of installed) {
    if (!skill?.file) continue
    try {
      const body = await readFile(skill.file, 'utf8')
      skillBodies.set(name, body)
      skillHashes[name] = sha256Hex(body)
    } catch {
      // 技能文件在扫描期间被删：本轮不为它生成改进草稿。
    }
  }
  const usageRows = measureSkillUsage(digests, { skillHashes })
  for (const row of usageRows) {
    if (row.uses < IMPROVE_MIN_USES || row.failed < IMPROVE_MIN_FAILED) continue
    const skill = installed.get(row.name)
    if (!skill?.file) continue
    const body = skillBodies.get(row.name)
    if (typeof body !== 'string') continue
    if (row.contentSha256 && row.contentSha256 !== skillHashes[row.name]) continue
    const episodes = []
    for (const digest of digests) {
      for (const turn of digest.turns ?? []) {
        if (!(turn.skillLoads ?? []).some(item => (typeof item === 'string' ? item : item?.name) === row.name)) continue
        episodes.push({
          session: digest.session ?? null,
          turn: turn.turn ?? null,
          outcome: `${turn.endReason ?? turn.status ?? 'unknown'}`,
          ts: turn.ts ?? null,
        })
      }
    }
    const draft = draftSkillImprovement({
      name: row.name,
      body,
      usage: { ...row, description: skill.description ?? '', episodes: episodes.slice(-8).reverse() },
    })
    // 每次基于新的基线内容生成独立候选 id，已接受过的旧版本不会把新版本挡在队列外（旧候选仍保持 accepted）。
    if (draft.baseSha256) draft.id = `${draft.id}-${draft.baseSha256.slice(0, 8)}`
    drafts.push(draft)
  }

  // 2) 新建候选：复杂、有真实写入、且完成闸门判 verified 的回合。
  const qualifying = []
  for (const digest of digests) {
    for (const turn of digest.turns ?? []) {
      if (qualifies(turn)) qualifying.push({ session: digest.session, turn })
    }
  }
  qualifying.sort((a, b) => String(b.turn.ts ?? '').localeCompare(String(a.turn.ts ?? '')))
  const ledgerCache = new Map()
  const evaluated = qualifying.length
  let newDrafts = 0
  for (const { session, turn } of qualifying) {
    if (newDrafts >= MAX_NEW_DRAFTS) break
    const sessionFile = path.join(projectStateDir(cwd), 'sessions', `${session}.jsonl`)
    const turns = await ledgerTurnsFor(sessionFile, ledgerCache)
    const source = turns?.find(item => item.turn === turn.turn)
    const goal = cleanGoal(source?.start?.prompt)
    if (!goal) continue
    const { tools, verifications } = stepsFromLedger(source, cwd)
    drafts.push(
      draftSkillFromTurn({
        goal,
        tools,
        verifications,
        sessionId: session,
        turn: turn.turn,
        rounds: turn.rounds,
        calls: turn.calls.length,
        errors: turn.calls.filter(call => !call.ok).length,
        endedAt: turn.ts,
      }),
    )
    newDrafts += 1
  }

  const proposed = await proposeSkillCandidates(cwd, drafts, { now })
  return {
    sessions: stats.files ?? 0,
    evaluated,
    drafts: drafts.length,
    newDrafts,
    improveDrafts: drafts.length - newDrafts,
    added: proposed.added ?? 0,
    updated: proposed.updated ?? 0,
    suppressed: proposed.suppressed ?? 0,
    pending: proposed.pending ?? 0,
  }
}