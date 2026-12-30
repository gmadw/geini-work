// 技能候选队列的 IO 与审核：草稿只进队列；accept 时先过 skill-review，再安装或更新（更新前备份 .bak）。
// 和 memory-candidates 同一条硬约束：没有显式 accept，磁盘上的 skills/ 不会有任何变化。

import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { geiniPath, projectStateDir } from './config.ts'
import { installSkill, safeSkillName } from './extension-add.ts'
import { loadSkills } from './skills.ts'
import { reviewSkillDir } from './skill-review.ts'
import { evaluateSkillPatchReplay } from './skill-eval.ts'
import { recordSkillHistory, skillContentSha, snapshotSkillVersion } from './skill-versions.ts'
import {
  decideSkillCandidate,
  emptySkillCandidates,
  mergeSkillCandidates,
  parseSkillCandidates,
  pendingSkillCandidates,
  serializeSkillCandidates,
} from '../core/insights/skill-candidates.ts'

const FILE = 'skill-candidates.json'

export function skillCandidatesFile(cwd) {
  return path.join(projectStateDir(cwd), FILE)
}

export async function loadSkillCandidates(cwd) {
  try {
    return parseSkillCandidates(await readFile(skillCandidatesFile(cwd), 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return emptySkillCandidates()
    throw error
  }
}

export async function saveSkillCandidates(cwd, state) {
  const file = skillCandidatesFile(cwd)
  const dir = path.dirname(file)
  const temp = path.join(dir, `.${FILE}-${process.pid}-${randomUUID()}.tmp`)
  await mkdir(dir, { recursive: true })
  await writeFile(temp, serializeSkillCandidates(state), { encoding: 'utf8', flag: 'wx' })
  await rename(temp, file)
  return state
}

// 只写候选文件，绝不碰 skills/。
export async function proposeSkillCandidates(cwd, drafts, { now = Date.now() }: any = {}) {
  const state = await loadSkillCandidates(cwd)
  const merged = mergeSkillCandidates(state, drafts, { now })
  if (merged.added || merged.updated) await saveSkillCandidates(cwd, merged.state)
  return { ...merged, pending: pendingSkillCandidates(merged.state).length }
}

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function stageSkill(body) {
  const stage = await mkdtemp(path.join(os.tmpdir(), 'geini-skill-candidate-'))
  await writeFile(path.join(stage, 'SKILL.md'), body, 'utf8')
  return stage
}

async function cleanup(stage) {
  try {
    await rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // 临时目录清理失败不影响审核结论。
  }
}

export async function reviewSkillCandidates(cwd, {
  accept = [],
  reject = [],
  reopen = [],
  note = '',
  now = Date.now(),
  target = 'project',
  eval: evalBeforeAccept = false,
}: any = {}) {
  let state = await loadSkillCandidates(cwd)
  const accepted = []
  const rejected = []
  const reopened = []
  const skipped = []
  const installed = []

  for (const id of accept) {
    const candidate = state.candidates.find(item => item.id === id)
    if (!candidate) throw new Error(`技能候选 "${id}" 不存在：先运行 geini skill review 看当前待审清单`)
    if (candidate.status === 'accepted') {
      skipped.push({ id, reason: 'already-accepted' })
      continue
    }

    if (candidate.kind === 'improve') {
      const skills = await loadSkills({ cwd })
      const skill = skills.get(candidate.name)
      if (!skill) {
        skipped.push({ id, reason: 'missing-skill', detail: `找不到已安装的技能 "${candidate.name}"：它可能被改名或删掉了` })
        continue
      }
      let currentBody
      try {
        currentBody = await readFile(skill.file, 'utf8')
      } catch {
        skipped.push({ id, reason: 'missing-skill', detail: `读不到技能文件 "${skill.file}"：它可能被删掉了` })
        continue
      }
      const currentSha = skillContentSha(currentBody)
      if (candidate.baseSha256 && currentSha !== candidate.baseSha256) {
        skipped.push({
          id,
          reason: 'stale-base',
          detail: `技能文件已变化（当前 ${currentSha.slice(0, 12)} ≠ 候选基线 ${candidate.baseSha256.slice(0, 12)}），请基于新版重新生成候选后再 accept`,
        })
        continue
      }
      const actualProposed = skillContentSha(candidate.body)
      if (candidate.proposedSha256 && candidate.proposedSha256 !== actualProposed) {
        skipped.push({ id, reason: 'hash-mismatch', detail: `候选正文哈希与 proposedSha256 不一致，候选可能已损坏` })
        continue
      }
      let evalReplay = null
      if (evalBeforeAccept) {
        evalReplay = await evaluateSkillPatchReplay({ cwd, candidate, skill, body: currentBody })
        if (evalReplay.verdict === 'regressed') {
          skipped.push({
            id,
            reason: 'eval-regressed',
            detail: `--eval 回放发现回归（${evalReplay.regressions.join('；')}）；baseline ${evalReplay.baseline.addressed}/${evalReplay.baseline.total} vs patched ${evalReplay.patched.addressed}/${evalReplay.patched.total}`,
            evalReplay,
          })
          continue
        }
      }
      const stage = await stageSkill(candidate.body)
      try {
        const review = await reviewSkillDir(stage)
        if (review.verdict === 'block') {
          skipped.push({ id, reason: 'blocked', review })
          continue
        }
        // 内容寻址版本库：先落快照（基线/补丁均可回滚），乐观锁已在上面校验。
        const baseSha = await snapshotSkillVersion(currentBody)
        const proposedSha = await snapshotSkillVersion(candidate.body)
        // 覆盖前先备份旧版（兼容旧回滚路径）；真正的多版本回滚走 skill-versions。
        await copyFile(skill.file, `${skill.file}.bak`)
        const temp = `${skill.file}.${process.pid}.${Date.now().toString(36)}.tmp`
        await writeFile(temp, candidate.body, 'utf8')
        await rename(temp, skill.file)
        state = decideSkillCandidate(state, id, 'accept', { now, note })
        const saved = state.candidates.find(item => item.id === id)
        if (saved) {
          saved.installedFile = skill.file
          saved.baseSha256 = candidate.baseSha256 ?? baseSha
          saved.proposedSha256 = proposedSha
          saved.installedSha256 = proposedSha
          saved.patch = candidate.patch ?? saved.patch ?? null
          if (evalReplay) saved.evalReplay = evalReplay
        }
        const at = new Date(now).toISOString()
        await recordSkillHistory(candidate.name, { sha: baseSha, at, file: skill.file, action: 'base' })
        await recordSkillHistory(candidate.name, { sha: proposedSha, at, file: skill.file, action: 'accept', candidateId: id })
        installed.push({
          id, kind: 'improve', name: candidate.name, file: skill.file, backup: `${skill.file}.bak`, review,
          baseSha256: baseSha, proposedSha256: proposedSha, ...(evalReplay ? { eval: evalReplay } : {}),
        })
        accepted.push(id)
      } finally {
        await cleanup(stage)
      }
      continue
    }

    const destRoot = path.resolve(target === 'user' ? geiniPath('skills') : path.join(cwd, 'skills'))
    let destName
    try {
      destName = safeSkillName(candidate.name)
    } catch (error) {
      skipped.push({ id, reason: 'bad-name', detail: error.message })
      continue
    }
    const dest = path.join(destRoot, destName)
    if (await exists(dest)) {
      skipped.push({ id, reason: 'exists', detail: `同名技能已存在：${dest}（先删掉旧的，或改写候选名字）` })
      continue
    }
    const stage = await stageSkill(candidate.body)
    try {
      const review = await reviewSkillDir(stage)
      if (review.verdict === 'block') {
        skipped.push({ id, reason: 'blocked', review })
        continue
      }
      let result
      try {
        result = await installSkill(stage, { cwd, target: target === 'user' ? 'user' : 'project', skipReview: true })
      } catch (error) {
        skipped.push({ id, reason: 'install-failed', detail: error.message })
        continue
      }
      state = decideSkillCandidate(state, id, 'accept', { now, note })
      const saved = state.candidates.find(item => item.id === id)
      const installedSha = await snapshotSkillVersion(candidate.body)
      if (saved) {
        saved.installedFile = result.dir
        saved.proposedSha256 = installedSha
        saved.installedSha256 = installedSha
        saved.patch = candidate.patch ?? saved.patch ?? null
      }
      await recordSkillHistory(result.name ?? candidate.name, {
        sha: installedSha,
        at: new Date(now).toISOString(),
        file: path.join(result.dir, 'SKILL.md'),
        action: 'accept',
        candidateId: id,
      })
      installed.push({ id, kind: 'new', name: result.name, dir: result.dir, review, proposedSha256: installedSha })
      accepted.push(id)
    } finally {
      await cleanup(stage)
    }
  }

  for (const id of reject) {
    if (!state.candidates.some(item => item.id === id)) {
      throw new Error(`技能候选 "${id}" 不存在：先运行 geini skill review 看当前待审清单`)
    }
    state = decideSkillCandidate(state, id, 'reject', { now, note })
    rejected.push(id)
  }
  for (const id of reopen) {
    if (!state.candidates.some(item => item.id === id)) {
      throw new Error(`技能候选 "${id}" 不存在：先运行 geini skill review 看当前待审清单`)
    }
    state = decideSkillCandidate(state, id, 'reopen', { now, note })
    reopened.push(id)
  }

  if (accept.length || reject.length || reopen.length) await saveSkillCandidates(cwd, state)
  return { state, accepted, rejected, reopened, skipped, installed, pending: pendingSkillCandidates(state).length }
}
