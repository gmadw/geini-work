// RunBoard 的纯计划推导：把一次已有运行转换为新运行的初始任务态、依赖裁剪与上游结果种子。
// 不读文件、不碰网络，便于单独测试 retry / continue 的边界。

export function makeTaskStates(prepared, runId, continuesMap = {}) {
  return prepared.tasks.map(task => {
    const target = prepared.targets.get(task.id)
    return {
      id: task.id,
      spec: { ...task },
      project: target.project.name,
      projectPath: target.project.path,
      agent: target.agent?.name || task.agent || '',
      model: task.model || target.agent?.model || '',
      recordId: `${runId}-${task.id}`,
      continueFrom: continuesMap[task.id] ?? task.continues ?? '',
    }
  })
}

export function pickSourceTasks(source, taskId, { allowCompleted = false }: any = {}) {
  const wanted = String(taskId ?? '').trim()
  if (wanted) {
    const found = source.tasks.filter(entry => entry.id === wanted)
    if (!found.length) throw new Error(`运行 ${source.id} 里没有任务 "${wanted}"`)
    return found
  }
  const picked = allowCompleted ? source.tasks : source.tasks.filter(entry => entry.status !== 'completed')
  if (!picked.length) {
    throw new Error(
      source.tasks.every(entry => entry.status === 'completed')
        ? '这次运行已全部完成：如需重跑请指定 task_id，如需在原对话上继续请用 continue 并指定 task_id'
        : '这次运行没有符合条件的未完成任务',
    )
  }
  return picked
}

function deriveInherited(source, picked) {
  const ids = new Set(picked.map(entry => entry.id))
  const initialInherited = {}
  const initialHandoffs = {}
  for (const entry of source.tasks) {
    if (ids.has(entry.id) || !entry.ok) continue
    initialInherited[entry.id] = entry.artifact ? `${entry.text}\n\n（全文已落盘：${entry.artifact}）` : entry.text
    if (entry.handoff) initialHandoffs[entry.id] = entry.handoff
  }
  return { initialInherited, initialHandoffs }
}

export function deriveRetrySpecs(source, taskId = ''): any {
  const picked = pickSourceTasks(source, taskId)
  const ids = new Set(picked.map(entry => entry.id))
  return {
    specs: picked.map(entry => ({ ...entry.spec, dependsOn: (entry.spec.dependsOn ?? []).filter(dep => ids.has(dep)) })),
    ...deriveInherited(source, picked),
    continuesMap: {},
  }
}

export function deriveContinueSpecs(source, { taskId = '', note = '' }: any = {}) {
  const picked = pickSourceTasks(source, taskId)
  const ids = new Set(picked.map(entry => entry.id))
  const extra = String(note ?? '').trim()
  const continuesMap = {}
  const specs = picked.map(entry => {
    const from = entry.recordId || entry.continueFrom || entry.spec.continues
    continuesMap[entry.id] = from
    return {
      ...entry.spec,
      continues: from,
      goal: extra ? `${entry.spec.goal}\n\n续做补充要求：${extra}` : entry.spec.goal,
      dependsOn: (entry.spec.dependsOn ?? []).filter(dep => ids.has(dep)),
    }
  })
  return { specs, ...deriveInherited(source, picked), continuesMap }
}
