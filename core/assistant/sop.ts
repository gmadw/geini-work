// SOP 流程模板的平台无关内核：解析校验、展开成 Route 任务、闸门/条件判定与运行记录渲染。
// 模板是声明式 JSON（.geini/sops/<name>.json 或 .geini/sops/<name>/sop.json）：
// 阶段默认按声明顺序串行（v1 串行糖）；可用 depends_on 显式建 DAG（显式 [] 表示根节点），
// 可选 when 做确定性条件分流（on: success|failure|always + stages 状态/闸门布尔条件，不做 JS eval），
// 每阶段可带 gate: verify | approve，在阶段完成后由宿主把闸。
// 不碰文件系统：读盘在 src/sop-store.ts，执行在 src/sop-board.ts / src/sop-runner.ts。

import { normalizeTask } from './plan.ts'

export const SOP_VERSION = 2
export const SOP_SUPPORTED_VERSIONS = Object.freeze([1, 2])
export const SOP_GATES = Object.freeze(['verify', 'approve'])
export const SOP_WHEN_ON = Object.freeze(['success', 'failure', 'always'])
export const SOP_STAGE_STATUSES = Object.freeze(['queued', 'running', 'gate_pending', 'completed', 'failed', 'cancelled', 'skipped', 'interrupted'])
export const SOP_WHEN_GATES = Object.freeze(['pass', 'fail', 'approved', 'rejected', 'none'])

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value) {
  return String(value ?? '').trim()
}

const WHEN_KEYS = new Set(['on', 'stages'])

function normalizeWhen(raw, where, errors) {
  if (raw === undefined || raw === null) return null
  if (!isObject(raw)) {
    errors.push(`${where}.when 必须是对象：{ on?: "success" | "failure" | "always", stages?: { "<阶段 id>": { status?, gate? } } }`)
    return null
  }
  for (const key of Object.keys(raw)) {
    if (!WHEN_KEYS.has(key)) errors.push(`${where}.when.${key} 不是支持的条件（只允许 ${[...WHEN_KEYS].join(' / ')}）`)
  }
  const onRaw = raw.on === undefined ? 'success' : String(raw.on).trim().toLowerCase()
  if (!SOP_WHEN_ON.includes(onRaw)) errors.push(`${where}.when.on 只能是 ${SOP_WHEN_ON.join(' / ')}，收到 "${raw.on}"`)
  const stages: Record<string, any> = {}
  if (raw.stages !== undefined) {
    if (!isObject(raw.stages)) {
      errors.push(`${where}.when.stages 必须是对象：{ "<阶段 id>": { status?, gate? } }`)
    } else {
      for (const [id, rawCond] of Object.entries(raw.stages as Record<string, any>)) {
        const condWhere = `${where}.when.stages.${id}`
        if (!isObject(rawCond)) {
          errors.push(`${condWhere} 必须是对象（status / gate）`)
          continue
        }
        for (const key of Object.keys(rawCond)) {
          if (key !== 'status' && key !== 'gate') errors.push(`${condWhere}.${key} 不是支持的条件（只允许 status / gate）`)
        }
        const cond: any = {}
        if (rawCond.status !== undefined) {
          const status = String(rawCond.status).trim().toLowerCase()
          if (!SOP_STAGE_STATUSES.includes(status)) {
            errors.push(`${condWhere}.status 只能是 ${SOP_STAGE_STATUSES.join(' / ')}，收到 "${rawCond.status}"`)
          } else cond.status = status
        }
        if (rawCond.gate !== undefined) {
          const gate = String(rawCond.gate).trim().toLowerCase()
          if (!SOP_WHEN_GATES.includes(gate)) {
            errors.push(`${condWhere}.gate 只能是 ${SOP_WHEN_GATES.join(' / ')}，收到 "${rawCond.gate}"`)
          } else cond.gate = gate
        }
        if (cond.status === undefined && cond.gate === undefined) errors.push(`${condWhere} 至少需要 status 或 gate`)
        stages[id] = cond
      }
    }
  }
  return { on: SOP_WHEN_ON.includes(onRaw) ? onRaw : 'success', stages }
}

