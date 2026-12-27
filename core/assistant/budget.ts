
// 助理（Router）的工具轮次预算：把"该派活了"变成宿主可判定的规则，而不是只靠提示词自觉。
// 计数口径：一个 assistant step 里的并行调用算 1 轮；派发、待办、记忆、提问、定时这类
// "往前走"的调用不占轮次——预算只压调查，不压收尾，否则 Router 会在该派活时被卡住。
// 纯逻辑，不读环境、不写文件：宿主持有 budget 对象，Agent 在每批工具前后各问一次。

export const ROUTER_REMIND_AT = 3
export const ROUTER_BLOCK_AT = 6

// 免费工具：调用它们本身就是编排或收尾动作，不是"再看看"。
export const ROUTER_FREE_TOOLS = Object.freeze([
  'Route',
  'RouteManage',
  'Supervise',
  'TodoWrite',
  'Memory',
  'AskUserQuestion',
  'CronCreate',
  'VersionRollback',
])

export function isRoundCounted(name) {
  return !ROUTER_FREE_TOOLS.includes(String(name ?? ''))
}

export function openRoundBudget({ remindAt = ROUTER_REMIND_AT, blockAt = ROUTER_BLOCK_AT }: any = {}) {
  return {
    rounds: 0,
    remindAt: Math.max(1, Math.floor(Number(remindAt) || ROUTER_REMIND_AT)),
    blockAt: Math.max(1, Math.floor(Number(blockAt) || ROUTER_BLOCK_AT)),
    reminded: false,
    blocked: 0,
  }
}

// 一批调用（一个 assistant step）只算一轮：并行读三个文件与读一个文件对"派不派活"没有区别。
export function observeBatch(budget, calls) {
  if (!budget) return { counted: false, reminder: '' }
  const counted = (calls ?? []).some(call => isRoundCounted(call?.name))
  if (!counted) return { counted: false, reminder: '' }
  budget.rounds += 1
  if (budget.reminded || budget.rounds < budget.remindAt) return { counted: true, reminder: '' }
  budget.reminded = true
  return { counted: true, reminder: roundReminder(budget) }
}

// 到上限后只拒调查类调用：拒绝一条 Route 等于让 Router 在最该派活的时刻失能。
// 判定用 ">" 而不是 ">="：rounds 在每批执行前就已 +1，用 ">=" 会把第 6 批本身也挡掉。
export function roundRefusal(budget, name) {
  if (!budget || !isRoundCounted(name)) return ''
  if (budget.rounds <= budget.blockAt) return ''
  budget.blocked += 1
  return `[harness] ${name} 没有执行：本轮工具调查已用 ${budget.rounds} 轮，超过 ${budget.blockAt} 轮上限。` +
    `Route、RouteManage、Supervise、TodoWrite、Memory、AskUserQuestion、CronCreate 不占轮次。` +
    '现在就把已知事实写成任务派发出去，或者直接给用户结论；不要再用别的工具重做同一个调查。'
}

export function roundReminder(budget) {
  return `[harness] 本轮已用 ${budget.rounds} 轮工具调查。你是编排者：事实够用就 Route 派发，` +
    '或者把结论交给用户；只有"读一两条现有记录就能确认"才继续自己查。' +
    `调查满 ${budget.blockAt} 轮后，宿主只放行不占轮次的编排与收尾工具。`
}

export function budgetSummary(budget) {
  if (!budget) return { rounds: 0, remindAt: ROUTER_REMIND_AT, blockAt: ROUTER_BLOCK_AT, blocked: 0 }
  return { rounds: budget.rounds, remindAt: budget.remindAt, blockAt: budget.blockAt, blocked: budget.blocked }
}
