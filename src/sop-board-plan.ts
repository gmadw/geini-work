// SOP 看板执行的纯计划工具：阶段输入/结果哈希、任务态初始化与重置、拓扑排序、审批提问的取消竞争。

import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'

export function shortHash(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 16)
}

export function canonicalStage(task) {
  return {
    id: task.id, goal: task.goal, acceptance: task.acceptance, context: task.context,
    constraints: task.constraints ?? [], files: task.files ?? [], agent: task.agent ?? '', project: task.project ?? '',
    model: task.model ?? '', readOnly: task.readOnly === true, worktree: task.worktree === true, parallel: task.parallel === true,
    fallbackAgent: task.fallbackAgent ?? '', fallbackModel: task.fallbackModel ?? '', retries: task.retries ?? 0,
    timeoutMs: task.timeoutMs ?? 0, bestOf: task.bestOf ?? 0, space: task.space ?? '', continues: task.continues ?? '',
    dependsOn: task.dependsOn ?? [], when: task.when ?? null, gate: task.gate ?? null,
    handoffFrom: task.handoffFrom ?? [], readRoots: task.readRoots ?? [], collectPatch: task.collectPatch === true,
  }
}

export function hashSopTemplate(sop) {
  return shortHash(JSON.stringify({ name: sop.name, version: sop.version, stages: (sop.stages ?? []).map(canonicalStage) }))
}

export function runInputHash(sop, templateHash, input) {
  return shortHash(`${sop.name}\n${templateHash}\n${String(input ?? '').trim()}`)
}

// 阶段输入摘要：运行输入 + 阶段 spec + 直接上游的结果哈希与闸门结果（确定性、可复算）。
// 不含整份模板哈希：改别的阶段不会让无关的已完成阶段失效；改本阶段或改运行输入才重算。
export function stageInputHash(task, { runInput, outcomes }: any) {
  const depDigests = (task.dependsOn ?? []).slice().sort().map(id => {
    const out = outcomes instanceof Map ? outcomes.get(id) : outcomes?.[id]
    return `${id}:${out?.resultHash ?? ''}:${out?.gateResult ?? 'none'}`
  })
  return shortHash(JSON.stringify({ runInput: String(runInput ?? '').trim(), spec: canonicalStage(task), deps: depDigests }))
}

export function stageResultHash(entry) {
  return shortHash(JSON.stringify({
    text: entry.text ?? '',
    summary: entry.summary ?? '',
    artifact: entry.artifact ?? '',
    handoff: entry.handoff ?? null,
    gateResult: entry.gateResult ?? null,
    verification: entry.verification?.overall ?? null,
  }))
}

export async function artifactReadable(entry) {
  if (!entry.artifact) return true
  try {
    await access(entry.artifact)
    return true
  } catch {
    return false
  }
}

export function outcomeFromEntry(entry) {
  return { status: entry.status, ok: entry.ok === true, gateResult: entry.gateResult ?? null, resultHash: entry.resultHash ?? '' }
}

export function makeSopTaskStates(prepared, runId) {
  return prepared.tasks.map(task => {
    const target = prepared.targets.get(task.id)
    return {
      id: task.id,
      spec: { ...task },
      project: target?.project?.name ?? task.project ?? '',
      projectPath: target?.project?.path ?? '',
      agent: target?.agent?.name || task.agent || '',
      model: task.model || target?.agent?.model || '',
      recordId: `${runId}-${task.id}`,
      continueFrom: task.continues ?? '',
      gate: task.gate ?? null,
      gateResult: null,
      when: task.when ?? null,
      status: 'queued',
      ok: false,
      inputHash: '',
      resultHash: '',
      note: '',
    }
  })
}

// 续做时重置一个阶段：清空结论、handoff 与审批票据（旧上游 handoff 不得喂给重算的下游）。
export function resetStageEntry(entry) {
  entry.status = 'queued'
  entry.ok = false
  entry.skipped = false
  entry.reused = false
  entry.whenSkipped = false
  entry.error = ''
  entry.text = ''
  entry.summary = ''
  entry.currentTool = ''
  entry.lastProgress = ''
  entry.toolCount = 0
  entry.startedAt = 0
  entry.finishedAt = 0
  entry.durationMs = 0
  entry.attempt = 0
  entry.artifact = ''
  entry.handoff = null
  entry.verification = null
  entry.gateResult = null
  entry.note = ''
  entry.inputHash = ''
  entry.resultHash = ''
  entry.approvalTicket = null
}

// Kahn 拓扑序：上游一定排在依赖它的下游之前（续做复算哈希与作废下游都依赖这个顺序）。
export function topoOrder(tasks) {
  const ids: string[] = tasks.map((task: any) => task.id)
  const indegree = new Map<string, number>(ids.map(id => [id, 0]))
  const children = new Map<string, string[]>(ids.map(id => [id, []]))
  for (const task of tasks) {
    for (const dep of task.dependsOn ?? []) {
      if (!indegree.has(dep)) continue
      indegree.set(task.id, (indegree.get(task.id) ?? 0) + 1)
      children.get(dep)!.push(task.id)
    }
  }
  const queue: string[] = ids.filter(id => indegree.get(id) === 0)
  const out: string[] = []
  while (queue.length) {
    const id = queue.shift()!
    out.push(id)
    for (const child of children.get(id) ?? []) {
      const next = (indegree.get(child) ?? 0) - 1
      indegree.set(child, next)
      if (next === 0) queue.push(child)
    }
  }
  return out.length === ids.length ? out : ids
}

// 审批提问与取消信号赛跑：宿主关闭/取消时不挂死；提问抛错按空答案（拒绝）处理。
export function raceAsk(ask, question, signal): Promise<any> {
  return new Promise<any>(resolve => {
    if (signal?.aborted) {
      resolve({ aborted: true })
      return
    }
    let settled = false
    const done = value => {
      if (settled) return
      settled = true
      signal?.removeEventListener?.('abort', onAbort)
      resolve(value)
    }
    const onAbort = () => done({ aborted: true })
    signal?.addEventListener?.('abort', onAbort, { once: true })
    Promise.resolve().then(() => ask(question)).then(value => done({ value }), () => done({ value: '' }))
  })
}

// 被 when 条件跳过的阶段备注：单一阻断上游时沿用"已停在阶段 X：原因"的兼容文案。
export function sopSkipNote(stopReasons, verdict) {
  const ids = verdict?.blockedBy ?? []
  if (ids.length === 1) {
    const id = ids[0]
    const reason = stopReasons.get(id)
    return reason ? `已停在阶段 ${id}：${reason}` : `已停在阶段 ${id}：${verdict.reason}`
  }
  return verdict?.reason ?? 'when 条件不满足'
}