// 依赖环检查（返回环上的 id 序列，无环返回 null）。
export function findSopCycle(stages) {
  const byId: Map<string, any> = new Map(stages.map((stage: any) => [stage.id, stage]))
  const state = new Map<string, string>()
  const stack: string[] = []
  let cycle: string[] | null = null
  const visit = id => {
    if (cycle) return
    const current = state.get(id)
    if (current === 'done') return
    if (current === 'open') {
      cycle = [...stack.slice(stack.indexOf(id)), id]
      return
    }
    state.set(id, 'open')
    stack.push(id)
    for (const dependency of byId.get(id)?.dependsOn ?? []) {
      if (byId.has(dependency)) visit(dependency)
    }
    stack.pop()
    state.set(id, 'done')
  }
  for (const stage of stages) visit(stage.id)
  return cycle
}

export function sopAncestors(stages, stageId) {
  const byId: Map<string, any> = new Map(stages.map((stage: any) => [stage.id, stage]))
  const seen = new Set<string>()
  const visit = id => {
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (seen.has(dep) || !byId.has(dep)) continue
      seen.add(dep)
      visit(dep)
    }
  }
  visit(stageId)
  return seen
}

// 校验失败时返回 errors 而不是抛错：调用方把全部问题一次说清，方便改模板。
export function normalizeSop(raw, { fallbackName = '' }: any = {}) {
  const errors = []
  if (!isObject(raw)) return { sop: null, errors: ['SOP 必须是 JSON 对象（{ name, stages: [...] }）'] }
  const name = text(raw.name ?? fallbackName) || text(fallbackName)
  if (!name) errors.push('SOP 缺少 name（也可以把模板文件命名为 <name>.json）')
  const templateVersion = raw.version === undefined ? SOP_VERSION : Number(raw.version)
  if (!SOP_SUPPORTED_VERSIONS.includes(templateVersion)) {
    errors.push(`SOP version 无效："${raw.version}"（支持 ${SOP_SUPPORTED_VERSIONS.join(' / ')}）`)
  }
  const list = Array.isArray(raw.stages) ? raw.stages : []
  if (!list.length) errors.push('SOP 至少需要一个 stages 阶段')
  const stages: any[] = []
  const raws: any[] = []
  list.forEach((rawStage, index) => {
    if (!isObject(rawStage)) {
      errors.push(`第 ${index + 1} 个阶段不是对象`)
      return
    }
    const base = normalizeTask(rawStage, index, {})
    if (!base) {
      errors.push(`第 ${index + 1} 个阶段缺少 goal`)
      return
    }
    if (!base.acceptance) errors.push(`阶段 "${base.id}" 缺少 acceptance：每个阶段都要有可验证的验收条件`)
    const gate = text(rawStage.gate).toLowerCase() || null
    if (gate && !SOP_GATES.includes(gate)) {
      errors.push(`阶段 "${base.id}" 的 gate 只能是 ${SOP_GATES.join(' 或 ')}，收到 "${rawStage.gate}"`)
    }
    if (stages.some(item => item.id === base.id)) {
      errors.push(`阶段 id "${base.id}" 重复：id 用来在运行记录和交接里定位阶段，必须唯一`)
      return
    }
    const rawDeps = rawStage.depends_on ?? rawStage.dependsOn
    let explicitDeps = null
    if (rawDeps !== undefined && rawDeps !== null) {
      if (!Array.isArray(rawDeps)) {
        errors.push(`阶段 "${base.id}" 的 depends_on 必须是阶段 id 数组（显式写 [] 表示根节点）`)
      } else {
        explicitDeps = rawDeps.map(item => text(item)).filter(Boolean)
      }
    }
    const when = normalizeWhen(rawStage.when, `阶段 "${base.id}"`, errors)
    const parallel = rawStage.parallel === true
    stages.push({ ...base, dependsOn: explicitDeps ?? [], explicitDeps: explicitDeps !== null, gate, when, parallel })
    raws.push(rawStage)
  })
  if (errors.length) return { sop: null, errors }

  // depends_on 省略时维持 v1 串行糖：依赖声明顺序里的前一阶段；显式写 [] 则作为独立根节点。
  stages.forEach((stage, index) => {
    if (!stage.explicitDeps) stage.dependsOn = index === 0 ? [] : [stages[index - 1].id]
  })
  const ids = new Set(stages.map(stage => stage.id))
  for (const stage of stages) {
    const deps = []
    for (const dep of stage.dependsOn) {
      if (dep === stage.id) errors.push(`阶段 "${stage.id}" 的 depends_on 不能引用自己`)
      else if (!ids.has(dep)) errors.push(`阶段 "${stage.id}" 依赖的 "${dep}" 不在这个 SOP 模板里`)
      else deps.push(dep)
    }
    stage.dependsOn = [...new Set(deps)]
    for (const [refId] of Object.entries(stage.when?.stages ?? {})) {
      if (refId === stage.id) errors.push(`阶段 "${stage.id}" 的 when.stages 不能引用自己（执行前还没有自己的结果）`)
      else if (!ids.has(refId)) errors.push(`阶段 "${stage.id}" 的 when.stages 引用了不存在的阶段 "${refId}"`)
    }
  }
  const cycle = findSopCycle(stages)
  if (cycle) errors.push(`SOP 阶段依赖成环：${cycle.join(' → ')}`)
  // 并行安全：无依赖关系的阶段可能同时执行。只有 worktree（隔离 worktree）、read_only（只读侦察）
  // 或显式 parallel: true（声明无写冲突）允许并行，否则并行写同一工作区会互相覆盖。
  const related = (a, b) => sopAncestors(stages, a.id).has(b.id) || sopAncestors(stages, b.id).has(a.id)
  const parallelSafe = stage => stage.worktree === true || stage.readOnly === true || stage.parallel === true
  for (let i = 0; i < stages.length; i += 1) {
    for (let j = i + 1; j < stages.length; j += 1) {
      const left = stages[i]
      const right = stages[j]
      if (related(left, right)) continue
      if (!parallelSafe(left)) {
        errors.push(`阶段 "${left.id}" 与 "${right.id}" 互不依赖、可能并行：请给它们声明 worktree: true、read_only: true 或 parallel: true（声明无写冲突），或用 depends_on 串起来`)
        return { sop: null, errors }
      }
      if (!parallelSafe(right)) {
        errors.push(`阶段 "${right.id}" 与 "${left.id}" 互不依赖、可能并行：请给它们声明 worktree: true、read_only: true 或 parallel: true（声明无写冲突），或用 depends_on 串起来`)
        return { sop: null, errors }
      }
    }
  }
  if (errors.length) return { sop: null, errors }
  return {
    sop: {
      version: SOP_VERSION,
      templateVersion: SOP_SUPPORTED_VERSIONS.includes(templateVersion) ? templateVersion : SOP_VERSION,
      name,
      description: text(raw.description),
      stages: stages.map(stage => ({
        ...stage,
        explicitDeps: undefined,
      })),
    },
    errors: [],
  }
}

