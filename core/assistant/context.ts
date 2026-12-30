
// 任务级上下文切片：Router 不把全量记忆和整段对话塞给执行 Agent，
// 只给"这个任务需要的那部分"——目标、验收、依赖结果、未完成待办与按目标排序后的记忆。
// 预算超了就整段省略并说明，不做半截截断：半条上下文比没有更容易误导。

import { rankedMemoryBlock, selectMemory } from '../insights/memory-rank.ts'
import { renderHandoffBrief } from './handoff.ts'

function clip(text, limit) {
  const value = String(text ?? '').trim()
  if (!value) return ''
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n[... 省略 ${value.length - limit} 字 ...]`
}

function todoLines(todos) {
  return (todos ?? [])
    .filter(todo => todo?.status !== 'completed')
    .map(todo => `- [${todo.status === 'in_progress' ? '进行中' : '待办'}] ${todo.content}`)
}

export function dependencyResults(task, results = {}) {
  return (task.dependsOn ?? [])
    .map(id => ({ id, text: String(results[id] ?? '').trim() }))
    .filter(item => item.text)
}

// brief 是执行 Agent 唯一能看到的任务说明：它没有本次对话的记忆，写不清就做不对。
export function buildTaskBrief(task, { project = null, agent = null, todos = [], results = {}, budgetChars = 6000, space = '', carry = '', handoffs = [], worktree = null } = {}) {
  const sections = []
  sections.push(`# 任务\n\n${clip(task.goal, Math.floor(budgetChars * 0.4))}`)
  if (task.context) sections.push(`## 背景与意图\n\n${clip(task.context, Math.floor(budgetChars * 0.15))}`)
  // 续用块放在最前面：它解释"为什么现在还要再来一次"，比新的验收标准更该先读。
  if (carry) sections.push(`## 这件事之前做到哪了\n\n${clip(carry, Math.floor(budgetChars * 0.3))}`)
  // 事项简报摘录：跨任务的约定与待定问题不该靠 Router 每次口头复述。
  if (space) sections.push(`## 事项简报\n\n${clip(space, Math.floor(budgetChars * 0.2))}`)
  sections.push(
    `## 验收标准\n\n${task.acceptance
      ? clip(task.acceptance, Math.floor(budgetChars * 0.2))
      : '派发方未显式提供。开始执行前先根据目标补出具体、可验证的完成条件；交付时逐项给出证据。'}`,
  )
  if (task.constraints?.length) sections.push(`## 约束与非目标\n\n${task.constraints.map(item => `- ${item}`).join('\n')}`)
  if (project) {
    const where = worktree?.path
      ? `项目 ${project.name}：${worktree.path}（隔离 worktree，分支 ${worktree.branch}；原仓库 ${project.path} 不可直接改）`
      : `项目 ${project.name}：${project.path}`
    sections.push(`## 执行位置\n\n${where}`)
  }
  if (agent) {
    const role = [`画像 ${agent.name}${agent.description ? `：${agent.description}` : ''}`, agent.prompt]
      .filter(Boolean)
      .join('\n\n')
    sections.push(`## 角色\n\n${clip(role, Math.floor(budgetChars * 0.15))}`)
  }
  if (task.files.length) sections.push(`## 相关文件\n\n${task.files.join('\n')}`)

  const inherited = dependencyResults(task, results)
  if (inherited.length) {
    const body = inherited
      .map(item => `### ${item.id}\n\n${clip(item.text, Math.floor(budgetChars * 0.2))}`)
      .join('\n\n')
    sections.push(`## 上游任务结果\n\n${body}`)
  }
  const handoffBrief = renderHandoffBrief(handoffs)
  if (handoffBrief) sections.push(handoffBrief)

  const open = todoLines(todos)
  if (open.length) sections.push(`## 当前待办（整轮共享）\n\n${open.join('\n')}`)
  if (task.notes) sections.push(`## 补充说明\n\n${clip(task.notes, Math.floor(budgetChars * 0.15))}`)

  sections.push(
    '## 交付\n\n收尾前逐项核对验收标准：未达到就继续执行，无法达到就如实报告未完成项，不能用“已完成”掩盖。完成后直接给结论与证据（改了哪些文件、跑了什么、真实输出、验收逐项结果）。不要复述任务，不要问 Router 问题：拿不准就按最合理方案做完并写明选择。',
  )
  return sections.join('\n\n')
}

// 执行 Agent 的系统提示补丁：只交代它是谁派来的、边界在哪，不重复通用行为准则。
export function workerSystemBlock({ project = null, agent = null, tools = [] }: any = {}) {
  const lines = ['# 派发任务（Router → Worker）', '']
  lines.push('你是被助理（Router）派发执行一个子任务的执行 Agent。')
  lines.push('你没有本次对话的记忆：任务说明里没写的背景就是不知道，需要就自己查。')
  if (project) lines.push(`工作目录固定在项目 ${project.name}：${project.path}`)
  if (agent?.prompt) lines.push(`画像要求：${agent.prompt}`)
  if (tools.length) {
    lines.push(`可用工具只有：${tools.join('、')}。要用到别的工具就停下来说明，不要反复尝试。`)
  }
  lines.push('只做任务说明范围内的事；发现范围外的问题就在结论里报告，不要顺手改。')
  return lines.join('\n')
}

// 记忆按任务目标重新筛选并排序：Router 的全量记忆不会整块下发，
// 与任务没有词重叠的条目直接不下发（pin 除外），只留这个任务用得上的那部分。
export function taskMemoryBlock(entries, task, { budgetChars = 2000, now = 0, maxItems = 12, mode = 'bm25' }: any = {}) {
  if (!entries || entries.length === 0) return ''
  const query = [task.goal, task.context, task.acceptance, task.notes, ...(task.constraints ?? []), ...(task.files ?? [])].filter(Boolean).join(' ')
  if (!query.trim()) return ''
  const selection = selectMemory(entries, { query, now, budgetChars, maxItems, mode, requireRelevant: true, keepPinned: true })
  if (selection.selected.length === 0) return ''
  return rankedMemoryBlock(selection, { title: '# Memory (task-relevant)' })
}

// Router 自己看的进度摘要：只保留结论与状态，不带执行细节，控制 Router 的 token 成本。
// 验证状态必须出现在第一行：否则"改完没验证"与"改完已验证"在 Router 眼里长得一样。
export function summarizeResult(task, { ok = true, text = '', durationMs = 0, error = '', verification = null, resumed = false, runtime = '', usageKnown = null, cost = null }: any = {}) {
  const mark = verification === 'verified' ? ' · 已验证' : verification === 'unverified' ? ' · 未验证' : ''
  const carried = resumed ? ' · 续用上次对话' : ''
  // 外部 runner 自带上报用量才显示费用：没上报（订阅制常见）明确写"未知（订阅）"，绝不画成 0。
  const usage = usageKnown === false ? ' · 费用未知（订阅）' : typeof cost === 'number' && Number.isFinite(cost) ? ` · $${cost.toFixed(4)}` : ''
  const runtimeNote = runtime ? ` · ${runtime}` : ''
  const head = `[${task.id}] ${task.project || '(当前项目)'}/${task.agent || 'worker'}${runtimeNote} · ${ok ? '完成' : '失败'}${mark}${carried}${usage} · ${durationMs}ms`
  const body = ok ? clip(text, 1200) : clip(error || text, 600)
  return body ? `${head}\n${body}` : head
}
