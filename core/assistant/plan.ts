// AI生成

import { mapWithLimit } from '../parallel.ts'
import { specExtras } from './handoff.ts'
import { bestOfTaskError } from '../best-of-n.ts'
import { parseWorkerRuntime } from './runtime.ts'

export { mapWithLimit }

// 派发计划：把 Router 给的任务列表归一化，并按依赖切成可并行的批次。
// Router 只描述"要做什么"和"谁先谁后"，具体怎么并行由这里算出来。

const ID_SAFE = /[^A-Za-z0-9._-]+/g

export function normalizeTaskId(value, index) {
  const id = String(value ?? '').trim().replace(ID_SAFE, '-').replace(/^[.-]+|[.-]+$/g, '')
  return id || `t${index + 1}`
}

function stringList(value) {
  if (!Array.isArray(value)) return []
  return value.map(item => String(item ?? '').trim()).filter(Boolean)
}

export function normalizeTask(raw, index, { defaultProject = '', defaultAgent = '' }: any = {}) {
  if (!raw || typeof raw !== 'object') return null
  const goal = String(raw.goal ?? raw.prompt ?? '').trim()
  if (!goal) return null
  return {
    id: normalizeTaskId(raw.id, index),
    project: String(raw.project ?? defaultProject).trim(),
    agent: String(raw.agent ?? defaultAgent).trim(),
    goal,
    context: String(raw.context ?? '').trim(),
    acceptance: String(raw.acceptance ?? '').trim(),
    constraints: stringList(raw.constraints),
    notes: String(raw.notes ?? '').trim(),
    files: stringList(raw.files),
    dependsOn: stringList(raw.depends_on ?? raw.dependsOn),
    // 事项：任务归属的跨任务工作单位。它的简报摘录会随任务下发，执行 Agent 不用重新问一遍背景。
    space: String(raw.space ?? '').trim(),
    // 续用：同一个任务 id 的返工复用上一次的会话与判断，而不是从零重读材料。
    continues: String(raw.continues ?? '').trim(),
    // 任务级模型：模型登记名或模型 ID；覆盖画像的 model 与 Router 自身的模型。
    model: String(raw.model ?? '').trim(),
    // 失败/超时重试：retries 是首次之外最多再试几次；fallback 只在重试时替换画像或模型。
    retries: Number.isInteger(Number(raw.retries)) && Number(raw.retries) >= 0 ? Math.floor(Number(raw.retries)) : 0,
    fallbackAgent: String(raw.fallback_agent ?? raw.fallbackAgent ?? '').trim(),
    fallbackModel: String(raw.fallback_model ?? raw.fallbackModel ?? '').trim(),
    timeoutMs: Number.isFinite(Number(raw.timeout_ms ?? raw.timeoutMs)) && Number(raw.timeout_ms ?? raw.timeoutMs) > 0
      ? Math.floor(Number(raw.timeout_ms ?? raw.timeoutMs))
      : 0,
    bestOf: Number(raw.best_of ?? raw.bestOf ?? 0),
    // Worker 运行时：空表示继承画像/默认 geini；'acp:<runner>' 走外部 ACP runner（校验在 normalizeTasks）。
    runtime: '',
    // SOP 阶段扩展字段：普通 Route 任务不用；gate 决定阶段完成后的验证/审批闸门，when 是确定性条件分流。
    gate: raw.gate === 'verify' || raw.gate === 'approve' ? raw.gate : null,
    when: raw.when && typeof raw.when === 'object' && !Array.isArray(raw.when) ? raw.when : null,
    ...specExtras(raw),
  }
}

