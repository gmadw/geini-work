// AI生成
import { readFile } from 'node:fs/promises'
import { buildSupervisionFeedback } from '../core/assistant/supervision.ts'

export function cleanRefinementEnabled(state) {
  return state?.agent?.unattended === true && state?.agent?.config?.verifyStrict === true
}

async function currentDiff(entry) {
  const path = entry.handoff?.patchPath
  if (!path) return entry.handoff?.diffStat || '无可读取补丁；先检查当前工作区实际 diff。'
  try {
    const text = await readFile(path, 'utf8')
    return text.slice(0, 24_000) || '补丁为空；先检查当前工作区实际 diff。'
  } catch (error) {
    return `补丁读取失败：${error.message}；先检查当前工作区实际 diff。`
  }
}

export async function buildCleanRefinementSpec(entry, quality, round, limit) {
  const goal = String(entry.spec?.goal ?? '').split('\n\n续做补充要求：')[0]
  const feedback = buildSupervisionFeedback(quality, {
    goal,
    acceptance: entry.spec?.acceptance || '',
  })
  const diff = await currentDiff(entry)
  return {
    ...entry.spec,
    goal: `${goal}\n\n【干净上下文严格整改（第 ${round}/${limit} 轮）】\n${feedback}\n\n## 当前实际 diff（不是历史对话）\n${diff}\n\n只依据任务目标、上述外部失败证据和当前工作区修复；不要假设此前的生成过程。`,
    continues: '',
    continueFrom: '',
    dependsOn: [],
    handoffFrom: [],
  }
}

export function markStrictFailures(run, qualityFor) {
  const failed = []
  for (const entry of run.tasks ?? []) {
    if (entry.status !== 'failed' && entry.status !== 'completed') continue
    if (entry.skipped) continue
    const quality = qualityFor(entry)
    if (quality.verdict !== 'fail') continue
    entry.ok = false
    entry.status = 'failed'
    entry.error = `严格验证未通过：${quality.reason}`
    failed.push(entry.id)
  }
  return failed
}
