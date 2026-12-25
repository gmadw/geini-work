
// 并发调度原语（平台无关）：限量并行执行，结果顺序与输入一致。
// Agent 工具批处理与助理 Route 派发共用这一份实现，避免各写一套限流循环。

// 同一批任务并行跑，但并发数有上限。返回顺序与输入一致。
export async function mapWithLimit(items, limit, worker) {
  const list = [...(items ?? [])]
  const size = Math.max(1, Math.floor(Number(limit) || 1))
  const results = new Array(list.length)
  let next = 0
  const runners = Array.from({ length: Math.min(size, list.length) }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= list.length) return
      results[index] = await worker(list[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

// 按依赖关系调度任务：一个任务的上游全部完成后立刻可以被调度，不按“层”设栅栏。
// 同层里某个慢任务不会再拖住只依赖其他已完成任务的后续任务。
// tasks: [{ id, dependsOn }]；run(task) 返回结果；
// isFailure 判断上游结果是否算失败（默认把 { ok: false } 当失败）；
// skip(task, blockedIds) 生成被失败上游挡住时的结果；返回与输入顺序一致的结果数组。
export async function runTaskGraph(tasks, { limit = 1, run, isFailure = result => result?.ok === false, skip = null }: any = {}) {
  const list = [...(tasks ?? [])]
  const size = Math.max(1, Math.floor(Number(limit) || 1))
  const indexById = new Map(list.map((task, index) => [String(task.id), index]))
  const results = new Array(list.length)
  const state = new Array(list.length).fill('pending')
  let settled = 0
  let active = 0

  return await new Promise((resolve, reject) => {
    let stopped = false

    const finish = (index, value) => {
      results[index] = value
      state[index] = 'done'
      settled += 1
    }

    const schedule = () => {
      if (stopped) return
      // 上游失败的待办会连锁跳过：反复扫描直到没有新的可结算项。
      let changed = true
      while (changed) {
        changed = false
        for (let index = 0; index < list.length; index += 1) {
          if (state[index] !== 'pending') continue
          const deps = list[index].dependsOn ?? []
          const resolved = deps.every(id => !indexById.has(String(id)) || state[indexById.get(String(id))] === 'done')
          if (!resolved) continue
          const blocked = deps.filter(id => indexById.has(String(id)) && isFailure(results[indexById.get(String(id))]))
          if (blocked.length) {
            finish(index, skip ? skip(list[index], blocked) : null)
            changed = true
          }
        }
      }

      for (let index = 0; index < list.length && active < size; index += 1) {
        if (state[index] !== 'pending') continue
        const deps = list[index].dependsOn ?? []
        const ready = deps.every(id => !indexById.has(String(id)) || state[indexById.get(String(id))] === 'done')
        if (!ready) continue
        state[index] = 'running'
        active += 1
        Promise.resolve()
          .then(() => run(list[index], index))
          .then(
            value => {
              finish(index, value)
              active -= 1
              schedule()
            },
            error => {
              stopped = true
              reject(error)
            },
          )
      }

      if (settled === list.length) resolve(results)
      else if (active === 0) {
        stopped = true
        reject(new Error('任务依赖无法满足：存在依赖环或缺失的上游'))
      }
    }

    schedule()
  })
}