// 展开成 Route 可派发的任务：每阶段 dependsOn 用模板解析后的依赖；
// handoff_from 显式声明与依赖合并（默认把直接依赖阶段作为上游 handoff 来源）。
export function expandSopTasks(sop, { input = '', space = '' }: any = {}) {
  const extra = text(input)
  const scope = text(space)
  return sop.stages.map((stage, index) => {
    // 经 normalizeSop 的阶段已解析好 dependsOn；兼容手写对象直接传进 expandSopTasks 时沿用声明顺序串行。
    const dependsOn = Array.isArray(stage.dependsOn) ? [...stage.dependsOn] : (index === 0 ? [] : [sop.stages[index - 1].id])
    const task: any = {
      ...stage,
      dependsOn,
      when: stage.when ?? null,
      gate: stage.gate ?? null,
    }
    task.handoffFrom = [...new Set([...dependsOn, ...(Array.isArray(stage.handoffFrom) ? stage.handoffFrom : [])])]
    if (extra) task.context = [task.context, `本次 SOP 运行补充（来自用户）：${extra}`].filter(Boolean).join('\n')
    if (scope && !task.space) task.space = scope
    return task
  })
}

// approve 闸门的回答判定：y / yes / a（always）/ ok / 是 / 批准 / 继续 算批准；空值与拒绝词一律不放行。
export function isGateApproved(answer) {
  const value = text(answer).toLowerCase()
  if (!value) return false
  if (['y', 'yes', 'a', 'always', 'ok', '1', 'true', '是', '批准', '继续'].includes(value)) return true
  return ['yes', 'always', '批准', '继续'].some(word => value.startsWith(word))
}

export function sopDependencySuccess(outcome) {
  return outcome?.status === 'completed' && !['fail', 'rejected'].includes(outcome?.gateResult ?? '')
}

