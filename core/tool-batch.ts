// 工具批次分组计划：严格按模型给出的调用顺序切分并发组，组与组之间串行执行。
// 连续只读工具合成一组（受只读并发上限约束），连续 Task 合成一组（受子代理并发上限约束），
// 写工具与未知工具各自独占一个串行组（limit = 1），构成真正的执行屏障。

export function planToolBatches(toolUses, { isParallelRead = () => false, readLimit = 4, taskLimit = 4 }: any = {}) {
  const list = Array.isArray(toolUses) ? toolUses : []
  const groups = []
  const safeReadLimit = Math.max(1, Math.floor(Number(readLimit) || 1))
  const safeTaskLimit = Math.max(1, Math.floor(Number(taskLimit) || 1))

  for (const use of list) {
    const kind = use?.name === 'Task' ? 'task' : isParallelRead(use?.name) ? 'read' : 'serial'
    const last = groups[groups.length - 1]
    if (kind !== 'serial' && last && last.kind === kind) {
      last.items.push(use)
      continue
    }
    groups.push({
      kind,
      items: [use],
      limit: kind === 'serial' ? 1 : kind === 'read' ? safeReadLimit : safeTaskLimit,
    })
  }
  return groups
}
