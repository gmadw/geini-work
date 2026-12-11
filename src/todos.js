
import { readFile, writeFile } from 'node:fs/promises'

const STATUS_MARK = { completed: 'x', in_progress: '~' }
const MAX_RECITED = 12

// 待办跟着会话走：同一个会话 resume 后还在，换个会话不会把上一个任务的清单带进来。
export function todoFile(sessionFile) {
  return sessionFile ? sessionFile.replace(/\.jsonl$/, '.todos.json') : null
}

export async function loadTodos(file) {
  if (!file) return null
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return Array.isArray(parsed?.todos) ? parsed.todos : null
  } catch {
    // 还没落盘过，或者文件被截断：按"没有待办"处理，不让恢复失败拖垮会话。
    return null
  }
}

export async function saveTodos(file, todos) {
  if (!file) return
  try {
    await writeFile(file, `${JSON.stringify({ updatedAt: new Date().toISOString(), todos }, null, 2)}\n`, 'utf8')
  } catch {
    // 落盘是旁路：写不进去不该让任务本身失败，账本里还有 TodoWrite 的原始调用可以回溯。
  }
}

// 复诵只列未完成项：上下文近端的位置要留给"接下来要做什么"，已完成的一行汇总就够。
export function renderRecitation(todos = []) {
  const open = todos.filter(todo => todo?.status !== 'completed')
  if (open.length === 0) return todos.length > 0 ? '[待办] 全部已完成。' : ''
  const lines = open
    .slice(0, MAX_RECITED)
    .map(todo => `  [${STATUS_MARK[todo?.status] ?? ' '}] ${todo?.content ?? ''}`)
  const more = open.length > MAX_RECITED ? `\n  …还有 ${open.length - MAX_RECITED} 项` : ''
  return `[待办] 未完成 ${open.length} 项（已完成 ${todos.length - open.length} 项）：\n${lines.join('\n')}${more}`
}
