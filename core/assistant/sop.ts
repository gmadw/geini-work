// SOP 流程模板的平台无关内核：解析校验、展开成 Route 任务、闸门判定与运行记录渲染。
// 模板是声明式 JSON（.geini/sops/<name>.json 或 .geini/sops/<name>/sop.json）：
// 阶段线性串行，每阶段可带 gate: verify | approve，在阶段完成后由宿主把闸。
// 不碰文件系统：读盘在 src/sop-store.ts，执行在 src/sop-runner.ts。

import { normalizeTask } from './plan.ts'

export const SOP_VERSION = 1
export const SOP_GATES = Object.freeze(['verify', 'approve'])

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value) {
  return String(value ?? '').trim()
}

// 校验失败时返回 errors 而不是抛错：调用方把全部问题一次说清，方便改模板。
export function normalizeSop(raw, { fallbackName = '' }: any = {}) {
  const errors = []
  if (!isObject(raw)) return { sop: null, errors: ['SOP 必须是 JSON 对象（{ name, stages: [...] }）'] }
  const name = text(raw.name ?? fallbackName) || text(fallbackName)
  if (!name) errors.push('SOP 缺少 name（也可以把模板文件命名为 <name>.json）')
  const list = Array.isArray(raw.stages) ? raw.stages : []
  if (!list.length) errors.push('SOP 至少需要一个 stages 阶段')
  const stages = []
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
    if (base.dependsOn.length) {
      errors.push(`阶段 "${base.id}" 不要写 depends_on：SOP 的阶段固定按声明顺序串行`)
    }
    const gate = text(rawStage.gate).toLowerCase() || null
    if (gate && !SOP_GATES.includes(gate)) {
      errors.push(`阶段 "${base.id}" 的 gate 只能是 ${SOP_GATES.join(' 或 ')}，收到 "${rawStage.gate}"`)
    }
    if (stages.some(item => item.id === base.id)) {
      errors.push(`阶段 id "${base.id}" 重复：id 用来在运行记录和交接里定位阶段，必须唯一`)
      return
    }
    stages.push({ ...base, dependsOn: [], gate })
  })
  if (errors.length) return { sop: null, errors }
  return {
    sop: {
      version: SOP_VERSION,
      name,
      description: text(raw.description),
      stages,
    },
    errors: [],
  }
}

// 展开成 Route 可派发的任务：每阶段依赖上一阶段，用户补充写进每个阶段的 context。
export function expandSopTasks(sop, { input = '', space = '' }: any = {}) {
  const extra = text(input)
  const scope = text(space)
  return sop.stages.map((stage, index) => {
    const task: any = {
      ...stage,
      dependsOn: index === 0 ? [] : [sop.stages[index - 1].id],
    }
    // 上一阶段交接（含 worktree 分支与 patch.diff 引用）显式并入 handoffFrom，配合 initialHandoffs 才能真的下发。
    if (index > 0) task.handoffFrom = [...new Set([sop.stages[index - 1].id, ...(Array.isArray(task.handoffFrom) ? task.handoffFrom : [])])]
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

export function sopRunStatus(stages) {
  if (stages.some(stage => stage.status === 'failed')) return 'failed'
  const gateStopped = stages.some(stage => stage.gateResult != null && !['pass', 'approved'].includes(stage.gateResult))
  if (gateStopped || stages.some(stage => stage.status === 'skipped' || stage.status === 'blocked')) return 'blocked'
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
    lines.push('未完成的阶段不会自动重放：修好阻塞点后用 Sop action="run" 重跑，或把剩余阶段作为普通 Route 任务派发。')
  }
  return lines.join('\n')
}