// 校验交给调用方：Router 看得见错误才能自己改计划，而不是让整轮派发静默失败。
export function normalizeTasks(input, options = {}) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.tasks) ? input.tasks : []
  const tasks = []
  const errors = []
  list.forEach((raw, index) => {
    const task = normalizeTask(raw, index, options)
    if (!task) {
      errors.push(`第 ${index + 1} 个任务缺少 goal（或 prompt）：每个任务都要写清要做什么`)
      return
    }
    if (raw?.retries !== undefined && raw?.retries !== null && raw?.retries !== '') {
      const value = Number(raw.retries)
      if (!Number.isInteger(value) || value < 0) {
        errors.push(`任务 "${task.id}" 的 retries 必须是非负整数（0 表示不自动重试）`)
      }
    }
    if (raw?.timeout_ms !== undefined && raw?.timeout_ms !== null && raw?.timeout_ms !== '') {
      const value = Number(raw.timeout_ms)
      if (!Number.isFinite(value) || value <= 0) {
        errors.push(`任务 "${task.id}" 的 timeout_ms 必须是正数（毫秒）或省略`)
      }
    }
    const bestOfError = bestOfTaskError(task)
    if (bestOfError) errors.push(`任务 "${task.id}"：${bestOfError}`)
    const runtimeRaw = raw?.runtime ?? raw?.workerRuntime
    if (runtimeRaw !== undefined && runtimeRaw !== null && runtimeRaw !== '') {
      const parsedRuntime = parseWorkerRuntime(runtimeRaw)
      if (!parsedRuntime.ok) errors.push(`任务 "${task.id}"：${parsedRuntime.error}`)
      else task.runtime = parsedRuntime.runtime
    }
    if (tasks.some(existing => existing.id === task.id)) {
      errors.push(`任务 id "${task.id}" 重复：id 用来表达依赖，必须唯一`)
      return
    }
    tasks.push(task)
  })

  list.forEach((raw, index) => {
    const deps = raw?.depends_on ?? raw?.dependsOn
    if (deps !== undefined && deps !== null && !Array.isArray(deps)) {
      errors.push(`第 ${index + 1} 个任务的 depends_on 必须是数组`)
    }
    for (const field of ['read_roots', 'handoff_from']) {
      const value = raw?.[field] ?? raw?.[field === 'read_roots' ? 'readRoots' : 'handoffFrom']
      if (value !== undefined && value !== null && !Array.isArray(value)) {
        errors.push(`第 ${index + 1} 个任务的 ${field} 必须是数组`)
      }
    }
  })

  const ids = new Set(tasks.map(task => task.id))
  for (const task of tasks) {
    // handoff_from 引用本次任务时自动形成依赖：保证上游交接先落盘再读，且成环检查同样覆盖这条边。
    for (const ref of task.handoffFrom) {
      if (ref === task.id) errors.push(`任务 "${task.id}" 的 handoff_from 不能引用自己`)
      else if (ids.has(ref) && !task.dependsOn.includes(ref)) task.dependsOn.push(ref)
    }
    for (const dependency of task.dependsOn) {
      if (dependency === task.id) errors.push(`任务 "${task.id}" 不能依赖自己`)
      else if (!ids.has(dependency)) errors.push(`任务 "${task.id}" 依赖的 "${dependency}" 不在这次派发里`)
    }
  }
  return { tasks, errors }
}

// 依赖成环时没有合法的执行顺序：整批拒绝，让 Router 拆掉环再派发。
function findCycle(tasks) {
  const byId = new Map<any, any>(tasks.map(task => [task.id, task]))
  const state = new Map()
  const stack = []
  let cycle = null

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

  for (const task of tasks) visit(task.id)
  return cycle
}

// 上游任务失败时，下游硬跑只会把错误放大（改了上游没做好的东西、或者在坏基础上继续写）。
// 返回这次派发里被失败的上游挡住的任务 id；没有就返回空数组。
export function failedDependencies(task, failed) {
  const ids = task?.dependsOn ?? []
  if (!failed || typeof failed.has !== 'function') return []
  return ids.filter(id => failed.has(id))
}

// levels[0] 是没有任何依赖的任务：同一层可并行跑，层与层之间有顺序。
export function taskLevels(tasks) {
  const cycle = findCycle(tasks)
  if (cycle) {
    return { levels: [], errors: [`任务依赖成环：${cycle.join(' → ')}`] }
  }
  const byId = new Map<any, any>(tasks.map(task => [task.id, task]))
  const depth = new Map()
  const resolve = task => {
    if (depth.has(task.id)) return depth.get(task.id)
    let value = 0
    for (const dependency of task.dependsOn) {
      const parent = byId.get(dependency)
      if (parent) value = Math.max(value, resolve(parent) + 1)
    }
    depth.set(task.id, value)
    return value
  }
  const levels = []
  for (const task of tasks) {
    const index = resolve(task)
    levels[index] = [...(levels[index] ?? []), task]
  }
  return { levels, errors: [] }
}