export function sopDependencyFailure(outcome) {
  return outcome?.status === 'failed' || ['fail', 'rejected'].includes(outcome?.gateResult ?? '')
}

// 确定性 when 求值：不 eval 任意表达式，只认枚举的 on + 阶段状态/闸门结果布尔交集（全部条件 AND）。
export function evaluateSopWhen(when, { dependsOn = [], outcomes = {} }: any = {}) {
  const get = id => (outcomes instanceof Map ? outcomes.get(id) : outcomes?.[id])
  const deps = Array.isArray(dependsOn) ? dependsOn : []
  const on = when?.on ?? 'success'
  if (on === 'success') {
    const blocked = deps.filter(id => !sopDependencySuccess(get(id)))
    if (blocked.length) {
      return { run: false, reason: `上游阶段 ${blocked.join('、')} 未成功（when.on=success）`, blockedBy: blocked }
    }
  } else if (on === 'failure') {
    const failed = deps.filter(id => sopDependencyFailure(get(id)))
    if (!failed.length) return { run: false, reason: '上游阶段均未失败（when.on=failure）', blockedBy: [] }
  }
  for (const [id, cond] of Object.entries((when?.stages ?? {}) as Record<string, any>)) {
    const outcome = get(id)
    if (cond.status && outcome?.status !== cond.status) {
      return { run: false, reason: `阶段 ${id} 状态是 ${outcome?.status ?? '未知'}，不满足 when.stages.${id}.status=${cond.status}`, blockedBy: [id] }
    }
    const rawGate = outcome?.gateResult ?? 'none'
    const gateResult = rawGate === null || rawGate === undefined || rawGate === '' ? 'none' : String(rawGate)
    if (cond.gate && gateResult !== cond.gate) {
      return { run: false, reason: `阶段 ${id} 闸门结果是 ${gateResult}，不满足 when.stages.${id}.gate=${cond.gate}`, blockedBy: [id] }
    }
  }
  return { run: true, reason: '', blockedBy: [] }
}

export function sopRunStatus(stages) {
  if (stages.some(stage => stage.status === 'failed')) return 'failed'
  if (stages.some(stage => stage.status === 'interrupted')) return 'interrupted'
  if (stages.some(stage => stage.status === 'cancelled')) return 'cancelled'
  const gateStopped = stages.some(stage => stage.gateResult != null && !['pass', 'approved'].includes(stage.gateResult))
  // when 条件分流而跳过的分支不算阻塞（未走的分支是正常结果），只有失败/闸门导致的跳过才算 blocked。
  if (gateStopped || stages.some(stage => (stage.status === 'skipped' && !stage.whenSkipped) || stage.status === 'blocked')) return 'blocked'
  return 'completed'
}

export function renderSopRunReport(record) {
  const stages = record.stages ?? []
  const done = stages.filter(stage => stage.status === 'completed').length
  const head = `SOP「${record.sop}」${record.status}：${stages.length} 个阶段，完成 ${done}`
  const lines = [head]
  for (const stage of stages) {
    const handoffParts = [stage.handoff?.branch && `分支 ${stage.handoff.branch}`, stage.handoff?.patchPath && `补丁 ${stage.handoff.patchPath}`].filter(Boolean)
    const where = [stage.agent && `画像 ${stage.agent}`, stage.project && `项目 ${stage.project}`, ...handoffParts].filter(Boolean).join(' · ')
    const gate = stage.gateResult ? `；闸门 ${stage.gate}=${stage.gateResult}` : stage.gate ? `；闸门 ${stage.gate} 未执行` : ''
    const detail = stage.note || stage.summary || stage.error || ''
    lines.push(`- [${stage.id}] ${stage.status}${where ? `（${where}）` : ''}${gate}${detail ? `：${detail}` : ''}`)
  }
  if (record.recordPath) lines.push(`运行记录：${record.recordPath}`)
  if (record.status !== 'completed') {
    const resume = record.id ? `Sop action="resume" run_id="${record.id}"` : 'Sop action="resume" run_id="<run_id>"'
    lines.push(`未完成的阶段不会自动重放：修好阻塞点后用 ${resume} 续做（已完成阶段按输入哈希复用；interrupted 阶段需显式 continue: true），或把剩余阶段作为普通 Route 任务派发。`)
  }
  return lines.join('\n')
}
